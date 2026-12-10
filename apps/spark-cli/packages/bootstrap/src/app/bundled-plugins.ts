import { createPluginStartupBudget } from "../plugin-startup-budget/index.js";
import { setTimeout as delay } from "node:timers/promises";
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, realpath, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { writeBundledOfficialMarketplacePartition } from "@spark/adapters";
import {
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE as OFFICIAL_PLUGIN_MARKETPLACE,
  type Logger,
  type PluginLoadOutcome,
} from "@spark/contracts";
import { SPARK_CUA_OFFICIAL_PLUGIN_ID } from "@spark/shared";
import {
  createOfficialPluginCacheRetryBudget,
  collectOfficialPluginSourceFiles,
  getOfficialPluginCacheRetryAttempts,
  isTransientOfficialPluginCacheFsError,
  type OfficialPluginCacheRetryBudget,
  removeOfficialPluginCacheDirectory,
  renameOfficialPluginCachePath,
  pathExists,
  readOfficialPluginBuildIdentity,
  readOfficialPluginFileFacts,
} from "./official-plugin-cache-fs.js";
import {
  OFFICIAL_PLUGIN_DEFINITIONS,
  type OfficialPluginDefinition,
} from "./official-plugin-definitions.js";
import {
  candidateBaseDirs,
  officialPluginHostPrefixArgs,
  writeOfficialPluginRuntimeManifest,
} from "./official-plugin-runtime.js";
import {
  isOfficialPluginSeedLockTimeoutError,
  withOfficialPluginSeedLock,
} from "./official-plugin-seed-lock.js";

const SEA_PLUGIN_ASSET_PREFIX = "zcode-official-plugins/";
const SEA_PLUGIN_MANIFEST_ASSET_KEY = `${SEA_PLUGIN_ASSET_PREFIX}manifest.json`;
const SEED_MARKER_FILE = ".spark-plugin-seed.json";
// LEGACY COMPAT: seed caches written before the marker rename still carry the old marker file.
const LEGACY_SEED_MARKER_FILE = ".zcode-plugin-seed.json";
const SEED_LOCK_TOTAL_BUDGET_MS = 15_000;

const includedTopLevelPaths = new Set([
  ".mcp.json",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker; keep copying it so old layouts keep working.
  ".zcode-plugin",
  "README.md",
  // After an official content plugin added agents, the filesystem seed top-level allowlist was not synced, and the directory was silently trimmed.
  "agents",
  "commands",
  "dist",
  "docs",
  "hooks",
  "output-styles",
  "package.json",
  // The Browser skill dynamically imports scripts/browser-client.mjs from the official plugin root directory.
  // If the filesystem seed misses scripts, Dev would connect node_repl successfully but fail the import on first Browser Use.
  "scripts",
  "skills",
  "templates",
]);

interface OfficialPluginSeedFile {
  mode?: number;
  path: string;
  sha256?: string;
  sourcePath?: string;
}

interface OfficialPluginSeedPluginSource {
  definition: OfficialPluginDefinition;
  /** SEA holds the complete manifest; filesystem registers the manifest first and enumerates only when copying. */
  files: OfficialPluginSeedFile[];
  hash?: string;
  /** The build identity read when definition declares buildIdentityPath; a change under the same version must also rebuild. */
  buildIdentity?: string;
  missingSeedPaths: string[];
  rootPath?: string;
}

interface OfficialPluginSeedSource {
  kind: "filesystem" | "sea";
  plugins: OfficialPluginSeedPluginSource[];
}

interface SeaOfficialPluginManifest {
  hash: string;
  plugins: Array<{
    files: OfficialPluginSeedFile[];
    marketplace: string;
    name: string;
    version: string;
  }>;
  version: 1;
}

type SeaModule = typeof import("node:sea");

const SOURCE_REBUILD_LIMIT = 3;
// admission only provides resource mutual exclusion; the success description is held by the injected process owner, never put into session or global cache.
const pendingSeeds = new Map<string, Promise<unknown>>();
interface PreparationInput {
  logger?: Logger;
  storageRoot: string;
}
export interface OfficialPluginPreparation {
  readonly signal: AbortSignal;
  readonly startupDegraded: boolean;
  resolvePlugins(resolve: () => Promise<PluginLoadOutcome>): Promise<PluginLoadOutcome>;
  prepare(input: PreparationInput): Promise<OfficialPluginDefinition[]>;
  invalidate(): void;
  dispose(): Promise<void>;
}

export function createOfficialPluginPreparation(options?: {
  startupTimeoutMs: number;
  onDegraded?: () => void;
}): OfficialPluginPreparation {
  const completed = new Map<string, { signature: string; facts: string }>();
  const pending = new Set<Promise<OfficialPluginDefinition[]>>();
  const controller = new AbortController();
  let revision = 0;
  const startup = options
    ? createPluginStartupBudget({
        timeoutMs: options.startupTimeoutMs,
        onTimeout(reason) {
          revision += 1;
          completed.clear();
          controller.abort(reason);
          options.onDegraded?.();
        },
      })
    : undefined;
  return {
    signal: controller.signal,
    get startupDegraded() {
      return startup?.degraded ?? false;
    },
    async resolvePlugins(resolve) {
      return startup ? await startup.resolvePlugins(resolve) : await resolve();
    },
    prepare(input) {
      if (controller.signal.aborted) return Promise.reject(controller.signal.reason);
      const run = withSeedAdmission(input.storageRoot, async (key) => {
        let lockDeadlineAt: number | undefined;
        let lastSourceError: unknown;
        for (let attempt = 0; attempt < SOURCE_REBUILD_LIMIT; attempt += 1) {
          controller.signal.throwIfAborted();
          try {
            const startedRevision = revision;
            const source = await resolveSeedSource(controller.signal);
            controller.signal.throwIfAborted();
            if (!source) {
              completed.delete(key);
              return [];
            }
            const signature = preparationSignature(input.storageRoot, source);
            const paths = preparationPaths(input.storageRoot, source);
            const previous = completed.get(key);
            const facts = previous ? await readOfficialPluginFileFacts(paths) : undefined;
            const reusable =
              previous?.signature === signature && facts !== undefined && previous.facts === facts;
            completed.delete(key);
            lockDeadlineAt ??= Date.now() + SEED_LOCK_TOTAL_BUDGET_MS;
            const failedSeeds = reusable
              ? []
              : await prepareBundledOfficialPlugins(
                  input,
                  source,
                  controller.signal,
                  lockDeadlineAt,
                );
            controller.signal.throwIfAborted();
            // On a hit, keep the first validation baseline, avoiding misrecording an external rewrite during the window as a successful preparation.
            const preparedFacts = reusable ? facts : await readOfficialPluginFileFacts(paths);
            const current = await resolveSeedSource(controller.signal);
            controller.signal.throwIfAborted();
            // Must re-check inside admission; invalidation and continuous external rewrites must not let an old result leave the boundary.
            if (
              startedRevision !== revision ||
              !current ||
              signature !== preparationSignature(input.storageRoot, current) ||
              preparedFacts !== (await readOfficialPluginFileFacts(paths))
            )
              continue;
            if (failedSeeds.length === 0 && preparedFacts !== undefined)
              completed.set(key, { signature, facts: preparedFacts });
            return failedSeeds;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "SPARK_PLUGIN_SOURCES_CHANGED")
              throw error;
            lastSourceError = error;
            continue;
          }
        }
        throw Object.assign(new Error("Plugin seed sources changed", { cause: lastSourceError }), {
          code: "SPARK_PLUGIN_SOURCES_CHANGED",
        });
      });
      pending.add(run);
      void run.then(
        () => pending.delete(run),
        () => pending.delete(run),
      );
      return run;
    },
    invalidate() {
      revision += 1;
      completed.clear();
    },
    async dispose() {
      controller.abort();
      startup?.dispose(controller.signal.reason);
      completed.clear();
      await Promise.allSettled(pending);
    },
  };
}

async function withSeedAdmission<T>(
  storageRoot: string,
  operation: (key: string) => Promise<T>,
): Promise<T> {
  await mkdir(storageRoot, { recursive: true });
  const key = await realpath(storageRoot);
  const previous = pendingSeeds.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => operation(key));
  pendingSeeds.set(key, run);
  try {
    return await run;
  } finally {
    if (pendingSeeds.get(key) === run) pendingSeeds.delete(key);
  }
}

function preparationSignature(storageRoot: string, source: OfficialPluginSeedSource): string {
  return JSON.stringify([
    resolve(storageRoot),
    process.execPath,
    officialPluginHostPrefixArgs(),
    source.kind,
    source.plugins.map((plugin) => [
      plugin.definition.name,
      plugin.definition.version,
      plugin.rootPath,
      plugin.hash,
      plugin.buildIdentity,
      plugin.missingSeedPaths,
    ]),
  ]);
}

function preparationPaths(storageRoot: string, source: OfficialPluginSeedSource): string[] {
  return ["bundled-marketplace.json", "marketplace.json"]
    .map((name) => join(storageRoot, "marketplaces", OFFICIAL_PLUGIN_MARKETPLACE, name))
    .concat(
      source.plugins.flatMap((plugin) =>
        [
          SEED_MARKER_FILE,
          ".spark-plugin/plugin.json",
          ...(plugin.definition.requiredSeedPaths ?? []),
        ].map((path) =>
          join(officialPluginCacheRoot(storageRoot, plugin.definition), ...path.split("/")),
        ),
      ),
    );
}

async function prepareBundledOfficialPlugins(
  input: PreparationInput,
  source: OfficialPluginSeedSource,
  signal?: AbortSignal,
  seedLockDeadlineAt = Date.now() + SEED_LOCK_TOTAL_BUDGET_MS,
): Promise<OfficialPluginDefinition[]> {
  signal?.throwIfAborted();
  // Catalog/cache is an immutable product asset of built-in plugins; whether Runtime loads is decided by the discovery suppression state,
  // and must not be deleted or filtered at the seed stage, or after uninstall the detail page could neither read components nor recover.
  await writeOfficialMarketplace(input.storageRoot, source);
  const retryBudget = createOfficialPluginCacheRetryBudget({ signal });
  // After a lock-wait timeout degrades, the loop continues; if each plugin independently reset the 15s wait budget, a group of leftover
  // locks would freeze startup synchronously for N x 15s. All plugins share one deadline: an uncontended lock is still acquired instantly (mkdir
  // succeeds once without consulting the budget); after the budget runs out, a contended lock degrades immediately, capping total seeding wait at 15s.
  const failedSeeds: OfficialPluginDefinition[] = [];
  for (const plugin of source.plugins) {
    signal?.throwIfAborted();
    const pluginId = `${plugin.definition.name}@${OFFICIAL_PLUGIN_MARKETPLACE}`;
    const targetRoot = officialPluginCacheRoot(input.storageRoot, plugin.definition);
    // The plugin copy next to the entry may mismatch the new definition (a desktop package mid-upgrade, an old checkout with dist unbuilt).
    // With requiredSeedPaths missing, seed source resolution once threw directly, and one broken plugin blew all plugins, plus session recovery,
    // into resumeFailed together. Brokenness affects only the single plugin: refuse to write the cache, warn per the existing degradation protocol and fall back to the usable old cache.
    if (plugin.missingSeedPaths.length > 0) {
      warnCacheDegraded(input.logger, {
        error: Object.assign(
          new Error(
            `Bundled official plugin ${plugin.definition.name} is missing required seed assets: ${plugin.missingSeedPaths.join(", ")}`,
          ),
          { code: "SPARK_PLUGIN_SEED_INCOMPLETE" },
        ),
        missingSeedPaths: plugin.missingSeedPaths,
        operation: "seed_plugin",
        pluginId,
        targetRoot,
      });
      failedSeeds.push(plugin.definition);
      continue;
    }
    try {
      await withOfficialPluginSeedLock(
        targetRoot,
        async () => {
          signal?.throwIfAborted();
          const manifestFile = plugin.files.find(
            // LEGACY COMPAT: bundles built before the marker rename list the old manifest path.
            (file) => file.path === ".spark-plugin/plugin.json" || file.path === ".zcode-plugin/plugin.json",
          );
          if (!manifestFile)
            throw new Error(`Bundled plugin manifest is missing: ${plugin.definition.name}`);
          const sourceManifestContents = (
            await readSeedFileBytes(source, plugin, manifestFile)
          ).toString("utf8");
          // Desktop warms multiple workspace Agents concurrently; when copying plugin resources,
          // multiple processes would delete each other targets and hit EPERM on Windows rename. After taking the lock, double-check,
          // letting waiters directly reuse the complete cache the first process already committed.
          if (await isSeedCurrent(targetRoot, plugin)) {
            await cleanupLegacySeedBackup(targetRoot, retryBudget);
            const manifestWritten = await tryWriteOfficialPluginRuntimeManifest({
              sourceManifestContents,
              pluginName: plugin.definition.name,
              retryBudget,
              rootPath: targetRoot,
            });
            if (manifestWritten) return;
          }

          const temporaryRoot = `${targetRoot}.tmp-${process.pid}-${Date.now()}`;
          await removeOfficialPluginCacheDirectory(temporaryRoot, retryBudget);
          await mkdir(temporaryRoot, { recursive: true });

          try {
            const files: OfficialPluginSeedFile[] =
              source.kind === "filesystem" && plugin.rootPath
                ? await collectOfficialPluginSourceFiles(
                    plugin.rootPath,
                    new Set([
                      ...includedTopLevelPaths,
                      ...(plugin.definition.runtimeTopLevelPaths ?? []),
                    ]),
                    signal,
                  )
                : plugin.files;
            for (const file of files) {
              signal?.throwIfAborted();
              const bytes = await readSeedFileBytes(source, plugin, file, signal);
              signal?.throwIfAborted();
              if (source.kind === "sea" && hashBytes(bytes) !== file.sha256) {
                throw Object.assign(
                  new Error(
                    `Bundled plugin asset hash mismatch: ${plugin.definition.name}/${file.path}`,
                  ),
                  { code: "SPARK_PLUGIN_SOURCES_CHANGED" },
                );
              }
              const outputPath = join(temporaryRoot, ...file.path.split("/"));
              await mkdir(dirname(outputPath), { recursive: true });
              signal?.throwIfAborted();
              await writeFile(outputPath, bytes, { signal });
              signal?.throwIfAborted();
              await chmod(outputPath, modeForSeedFile(file.path, file.mode));
            }

            signal?.throwIfAborted();
            // After deferred enumeration, the source entry may vanish between check and copy; never write a success marker for a broken directory.
            if (!(await isSeedUsable(temporaryRoot, plugin.definition))) {
              throw Object.assign(new Error("Plugin seed source became incomplete"), {
                code: "SPARK_PLUGIN_SOURCES_CHANGED",
              });
            }
            await writeFile(
              join(temporaryRoot, SEED_MARKER_FILE),
              JSON.stringify(seedMarker(source, plugin), null, 2),
            );
            signal?.throwIfAborted();
            await replaceSeedRoot(temporaryRoot, targetRoot, plugin, retryBudget);
            signal?.throwIfAborted();
            await writeOfficialPluginRuntimeManifest({
              sourceManifestContents,
              pluginName: plugin.definition.name,
              retryBudget,
              rootPath: targetRoot,
            });
          } catch (error) {
            try {
              // Even on budget timeout the candidate directory must be cleaned; with the business signal already aborted, rm and the bounded retry still run.
              const cleanupBudget = { ...retryBudget, signal: undefined, sleep: delay };
              await removeOfficialPluginCacheDirectory(temporaryRoot, cleanupBudget);
            } catch {
              // A temp-directory cleanup failure must not override the real seed error; the directory name is unique and pollutes no later load.
            }
            throw error;
          }
        },
        { signal, timeoutMs: Math.max(0, seedLockDeadlineAt - Date.now()) },
      );
    } catch (error) {
      if (
        isTransientOfficialPluginCacheFsError(error) ||
        // A seed-lock wait timeout only means the same-version cache lock is held or left over by another process (on Windows,
        // an undeletable leftover lock + PID reuse keeps the takeover from firing for a long time). Seeding only refreshes the cache; a timeout must
        // follow the existing degradation protocol, falling back to a usable cache with a warning, never blowing the whole session recovery into resumeFailed.
        isOfficialPluginSeedLockTimeoutError(error) ||
        // An EXDEV of an overlay lower directory does not disappear on retry (not in the retry set). When delete-then-replace still fails,
        // this run merely failed to refresh the cache; degrade and fall back to a usable cache, never making the whole session recovery resumeFailed.
        isCrossDeviceFsError(error) ||
        // Multiple workspace apps concurrently seed the same official-plugin cache. While the current process
        // writes the runtime manifest, a concurrent winner may already have atomically replaced the whole targetRoot, moving it away together with this process
        // temp files, so rename returns ENOENT. Degrade only when the new target is proven complete by its marker;
        // a missing or still-old target keeps throwing, never masking real cache corruption.
        (isNotFoundFsError(error) && (await isSeedCurrent(targetRoot, plugin)))
      ) {
        warnCacheDegraded(input.logger, {
          error,
          operation: "seed_plugin",
          pluginId,
          targetRoot,
        });
        failedSeeds.push(plugin.definition);
        continue;
      }
      throw error;
    }
  }
  return failedSeeds;
}

async function tryWriteOfficialPluginRuntimeManifest(input: {
  sourceManifestContents: string;
  pluginName: string;
  retryBudget: OfficialPluginCacheRetryBudget;
  rootPath: string;
}): Promise<boolean> {
  try {
    await writeOfficialPluginRuntimeManifest(input);
    return true;
  } catch (error) {
    if (isTransientOfficialPluginCacheFsError(error)) throw error;
    return false;
  }
}

export async function resolveOfficialPluginRoots(input: {
  /** Compatibility parameter for old callers; seeding is config-independent, and suppression rules are projected by discovery each time. */
  env?: NodeJS.ProcessEnv;
  extraRoots?: string[];
  logger?: Logger;
  storageRoot: string;
  suppressedBuiltins?: ReadonlySet<string>;
  preparation?: OfficialPluginPreparation;
}): Promise<string[]> {
  const failedSeeds = await (input.preparation ?? createOfficialPluginPreparation()).prepare({
    logger: input.logger,
    storageRoot: input.storageRoot,
  });
  input.preparation?.signal.throwIfAborted();

  const fallbackRoots: string[] = [];
  for (const definition of failedSeeds) {
    // Android 0.1.0 could execute fake tools from the workspace; when the security update fails, the old cache must not be reactivated.
    if (definition.name === "android-emulator") continue;
    // The CUA frame contract upgrades atomically with the wrapper and producer. Loading an old-version
    // cache would connect the old block layout to the new consumer; when the current cache is unavailable, rather not register CUA.
    if (`${definition.name}@${OFFICIAL_PLUGIN_MARKETPLACE}` === SPARK_CUA_OFFICIAL_PLUGIN_ID) {
      continue;
    }
    const fallbackRoot = await findUsableOfficialPluginFallback(input.storageRoot, definition);
    if (fallbackRoot) fallbackRoots.push(fallbackRoot);
  }
  return [...new Set([...(input.extraRoots ?? []), ...fallbackRoots])];
}

async function resolveSeedSource(
  signal: AbortSignal,
): Promise<OfficialPluginSeedSource | undefined> {
  const seaSource = resolveSeaSeedSource();
  if (seaSource) return seaSource;
  try {
    return await resolveFilesystemSeedSource(signal);
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? ""))
      throw Object.assign(new Error("Plugin seed source disappeared", { cause: error }), {
        code: "SPARK_PLUGIN_SOURCES_CHANGED",
      });
    throw error;
  }
}

function resolveSeaSeedSource(): OfficialPluginSeedSource | undefined {
  const sea = getSeaModule();
  if (!sea?.isSea()) return undefined;

  const manifest = readSeaManifest(sea);
  if (!manifest) return undefined;
  const plugins = OFFICIAL_PLUGIN_DEFINITIONS.flatMap((definition) => {
    const plugin = manifest.plugins.find(
      (item) =>
        item.marketplace === OFFICIAL_PLUGIN_MARKETPLACE &&
        item.name === definition.name &&
        item.version === definition.version,
    );
    if (!plugin) return [];
    return [
      {
        definition,
        files: plugin.files,
        hash: hashSeedFiles(plugin.files),
        missingSeedPaths: findMissingOfficialPluginSeedPaths(definition, plugin.files),
      },
    ];
  });
  if (plugins.length === 0) return undefined;

  return {
    kind: "sea",
    plugins,
  };
}

async function resolveFilesystemSeedSource(
  signal: AbortSignal,
): Promise<OfficialPluginSeedSource | undefined> {
  const plugins: OfficialPluginSeedPluginSource[] = [];
  for (const definition of OFFICIAL_PLUGIN_DEFINITIONS) {
    signal.throwIfAborted();
    const rootPath = await resolveFilesystemPluginRoot(definition, signal);
    if (!rootPath) continue;
    // Desktop re-reading every source file for SHA on each reopen amplifies slow IO; resource updates are owned by the release version instead.
    const missingSeedPaths: string[] = [];
    for (const path of definition.requiredSeedPaths ?? []) {
      signal.throwIfAborted();
      if (!(await pathExists(join(rootPath, ...path.split("/"))))) missingSeedPaths.push(path);
    }
    plugins.push({
      definition,
      files: [
        await (async () => {
          // LEGACY COMPAT: source trees from before the marker rename still carry the old directory.
          for (const marker of [".spark-plugin", ".zcode-plugin"]) {
            const sourcePath = join(rootPath, marker, "plugin.json");
            if (await pathExists(sourcePath)) return { path: `${marker}/plugin.json`, sourcePath };
          }
          return {
            path: ".spark-plugin/plugin.json",
            sourcePath: join(rootPath, ".spark-plugin", "plugin.json"),
          };
        })(),
      ],
      buildIdentity: await readOfficialPluginBuildIdentity(rootPath, definition, signal),
      missingSeedPaths,
      rootPath,
    });
  }
  if (plugins.length === 0) return undefined;
  return {
    kind: "filesystem",
    plugins,
  };
}

export function findMissingOfficialPluginSeedPaths(
  definition: Pick<OfficialPluginDefinition, "requiredSeedPaths">,
  files: ReadonlyArray<{ path: string }>,
): string[] {
  const availablePaths = new Set(files.map((file) => file.path));
  return (definition.requiredSeedPaths ?? []).filter(
    (requiredPath) => !availablePaths.has(requiredPath),
  );
}

function getSeaModule(): SeaModule | undefined {
  const getBuiltinModule = process.getBuiltinModule as ((id: "node:sea") => SeaModule) | undefined;
  try {
    return getBuiltinModule?.("node:sea");
  } catch {
    return undefined;
  }
}

function readSeaManifest(sea: SeaModule): SeaOfficialPluginManifest | undefined {
  try {
    const raw = sea.getAsset(SEA_PLUGIN_MANIFEST_ASSET_KEY, "utf8");
    const manifest = JSON.parse(raw) as SeaOfficialPluginManifest;
    return manifest.version === 1 && Array.isArray(manifest.plugins) ? manifest : undefined;
  } catch {
    return undefined;
  }
}

async function resolveFilesystemPluginRoot(
  definition: OfficialPluginDefinition,
  signal: AbortSignal,
): Promise<string | undefined> {
  for (const baseDir of candidateBaseDirs()) {
    for (const relativePath of definition.rootCandidates) {
      signal.throwIfAborted();
      const rootPath = resolve(baseDir, relativePath);
      // LEGACY COMPAT: plugin roots from before the marker rename still carry the old directory.
      for (const marker of [".spark-plugin", ".zcode-plugin"]) {
        if (await pathExists(join(rootPath, marker, "plugin.json"))) return rootPath;
      }
    }
  }
  return undefined;
}

async function readSeedFileBytes(
  source: OfficialPluginSeedSource,
  plugin: OfficialPluginSeedPluginSource,
  file: OfficialPluginSeedFile,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (source.kind === "filesystem" && file.sourcePath)
    return await readFile(file.sourcePath, { signal });
  const sea = getSeaModule();
  if (!sea?.isSea()) throw new Error("SEA plugin asset is unavailable outside SEA runtime.");
  return Buffer.from(
    sea.getRawAsset(
      `${SEA_PLUGIN_ASSET_PREFIX}${OFFICIAL_PLUGIN_MARKETPLACE}/${plugin.definition.name}/${plugin.definition.version}/${file.path}`,
    ),
  );
}

async function writeOfficialMarketplace(
  storageRoot: string,
  source: OfficialPluginSeedSource,
): Promise<void> {
  await writeBundledOfficialMarketplacePartition({
    manifest: {
      name: OFFICIAL_PLUGIN_MARKETPLACE,
      plugins: await Promise.all(
        source.plugins.map(async (plugin) => {
          // Store info (listing) and descriptions ship with the catalog entry: the key names match the CDN catalog schema,
          // parsed by the same parseEntryStoreListing of the adapter, so the UI can render
          // display name/category/author/example prompts for built-in plugins. The description comes from plugin.json inside the plugin package (single source of truth).
          const description = await readSeedPluginDescription(source, plugin);
          return {
            cachePath: officialPluginCacheRoot(storageRoot, plugin.definition),
            // When uninstalled, the store judges "UI plugin" by the catalog entry componentTypes; a missing one would fall into category grouping.
            ...(plugin.definition.componentTypes
              ? { componentTypes: [...plugin.definition.componentTypes] }
              : {}),
            ...(description ? { description } : {}),
            name: plugin.definition.name,
            source: source.kind,
            version: plugin.definition.version,
            ...(plugin.definition.listing ?? {}),
          };
        }),
      ),
      version: 1,
    },
    storageRoot,
  });
}

/** Reads the description of a plugin plugin.json from the seed file set; read/parse failures degrade to undefined. */
async function readSeedPluginDescription(
  source: OfficialPluginSeedSource,
  plugin: OfficialPluginSeedPluginSource,
): Promise<string | undefined> {
  // LEGACY COMPAT: bundles built before the marker rename list the old manifest path.
  const manifestFile = plugin.files.find(
    (file) => file.path === ".spark-plugin/plugin.json" || file.path === ".zcode-plugin/plugin.json",
  );
  if (!manifestFile) return undefined;
  try {
    const parsed = JSON.parse(
      (await readSeedFileBytes(source, plugin, manifestFile)).toString("utf8"),
    ) as {
      description?: unknown;
    };
    return typeof parsed.description === "string" && parsed.description.trim().length > 0
      ? parsed.description
      : undefined;
  } catch {
    return undefined;
  }
}

async function isSeedCurrent(
  targetRoot: string,
  plugin: OfficialPluginSeedPluginSource,
): Promise<boolean> {
  let markerPath = join(targetRoot, SEED_MARKER_FILE);
  if (!(await pathExists(markerPath))) {
    // LEGACY COMPAT: seed caches written before the marker rename carry the old marker file.
    const legacyMarkerPath = join(targetRoot, LEGACY_SEED_MARKER_FILE);
    if (!(await pathExists(legacyMarkerPath))) return false;
    markerPath = legacyMarkerPath;
  }
  try {
    const marker = JSON.parse(await readFile(markerPath, "utf8")) as ReturnType<typeof seedMarker>;
    return (
      // filesystem follows the release version, tolerating old-marker hashes; SEA keeps verifying the embedded resource digests.
      (plugin.hash === undefined || marker.hash === plugin.hash) &&
      marker.pluginVersion === plugin.definition.version &&
      // Fix reason: node-repl-host server.js embeds a CUA Helper build id that differs per CI pipeline,
      // while the version number stays the same; comparing only the version would keep using the old build id after a desktop upgrade, and the new Helper would be refused install.
      marker.buildIdentity === plugin.buildIdentity &&
      (await isSeedUsable(targetRoot, plugin.definition))
    );
  } catch {
    return false;
  }
}

/**
 * An old-version cache may keep serving the current session as long as the plugin manifest and the files needed to run are complete.
 * A marker-hash mismatch only means an upgrade is needed; a usable old cache must not be treated as a startup failure.
 */
async function isSeedUsable(
  targetRoot: string,
  definition: OfficialPluginDefinition,
): Promise<boolean> {
  try {
    // LEGACY COMPAT: seed caches written before the marker rename still carry the old directory.
    let manifestRaw: string | undefined;
    for (const marker of [".spark-plugin", ".zcode-plugin"]) {
      try {
        manifestRaw = await readFile(join(targetRoot, marker, "plugin.json"), "utf8");
        break;
      } catch {
        continue;
      }
    }
    if (manifestRaw === undefined) return false;
    const manifest = JSON.parse(manifestRaw) as { name?: unknown };
    if (manifest.name !== definition.name) return false;
  } catch {
    return false;
  }

  for (const requiredPath of definition.requiredSeedPaths ?? []) {
    if (!(await pathExists(join(targetRoot, ...requiredPath.split("/"))))) return false;
  }
  return true;
}

async function findUsableOfficialPluginFallback(
  storageRoot: string,
  definition: OfficialPluginDefinition,
): Promise<string | undefined> {
  const targetRoot = officialPluginCacheRoot(storageRoot, definition);
  if (await isSeedUsable(targetRoot, definition)) return undefined;

  let entries;
  try {
    entries = await readdir(dirname(targetRoot), { withFileTypes: true });
  } catch (error) {
    if (isNotFoundFsError(error)) return undefined;
    throw error;
  }

  const candidates = entries
    .filter(
      (entry) =>
        entry.isDirectory() &&
        entry.name !== definition.version &&
        !entry.name.includes(".backup") &&
        // The lock directory (including .seed-lock.stale-*) sits next to the version directories; after a timeout degradation the lock is necessarily present,
        // so it cannot rely on the isSeedUsable content check as a backstop - exclude it by name directly.
        !entry.name.includes(".seed-lock") &&
        !entry.name.includes(".tmp-"),
    )
    .sort((left, right) =>
      right.name.localeCompare(left.name, undefined, { numeric: true, sensitivity: "base" }),
    )
    .map((entry) => join(dirname(targetRoot), entry.name));
  for (const rootPath of candidates) {
    if (await isSeedUsable(rootPath, definition)) return rootPath;
  }
  return undefined;
}

async function replaceSeedRoot(
  temporaryRoot: string,
  targetRoot: string,
  plugin: OfficialPluginSeedPluginSource,
  retryBudget: OfficialPluginCacheRetryBudget,
): Promise<void> {
  retryBudget.signal?.throwIfAborted();
  // After the old directory is moved away, the replacement must complete or roll back; a timed-out caller has already degraded and must not abort half a transaction.
  retryBudget = { ...retryBudget, signal: undefined, sleep: delay };
  const backupRoot = createSeedBackupRoot(targetRoot);
  let movedTargetToBackup = false;
  await mkdir(dirname(targetRoot), { recursive: true });
  if (await pathExists(targetRoot)) {
    try {
      await renameOfficialPluginCachePath(targetRoot, backupRoot, retryBudget);
      movedTargetToBackup = true;
    } catch (error) {
      if (isCrossDeviceFsError(error)) {
        // Bug cause: when the container image already carries the plugin cache, the old target sits in an overlayfs lower layer; without
        // redirect_dir enabled, the kernel refuses renaming a lower directory, returning EXDEV even within the same parent. The old logic
        // raised it as fatal, failing every startup/session recovery. A lower directory can only be deleted, never renamed, so inside the
        // seed lock it became "delete target first, then promote temp"; this path has no backup to roll back to,
        // and on promote failure the degradation protocol falls back to a usable old version. Delete the marker first: on a mid-delete exit,
        // the broken directory does not carry a success marker for the next startup to treat as a complete cache.
        await removeOfficialPluginCacheDirectory(join(targetRoot, SEED_MARKER_FILE), retryBudget);
        await removeOfficialPluginCacheDirectory(targetRoot, retryBudget);
      } else if (!isNotFoundFsError(error)) {
        // The official plugin cache is shared by the desktop window, the protocol, and the CLI entry. After existsSync,
        // another process may have moved the target first; here only the ENOENT of this TOCTOU is absorbed, then promote continues
        // or isSeedCurrent recognizes the concurrent winner; other missing errors keep their original fatal semantics.
        throw error;
      }
    }
  }

  try {
    await renameOfficialPluginCachePath(temporaryRoot, targetRoot, retryBudget);
  } catch (error) {
    if (await isSeedCurrent(targetRoot, plugin)) {
      await removeOfficialPluginCacheDirectory(temporaryRoot, retryBudget);
      if (movedTargetToBackup) {
        await removeOfficialPluginCacheDirectory(backupRoot, retryBudget);
      }
      await cleanupLegacySeedBackup(targetRoot, retryBudget);
      return;
    }
    if (movedTargetToBackup && !(await pathExists(targetRoot)) && (await pathExists(backupRoot))) {
      await renameOfficialPluginCachePath(backupRoot, targetRoot, retryBudget);
    }
    throw error;
  }

  if (movedTargetToBackup) {
    await removeOfficialPluginCacheDirectory(backupRoot, retryBudget);
  }
  await cleanupLegacySeedBackup(targetRoot, retryBudget);
}

async function cleanupLegacySeedBackup(
  targetRoot: string,
  retryBudget: OfficialPluginCacheRetryBudget,
): Promise<void> {
  const backupRoot = `${targetRoot}.backup`;
  if (!(await pathExists(backupRoot))) return;

  // The old fixed backup has no transaction ownership; when target is temporarily missing it may belong to another process still
  // promoting, and must not be restored back. Clean this leftover directory only after the current seed is confirmed usable.
  await removeOfficialPluginCacheDirectory(backupRoot, retryBudget);
}

function createSeedBackupRoot(targetRoot: string): string {
  // A fixed backup would be taken as the rollback point by concurrent startup processes together; each replacement uses a unique directory,
  // and the catch branch only restores the target it moved out itself, avoiding one process stealing another process transaction state.
  return `${targetRoot}.backup-${process.pid}-${Date.now()}`;
}

function isNotFoundFsError(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    String((error as NodeJS.ErrnoException).code) === "ENOENT"
  );
}

function isCrossDeviceFsError(error: unknown): error is NodeJS.ErrnoException {
  return (
    typeof error === "object" &&
    error !== null &&
    String((error as NodeJS.ErrnoException).code) === "EXDEV"
  );
}

function warnCacheDegraded(
  logger: Logger | undefined,
  input: {
    error: NodeJS.ErrnoException;
    missingSeedPaths?: readonly string[];
    operation: "remove_suppressed_plugin" | "seed_plugin";
    pluginId: string;
    targetRoot: string;
  },
): void {
  logger?.warn("Official plugin cache operation degraded", {
    attempts: getOfficialPluginCacheRetryAttempts(input.error),
    degraded: true,
    errorCode: input.error.code,
    ...(input.missingSeedPaths ? { missingSeedPaths: input.missingSeedPaths } : {}),
    module: "bootstrap.official_plugin_cache",
    operation: input.operation,
    pluginId: input.pluginId,
    targetRoot: input.targetRoot,
  });
}

function seedMarker(source: OfficialPluginSeedSource, plugin: OfficialPluginSeedPluginSource) {
  return {
    hash: plugin.hash,
    ...(plugin.buildIdentity === undefined ? {} : { buildIdentity: plugin.buildIdentity }),
    marketplace: OFFICIAL_PLUGIN_MARKETPLACE,
    plugin: plugin.definition.name,
    pluginVersion: plugin.definition.version,
    source: source.kind,
    version: 1,
  };
}

function officialPluginCacheRoot(
  storageRoot: string,
  definition: OfficialPluginDefinition,
): string {
  return join(
    storageRoot,
    "cache",
    OFFICIAL_PLUGIN_MARKETPLACE,
    definition.name,
    definition.version,
  );
}

function modeForSeedFile(filePath: string, sourceMode?: number): number {
  if (sourceMode !== undefined && (sourceMode & 0o111) !== 0) return 0o755;

  const normalizedPath = filePath.split(sep).join("/");
  // official plugin seed rewrites cache file permissions. Some plugins execute hook scripts directly through a polyglot shell wrapper;
  // written as 0644 they get permission denied. Here the source executable bit is preserved,
  // with a fallback for hook scripts whose mode is missing in SEA/old manifests.
  if (/(?:^|\/)dist\/mcp\/server\.js$/i.test(normalizedPath)) return 0o755;
  if (/^hooks\//u.test(normalizedPath) && !/\.(json|md|txt)$/iu.test(normalizedPath)) {
    return 0o755;
  }

  return 0o644;
}

function hashSeedFiles(files: OfficialPluginSeedFile[]): string {
  return hashBytes(
    JSON.stringify(
      files.map((file) => [file.path, file.sha256, modeForSeedFile(file.path, file.mode)]),
    ),
  );
}

function hashBytes(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export { candidateBaseDirs, bundleBaseDirs } from "./official-plugin-runtime.js";
