// ============================================================
// Skill live catalog: process-level shared entries, session views, and a snapshot-reading SkillPort.
// Rules are in the root docs/skills-live-catalog.md.
// ============================================================

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type {
  Logger,
  PluginDiagnostic,
  SkillContent,
  SkillLoadOutcome,
  SkillMetadata,
  SkillPort,
  SkillRoot,
} from "@spark/contracts";
import { DefaultRuntimeConfig, SkillNotFoundError } from "@spark/contracts";
import { SKILL_FILE_NAME, shouldWalkSkillDirectoryEntry } from "@spark/shared";
import { PLUGIN_SKILL_ROOT_PRIORITY, resolvePluginSkillRoots } from "../plugins/index.js";
import {
  createLiveFileReader,
  readEnabledPlugins,
  readLiveConfig,
  type LivePluginCandidate,
} from "../plugins/live-inventory.js";
import {
  createRefcountedRegistry,
  createWatchedEntry,
  type WatchedEntry,
  type WatchedLoad,
} from "../watch/watched-source.js";
import {
  isNotFoundError,
  matchesSkillRequest,
  NodeSkillAdapter,
  readSkillContent,
  scanSkillRoot,
  throwIfAborted,
} from "./index.js";
import { findWorktreeRoot, resolveDefaultSkillRoots } from "./roots.js";

const SPARK_DIR = ".spark";
const AGENTS_DIR = ".agents";

export interface SkillCatalogSourceOptions {
  /** Defaults to the current user directory when not passed.*/
  homeDirectory?: string;
  workingDirectory: string;
  additionalDirectories?: readonly string[];
  /** Project config paths (missing ones are registered too) and user config paths, the same set as the MCP config sources.*/
  configPaths: string[];
  userConfigPath?: string;
  pluginStorageRoot: string;
  /** Plugins discovered at startup; only official plugin roots are used.*/
  pluginRoots: LivePluginCandidate[];
  defaultEnabledPlugins?: ReadonlySet<string>;
  /** Skill roots built into the CLI; not watched.*/
  bundledRoots: readonly SkillRoot[];
  /** Disabled paths pinned for the session (builtin skills when dynamic workflows are off).*/
  fixedDisabledPaths?: readonly string[];
  /** Plugins not offered (visualize when a terminal session has no inline view host).*/
  excludedPluginIds?: readonly string[];
  logger?: Logger;
}

/** The view held by a session: the snapshot is read-only, and multiple sessions share one object.*/
export interface SkillCatalogSource {
  getSnapshot(): SkillLoadOutcome;
  /** Skips debouncing for an immediate full reread, and waits until the result is adopted.*/
  flush(): Promise<void>;
  /** Idempotent release; the watcher closes when the last view releases.*/
  close(): void;
}

export interface SkillCatalogSourceRegistry {
  acquire(options: SkillCatalogSourceOptions): Promise<SkillCatalogSource>;
  close(): void;
}

/** The live-catalog port: discover and currentCatalog read only memory; loadSkill reads only the hit item's body.*/
export interface CatalogSkillPort extends SkillPort {
  currentCatalog(): SkillLoadOutcome;
  close(): void;
}

interface LoadedSkillCatalog extends WatchedLoad {
  outcome: SkillLoadOutcome;
}

type SharedSkillCatalogEntry = WatchedEntry<LoadedSkillCatalog>;

export function createSkillCatalogSourceRegistry(
  registryOptions: { logger?: Logger } = {},
): SkillCatalogSourceRegistry {
  return createRefcountedRegistry<
    SkillCatalogSourceOptions,
    SharedSkillCatalogEntry,
    SkillCatalogSource
  >({
    label: "Skill catalog source",
    key: catalogKey,
    create: (options) =>
      createSharedSkillCatalogEntry({
        ...options,
        logger: registryOptions.logger ?? options.logger,
      }),
    view: (entry, _options, release) => createCatalogView(entry, release),
  });
}

/** A single caller's (TUI, headless, tests) private catalog: releasing the view closes all resources.*/
export async function createSkillCatalogSource(
  options: SkillCatalogSourceOptions,
): Promise<SkillCatalogSource> {
  return createSkillCatalogSourceRegistry().acquire(options);
}

export function createCatalogSkillPort(source: SkillCatalogSource): CatalogSkillPort {
  const find = (name: string) =>
    source.getSnapshot().skills.find((skill) => matchesSkillRequest(skill, name));
  return {
    async discoverSkills() {
      return source.getSnapshot();
    },
    currentCatalog: () => source.getSnapshot(),
    async loadSkill(request, options) {
      throwIfAborted(options);
      const listed = find(request.name);
      const content = listed && (await readListedSkill(listed, request.maxBytes));
      if (content) return content;
      // A skill the model just wrote may still be inside the debounce window: on a miss, run one immediate full reread before judging; the result is deterministic, no waiting.
      await source.flush();
      // Fix reason: a reread is a full disk read, and it used to ignore the cancellation signal, so the user still waited for it after stopping.
      throwIfAborted(options);
      const metadata = find(request.name);
      const reloaded = metadata && (await readListedSkill(metadata, request.maxBytes));
      if (!reloaded) throw new SkillNotFoundError(request.name);
      return reloaded;
    },
    close: () => source.close(),
  };
}

/** Reads the body of a snapshot hit; returns undefined, treated as a miss, when the file is deleted or a plugin skill fails the scan rules.*/
async function readListedSkill(
  skill: SkillMetadata,
  maxBytes: number | undefined,
): Promise<SkillContent | undefined> {
  // Fix reason: plugin directories are not watched, so after the snapshot is built, swapping a plugin's SKILL.md, skill directory, or root for
  // a link pointing outside the plugin triggers no reread. It used to read by the snapshot path directly, handing an outside file's content to the model as the body.
  // Before the change every call ran a full scan and the plugin scan rules rejected links; here the same rule is rerun on that plugin root before reading the body.
  // A scan failure (such as no read permission) is likewise treated as a miss, with diagnostics recorded at reread time.
  if (skill.source === "plugin") {
    const files = await scanSkillRoot({ path: skill.rootPath, source: skill.source }).catch(
      (): string[] => [],
    );
    if (!files.includes(skill.path)) return undefined;
  }
  // Fix reason: the hit item's file may be gone (the directory deleted inside the debounce window, or only SKILL.md deleted),
  // and the raw ENOENT used to be returned. Now one full reread runs first before judging, same as a miss.
  return readSkillContent(skill, maxBytes).catch((error: unknown) => {
    if (isNotFoundError(error)) return undefined;
    throw error;
  });
}

/** The key and the loader input come from the same options; Sets and unordered lists are sorted first.*/
function catalogKey(options: SkillCatalogSourceOptions): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        resolve(options.homeDirectory ?? homedir()),
        resolve(options.workingDirectory),
        [...(options.additionalDirectories ?? [])].map((path) => resolve(path)).toSorted(),
        options.configPaths,
        options.userConfigPath ?? null,
        options.pluginStorageRoot,
        // Fix reason: plugins of trusted project directories are also loader input. When the key held only official roots, sessions created before and after the trust
        // shared the same source, and a post-trust new session still could not get the plugin's MCP and skills (confirmed by the WPL-014 runtime log).
        options.pluginRoots
          .filter((root) => root.source === "official" || root.workspaceTrust?.state === "trusted")
          .map((root) => [
            root.rootPath,
            root.marketplace,
            root.workspaceTrust?.state === "trusted" ? root.workspaceTrust.declarationDigest : null,
          ]),
        [...(options.defaultEnabledPlugins ?? [])].toSorted(),
        options.bundledRoots.map((root) => [root.path, root.priority, root.scope, root.source]),
        [...(options.fixedDisabledPaths ?? [])].toSorted(),
        [...(options.excludedPluginIds ?? [])].toSorted(),
      ]),
    )
    .digest("hex");
}

function createCatalogView(
  entry: SharedSkillCatalogEntry,
  release: () => void,
): SkillCatalogSource {
  let closed = false;
  return {
    getSnapshot: () => entry.current().outcome,
    flush: () => (closed ? Promise.resolve() : entry.flush()),
    close() {
      // One app close runs beginShutdown multiple times; release the reference only once.
      if (closed) return;
      closed = true;
      release();
    },
  };
}

async function createSharedSkillCatalogEntry(
  options: SkillCatalogSourceOptions,
): Promise<SharedSkillCatalogEntry> {
  const home = resolve(options.homeDirectory ?? homedir());
  const workingDirectory = resolve(options.workingDirectory);
  const projectBound = (await findWorktreeRoot(workingDirectory)) ?? workingDirectory;
  const loader = createSkillCatalogLoader({ ...options, homeDirectory: home, workingDirectory });
  return createWatchedEntry({
    load: () => loader.load(),
    // Missing directories look upward for anchors only within these boundaries: big directories like the user home are not watched.
    bounds: [
      join(home, SPARK_DIR),
      join(home, AGENTS_DIR),
      projectBound,
      ...(options.additionalDirectories ?? []),
      options.pluginStorageRoot,
      ...(options.userConfigPath ? [dirname(options.userConfigPath)] : []),
    ],
    childName: shouldWalkSkillDirectoryEntry,
    label: "Skill catalog",
    logger: options.logger,
  });
}

/**
 * Every full reread reloads the config, enabled plugins, and skill roots. Watch set: the config file and plugin commit points (same paths as MCP),
 * non-plugin, non-builtin skill root directories (directory entries) and the SKILL.md files under the roots.
 * Existing skills' SKILL.md, subdirectories without SKILL.md, plugin directories, and builtin directories are not watched; the count is independent of skill and plugin counts.
 */
export function createSkillCatalogLoader(
  options: SkillCatalogSourceOptions & { homeDirectory: string },
) {
  const reader = createLiveFileReader({
    label: "Skill catalog",
    logger: options.logger,
  });
  // A plugin's last stable skill root is kept only across an atomic install's uncommitted window; disable and uninstall do not fall back.
  let stableRoots = new Map<string, { id: string; roots: SkillRoot[] }>();
  // Every reread creates a new adapter; the plugin name cache is shared across rereads, without repeated upward plugin.json lookups.
  const pluginNameCache = new Map<string, Promise<string | undefined>>();

  async function load(): Promise<LoadedSkillCatalog> {
    const pass = reader.begin();
    // Same scope as startup config: project config cannot add skills.roots, only absolute-path switches.
    const { merged } = await readLiveConfig(pass, options);
    const plugins = { ...DefaultRuntimeConfig.plugins, ...merged.plugins };

    const diagnostics: PluginDiagnostic[] = [];
    const pluginRoots: SkillRoot[] = [];
    const nextStableRoots = new Map<string, { id: string; roots: SkillRoot[] }>();
    let priority = PLUGIN_SKILL_ROOT_PRIORITY.first;
    for (const { candidate, loaded, stable } of await readEnabledPlugins(pass, {
      plugins,
      pluginStorageRoot: options.pluginStorageRoot,
      pluginRoots: options.pluginRoots,
      defaultEnabledPlugins: options.defaultEnabledPlugins,
    })) {
      const current = priority;
      priority += PLUGIN_SKILL_ROOT_PRIORITY.step;
      if (options.excludedPluginIds?.includes(loaded.id)) continue;
      if (!stable) {
        const previous = stableRoots.get(candidate.rootPath);
        if (previous?.id === loaded.id) {
          nextStableRoots.set(candidate.rootPath, previous);
          pluginRoots.push(...previous.roots);
        }
        continue;
      }
      try {
        const roots = await resolvePluginSkillRoots({ diagnostics, loaded }, current);
        nextStableRoots.set(candidate.rootPath, { id: loaded.id, roots });
        pluginRoots.push(...roots);
      } catch (error) {
        // One plugin's error removes only its skills, without blocking other sources' additions and removals.
        pass.warnings.push([
          "Plugin skill preparation failed",
          { pluginId: loaded.id, error: String(error) },
        ]);
      }
    }
    for (const diagnostic of diagnostics)
      pass.warnings.push(["Plugin skill configuration diagnostic", { ...diagnostic }]);

    const adapterOptions = {
      homeDirectory: options.homeDirectory,
      additionalDirectories: options.additionalDirectories,
      extraRoots: merged.skills?.roots ?? [],
      extraResolvedRoots: [...pluginRoots, ...options.bundledRoots],
      disabledPaths: [
        ...Object.entries(merged.skillOverrides ?? {})
          .filter(([, override]) => override.enable === false)
          .map(([path]) => path),
        ...(options.fixedDisabledPaths ?? []),
      ],
      pluginNameCache,
    };
    const roots = await resolveDefaultSkillRoots(options.workingDirectory, adapterOptions);
    const outcome = await new NodeSkillAdapter(adapterOptions).discoverSkills({
      workingDirectory: options.workingDirectory,
      roots,
    });
    const directories = new Set(
      roots
        .filter((root) => root.source !== "plugin" && root.source !== "bundled")
        .map((root) => resolve(root.path)),
    );
    for (const directory of directories) pass.files.add(join(directory, SKILL_FILE_NAME));
    return {
      outcome,
      files: pass.files,
      directories,
      commit() {
        pass.commit();
        stableRoots = nextStableRoots;
      },
    };
  }

  return { load };
}
