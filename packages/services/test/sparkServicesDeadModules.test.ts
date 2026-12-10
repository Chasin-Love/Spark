// UPDATE 2026-12-05 (v67): Chasin authorized deleting this registry in words
// ("1. yes man", WhatsApp reply to the delete question). A hash-verified backup landed in
// the private Drive folder first (deletion archive spark-deleted-179-files-v66.tar.gz +
// per-file sha256 manifest + full-history git bundle). Every file below was deleted that
// day. The list below is now HISTORICAL: it records what was deleted, and the tests guard
// against silent re-introduction.
// Spark dead-modules registry (2026-12-05, expanded at v64). Third-depth audit built an
// import graph over packages/services/src from the package entry points (package.json exports)
// plus every test file as roots, and these files came back unreachable: nothing in the app
// imports them, directly or through any chain. Spot-verified by repo-wide exact-name sweeps.
// They were deleted 2026-12-05 under his explicit yes, after a hash-verified Drive backup (see UPDATE above). This test RE-COMPUTES the graph and fails if ANY file is unreachable from the app: new dead code fails the suite (wire it in, or delete it with his explicit yes). Each entry: REPORTED 2026-12-05, DELETED the same day (v67).
//
// Deliberately NOT in this list (computed unreachable but excluded as not-code or parked):
// - *.d.ts: ambient type declarations, consumed by tsc without an import edge.
// - **/module.ts and **/contract.example.ts, plus the four unwired **/contract.ts
//   (composer-toolbar-layout, conversation-user-input-presentation, marketing-touch-contract,
//   shortcuts): architecture-governance artifacts read by scripts/architecture tooling.
// - no locale or worker exclusions apply in this package. Cross-checks: external packages import only the 5 exported paths (@spark/services, /node, /storage-startup, /cua-permission-broker, /process/processTreeTerminator); repo-wide exact-name sweeps confirm no deep links. ui files with look-alike names (useForgeTaskService, settings-sync/types) are ui-local and do not import these.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const UI_ROOT = join(__dirname, "..");
const SRC = join(UI_ROOT, "src");

const REGISTRY: string[] = [
  "gen-ui/index.ts",
  "hooks/index.ts",
  "hooks/workspaceHookConfigMutation.ts",
  "memory/index.ts",
  "model-provider/legacyForgeConfigProviderReader.ts",
  "model-provider/forgeBuiltinRemoteConfig.ts",
  "output-style/index.ts",
  "plugins/officialPluginCache.ts",
  "providers/api/apiKeyHeaders.ts",
  "providers/api/index.ts",
  "providers/codexConfigToml.ts",
  "session/continuousStreamCoalescer.ts",
  "session/toolPlanAdapter.ts",
  "session/forgeTaskListTypes.ts",
  "session/forgeTaskService.ts",
  "settings-sync/types.ts",
  "symlinkPointsToTarget.ts",
  "usage-stats/usageStatsConfig.ts",
  "voice-input/node.ts"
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
  const pkg = JSON.parse(readFileSync(join(UI_ROOT, "package.json"), "utf8")) as {
    exports?: Record<string, string>;
  };
  for (const value of Object.values(pkg.exports ?? {})) {
    if (/\.(ts|tsx)$/.test(value)) {
      const full = join(UI_ROOT, value);
      if (fileSet.has(full)) entries.add(full);
    }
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
  // session/offPeakMockGateway.stub.ts is unreachable by import edges but is NOT dead:
  // packages/desktop/tsup.config.ts aliases offPeakMockGateway to it in production builds
  // (createOffPeakMockStripPlugin). Deleting it once broke the desktop production build
  // (v67 sweep, restored at v70). The import graph cannot see config references.
  const isExcluded = (rel: string): boolean =>
    rel === "session/offPeakMockGateway.stub.ts" ||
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

describe("services dead-modules registry (DELETED 2026-12-05 under his explicit yes)", () => {
  it("every registered dead module stays deleted (guard against silent re-introduction)", () => {
    const back = REGISTRY.filter((rel) => existsSync(join(SRC, rel)));
    expect(back).toEqual([]);
  });

  it("the production off-peak stub exists (desktop tsup aliases it in production builds)", () => {
    // The desktop production build (packages/desktop/tsup.config.ts createOffPeakMockStripPlugin)
    // rewrites every offPeakMockGateway import to this file. It is referenced by config, not by
    // an import edge, so the dead-module graph above cannot see it. Never delete it.
    expect(existsSync(join(SRC, "session/offPeakMockGateway.stub.ts"))).toBe(true);
  });

  it("the import graph's unreachable set is now empty (no dead code left, none newly introduced)", () => {
    expect(computeUnreachable()).toEqual([]);
  });
});
