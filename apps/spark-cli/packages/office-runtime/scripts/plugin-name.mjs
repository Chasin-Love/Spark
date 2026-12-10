import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Reads the name of .forge-plugin/plugin.json in the plugin root directory.
 *
 * Reason: the plugin name decides the MCP service identity and the ui://<name>/ resource address. The built-in plugin package directory name has a -plugin suffix
 * (such as pdf-plugin) and can no longer be derived from the directory name, otherwise the panel resource address would not match the resourceUri declared in the manifest.
 */
export async function readPluginName(pluginRoot) {
  // LEGACY COMPAT: pre-rename plugin trees still carry the old marker directory.
const manifestPath = [".spark-plugin", ".forge-plugin"]
  .map((marker) => join(pluginRoot, marker, "plugin.json"))
  .find((candidate) => existsSync(candidate)) ?? join(pluginRoot, ".spark-plugin", "plugin.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (typeof manifest.name !== "string" || manifest.name.length === 0)
    throw new Error(`${manifestPath}: 缺少插件 name`);
  return manifest.name;
}
