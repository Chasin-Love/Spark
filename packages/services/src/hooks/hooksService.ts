import { existsSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type {
  Hook,
  HookEvent,
  SettingsDirectoryLocation,
  SettingsDirectorySource,
} from "@spark/shared";
import {
  resolveWorkspaceHookTrustIdentity,
  type WorkspaceHookTrustIdentityFs,
} from "@spark/shared/managed-worktree";
import {
  buildWorkspaceHookBundleSnapshot,
  createWorkspaceHookSourceInput,
  readWorkspaceHookProjectSources,
  readWorkspaceHookScriptStates,
  resolveWorkspaceHookRuntimeRoot,
  workspaceHooksConfigSchema,
  type WorkspaceHookBundleSnapshotData,
  type WorkspaceHookSourceInput,
  type WorkspaceHooksConfig,
} from "@spark/shared/workspace-hook-discovery";
import { parseWorkspaceHookTrustStoreContent } from "@spark/shared/workspace-hook-trust-store-file";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import { getDataBaseDir } from "#src/paths.js";
import type { IHooksService } from "./hooks.js";
import { updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import {
  fromLegacyHooksConfig,
  fromProjectSnapshot,
  fromUserSparkSource,
  resolveNextRootEnabled,
  toSparkHooksEvents,
  type LegacyHooksConfig,
} from "./workspaceHookSettingsModel.js";

/** The read-only file port of the Trust identity resolver (a Host-side node:fs/promises adapter). */
const trustIdentityFs: WorkspaceHookTrustIdentityFs = {
  readFile: (path) => readFile(path, "utf8"),
  realpath: (path) => realpath(path),
  stat: async (path) => {
    const info = await stat(path).catch(() => null);
    return info ? { isFile: info.isFile(), isDirectory: info.isDirectory() } : null;
  },
};

const SETTINGS_FILE = "settings.json";
const SPARK_CONFIG_FILE = "config.json";
const HOOK_EVENTS: readonly HookEvent[] = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
];

interface SparkConfigFile {
  hooks?: WorkspaceHooksConfig;
  [key: string]: unknown;
}

function resolveUserHomeDir(): string {
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim();
  return envHome && envHome.length > 0 ? envHome : homedir();
}

function getRootDir(source: SettingsDirectorySource, workspacePath?: string): string {
  const baseDir = workspacePath ?? resolveUserHomeDir();
  if (source === "forge") {
    return workspacePath ? join(baseDir, ".spark") : join(baseDir, ".spark", "cli");
  }
  return join(baseDir, source === "agents" ? ".agents" : ".claude");
}

function getConfigPath(source: SettingsDirectorySource, workspacePath?: string): string {
  return join(
    getRootDir(source, workspacePath),
    source === "forge" ? SPARK_CONFIG_FILE : SETTINGS_FILE,
  );
}

function buildLocation(
  source: SettingsDirectorySource,
  workspacePath?: string,
): SettingsDirectoryLocation {
  return {
    source,
    scope: workspacePath ? "project" : "user",
    directoryPath: getRootDir(source, workspacePath),
    ...(workspacePath ? { projectPath: workspacePath } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHookEvent(value: string): value is HookEvent {
  return (HOOK_EVENTS as readonly string[]).includes(value);
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    if (!existsSync(filePath)) return null;
    const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    return isRecord(parsed) ? (parsed as T) : null;
  } catch {
    return null;
  }
}

async function readUserSparkSource(): Promise<WorkspaceHookSourceInput | undefined> {
  const path = getConfigPath("forge");
  const config = await readJsonFile<Record<string, unknown>>(path);
  const parsed = workspaceHooksConfigSchema.safeParse(config?.hooks);
  if (!parsed.success) return undefined;
  return {
    ...createWorkspaceHookSourceInput({
      path,
      workingDirectory: resolveUserHomeDir(),
      hooks: parsed.data,
      discoveryOrder: 0,
      explicitProjectConfig: true,
    }),
    editable: true,
  };
}

async function loadLegacyHooksFromLocation(
  source: "agents" | "claude",
  workspacePath?: string,
): Promise<Hook[]> {
  return fromLegacyHooksConfig({
    legacyConfig: await readJsonFile<LegacyHooksConfig>(getConfigPath(source, workspacePath)),
    location: buildLocation(source, workspacePath),
    isHookEvent,
  });
}

/**
 * Read the persisted set of workspace hook trust digests.
 *
 * The whole function must not be wrapped in `try { ... } catch { return new Set(); }`:
 * a corrupt/unreadable file cannot be distinguished from 'no trust record', with zero diagnostics. Root cause: after a trust store read failure was
 * swallowed, the caller could only mark all hooks `pending_trust` ('needs review'), while the Runtime side
 * explicitly detects a corrupt trust store and hard-blocks with `blocked_untrusted` -- the user sees a review entry
 * but however they approve, the Runtime never lets it through. This is a display/runtime divergence (both sides fail-closed).
 *
 * The hand-written partial field validation (isRecord + digest regex) disagrees with the full strict schema
 * used by runtime/adapters -- a file that is 'valid JSON but invalid structure' (missing schemaVersion,
 * an invalid decision, an invalid timestamp, unknown fields, etc.) would be treated by this layer as partially trusted, while the runtime judges it
 * corrupt and blocks everything: the UI shows 'trusted' and the Hook never runs. The trust store is a permission boundary, and all consumers
 * must reach the same conclusion for the same file: switched to the shared
 * parseWorkspaceHookTrustStoreContent (the implementation sunk down as the single authority of the contracts schema),
 * where any parse failure is corrupt + fail-closed, and no partial digest is returned.
 *
 * Note: the storage directory resolution (the ~/ of storage.dir, relative path handling) is logically equivalent to the Runtime side's
 * resolveWorkspaceHookTrustStorePath (adapters) but each is inlined -- architecturally services
 * should not depend backwards on adapters, and unifying them needs sinking to the shared layer; here only this duplication is recorded.
 */
async function readPersistentWorkspaceHookTrustDigests(
  workspaceIdentity: string,
  logger: ServiceLogger,
): Promise<{ digests: Set<string>; corrupt: boolean }> {
  const userConfig = (await readJsonFile<Record<string, unknown>>(getConfigPath("forge"))) ?? {};
  const storage = isRecord(userConfig.storage) ? userConfig.storage : {};
  const configured = typeof storage.dir === "string" ? storage.dir.trim() : "";
  const home = resolveUserHomeDir();
  const storageRoot = configured
    ? configured.startsWith("~/")
      ? join(home, configured.slice(2))
      : isAbsolute(configured)
        ? resolve(configured)
        : resolve(home, configured)
    : join(home, ".spark");
  const trustFilePath = join(storageRoot, "security", "workspace-hook-trust-v1.json");

  // Async read + ENOENT distinction: no existsSync precheck -- a synchronous call would block the service
  // thread, and there is a TOCTOU window between 'check' and 'read'; the ENOENT of readFile is itself
  // the authoritative 'file does not exist' signal.
  let content: string;
  try {
    content = await readFile(trustFilePath, "utf8");
  } catch (error) {
    if (isNodeError(error, "ENOENT")) {
      // File does not exist => reasonably no records, return an empty set and do not mark corrupt.
      return { digests: new Set<string>(), corrupt: false };
    }
    // The services layer used to call console.warn directly, which could not enter the unified service log file, and a sink could not be injected
    // in tests. Switched to an injectable ServiceLogger; this is a low-frequency recoverable degradation, so warn is used.
    logger.warn(
      undefined,
      "The Workspace Hook Trust store is unreadable, fail-closed: ignoring all persisted trust records",
      {
        path: trustFilePath,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return { digests: new Set<string>(), corrupt: true };
  }

  // JSON syntax errors and schema validation failures are uniformly judged corrupt (the same judgment as runtime/adapters).
  const parsedStore = parseWorkspaceHookTrustStoreContent(content);
  if (parsedStore.status === "invalid") {
    logger.warn(
      undefined,
      "The Workspace Hook Trust store does not match the schema, fail-closed: ignoring all persisted trust records",
      { path: trustFilePath },
    );
    return { digests: new Set<string>(), corrupt: true };
  }

  const digests = new Set<string>(
    parsedStore.file.records
      .filter((record) => record.workspaceIdentity === workspaceIdentity)
      .map((record) => record.hookDeclarationDigest),
  );
  return { digests, corrupt: false };
}

async function loadHooksImpl(
  params: {
    workspaceIdentity?: string;
    workspacePath: string;
    scope?: "all" | "user";
  },
  logger: ServiceLogger,
): Promise<{
  hooks: Hook[];
  hooksEnabled: boolean;
  workspaceHookSnapshot?: WorkspaceHookBundleSnapshotData;
}> {
  const workspacePath = resolve(params.workspacePath);
  if (params.scope === "user") {
    const userSource = await readUserSparkSource();
    const runtimeRoot = resolveWorkspaceHookRuntimeRoot([userSource?.hooks]);
    const hooks = [
      ...fromUserSparkSource({
        source: userSource,
        runtimeRoot,
        workspacePath,
        location: buildLocation("forge"),
      }),
      ...(await loadLegacyHooksFromLocation("agents")),
      ...(await loadLegacyHooksFromLocation("claude")),
    ];
    return { hooks, hooksEnabled: hooks.some((hook) => hook.enabled) };
  }
  // Outward fields (snapshot, Settings rows) keep workspaceKey: review binding and routing match by it (D23).
  const workspaceIdentity = params.workspaceIdentity?.trim() || workspacePath;
  // Trust identity is used only to read persisted Trust records, and must be computed by the same resolver as the CLI side:
  // a managed worktree is normalized to the source repository, and any other workspace equals workspaceKey.
  const trustIdentity = await resolveWorkspaceHookTrustIdentity(
    { workspacePath, workspaceIdentity: params.workspaceIdentity, dataBaseDir: getDataBaseDir() },
    trustIdentityFs,
  );
  const [{ sources: projectSources }, userSource] = await Promise.all([
    readWorkspaceHookProjectSources({ workingDirectory: workspacePath }),
    readUserSparkSource(),
  ]);
  const runtimeRoot = resolveWorkspaceHookRuntimeRoot([
    userSource?.hooks,
    ...projectSources.map((source) => source.hooks),
  ]);
  const workspaceHookSnapshot = buildWorkspaceHookBundleSnapshot({
    workspaceIdentity,
    workspacePath,
    sources: projectSources,
    runtimeRoot,
    // Bound to the same entry script as the Runtime (D24), so that the digest shown in Settings can agree with the Agent's Trust judgment.
    scriptStates: await readWorkspaceHookScriptStates({ workspacePath, sources: projectSources }),
  });
  const persistentTrust = await readPersistentWorkspaceHookTrustDigests(trustIdentity, logger);
  const persistentTrustedDigests = persistentTrust.digests;
  const hooks = [
    ...fromProjectSnapshot({
      sources: projectSources,
      snapshot: workspaceHookSnapshot,
      workspaceIdentity,
      workspacePath,
      persistentTrustedDigests,
    }),
    ...(await loadLegacyHooksFromLocation("agents", workspacePath)),
    ...(await loadLegacyHooksFromLocation("claude", workspacePath)),
    ...fromUserSparkSource({
      source: userSource,
      runtimeRoot,
      workspacePath,
      location: buildLocation("forge"),
    }),
    ...(await loadLegacyHooksFromLocation("agents")),
    ...(await loadLegacyHooksFromLocation("claude")),
  ];
  return {
    hooks,
    hooksEnabled: hooks.some((hook) => hook.enabled),
    ...(workspaceHookSnapshot ? { workspaceHookSnapshot } : {}),
    ...(persistentTrust.corrupt ? { trustStoreCorrupt: true } : {}),
  };
}

/**
 * Root cause: the old implementation read with readJsonFile before writing, and when the read failed or the JSON was corrupt it returned null and wrote back an empty object,
 * washing away other configuration in config.json such as MCP and plugins.
 * Fix: switch to updateJsonObjectFile -- on a corrupt file report an error without writing, re-read before writing, change only the hooks field, and replace atomically.
 */
async function writeSparkHooksConfig(
  workspacePath: string | undefined,
  hooks: Hook[],
): Promise<void> {
  await updateJsonObjectFile(getConfigPath("forge", workspacePath), (current) => {
    const existingConfig = current as SparkConfigFile;
    const enabled = resolveNextRootEnabled(existingConfig.hooks?.enabled, hooks);
    return {
      ...existingConfig,
      hooks: {
        ...existingConfig.hooks,
        ...(enabled !== undefined ? { enabled } : {}),
        events: toSparkHooksEvents(hooks),
      },
    };
  });
}

async function saveHooksImpl(params: {
  workspaceIdentity?: string;
  workspacePath: string;
  scope?: "all" | "user";
  hooks: Hook[];
}): Promise<void> {
  const currentProjectConfigPath = resolve(params.workspacePath, ".spark", "config.json");
  const userHooks = params.hooks.filter(
    (hook) =>
      hook.editable !== false &&
      (!hook.location || (hook.location.source === "forge" && hook.location.scope === "user")),
  );
  const projectHooks = params.hooks.filter(
    (hook) =>
      hook.editable !== false &&
      hook.location?.source === "forge" &&
      hook.location.scope === "project" &&
      (!hook.configuredState ||
        resolve(hook.configuredState.sourcePath) === currentProjectConfigPath),
  );
  await writeSparkHooksConfig(undefined, userHooks);
  if (params.scope !== "user") {
    await writeSparkHooksConfig(params.workspacePath, projectHooks);
  }
}

export function createHooksService(
  options: {
    logger?: ServiceLogger;
    grantWorkspaceHookTrust?: NonNullable<IHooksService["grantWorkspaceHookTrust"]>;
  } = {},
): IHooksService {
  const logger = options.logger ?? createServiceLogger("hooks-service");
  return {
    loadHooks: (params) => loadHooksImpl(params, logger),
    saveHooks: saveHooksImpl,
    ...(options.grantWorkspaceHookTrust
      ? { grantWorkspaceHookTrust: options.grantWorkspaceHookTrust }
      : {}),
  };
}
