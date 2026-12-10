#!/usr/bin/env node
// Guard: test files must not assert pre-rebrand product-name literals.
// The source renders these from productName() (default "Spark"); a stale
// expectation is a missed rebrand and fails the suite.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const STALE = [
  "You are Forge, an interactive agent",
  "Forge Desktop Context",
  "Forge attached this context automatically",
  "You are Forge connectivity probe.",
  "not shown in Forge Desktop",
  "You are Forge Explore",
  "for Forge CLI",
  "was stopped by Forge",
  "in the Forge MCP settings",
  "larger than the Forge video input limit",
  "## My request for Forge:",
  "Forge-WebFetch",
  "future Forge agents",
  "prior Forge session",
  "This is how Forge surfaces messages",
  "Another Forge session sent a message",
  "other Forge session",
  "The previous Forge runtime process",
  "the Forge runtime process exited",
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
