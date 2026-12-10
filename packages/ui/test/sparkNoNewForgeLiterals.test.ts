// Spark item 10 (final sweep guard): ratchet on quoted string literals that contain `forge`
// in shipped source (ts/tsx/mjs, not tests, e2e, bundled agents or locale files).
// The baseline file records the per-file count of such literals today (wire names, legacy-compat
// readers, vendor protocol keys, identifiers). The guard fails when a file gains literals or a new
// file appears, so no new legacy mark can slip in. Lowering a count is always allowed; refresh the
// baseline with the update env var (see code) in the same commit that removes literals.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, extname, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "../../..");
const BASELINE_PATH = join(__dirname, "forgeStringLiteralBaseline.json");
const EXTS = new Set([".ts", ".tsx", ".mjs"]);
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", ".next", "out", "forge-site-plugin",
  "test", "tests", "e2e", "bundled-agents", "locales", "__tests__",
]);
const LITERAL = /["'][^"'`\n]*forge[^"'`\n]*["']/gi;

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (EXTS.has(extname(entry).toLowerCase()) && !/test|wdio\.conf/i.test(entry)) yield full;
  }
}

function currentCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of walk(REPO_ROOT)) {
    const text = readFileSync(file, "utf8");
    const n = text.match(LITERAL)?.length ?? 0;
    if (n > 0) counts[relative(REPO_ROOT, file)] = n;
  }
  return counts;
}

describe("no new legacy-name string literals (item 10 sweep guard)", () => {
  it("no file gains legacy literals and no new file carries any", () => {
    const counts = currentCounts();
    if (process.env.SPARK_UPDATE_LEGACY_BASELINE === "1") {
      const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
      writeFileSync(BASELINE_PATH, `${JSON.stringify(sorted, null, 1)}\n`);
      return;
    }
    const baseline = JSON.parse(readFileSync(BASELINE_PATH, "utf8")) as Record<string, number>;
    expect(Object.keys(baseline).length).toBeGreaterThan(100); // guard: the baseline is real
    const grown = Object.entries(counts)
      .filter(([f, n]) => n > (baseline[f] ?? 0))
      .map(([f, n]) => `${f}: ${baseline[f] ?? 0} -> ${n}`);
    expect(grown).toEqual([]);
  });
});
