#!/usr/bin/env node
// Guard: test files must not assert pre-rebrand product-name literals.
// The source renders these from productName() (default "Spark"); a stale
// expectation is a missed rebrand and fails the suite.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const STALE = [
  "You are ZCode, an interactive agent",
  "ZCode Desktop Context",
  "ZCode attached this context automatically",
  "You are ZCode connectivity probe.",
  "not shown in ZCode Desktop",
  "You are ZCode Explore",
  "for ZCode CLI",
  "was stopped by ZCode",
  "in the ZCode MCP settings",
  "larger than the ZCode video input limit",
  "## My request for ZCode:",
  "ZCode-WebFetch",
  "future ZCode agents",
  "prior ZCode session",
  "This is how ZCode surfaces messages",
  "Another ZCode session sent a message",
  "other ZCode session",
  "The previous ZCode runtime process",
  "the ZCode runtime process exited",
];

const SKIP_DIRS = new Set(["node_modules", "dist", "out", ".git"]);
const hits = [];
function walk(dir) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const path = join(dir, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) { walk(path); continue; }
    const isTest = path.endsWith(".test.ts") || path.endsWith(".test.tsx");
    const isFixture = path.endsWith(".json") && (path.includes("/tests/fixtures/") || path.includes("/test/e2e/fixtures/"));
    if (!isTest && !isFixture) continue;
    const text = readFileSync(path, "utf8");
    for (const needle of STALE) {
      if (text.includes(needle)) hits.push(`${path}: ${JSON.stringify(needle)}`);
    }
  }
}
for (const root of ["apps", "packages"]) {
  try { walk(root); } catch { /* root absent */ }
}
if (hits.length) {
  console.error(`check-branding-parity: ${hits.length} stale literal(s):`);
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log("check-branding-parity: clean");
