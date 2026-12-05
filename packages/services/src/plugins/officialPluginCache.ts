import { readdir } from "node:fs/promises";
import { join } from "node:path";

export const SPARK_OFFICIAL_PLUGIN_MARKETPLACE = "zcode-plugins-official";

/**
 * Kept consistent with defaultEnabled in apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.ts.
 * Shared by the services side (skills / commands / subagents), to avoid another fork like zcode-guide where one place missed it.
 */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "browser-use@zcode-plugins-official",
  "document-skills@zcode-plugins-official",
  // The host contributes no skill/command/subagent; it is listed here only to correspond one by one to defaultEnabled in definitions
  // (see the same-named set comment in @spark/shared); this copy has no mechanical-comparison unit test backing it, and a miss would only silently fork.
  "node-repl-host@zcode-plugins-official",
  "skill-creator@zcode-plugins-official",
  "zcode-guide@zcode-plugins-official",
]);

export interface OfficialPluginCacheRoot {
  /** Cache directory name, i.e. the official plugin name. */
  name: string;
  /** Available version directories after numeric-aware descending sort; the first is the latest version. */
  versionRoots: string[];
}

/**
 * Scans `<plugins storage>/cache/zcode-plugins-official/<name>/<version>/`.
 * Built-in official plugins are seeded here by the CLI and have no installed_plugins.json record, so services reading only install records would miss them.
 * Version directories skip the CLI's backup / seed lock / temp directories, and are sorted numeric-aware descending, consistent with the CLI fallback selection.
 */
export async function scanOfficialPluginCacheRoots(
  pluginStorageRoot: string,
): Promise<OfficialPluginCacheRoot[]> {
  const cacheRoot = join(pluginStorageRoot, "cache", SPARK_OFFICIAL_PLUGIN_MARKETPLACE);
  let pluginEntries;
  try {
    pluginEntries = await readdir(cacheRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  const roots: OfficialPluginCacheRoot[] = [];
  for (const pluginEntry of pluginEntries) {
    if (!pluginEntry.isDirectory()) continue;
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
      roots.push({ name: pluginEntry.name, versionRoots });
    }
  }
  return roots.sort((left, right) => left.name.localeCompare(right.name));
}

function isTransientCacheEntryName(name: string): boolean {
  return name.includes(".backup") || name.includes(".seed-lock") || name.includes(".tmp-");
}
