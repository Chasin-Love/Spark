import { randomUUID } from "node:crypto";
import { mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { canonicalizeOfficialPluginId,
  pickPortablePluginOptions,
  type DataSyncImportItem,
  type DataSyncImportResultItem,
  type DataSyncListItem,
  type PluginDataSyncPayload,
} from "@spark/shared";
import { pathExists, updateJsonObjectFile } from "#src/fs/atomicFileUtils.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  createPluginSyncArchive,
  extractPluginSyncArchive,
} from "#src/plugin-sync/pluginSyncArchive.js";
import { resolvePluginSyncPathWithin } from "#src/plugin-sync/pluginSyncPath.js";
import {
  createShortHash,
  getUserForgeConfigPath,
  getUserForgePluginRoot,
  normalizePluginIdKey,
  readPluginManifestInfo,
  readUserPluginConfigState,
  resolveUserHomeDir,
  toSafeDirectoryName,
  type PluginManifestInfo,
} from "#src/plugin-sync/pluginSyncService.js";
import { checkRemoteSyncDirectoriesWriteAccess } from "#src/remote-sync/remoteSyncWriteAccess.js";
import type { IDataSyncCategoryService } from "./contract.js";
import {
  hashDirectoryContent,
  hasSymlinkWithin,
  isPathWithin,
  scanDirectoryContent,
} from "./directoryContent.js";
import { errorMessage } from "./syncUtils.js";

const logger = createServiceLogger("plugin-data-sync");

/**
 * The `data/` inside a plugin directory is that side's runtime data: not exported, not part of signature and hash, and on overwrite the target side's `data/` is kept.
 * (The CLI runtime's plugin data directory is at `~/.spark/cli/plugins/data/<id>`, not inside the plugin directory, so sync never touches it anyway.)
 */
const PLUGIN_DATA_DIRECTORY = "data";
const CONTENT_OPTIONS = { excludeTopLevel: [PLUGIN_DATA_DIRECTORY] } as const;

interface ResolvedInlinePlugin {
  key: string;
  manifest: PluginManifestInfo;
  /** The path registered in plugins.dirs (after resolve, without realpath); on overwrite, this location is replaced. */
  configuredPath: string;
  /** Content root: the realpath of configuredPath. */
  contentRoot: string;
  enabled: boolean;
  options: Record<string, unknown>;
  /** The reason it cannot be overwritten when it is the target. */
  overwriteBlockedReason?: "external-directory" | "target-symlink";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inlinePluginKey(manifest: PluginManifestInfo): string {
  return normalizePluginIdKey(manifest.pluginId);
}

/**
 * Aligns the inline plugins registered in plugins.dirs by `name@inline` (lowercase); the directory name only denotes location.
 * On duplicate ids, keep the first, consistent with the CLI runtime's "duplicate plugins ignored".
 */
async function resolveInlinePlugins(): Promise<Map<string, ResolvedInlinePlugin>> {
  const config = await readUserPluginConfigState();
  const pluginRoot = getUserForgePluginRoot();
  const result = new Map<string, ResolvedInlinePlugin>();
  for (const rawDir of config.dirs) {
    const configuredPath = resolve(rawDir);
    const contentRoot = await realpath(configuredPath).catch(() => null);
    if (!contentRoot) continue;
    const manifest = await readPluginManifestInfo(contentRoot);
    if (!manifest) continue;
    const key = inlinePluginKey(manifest);
    if (result.has(key)) continue;
    const overwriteBlockedReason = !isPathWithin(pluginRoot, configuredPath)
      ? ("external-directory" as const)
      : (await hasSymlinkWithin(pluginRoot, configuredPath))
        ? ("target-symlink" as const)
        : undefined;
    const options = config.options[manifest.pluginId];
    result.set(key, {
      key,
      manifest,
      configuredPath,
      contentRoot,
      enabled: config.enabledOverrides.get(key) ?? true,
      options: isRecord(options) ? options : {},
      ...(overwriteBlockedReason ? { overwriteBlockedReason } : {}),
    });
  }
  return result;
}

export function createInlinePluginDataSyncMethods(options: {
  maxItemBytes: number;
}): IDataSyncCategoryService<PluginDataSyncPayload> {
  const { maxItemBytes } = options;

  async function listItem(plugin: ResolvedInlinePlugin): Promise<DataSyncListItem> {
    const scan = await scanDirectoryContent(plugin.contentRoot, CONTENT_OPTIONS);
    return {
      key: plugin.key,
      name: plugin.manifest.name,
      pluginId: plugin.manifest.pluginId,
      ...(plugin.manifest.description ? { description: plugin.manifest.description } : {}),
      ...(plugin.manifest.version ? { version: plugin.manifest.version } : {}),
      signature: { fileCount: scan.fileCount, totalBytes: scan.totalBytes },
      enabled: plugin.enabled,
      ...(scan.totalBytes > maxItemBytes
        ? { exportBlockedReason: "size-limit" as const }
        : scan.containsSymlink
          ? { exportBlockedReason: "contains-symlink" as const }
          : {}),
      ...(plugin.overwriteBlockedReason
        ? { overwriteBlockedReason: plugin.overwriteBlockedReason }
        : {}),
    };
  }

  /** Over-limit items do not compute a hash (performance measure 3). */
  async function hashPlugin(plugin: ResolvedInlinePlugin): Promise<string | undefined> {
    const scan = await scanDirectoryContent(plugin.contentRoot, CONTENT_OPTIONS);
    return scan.totalBytes > maxItemBytes
      ? undefined
      : await hashDirectoryContent(plugin.contentRoot, CONTENT_OPTIONS);
  }

  /**
   * New location: `~/.spark/plugins/<source directory name>`; when occupied, add a short hash suffix (the directory name does not take part in alignment).
   * Fix: it used to pick a location with the synchronous existsSync and then rename. existsSync follows symlinks, so a dangling symlink was taken as a free slot,
   * then rename failed and the item failed outright; there was also a race between the check and the write. Now rename directly to the preferred location,
   * and after failure confirm with lstat that it is "already occupied" before switching to the suffixed location; other errors are thrown as is.
   */
  async function moveToCreateTarget(
    extractedPath: string,
    targetRoot: string,
    directoryName: string,
  ): Promise<string> {
    const preferred = resolvePluginSyncPathWithin(targetRoot, directoryName);
    await mkdir(dirname(preferred), { recursive: true });
    try {
      await rename(extractedPath, preferred);
      return preferred;
    } catch (error) {
      if (!(await pathExists(preferred))) throw error;
    }
    const fallback = resolvePluginSyncPathWithin(
      targetRoot,
      toSafeDirectoryName(`${directoryName}-${createShortHash(randomUUID()).slice(0, 8)}`),
    );
    await rename(extractedPath, fallback);
    return fallback;
  }

  async function importOne(params: {
    item: DataSyncImportItem;
    index: number;
    payloadItem: PluginDataSyncPayload["items"][number] | undefined;
    incomingRoot: string;
    tempRoot: string;
    targetRoot: string;
    current: Map<string, ResolvedInlinePlugin>;
    /** Called when restore fails: the temp directory holds the original content and must not be deleted. */
    keepTempRoot: () => void;
  }): Promise<DataSyncImportResultItem & { created?: CreatedPlugin }> {
    const { item, payloadItem, current } = params;
    const failed = (error: string) => ({ key: item.key, status: "failed" as const, error });
    if (!payloadItem) return failed("plugin is missing from the sync payload");
    const extractedPath = resolvePluginSyncPathWithin(
      params.incomingRoot,
      payloadItem.directoryName,
    );
    const manifest = await readPluginManifestInfo(extractedPath);
    if (!manifest) return failed("plugin manifest is missing");
    if (inlinePluginKey(manifest) !== item.key) {
      return failed("plugin id does not match the sync key");
    }
    // Defense: the source-side export already excluded data/, and it is deleted once more here to make sure the target side's runtime data is neither carried in nor overwritten.
    await rm(join(extractedPath, PLUGIN_DATA_DIRECTORY), { recursive: true, force: true });
    const existing = current.get(item.key);

    if (item.mode === "createOnly") {
      // A plugin with the same id appeared on the target side after the list loaded: do not write, and hint to refresh and retry.
      if (existing) return { key: item.key, status: "conflict" };
      try {
        const targetPath = await moveToCreateTarget(
          extractedPath,
          params.targetRoot,
          payloadItem.directoryName,
        );
        return {
          key: item.key,
          status: "created",
          created: { path: targetPath, manifest, payloadItem },
        };
      } catch (error) {
        return failed(errorMessage(error));
      }
    }

    if (!existing) return { key: item.key, status: "conflict" };
    if (existing.overwriteBlockedReason) {
      return failed(`target cannot be overwritten: ${existing.configuredPath}`);
    }
    // Fix: overwrite is a whole-directory replacement, and it used not to check other plugins registered in plugins.dirs inside that directory (for example suite/child),
    // after the replacement those independent entries were deleted, or rewritten by the source version (when the source also has child but the user did not tick child).
    // The parent directory hash includes subdirectories, so expectedTargetHash cannot prevent it. Now reject before the hash check: the item fails, and the directory is untouched.
    const nested = [...current.values()].find(
      (plugin) =>
        plugin !== existing && isPathWithin(existing.configuredPath, plugin.configuredPath),
    );
    if (nested) {
      return failed(`target directory contains another plugin: ${nested.configuredPath}`);
    }
    const currentHash = await hashDirectoryContent(existing.configuredPath, CONTENT_OPTIONS);
    if (!item.expectedTargetHash || currentHash !== item.expectedTargetHash) {
      return { key: item.key, status: "conflict" };
    }
    // Overwrite: the new directory is already extracted in a temp directory on the same disk. Rename the original directory to a backup, move the backup's data/ into the new directory, then swap the new directory in;
    // when swapping in fails, move data/ and the backup back to their original places, leaving the target as it was. Enabled state and options are in config.json, and overwrite does not change them.
    const backupPath = join(params.tempRoot, `backup-${params.index}`);
    const backupData = join(backupPath, PLUGIN_DATA_DIRECTORY);
    const incomingData = join(extractedPath, PLUGIN_DATA_DIRECTORY);
    try {
      await rename(existing.configuredPath, backupPath);
    } catch (error) {
      return failed(errorMessage(error));
    }
    let dataMoved = false;
    try {
      try {
        await rename(backupData, incomingData);
        dataMoved = true;
      } catch (error) {
        // The target side has no data/: swap the new directory in directly (without existsSync first and then rename).
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      await rename(extractedPath, existing.configuredPath);
      return { key: item.key, status: "updated" };
    } catch (error) {
      const message = errorMessage(error);
      // Fix: when restore failed, the exception used to be thrown directly, finally deleted the temp directory, and the backup (original content) and data/ were lost with it.
      // Now restore step by step; whichever step fails, the temp directory is kept, and the item fails with the reason stating where the content is.
      const kept: string[] = [];
      if (dataMoved) {
        await rename(incomingData, backupData).catch(() => {
          kept.push(`plugin data kept at ${incomingData}`);
        });
      }
      await rename(backupPath, existing.configuredPath).catch(() => {
        kept.push(`original content kept at ${backupPath}`);
      });
      if (kept.length === 0) return failed(message);
      params.keepTempRoot();
      logger.error(undefined, "The plugin overwrite failed and the restore failed, keeping the temporary folder", {
        target: existing.configuredPath,
        kept,
        error: message,
      });
      return failed(`${message}; restoring the original failed, ${kept.join(", ")}`);
    }
  }

  return {
    async listSyncItems() {
      const plugins = await resolveInlinePlugins();
      return {
        items: await Promise.all([...plugins.values()].map((plugin) => listItem(plugin))),
        homeDir: resolveUserHomeDir(),
      };
    },

    async getSyncContentHashes(params) {
      const plugins = await resolveInlinePlugins();
      const hashes: Record<string, string> = {};
      await Promise.all(
        params.keys.map(async (key) => {
          const plugin = plugins.get(key);
          const hash = plugin ? await hashPlugin(plugin) : undefined;
          if (hash) hashes[key] = hash;
        }),
      );
      return { hashes };
    },

    async checkSyncWriteAccess() {
      // Creating needs writing the plugin directory and plugins.dirs of config.json.
      return await checkRemoteSyncDirectoriesWriteAccess([
        getUserForgePluginRoot(),
        dirname(getUserForgeConfigPath()),
      ]);
    },

    async exportSyncItems(params) {
      const plugins = await resolveInlinePlugins();
      const usedDirectoryNames = new Set<string>();
      const selected = await Promise.all(
        params.keys.map(async (key) => {
          const plugin = plugins.get(key);
          if (!plugin) throw new Error(`plugin sync item not found: ${key}`);
          const scan = await scanDirectoryContent(plugin.contentRoot, CONTENT_OPTIONS);
          if (scan.totalBytes > maxItemBytes) {
            throw new Error(`plugin exceeds the size limit: ${scan.totalBytes}/${maxItemBytes}`);
          }
          if (scan.containsSymlink) throw new Error(`plugin contains a symbolic link: ${key}`);
          return plugin;
        }),
      );
      const items = selected.map((plugin) => {
        let directoryName = toSafeDirectoryName(
          basename(plugin.contentRoot) || plugin.manifest.name,
        );
        if (usedDirectoryNames.has(directoryName)) {
          directoryName = toSafeDirectoryName(
            `${directoryName}-${createShortHash(plugin.contentRoot).slice(0, 8)}`,
          );
        }
        usedDirectoryNames.add(directoryName);
        return { plugin, directoryName };
      });
      // Pack top-level entries one by one, skipping data/.
      const entries = (
        await Promise.all(
          items.map(async ({ plugin, directoryName }) =>
            (await readdir(plugin.contentRoot))
              .filter((name) => name !== PLUGIN_DATA_DIRECTORY)
              .map((name) => ({
                sourcePath: join(plugin.contentRoot, name),
                archivePath: `${directoryName}/${name}`,
              })),
          ),
        )
      ).flat();
      const archive = await createPluginSyncArchive({
        entries,
        metadata: {
          plugins: items.map(({ plugin, directoryName }) => ({
            name: plugin.manifest.name,
            pluginId: plugin.manifest.pluginId,
            directoryName,
          })),
        },
      });
      if (archive.byteLength > maxItemBytes) {
        throw new Error(`plugin sync archive exceeds limit: ${archive.byteLength}/${maxItemBytes}`);
      }
      return {
        archive,
        sourceHomeDir: resolveUserHomeDir(),
        items: items.map(({ plugin, directoryName }) => ({
          key: plugin.key,
          pluginId: plugin.manifest.pluginId,
          directoryName,
          enabled: plugin.enabled,
          options: pickPortablePluginOptions(plugin.options, plugin.manifest.userConfig),
        })),
      };
    },

    async importSyncItems(params) {
      if (params.payload.archive.byteLength > maxItemBytes) {
        throw new Error(
          `plugin sync archive exceeds limit: ${params.payload.archive.byteLength}/${maxItemBytes}`,
        );
      }
      const targetRoot = getUserForgePluginRoot();
      await mkdir(targetRoot, { recursive: true });
      // The temp directory is placed inside the plugin root, ensuring it is on the same disk as the target, so rename is an atomic replacement. Plugins are discovered only by plugins.dirs, so a dot directory is never read.
      const tempRoot = join(targetRoot, `.sync-tmp-${randomUUID()}`);
      const incomingRoot = join(tempRoot, "incoming");
      let keepTempRoot = false;
      try {
        await extractPluginSyncArchive(params.payload.archive, incomingRoot, {
          maxExtractedBytes: maxItemBytes,
        });
        const current = await resolveInlinePlugins();
        const payloadByKey = new Map(params.payload.items.map((item) => [item.key, item]));
        const results: Array<DataSyncImportResultItem & { created?: CreatedPlugin }> = [];
        for (const [index, item] of params.items.entries()) {
          results.push(
            await importOne({
              item,
              index,
              payloadItem: payloadByKey.get(item.key),
              incomingRoot,
              tempRoot,
              targetRoot,
              current,
              keepTempRoot: () => {
                keepTempRoot = true;
              },
            }),
          );
        }
        await registerCreatedPlugins(results);
        return { results: results.map(({ created: _created, ...result }) => result) };
      } finally {
        if (!keepTempRoot) await rm(tempRoot, { recursive: true, force: true });
      }
    },
  };
}

interface CreatedPlugin {
  path: string;
  manifest: PluginManifestInfo;
  payloadItem: PluginDataSyncPayload["items"][number];
}

/**
 * A newly created plugin directory is discovered by the Agent only when registered in plugins.dirs: dirs, enabled state and safe options are written in one go.
 * Enabled state carries the source state by the general rule; options are filtered once more by the target side's (just written manifest) schema and then merged.
 * When writing config.json fails (for example a corrupted file), delete the directory newly created in this run and mark it failed, avoiding leaving an unregistered half-synced directory.
 */
async function registerCreatedPlugins(
  results: Array<DataSyncImportResultItem & { created?: CreatedPlugin }>,
): Promise<void> {
  const created = results.filter((result) => result.status === "created" && result.created);
  if (created.length === 0) return;
  try {
    await updateJsonObjectFile(getUserForgeConfigPath(), (config) => {
      const plugins: Record<string, unknown> = isRecord(config.plugins) ? config.plugins : {};
      const dirs = Array.isArray(plugins.dirs)
        ? plugins.dirs.filter((dir): dir is string => typeof dir === "string")
        : [];
      const enabledPlugins = isRecord(plugins.enabledPlugins) ? { ...plugins.enabledPlugins } : {};
      const pluginOptions = isRecord(plugins.options) ? { ...plugins.options } : {};
      for (const { created: entry } of created) {
        const { path, manifest, payloadItem } = entry!;
        if (!dirs.some((dir) => resolve(dir) === path)) dirs.push(path);
        const id = manifest.pluginId;
        // Remove the old enabled override of the same id (differing case also counts), so the new item's effective state matches the source.
        for (const existingId of Object.keys(enabledPlugins)) {
          // LEGACY COMPAT: also match persisted keys under the previous official marketplace id.
          if (normalizePluginIdKey(canonicalizeOfficialPluginId(existingId)) === normalizePluginIdKey(canonicalizeOfficialPluginId(id))) {
            delete enabledPlugins[existingId];
          }
        }
        if (!payloadItem.enabled) enabledPlugins[id] = false;
        const portable = pickPortablePluginOptions(payloadItem.options, manifest.userConfig);
        if (Object.keys(portable).length > 0) {
          pluginOptions[id] = {
            ...(isRecord(pluginOptions[id]) ? pluginOptions[id] : {}),
            ...portable,
          };
        }
      }
      const nextPlugins: Record<string, unknown> = { ...plugins, dirs };
      if (Object.keys(enabledPlugins).length > 0) nextPlugins.enabledPlugins = enabledPlugins;
      else delete nextPlugins.enabledPlugins;
      if (Object.keys(pluginOptions).length > 0) nextPlugins.options = pluginOptions;
      return { ...config, plugins: nextPlugins };
    });
  } catch (error) {
    for (const result of created) {
      await rm(result.created!.path, { recursive: true, force: true });
      result.status = "failed";
      result.error = errorMessage(error);
    }
  }
}
