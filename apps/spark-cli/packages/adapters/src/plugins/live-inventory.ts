import { readFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { Logger, PluginMetadata, RuntimeConfigPatch } from "@spark/contracts";
import {
  ConfigScope,
  DefaultRuntimeConfig,
  LEGACY_OFFICIAL_PLUGIN_MARKETPLACE,
  SPARK_INLINE_PLUGIN_MARKETPLACE,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
} from "@spark/contracts";
import { createPrioritizedConfig, mergeConfigs } from "../config/config-merger.js";
import {
  getProjectConfigBaseDir,
  normalizeProjectConfig,
} from "../config/project-config.adapter.js";
import { parseConfigFileToRuntimePatchWithDiagnostics } from "../config/schema.js";
import {
  bundledOfficialMarketplacePath,
  parseBundledOfficialPluginRoots,
} from "./official-marketplace.js";
import { parsePluginManifest } from "./discovery/index.js";
import { isRecord } from "./helpers.js";
import type { LoadedPlugin } from "./types.js";
import {
  computeWorkspacePluginDeclarationDigest,
  readTextIfExists,
} from "./workspace-plugin-declaration/index.js";
import { readAtomicTarget } from "./atomic-directory.js";
import { installedPluginPath, normalizeInstalledPluginsState } from "./marketplace.js";

// ============================================================
// Shared rules for re-reading the config and the enabled plugins inside an open session.
// The MCP config source and the live Skill directory each have their own loader, but reading files, config parsing and merging, plugin candidates,
// the enabled decision and listener narrowing exist in only this one copy, so that the two domains do not reach different conclusions about the same file or plugin.
// ============================================================

/** The fixed lookup order of plugin manifests, consistent with plugin discovery at startup.*/
const PLUGIN_MANIFEST_DIRECTORIES = [".spark-plugin", ".forge-plugin", ".claude-plugin", ".codex-plugin"];
const INSTALLED_PLUGINS_FILE = "installed_plugins.json";

type LiveWarning = [message: string, context: Record<string, unknown>];

type LivePluginsConfig = Pick<
  (typeof DefaultRuntimeConfig)["plugins"],
  "enabled" | "dirs" | "enabledPlugins" | "suppressedBuiltins"
>;

/** One full read; commit only when the caller adopts this result.*/
export interface LiveReadPass {
  /** The files read or depended on this time, i.e. the watch set; missing files are registered too.*/
  files: Set<string>;
  warnings: LiveWarning[];
  json(
    path: string,
    validate?: (value: Record<string, unknown>) => void,
    watched?: Set<string>,
  ): Promise<Record<string, unknown> | undefined>;
  manifest(
    root: string,
    watched: Set<string>,
  ): Promise<{ manifestPath: string; manifest: LoadedPlugin["manifest"] } | undefined>;
  /** Reads text and registers a watch; returns undefined if it does not exist. Used by project plugins to recompute the declaration digest.*/
  text(path: string, watched: Set<string>): Promise<string | undefined>;
  /** Commits the fallback base, and records only the warns that are not in the last adopted result.*/
  commit(): void;
}

export type LivePluginCandidate = Pick<PluginMetadata, "rootPath" | "marketplace" | "source"> &
  Partial<Pick<PluginMetadata, "workspaceTrust">>;

export interface LiveConfigFile {
  /** A missing project config does not provide a layer anchor for private workspace options, consistent with startup discovery.*/
  loaded: boolean;
  path: string;
  /** The user config; all other paths are treated as project config.*/
  user: boolean;
  /** The base directory for relative paths in project files.*/
  base: string;
  patch: RuntimeConfigPatch;
}

export interface LiveEnabledPlugin {
  candidate: LivePluginCandidate;
  loaded: LoadedPlugin;
  /** False while the install transaction is unfinished: the caller keeps that plugin's last stable result.*/
  stable: boolean;
  /** The set registered when reading that plugin's declaration files; only inline plugins enter the watch.*/
  watched: Set<string>;
}

/** label distinguishes the reader ("MCP configuration", "Skill catalog"), and is written into the read-failure text and the context of every warn.*/
export function createLiveFileReader(options: { label: string; logger?: Logger }) {
  // The fallback base is committed only when the load result is adopted. Before the fix every read overwrote it directly, and a read superseded by a new event mid-drain
  // and never published would also become the fallback value for the next parse failure.
  let lastValid = new Map<string, Record<string, unknown>>();
  // Reason for the fix: load warns (config read failure, invalid manifest, plugin diagnostics, etc.) used to all be logged again on every re-read,
  // and when the config is saved frequently the same warn kept flooding the log. Now only entries that are not in the last adopted result are recorded.
  let loggedWarnings = new Set<string>();

  return {
    begin(): LiveReadPass {
      const files = new Set<string>();
      const nextValid = new Map(lastValid);
      const warnings: LiveWarning[] = [];
      async function json(
        path: string,
        validate?: (value: Record<string, unknown>) => void,
        watched: Set<string> = files,
      ): Promise<Record<string, unknown> | undefined> {
        watched.add(path);
        try {
          const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
          if (!isRecord(parsed)) throw new Error("Configuration must be an object");
          validate?.(parsed);
          nextValid.set(path, parsed);
          return parsed;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            nextValid.delete(path);
            return undefined;
          }
          warnings.push([`${options.label} read failed`, { path, error: String(error) }]);
          return nextValid.get(path);
        }
      }
      /** The first manifest that exists takes effect; when it is invalid the plugin is skipped, with no fallback to the next directory.*/
      async function manifest(root: string, watched: Set<string>) {
        for (const directory of PLUGIN_MANIFEST_DIRECTORIES) {
          const manifestPath = join(root, directory, "plugin.json");
          watched.add(manifestPath);
          let text: string;
          try {
            text = await readFile(manifestPath, "utf8");
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "ENOENT" || code === "ENOTDIR") continue;
            warnings.push([
              "Plugin manifest read failed",
              { path: manifestPath, error: String(error) },
            ]);
            return undefined;
          }
          try {
            return { manifestPath, manifest: parsePluginManifest(JSON.parse(text)) };
          } catch (error) {
            warnings.push([
              "Plugin manifest invalid",
              { path: manifestPath, error: String(error) },
            ]);
            return undefined;
          }
        }
        return undefined;
      }
      async function text(path: string, watched: Set<string>) {
        watched.add(path);
        return readTextIfExists(path);
      }
      return {
        files,
        warnings,
        json,
        manifest,
        text,
        commit() {
          lastValid = nextValid;
          const keys = new Set<string>();
          for (const [message, context] of warnings) {
            const key = JSON.stringify([message, context]);
            keys.add(key);
            // MCP and Skill each read the same set of plugins, and when a manifest is broken both sides log the same text; context marks the reader.
            if (!loggedWarnings.has(key))
              options.logger?.warn(message, { ...context, reader: options.label });
          }
          loggedWarnings = keys;
        },
      };
    },
  };
}

/**
 * Reads and merges config files by the startup config rules: project files are parsed with the project allowlist
 * (root docs/security/deep-link-project-trust-boundary.md), then Hook declarations and plugins.dirs are removed;
 * each file is merged whole by scope priority, consistent with createConfig.
 */
export async function readLiveConfig(
  pass: LiveReadPass,
  input: { configPaths: readonly string[]; userConfigPath?: string },
): Promise<{ files: LiveConfigFile[]; merged: RuntimeConfigPatch }> {
  const files: LiveConfigFile[] = [];
  for (const path of input.configPaths) {
    const user = path === input.userConfigPath;
    // Reason for the fix: the MCP loader used to parse project files with the user schema, so the project's features and plugin global switches
    // could turn off MCP in an open session, and an illegal runtime-parameter value would also invalidate the whole MCP declaration of the same file.
    const parse = (value: Record<string, unknown>) =>
      parseConfigFileToRuntimePatchWithDiagnostics(value, user ? "user" : "project");
    const value = await pass.json(path, (candidate) => {
      const result = parse(candidate);
      // A warning of a single server has already been skipped by the parser, and valid entries and explicitly disabled configs must not be dropped because of it.
      if (result.diagnostics.some((item) => item.severity === "error"))
        throw new Error(result.diagnostics.map((item) => item.message).join("; "));
    });
    const base = getProjectConfigBaseDir(path);
    const parsed = parse(value ?? {}).config;
    files.push({
      loaded: value !== undefined,
      path,
      user,
      base,
      patch: user ? parsed : normalizeProjectConfig(parsed, base),
    });
  }
  // Reason for the fix: the MCP loader used to pick only plugins and features to form each layer, and undeclared fields were an explicit undefined;
  // the merger first does a whole Object.assign, so the project layer would wash out the user layer's features.mcp=false. Pushing the whole file matches the startup config.
  const merged = mergeConfigs(
    createPrioritizedConfig(
      { plugins: DefaultRuntimeConfig.plugins, features: DefaultRuntimeConfig.features },
      ConfigScope.System,
    ),
    ...files.map(({ user, patch }) =>
      createPrioritizedConfig(patch, user ? ConfigScope.User : ConfigScope.Project),
    ),
  );
  return { files, merged };
}

/**
 * Returns the currently enabled plugins in the startup candidate order (inline, official, bundled, cache).
 * The install record and the bundled shard always enter the watch set; a disabled plugin is read too, so that it can be discovered once enabled later.
 */
export async function readEnabledPlugins(
  pass: LiveReadPass,
  input: {
    plugins: LivePluginsConfig;
    pluginStorageRoot: string;
    pluginRoots: LivePluginCandidate[];
    defaultEnabledPlugins?: ReadonlySet<string>;
  },
): Promise<LiveEnabledPlugin[]> {
  // The install manifest and the plugin directory share the atomic transaction decision: during the Windows replace window the official file temporarily does not exist, so read the backup.
  // Before the fix the official file was read directly, the manifest was empty within the window, and installed plugins were briefly taken down and then reloaded.
  const inventory = await readAtomicTarget(join(input.pluginStorageRoot, INSTALLED_PLUGINS_FILE));
  for (const file of inventory.files) pass.files.add(file);
  const installed = await pass.json(inventory.path, (value) => {
    if (!Array.isArray(value.plugins) && !isRecord(value.plugins))
      throw new Error("Invalid plugin installation inventory");
  });
  const bundled = parseBundledOfficialPluginRoots(
    await pass.json(bundledOfficialMarketplacePath(input.pluginStorageRoot)),
    input.pluginStorageRoot,
  );
  const candidates = input.pluginRoots.filter((root) => {
    if (root.source !== "official") return false;
    if (bundled === undefined) return true;
    const rel = relative(join(input.pluginStorageRoot, "cache"), root.rootPath);
    // LEGACY COMPAT: cache roots under the previous marketplace id folder are likewise covered by the bundled shard.
    return (
      !rel.startsWith(`${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}${sep}`) &&
      !rel.startsWith(`${LEGACY_OFFICIAL_PLUGIN_MARKETPLACE}${sep}`)
    );
  });
  for (const rootPath of bundled ?? [])
    candidates.push({
      rootPath,
      marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
      source: "official",
    });
  for (const item of normalizeInstalledPluginsState(installed).plugins)
    candidates.push({
      // Reason for the fix: when a record had no installPath an empty string was used directly and was resolved to the process cwd; now it is derived from the cache directory as at startup.
      rootPath: installedPluginPath(input.pluginStorageRoot, item),
      marketplace: item.marketplace,
      source: "cache",
    });
  candidates.unshift(
    ...input.plugins.dirs.map((rootPath) => ({
      rootPath: resolve(rootPath),
      marketplace: SPARK_INLINE_PLUGIN_MARKETPLACE,
      source: "inline" as const,
    })),
    // A project directory plugin keeps only the batch already admitted when the session started (new trust is not hot-loaded); the digest is re-verified below every time.
    ...input.pluginRoots.filter((root) => root.workspaceTrust?.state === "trusted"),
  );
  const enabled: LiveEnabledPlugin[] = [];
  const seen = new Set<string>();
  if (!input.plugins.enabled) return enabled;
  for (const candidate of candidates) {
    const readView = await readAtomicTarget(candidate.rootPath);
    // Watch only the commit points: the cache and the official plugin directory are written only by the install flow, and the flow ends by writing installed_plugins.json or
    // the bundled shard, both of which are already in the watch set. Before the fix each plugin took about 3 directory watchers,
    // about 84 for 26 plugins, and a new session getting the config source had to wait serially for them to be ready. Inline plugins have no commit point and are still watched.
    const watched = candidate.source === "inline" ? pass.files : new Set<string>();
    for (const file of readView.files) watched.add(file);
    // The install record is the commit point; temporary cache directories whose install has not finished are not enumerated.
    const found = await pass.manifest(readView.path, watched);
    const loaded: LoadedPlugin | undefined = found && {
      ...candidate,
      ...found,
      id: `${found.manifest.name}@${candidate.marketplace}`,
    };
    if (!loaded || seen.has(loaded.id)) continue;
    const trust = candidate.workspaceTrust;
    // When the declaration changes mid-session (for example git pull) and the new declaration has not been trusted: take down that plugin's MCP and skills,
    // and the trust from startup must not cover the changed content.
    if (
      trust &&
      (await computeWorkspacePluginDeclarationDigest({
        pluginRoot: trust.pluginRoot,
        rootPath: loaded.rootPath,
        manifestPath: loaded.manifestPath,
        manifest: loaded.manifest,
        readText: (path) => pass.text(path, watched),
      })) !== trust.declarationDigest
    )
      continue;
    seen.add(loaded.id);
    if (loaded.source === "official" && input.plugins.suppressedBuiltins.includes(loaded.id))
      continue;
    if (
      !(
        input.plugins.enabledPlugins[loaded.id] ??
        (loaded.source === "inline" || input.defaultEnabledPlugins?.has(loaded.id))
      )
    )
      continue;
    enabled.push({ candidate, loaded, stable: readView.stable, watched });
  }
  return enabled;
}
