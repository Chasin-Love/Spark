import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/**
 * #76 (his pick, 13-A, warn-only). Plugin trust covers the plugin's declaration files, not the
 * scripts a hook command runs. This remembers a sha256 of each script a plugin's hooks point at
 * (inside the plugin folder) and gives ONE warning when a script differs from last time.
 * It never blocks, never asks, never throws: any problem here is silent.
 */

/** Every string value of a "command" key anywhere in a hooks JSON document. */
export function extractHookCommands(raw: unknown): string[] {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) return void value.forEach(walk);
    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (key === "command" && typeof child === "string") out.push(child);
        else walk(child);
      }
    }
  };
  walk(raw);
  return out;
}

/** Script paths (relative to the plugin root, `/`-separated) that the commands point at. */
export function findScriptPaths(commands: readonly string[], pluginRoot: string): string[] {
  const root = resolve(pluginRoot);
  const found = new Set<string>();
  for (const command of commands) {
    const tokens = command.match(/[^\s"']+/g) ?? [];
    for (const token of tokens) {
      const cleaned = token.replace(/^\$\{?(CLAUDE_PLUGIN_ROOT|SPARK_PLUGIN_ROOT|PLUGIN_ROOT)\}?/, root);
      if (!/[\\/]/.test(cleaned) || !/\.[A-Za-z0-9]{1,6}$/.test(cleaned)) continue;
      const absolute = isAbsolute(cleaned) ? resolve(cleaned) : resolve(root, cleaned);
      const rel = relative(root, absolute);
      if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) continue;
      found.add(rel.split(sep).join("/"));
    }
  }
  return [...found].sort();
}

export function diffScriptDigests(
  previous: Readonly<Record<string, string>> | undefined,
  current: Readonly<Record<string, string>>,
): string[] {
  if (!previous) return []; // first time seen: remember silently
  return Object.keys(current)
    .filter((path) => previous[path] !== undefined && previous[path] !== current[path])
    .sort();
}

export async function digestScripts(
  pluginRoot: string,
  paths: readonly string[],
): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const path of paths) {
    try {
      const bytes = await readFile(join(pluginRoot, path));
      digests[path] = createHash("sha256").update(bytes).digest("hex");
    } catch {
      /* missing or unreadable script: not part of the comparison */
    }
  }
  return digests;
}

/** Returns the scripts that changed since last seen, and stores the current digests. */
export async function checkPluginScripts(input: {
  readonly pluginRoot: string;
  readonly rawHooks: readonly unknown[];
  readonly storeFile: string;
}): Promise<string[]> {
  try {
    const paths = findScriptPaths(input.rawHooks.flatMap(extractHookCommands), input.pluginRoot);
    if (paths.length === 0) return [];
    const current = await digestScripts(input.pluginRoot, paths);
    let previous: Record<string, string> | undefined;
    try {
      previous = JSON.parse(await readFile(input.storeFile, "utf8")) as Record<string, string>;
    } catch {
      previous = undefined;
    }
    const changed = diffScriptDigests(previous, current);
    await mkdir(dirname(input.storeFile), { recursive: true });
    await writeFile(input.storeFile, JSON.stringify(current), "utf8");
    return changed;
  } catch {
    return [];
  }
}
