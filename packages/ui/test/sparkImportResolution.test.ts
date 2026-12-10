// Spark item 7az43: repo-wide import-resolution gate.
// Root cause of the 7az43 RED: packages/ui/src/v4/ConversationTurnGroup.tsx
// kept imports of the pre-rebrand package scope (rebrand-scrub miss) that
// only resolved through stale node_modules links on the user's machine; a
// fresh pnpm install pruned them and typecheck went RED. packages/ui never
// typechecks in the sandbox (OOM), so this suite now runs the static
// import-resolution sweep (scripts/check-import-resolution.mjs) as the
// repo-wide gate: every import specifier in every ts/tsx/mts/cts file must
// resolve to a real package or file. The second test pins the specific
// regression class: no old-scope import specifier may appear anywhere in the
// tree (the package scope rename is repo-wide; wire identifiers are
// untouched).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, extname, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "../../..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  "out",
  "coverage",
  ".turbo",
]);
const SRC_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full);
    else if (SRC_EXTS.has(extname(full))) yield full;
  }
}

describe("import resolution gate (7az43)", () => {
  it("static sweep: every import specifier in the tree resolves", () => {
    const out = execFileSync(
      process.execPath,
      [join(REPO_ROOT, "scripts/check-import-resolution.mjs")],
      { cwd: REPO_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(out).toContain("CLEAN");
  }, 120_000);

  it("no old-scope (pre-rebrand) import specifier survives anywhere in the tree", () => {
    const offenders: string[] = [];
    // eslint-disable-next-line no-useless-escape -- literal below is the matcher key, not prose
    const re = /(?:from\s*|import\s*\(\s*|require\s*\(\s*)["']@forge\//;
    for (const file of walk(REPO_ROOT)) {
      const text = readFileSync(file, "utf8");
      if (re.test(text)) offenders.push(relative(REPO_ROOT, file));
    }
    expect(offenders).toEqual([]);
  });
});
