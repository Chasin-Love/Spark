// UPDATE 2026-12-05 (v67): Chasin authorized deleting this registry in words
// ("1. yes man", WhatsApp reply to the delete question). A hash-verified backup landed in
// the private Drive folder first (deletion archive spark-deleted-179-files-v66.tar.gz +
// per-file sha256 manifest + full-history git bundle). Every file below was deleted that
// day. The list below is now HISTORICAL: it records what was deleted, and the tests guard
// against silent re-introduction.
// Spark dead-modules registry (2026-12-05, desktop package). Fourth-depth audit built an
// import graph over packages/desktop/src from the real entry points (the 23 build entries
// declared in tsup.config.ts plus the four renderer html script roots, listed in ENTRIES
// below) plus every test file as roots, and these files came back unreachable: nothing in
// the app imports them, directly or through any chain. Verified by repo-wide exact-name
// sweeps across packages/, apps/ and scripts/ (including .json): the only references are the
// historical scripts/architecture/upstream-snapshot.json. armsBrowserBootstrap +
// armsBrowserInit are a dead pair that import each other and nothing else: renderer ARMS is
// injected by the main process, not imported. They were deleted
// 2026-12-05 under his explicit yes, after a hash-verified Drive backup (see UPDATE above). This test
// RE-COMPUTES the graph and fails if ANY file is unreachable from the app: new dead code
// fails the suite (wire it in, or delete it with his explicit yes). Each entry: REPORTED 2026-12-05;
// DELETED 2026-12-05 (v67).
//
// Deliberately NOT in this list (computed unreachable but excluded as not-code or parked):
// - *.d.ts: ambient type declarations, consumed by tsc without an import edge.
// - **/module.ts and **/contract.example.ts, plus unwired **/contract.ts:
//   architecture-governance artifacts read by scripts/architecture tooling.
// - *.test.ts(x) files are graph roots, never dead code.
// ENTRIES mirrors the build: the 23 entry files from tsup.config.ts (main, host, scheduler,
// extension-host, preloads, workers, plugin-sandbox) plus the renderer html script roots
// (main.tsx, resource-manager.tsx, cuaPermissionPanel.ts, plugin-sandbox/main.ts). If the
// build gains an entry, add it here; dropping a build entry makes its subtree show up here
// as new dead code, which is the intended alarm.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const UI_ROOT = join(__dirname, "..");
const SRC = join(UI_ROOT, "src");

const REGISTRY: string[] = [
  "app-control-navigation/index.ts",
  "main/mcpUserDirectory/claude.ts",
  "main/mcpUserDirectory/opencode.ts",
  "main/mcpUserDirectory/toml.ts",
  "renderer/src/armsBrowserBootstrap.ts",
  "shared/armsBrowserInit.ts"
];

const ENTRIES: string[] = [
  "extension-host/index.ts",
  "host/database-startup/tasksStorageWorker.ts",
  "host/index.ts",
  "main/browserView/electronBrowserWebmRecorder.ts",
  "main/index.ts",
  "main/storageScanWorker.ts",
  "main/forgeDataSizeWorker.ts",
  "preload/browserVideoRecorder.ts",
  "preload/codingPlanWebview.ts",
  "preload/cuaPermissionPanel.ts",
  "preload/embeddedBrowserJavaScriptDialog.ts",
  "preload/index.ts",
  "preload/pluginSandbox/index.ts",
  "preload/resourceManager.ts",
  "preload/rewardsWebview.ts",
  "preinstalled-tools/process.ts",
  "renderer/cuaPermissionPanel.ts",
  "renderer/src/main.tsx",
  "renderer/src/plugin-sandbox/alias.ts",
  "renderer/src/plugin-sandbox/genUi.ts",
  "renderer/src/plugin-sandbox/main.ts",
  "renderer/src/resource-manager.tsx",
  "scheduler/index.ts"
];

const IMPORT_RE =
  /(?:import|export)\s+(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;

function collectSourceFiles(): Set<string> {
  const files = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (/\.(ts|tsx|mts|cts)$/.test(entry)) {
        files.add(full);
      }
    }
  };
  walk(SRC);
  return files;
}

function resolveSpecifier(spec: string, fromFile: string, fileSet: Set<string>): string | null {
  let base: string;
  if (spec.startsWith("#src/")) base = join(SRC, spec.slice(4));
  else if (spec.startsWith("@desktop/")) base = join(SRC, spec.slice(9));
  else if (spec.startsWith("@/")) base = join(SRC, spec.slice(2));
  else if (spec.startsWith(".")) base = resolve(dirname(fromFile), spec);
  else return null;
  const stripped = base.replace(/\.(js|jsx|ts|tsx|mts|cts)$/, "");
  for (const candidate of [
    base,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    `${stripped}.mts`,
    `${stripped}.cts`,
    `${stripped}.js`,
    `${stripped}.jsx`,
    join(stripped, "index.ts"),
    join(stripped, "index.tsx"),
  ]) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function depsOf(file: string, fileSet: Set<string>): string[] {
  const text = readFileSync(file, "utf8");
  const out = new Set<string>();
  IMPORT_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = IMPORT_RE.exec(text))) {
    const spec = match[1] ?? match[2] ?? match[3];
    if (!spec) continue;
    const resolved = resolveSpecifier(spec, file, fileSet);
    if (resolved) out.add(resolved);
  }
  return [...out];
}

function computeUnreachable(): string[] {
  const fileSet = collectSourceFiles();
  const entries = new Set<string>();
  for (const rel of ENTRIES) {
    const full = join(SRC, rel);
    if (fileSet.has(full)) entries.add(full);
  }
  // Test files are roots too: a module kept only for its own test is still referenced.
  const walkTests = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry.startsWith(".git")) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walkTests(full);
      } else if (/\.test\.(ts|tsx)$/.test(entry)) {
        entries.add(full);
      }
    }
  };
  walkTests(UI_ROOT);
  const reachable = new Set<string>();
  const stack = [...entries];
  while (stack.length > 0) {
    const file = stack.pop()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    for (const dep of depsOf(file, fileSet)) {
      if (!reachable.has(dep)) stack.push(dep);
    }
  }
  // The graph walks both src and test files; report only src-relative dead files,
  // minus the documented exclusion classes (see the header comment).
  const isExcluded = (rel: string): boolean =>
    rel.endsWith(".d.ts") ||
    rel.endsWith("/module.ts") ||
    rel.endsWith("contract.example.ts") ||
    rel.endsWith("/contract.ts") ||
    /\.test\.(ts|tsx)$/.test(rel);
  return [...fileSet]
    .map((file) => relative(SRC, file).replace(/\\/g, "/"))
    .filter((rel) => !reachable.has(join(SRC, rel)) && !isExcluded(rel))
    .sort();
}

describe("desktop dead-modules registry (DELETED 2026-12-05 under his explicit yes)", () => {
  it("every registered dead module stays deleted (guard against silent re-introduction)", () => {
    const back = REGISTRY.filter((rel) => existsSync(join(SRC, rel)));
    expect(back).toEqual([]);
  });

  it("the import graph's unreachable set is now empty (no dead code left, none newly introduced)", () => {
    expect(computeUnreachable()).toEqual([]);
  });
});
