// Sync the built dev plugin into the CLI's plugin cache so the running spark CLI
// (which loads plugins from ~/.spark/cli/plugins/cache/..., NOT from this repo)
// picks up skill / MCP / manifest changes without a manual copy.
//
// This closes the last hop of the sync chain:
//   packages/spark-cua/plugin  --sync:skill-->  dev plugin (here)  --sync:cache-->  CLI cache
//
// The cache dir name (e.g. 0.1.31) is just an install-time cache key; copying newer
// content (plugin.json says 0.2.0) on top of it is tolerated by the CLI and is exactly
// what makes a dev skill/MCP edit go live. Run after `pnpm sync:skill` (+ `pnpm build`
// when the MCP wrapper or skill changed).
//
// Usage:
//   node scripts/sync-cache.mjs            # auto-resolve cache path from marketplace.json
//   node scripts/sync-cache.mjs <cacheDir> # explicit cache dir
import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir } from "node:os";
import { stageSharpIntoBundledAgents } from "../../../../../packages/desktop/scripts/sharp-package-assets.mjs";
import { stageKoffiIntoBundledAgents } from "../../../../../packages/desktop/scripts/koffi-package-assets.mjs";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const devPlugin = packageRoot;
// Build artifacts that constitute an installed plugin in the cache.
const ENTRIES = [
  "skills",
  "docs",
  "scripts/computer-use-client.mjs",
  ".spark-plugin",
  // LEGACY COMPAT: pre-rename plugin trees still carry this marker.
  ".forge-plugin",
  "package.json",
  // The sharp native closure for CUA screenshot/zoom belongs to the CUA plugin itself; when syncing the dev cache
  // it is not enough to copy only the skill/docs, otherwise the next cache seed would lose the native dependency again.
  "node_modules",
];

/**
 * Resolve the CLI cache dir for forge-cua. Prefer the cachePath declared in the
 * official marketplace's marketplace.json; fall back to the single version dir under
 * the cache root. Throws if neither yields an existing dir (plugin not installed).
 */
async function resolveCacheDir() {
  if (process.argv[2]) return resolve(process.argv[2]);
  // LEGACY COMPAT: installs from before the marketplace rename keep the spark-plugins-official folders.
  const marketplaces = [
    join(homedir(), ".spark/cli/plugins/marketplaces/spark-plugins-official/marketplace.json"),
    join(homedir(), ".spark/cli/plugins/marketplaces/spark-plugins-official/marketplace.json"),
  ];
  for (const marketplace of marketplaces) {
    try {
      const text = await readFile(marketplace, "utf8");
      const parsed = JSON.parse(text);
      const entry = (parsed.plugins ?? parsed.items ?? []).find(
        (p) => p?.name === "computer-use" && p?.cachePath,
      );
      if (entry?.cachePath && existsSync(entry.cachePath)) return entry.cachePath;
    } catch {
      // marketplace.json missing/unreadable — fall through to the next candidate.
    }
  }
  const cacheRoot = [
    join(homedir(), ".spark/cli/plugins/cache/spark-plugins-official/computer-use"),
    join(homedir(), ".spark/cli/plugins/cache/spark-plugins-official/computer-use"),
  ].find((dir) => existsSync(dir));
  if (cacheRoot) {
    const dirs = await readdir(cacheRoot);
    if (dirs.length === 1) return join(cacheRoot, dirs[0]);
    if (dirs.length > 1) {
      // Pick the newest by mtime — the most recently installed version.
      let newest = null;
      for (const d of dirs) {
        const s = await stat(join(cacheRoot, d));
        if (!newest || s.mtimeMs > newest.mtimeMs) newest = { d, mtimeMs: s.mtimeMs };
      }
      if (newest) return join(cacheRoot, newest.d);
    }
  }
  throw new Error(
    `Could not resolve the forge-cua CLI cache dir. The plugin does not appear to be ` +
      `installed — run it once from the forge UI/TUI to install, then re-run sync:cache. ` +
      `(looked in marketplace.json and ${cacheRoot})`,
  );
}

const cacheDir = await resolveCacheDir();
await mkdir(cacheDir, { recursive: true });

const copied = [];
for (const entry of ENTRIES) {
  const src = join(devPlugin, entry);
  if (!existsSync(src)) continue; // e.g. dist/ before first build
  const dest = join(cacheDir, entry);
  // cp with recursive + force replacement; file/dir both handled.
  await cp(pathToFileURL(src), pathToFileURL(dest), { recursive: true, force: true });
  copied.push(entry);
}

// Root cause of the bug: the dev-mode CLI actually starts MCP from ~/.spark/cli/plugins/cache,
// and syncing only dist leaves the externalized sharp still resolved from an isolated directory, so screenshot/zoom
// still reported MODULE_NOT_FOUND even when the source and the Helper were both correct. It shares the same staging
// function as product packaging, putting the current platform's JS/native runtime in the plugin's own node_modules, to keep the two chains from drifting apart.
stageSharpIntoBundledAgents({
  desktopPackageRoot: resolve(packageRoot, "../../../../packages/desktop"),
  glmDir: cacheDir,
  targetPlatform: { os: process.platform, arch: process.arch },
});
copied.push("node_modules/sharp runtime");
stageKoffiIntoBundledAgents({
  koffiPackageRoot: resolve(packageRoot, "../adapters"),
  glmDir: cacheDir,
  targetPlatform: { os: process.platform, arch: process.arch },
});
copied.push("node_modules/koffi runtime");

console.log(`sync:cache → ${cacheDir}`);
console.log(`  copied: ${copied.join(", ") || "(nothing)"}`);
console.log(
  `  note: the cache dir name is an install-time key and may lag the plugin.json ` +
    `version inside — that is expected and does not affect loading.`,
);
