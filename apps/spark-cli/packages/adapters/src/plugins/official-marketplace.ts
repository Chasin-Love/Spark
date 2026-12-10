import { readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { writePluginTextIfChanged } from "./helpers.js";
import { isPluginStoreVisible } from "@spark/shared";
import { withFileLock } from "@spark/shared/node";
import { isSparkOfficialMarketplaceId, LEGACY_OFFICIAL_PLUGIN_MARKETPLACE, SPARK_OFFICIAL_PLUGIN_MARKETPLACE } from "@spark/contracts";

const BUNDLED_PARTITION_FILE = "bundled-marketplace.json";
const CDN_PARTITION_FILE = "cdn-marketplace.json";
const MERGED_MARKETPLACE_FILE = "marketplace.json";

interface BundledMarketplacePartition {
  manifest: Record<string, unknown>;
  version: 1;
}

export async function writeBundledOfficialMarketplacePartition(input: {
  manifest: Record<string, unknown>;
  storageRoot: string;
}): Promise<Record<string, unknown>> {
  assertOfficialManifest(input.manifest);
  return publishPartition(input.storageRoot, async () => {
    await writeJsonFile(partitionPath(input.storageRoot, BUNDLED_PARTITION_FILE), {
      manifest: input.manifest,
      version: 1,
    } satisfies BundledMarketplacePartition);
  });
}

export async function writeCdnOfficialMarketplacePartition(input: {
  manifest: Record<string, unknown>;
  storageRoot: string;
}): Promise<Record<string, unknown>> {
  assertOfficialManifest(input.manifest);
  return publishPartition(input.storageRoot, async () => {
    await writeJsonFile(partitionPath(input.storageRoot, CDN_PARTITION_FILE), input.manifest);
  });
}

async function publishPartition(
  storageRoot: string,
  write: () => Promise<void>,
): Promise<Record<string, unknown>> {
  // Startup seed and store refresh can come from different processes. Shard writing and merge publishing belong to one transaction,
  // using the lock of the catalog file itself, not recursively acquiring the outer install lock, and not locking ordinary queries.
  return withFileLock(partitionPath(storageRoot, MERGED_MARKETPLACE_FILE), async () => {
    await write();
    return rebuildOfficialMarketplace(storageRoot);
  });
}

export async function loadBundledOfficialPluginRoots(
  storageRoot: string,
): Promise<string[] | undefined> {
  return parseBundledOfficialPluginRoots(await readBundledPartition(storageRoot), storageRoot);
}

export function bundledOfficialMarketplacePath(storageRoot: string): string {
  return partitionPath(storageRoot, BUNDLED_PARTITION_FILE);
}

/** Shared by plugin discovery and MCP config loading: parses the cache directory of the current official plugin from the bundled shard content.*/
export function parseBundledOfficialPluginRoots(
  value: unknown,
  storageRoot: string,
): string[] | undefined {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.manifest)) return undefined;
  const bundledPartition = { manifest: value.manifest };

  const officialCacheRoot = resolve(storageRoot, "cache", SPARK_OFFICIAL_PLUGIN_MARKETPLACE);
  // LEGACY COMPAT: a bundled manifest written before the marketplace rename points under the legacy cache root.
  const legacyCacheRoot = resolve(storageRoot, "cache", LEGACY_OFFICIAL_PLUGIN_MARKETPLACE);
  return readPluginEntries(bundledPartition.manifest).flatMap((plugin) => {
    const name = readPluginName(plugin);
    const cachePath = typeof plugin.cachePath === "string" ? plugin.cachePath : undefined;
    if (!name || !cachePath) return [];

    const resolvedCachePath = resolve(cachePath);
    const ancestorRoot = isStrictDescendant(resolve(officialCacheRoot, name), resolvedCachePath)
      ? officialCacheRoot
      : legacyCacheRoot;
    const pluginCacheRoot = resolve(ancestorRoot, name);
    if (
      !isStrictDescendant(ancestorRoot, pluginCacheRoot) ||
      !isStrictDescendant(pluginCacheRoot, resolvedCachePath)
    ) {
      return [];
    }
    return [resolvedCachePath];
  });
}

async function rebuildOfficialMarketplace(storageRoot: string): Promise<Record<string, unknown>> {
  const bundledPartition = await readBundledPartition(storageRoot);
  const cdnManifest = await readPartitionJson(storageRoot, CDN_PARTITION_FILE);
  const bundledManifest = bundledPartition?.manifest;
  // A retired plugin (such as forge-site) is frozen in the CDN shard of an old install, and once the master switch is off no
  // successful refresh can overwrite it. It is removed unconditionally at merge, otherwise after seed cleanup the old row would be replayed on every startup.
  const cdnPlugins = readPluginEntries(cdnManifest).filter(
    (plugin) => !isRetiredPluginEntry(plugin),
  );
  const cdnPluginNames = new Set(cdnPlugins.map(readPluginName).filter(isDefined));
  const bundledPlugins = readPluginEntries(bundledManifest).filter((plugin) => {
    const name = readPluginName(plugin);
    return name !== undefined && !cdnPluginNames.has(name) && !isRetiredPluginEntry(plugin);
  });

  // Built-in plugins and CDN plugins once used two marketplace ids, and the UI would treat the built-in marketplace as
  // a standalone marketplace with no source and report not found on refresh. The two shards must be persisted independently and then merged,
  // otherwise the seed at app startup would overwrite the CDN catalog, or a CDN refresh would overwrite the built-in catalog. On a same name, the
  // refreshable CDN marketplace entry wins, but only the merged catalog is filtered, and the app's built-in cache is not deleted.
  const merged = {
    ...(bundledManifest ?? {}),
    ...(cdnManifest ?? {}),
    name: SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
    plugins: [...cdnPlugins, ...bundledPlugins],
  };
  await writeJsonFile(partitionPath(storageRoot, MERGED_MARKETPLACE_FILE), merged);
  return merged;
}

async function readBundledPartition(
  storageRoot: string,
): Promise<BundledMarketplacePartition | undefined> {
  const value = await readPartitionJson(storageRoot, BUNDLED_PARTITION_FILE);
  if (!value || value.version !== 1 || !isRecord(value.manifest)) return undefined;
  return {
    manifest: value.manifest,
    version: 1,
  };
}

function readPluginEntries(
  manifest: Record<string, unknown> | undefined,
): Record<string, unknown>[] {
  return Array.isArray(manifest?.plugins) ? manifest.plugins.filter(isRecord) : [];
}

function readPluginName(plugin: Record<string, unknown>): string | undefined {
  return typeof plugin.name === "string" && plugin.name.length > 0 ? plugin.name : undefined;
}

function isRetiredPluginEntry(plugin: Record<string, unknown>): boolean {
  const name = readPluginName(plugin);
  return (
    name !== undefined &&
    !isPluginStoreVisible(`${name}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`)
  );
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function isStrictDescendant(parentPath: string, childPath: string): boolean {
  const relativePath = relative(parentPath, childPath);
  return (
    relativePath.length > 0 &&
    !isAbsolute(relativePath) &&
    relativePath !== ".." &&
    !relativePath.startsWith(`..${sep}`)
  );
}

function assertOfficialManifest(manifest: Record<string, unknown>): void {
  // LEGACY COMPAT: a manifest written before the marketplace rename carries the legacy id.
  if (typeof manifest.name !== "string" || !isSparkOfficialMarketplaceId(manifest.name)) {
    throw new Error(
      `Official marketplace manifest must be named ${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`,
    );
  }
}

function partitionPath(storageRoot: string, fileName: string): string {
  return join(storageRoot, "marketplaces", SPARK_OFFICIAL_PLUGIN_MARKETPLACE, fileName);
}

// LEGACY COMPAT: partition files written before the marketplace rename live under the legacy id folder.
function legacyPartitionPath(storageRoot: string, fileName: string): string {
  return join(storageRoot, "marketplaces", LEGACY_OFFICIAL_PLUGIN_MARKETPLACE, fileName);
}

/** Reads a partition file from the current folder, falling back to the legacy folder (LEGACY COMPAT). */
async function readPartitionJson(
  storageRoot: string,
  fileName: string,
): Promise<Record<string, unknown> | undefined> {
  return (
    (await readJsonRecord(partitionPath(storageRoot, fileName))) ??
    (await readJsonRecord(legacyPartitionPath(storageRoot, fileName)))
  );
}

async function readJsonRecord(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as unknown;
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

async function writeJsonFile(path: string, value: unknown): Promise<void> {
  await writePluginTextIfChanged(path, `${JSON.stringify(value, null, 2)}\n`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
