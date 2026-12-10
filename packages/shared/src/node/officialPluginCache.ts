import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID, SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "../plugin-marketplaces.js";

export interface OfficialPluginCacheRoot {
  /** The cache directory name, i.e. the official plugin name. */
  name: string;
  /** The available version directories after numeric-aware descending sort; the first item is the latest version. */
  versionRoots: string[];
}

/**
 * Scans `<plugins storage>/cache/<official marketplace id>/<name>/<version>/`.
 * Built-in official plugins are seeded here by the CLI and have no installed_plugins.json record, so services reading only install records would miss them.
 * Version directories skip the CLI's backup / seed lock / temporary directories, and sort numeric-aware descending, consistent with the CLI fallback selection.
 */
export async function scanOfficialPluginCacheRoots(
  pluginStorageRoot: string,
): Promise<OfficialPluginCacheRoot[]> {
  // LEGACY COMPAT: caches written before the marketplace rename live under the legacy id folder;
  // scan the current folder first, then the legacy one, with the current folder winning per plugin name.
  const cacheRoots = [
    join(pluginStorageRoot, "cache", SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID),
    join(pluginStorageRoot, "cache", LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID),
  ];
  const seenNames = new Set<string>();
  const roots: OfficialPluginCacheRoot[] = [];
  for (const cacheRoot of cacheRoots) {
  let pluginEntries;
  try {
    pluginEntries = await readdir(cacheRoot, { withFileTypes: true });
  } catch {
    continue;
  }

  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory()) continue;
    if (seenNames.has(pluginEntry.name)) continue;
    const pluginDir = join(cacheRoot, pluginEntry.name);
    let versionEntries;
    try {
      versionEntries = await readdir(pluginDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const versionRoots = versionEntries
      .filter((entry) => entry.isDirectory() && !isTransientCacheEntryName(entry.name))
      .map((entry) => entry.name)
      .sort((left, right) =>
        right.localeCompare(left, undefined, { numeric: true, sensitivity: "base" }),
      )
      .map((version) => join(pluginDir, version));
    if (versionRoots.length > 0) {
      seenNames.add(pluginEntry.name);
      roots.push({ name: pluginEntry.name, versionRoots });
    }
  }
  }
  return roots.sort((left, right) => left.name.localeCompare(right.name));
}

function isTransientCacheEntryName(name: string): boolean {
  return name.includes(".backup") || name.includes(".seed-lock") || name.includes(".tmp-");
}
