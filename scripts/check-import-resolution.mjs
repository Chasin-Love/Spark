#!/usr/bin/env node
// Static import-resolution sweep (7az43) — v2.
// Verifies that EVERY import specifier in every ts/tsx/mts/cts source file
// resolves to a real package or file, repo-wide, without running tsc.
// This is the repo-wide UI-import gate that runs where full `tsc` cannot
// (sandbox OOM). It would have caught the 7az43 @zcode/shared miss.
//
// Handles: relative paths (with .js->.ts style swaps and /index), tsconfig
// compilerOptions.paths aliases (with relative "extends" and baseUrl),
// package.json "exports" (exact + "*" pattern keys, conditional targets),
// package.json "imports" (#-prefixed subpath imports, nearest package.json),
// workspace package names, declared deps, installed node_modules roots,
// node: builtins, virtual:/astro: bundler module prefixes.
// Comments are stripped before extraction so doc snippets like
// import("...") in Chinese design notes are not flagged.
//
// Exit 0 = clean (exceptions excluded), 1 = unresolved specifiers listed.

import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "out", "build", "coverage", ".turbo",
  ".next", ".cache", ".vscode-test", "release", "tmp",
]);
const SRC_EXT = new Set([".ts", ".tsx", ".mts", ".cts"]);
const RESOLVE_EXT = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css", ".d.ts"];

// Pure documentation / example trees: code snippets meant to be read or copied
// by an agent, never compiled as part of this repo. Scanned files here are
// counted but not gated. (Exclusion = sweep scope only; nothing is changed.)
const EXCLUDE_TREES = [
  ".agents/skills/",                                   // AI Elements copy-paste snippets
  "apps/spark-cli/.agents/skills/",                    // same, nested
  "apps/spark-cli/packages/superpowers-plugin/skills/", // skill teaching examples (~/threads etc.)
  "docs/knip/",                                        // vendored knip docs site
];

// Dated exceptions with proven cause, each pending a user decision
// (warn-never-block rule). Each entry: {file, reason}.
const EXCEPTIONS = [
  // 7az43: leftover of the external zcode-cli history merge. Both import
  // "react-test-renderer" (declared nowhere) and a fixture
  // "../../../../../.." that resolves above the repo root; the fixture does
  // not exist anywhere in the tree. Present in NO upstream tree. They are in
  // apps/spark-cli/vitest.config.ts include globs, so `vitest` at the CLI
  // root would go RED on them. REPORTED to user with trash-or-repair plan;
  // awaiting decision (TRASH LAW: nothing deleted without his yes).
  "apps/spark-cli/packages/adapters/tests/mounted-recovery-hook-focused.test.ts",
  "apps/spark-cli/packages/adapters/tests/workspace-config-hook-focused.test.ts",
  // v59: test-only imports of packages declared nowhere and installed nowhere
  // in this copy: "@ai-sdk/provider" (x3) and an @opentelemetry generated
  // path. App code is unaffected; same class as the history-merge leftovers
  // above. REPORTED; awaiting his keep-or-repair call (TRASH LAW).
  "apps/spark-cli/packages/adapters/tests/project-token-network-retry.test.ts",
  "apps/spark-cli/packages/adapters/tests/project-token-retry.test.ts",
  "apps/spark-cli/packages/adapters/tests/project-token-runner-recovery.test.ts",
  "apps/spark-cli/packages/telemetry/tests/otlp-integration.test.ts",
  // 7az43: self-generating bytecode fixture; the test writes value.cjs /
  // value.mjs at runtime before requiring/importing them.
  "packages/desktop/test/desktopAgentBytecode.test.ts",
  // 7az43: orphan manual-review fixture (no paired .test.mjs, referenced
  // nowhere) importing "@/v4/ConversationShareSelectionDock.js", which exists
  // in NO tree (upstream included). REPORTED to user with repair/trash plan;
  // awaiting decision.
  "packages/ui/test/browser/manual-review/pending/share-failure.fixture.tsx",
  // v67: pending manual-review fixtures for components deleted in the authorized
  // dead-code sweep (accordion, OffPeakNewTaskEntry, MessageChangeSummaryPanel).
  // Candidates for deletion at his next yes (TRASH LAW: not in the 179 he approved).
  "packages/ui/test/browser/manual-review/pending/collapsible-measurement.fixture.tsx",
  "packages/ui/test/browser/manual-review/pending/offpeak-team-entry.fixture.tsx",
  "packages/ui/test/browser/manual-review/pending/preview-card-actions.fixture.tsx",
];

// Fallback aliases from vitest.config.ts resolve.alias (root) and
// packages/desktop/scripts/gen-ui-e2e.mjs (esbuild alias for gen-ui-fixture).
// Applied only when no tsconfig paths entry matches the specifier.
const FALLBACK_ALIASES = [
  { prefix: "@/", target: "packages/ui/src" },
  { prefix: "@desktop/", target: "packages/desktop/src" },
  { prefix: "@web/", target: "packages/web/src" },
];

// Wire names that are identifiers, never renamed (standing rule).
// "@spark-dev/plugin-api" is our plugin-API types package (packages/plugin-api).
// LEGACY COMPAT: "@zcode-dev/plugin-api" is the previous published name; plugins built
// against it keep working because the two are byte-identical types.
const ALLOWED_EXTERNAL = new Set(["@spark-dev/plugin-api", "@zcode-dev/plugin-api"]);
const ALLOWED_PREFIX = ["node:", "virtual:", "astro:"];

const NODE_BUILTINS = new Set([
  "assert", "buffer", "child_process", "cluster", "console", "constants", "crypto",
  "dgram", "dns", "domain", "events", "fs", "http", "http2", "https", "inspector",
  "module", "net", "os", "path", "perf_hooks", "process", "punycode", "querystring",
  "readline", "repl", "stream", "string_decoder", "sys", "timers", "tls", "tty",
  "url", "util", "v8", "vm", "worker_threads", "zlib", "async_hooks", "diagnostics_channel",
  "fs/promises", "stream/web", "stream/promises", "util/types", "timers/promises",
  "dns/promises", "readline/promises", "test", "node:test",
]);

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) walk(p, out);
      else if (e.name === ".agents") walk(p, out); // count, then tree-exclude
    } else if (e.isFile()) {
      out.push(p);
    }
  }
}

function loadJson(p) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

const allFiles = [];
walk(ROOT, allFiles);
const pkgJsonPaths = allFiles.filter((p) => path.basename(p) === "package.json");
const pkgByDir = new Map(); // dir -> parsed package.json
const workspacePkgs = new Map(); // name -> {dir, exports}
const declaredDeps = new Set();
for (const pj of pkgJsonPaths) {
  const data = loadJson(pj);
  if (!data) continue;
  const dir = path.dirname(pj);
  pkgByDir.set(dir, data);
  if (typeof data.name === "string") {
    // Two package.json files may carry the same name (a staged or copied package). Keep every copy:
    // a specifier passes if ANY copy resolves it, so file-system listing order cannot change the verdict.
    const entry = { dir, exports: data.exports ?? null, alts: [] };
    const prev = workspacePkgs.get(data.name);
    if (prev) prev.alts.push(entry);
    else workspacePkgs.set(data.name, entry);
  }
  for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
    for (const name of Object.keys(data[field] ?? {})) declaredDeps.add(name);
  }
}

const installed = new Set();
function scanNodeModules(dir, depth) {
  if (depth > 6) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name === "node_modules") {
      let mods;
      try {
        mods = readdirSync(path.join(dir, "node_modules"), { withFileTypes: true });
      } catch {
        continue;
      }
      for (const m of mods) {
        if (m.name.startsWith(".") || !m.isDirectory()) continue;
        if (m.name.startsWith("@")) {
          try {
            for (const s of readdirSync(path.join(dir, "node_modules", m.name))) {
              installed.add(`${m.name}/${s}`);
            }
          } catch { /* ignore */ }
        } else {
          installed.add(m.name);
        }
      }
    } else if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) {
      scanNodeModules(path.join(dir, e.name), depth + 1);
    }
  }
}
scanNodeModules(ROOT, 0);

// --- string-aware comment stripper (shared by tsconfig parsing and source) ---
// Walks the text tracking string state (single, double, template) with escape
// handling, so "//" and "/*" inside string literals are never touched.
// Comments are replaced by spaces (newlines preserved) to keep positions.
function stripCommentsKeepStrings(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let state = null; // null | "'" | '"' | "`" | "line" | "block"
  while (i < n) {
    const c = src[i];
    const next = i + 1 < n ? src[i + 1] : "";
    if (state === "line") {
      if (c === "\n") { state = null; out += c; } else { out += " "; }
      i++; continue;
    }
    if (state === "block") {
      if (c === "*" && next === "/") { out += "  "; i += 2; state = null; continue; }
      out += c === "\n" ? "\n" : " ";
      i++; continue;
    }
    if (state === "'" || state === '"' || state === "`") {
      out += c;
      if (c === "\\") { if (i + 1 < n) { out += src[i + 1]; i += 2; continue; } }
      else if (c === state) state = null;
      i++; continue;
    }
    if (c === "/" && next === "/") { state = "line"; out += "  "; i += 2; continue; }
    if (c === "/" && next === "*") { state = "block"; out += "  "; i += 2; continue; }
    if (c === "'" || c === '"' || c === "`") { state = c; out += c; i++; continue; }
    out += c; i++;
  }
  return out;
}
function stripJsonComments(raw) {
  return stripCommentsKeepStrings(raw).replace(/,(\s*[}\]])/g, "$1");
}
function loadTsconfig(cfgPath, seen = new Set()) {
  if (seen.has(cfgPath) || !existsSync(cfgPath)) return null;
  seen.add(cfgPath);
  let data;
  try {
    data = JSON.parse(stripJsonComments(readFileSync(cfgPath, "utf8")));
  } catch {
    return null;
  }
  const dir = path.dirname(cfgPath);
  let base = null;
  if (typeof data.extends === "string" && data.extends.startsWith(".")) {
    const ext = data.extends.endsWith(".json") ? data.extends : `${data.extends}.json`;
    base = loadTsconfig(path.resolve(dir, ext), seen);
  }
  const co = data.compilerOptions ?? {};
  const explicitBaseUrl = co.baseUrl ? path.resolve(dir, co.baseUrl) : (base?.explicitBaseUrl ?? null);
  const paths = { ...(base?.paths ?? {}) };
  for (const [k, v] of Object.entries(co.paths ?? {})) {
    // Targets are resolved against: explicit baseUrl if any, else the dir of
    // the tsconfig that DECLARES the paths (TS 5 behavior without baseUrl).
    paths[k] = { targets: Array.isArray(v) ? v : [v], declaredIn: dir };
  }
  return { explicitBaseUrl, paths };
}

const dirPaths = [];
for (const tc of allFiles.filter((p) => /(^|[\\/])tsconfig[^\\/]*\.json$/.test(p))) {
  const merged = loadTsconfig(tc);
  if (merged && Object.keys(merged.paths).length > 0) {
    dirPaths.push({ dir: path.dirname(tc), paths: merged.paths, explicitBaseUrl: merged.explicitBaseUrl });
  }
}
dirPaths.sort((a, b) => b.dir.length - a.dir.length);

function aliasCandidates(spec, fileDir) {
  for (const { dir, paths, explicitBaseUrl } of dirPaths) {
    if (fileDir !== dir && !fileDir.startsWith(dir + path.sep)) continue;
    for (const [pattern, { targets, declaredIn }] of Object.entries(paths)) {
      const star = pattern.indexOf("*");
      const roots = explicitBaseUrl ? [explicitBaseUrl, declaredIn] : [declaredIn];
      if (star === -1) {
        if (spec === pattern) return roots.flatMap((r) => targets.map((t) => path.resolve(r, t)));
        continue;
      }
      const prefix = pattern.slice(0, star);
      const suffix = pattern.slice(star + 1);
      if (!spec.startsWith(prefix) || spec.length < prefix.length + suffix.length) continue;
      if (suffix && !spec.endsWith(suffix)) continue;
      const middle = spec.slice(prefix.length, spec.length - suffix.length);
      return roots.flatMap((r) => targets.map((t) => path.resolve(r, t.replace("*", middle))));
    }
  }
  return null;
}

// --- exports / imports map resolution with pattern keys ---
function targetLeaves(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) targetLeaves(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) targetLeaves(v, out);
  return out;
}

function resolveViaMap(spec, map, pkgDir) {
  // exact key
  const candidates = [];
  if (Object.prototype.hasOwnProperty.call(map, spec)) {
    candidates.push(...targetLeaves(map[spec]).map((t) => ({ target: t, middle: "" })));
  }
  // pattern keys
  for (const [key, value] of Object.entries(map)) {
    const star = key.indexOf("*");
    if (star === -1) continue;
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (!spec.startsWith(prefix)) continue;
    if (suffix && !spec.endsWith(suffix)) continue;
    if (spec.length < prefix.length + suffix.length) continue;
    const middle = spec.slice(prefix.length, spec.length - suffix.length);
    for (const t of targetLeaves(value)) candidates.push({ target: t, middle });
  }
  for (const { target, middle } of candidates) {
    if (!target.startsWith("./")) continue; // external target, accept
    const resolved = target.replace("*", middle);
    const abs = path.resolve(pkgDir, resolved);
    if (resolveAsFile(abs)) return true;
    // Built-output targets ("./dist/...") are legit at runtime; on a clean
    // checkout dist does not exist yet, so also accept the matching source
    // file under "./src/".
    if (resolved.startsWith("./dist/")) {
      let src = "./src/" + resolved.slice("./dist/".length);
      if (src.endsWith(".d.ts")) src = src.slice(0, -".d.ts".length) + ".ts";
      if (resolveAsFile(path.resolve(pkgDir, src))) return true;
    }
  }
  return candidates.length > 0 && candidates.some((c) => !c.target.startsWith("./"));
}

function nearestPkgJson(fileDir) {
  let d = fileDir;
  while (d.startsWith(ROOT)) {
    if (pkgByDir.has(d)) return { dir: d, data: pkgByDir.get(d) };
    const parent = path.dirname(d);
    if (parent === d) break;
    d = parent;
  }
  return null;
}

// --- file existence with extension swapping ---
function resolveAsFile(absBase) {
  try {
    if (existsSync(absBase) && statSync(absBase).isFile()) return true;
  } catch { /* fall through */ }
  const ext = path.extname(absBase);
  const stem = absBase.slice(0, absBase.length - ext.length);
  const swaps = {
    ".js": [".ts", ".tsx", ".js", ".jsx", ".d.ts"],
    ".jsx": [".tsx", ".ts", ".jsx"],
    ".mjs": [".mts", ".ts", ".mjs"],
    ".cjs": [".cts", ".ts", ".cjs"],
  };
  for (const cand of swaps[ext] ?? []) {
    if (existsSync(stem + cand) && statSync(stem + cand).isFile()) return true;
  }
  // append extensions to the full name (handles "tsup.config" ->
  // "tsup.config.ts" and "X.helpers" -> "X.helpers.ts", where extname lies)
  for (const cand of RESOLVE_EXT) {
    if (existsSync(absBase + cand) && statSync(absBase + cand).isFile()) return true;
  }
  try {
    if (existsSync(absBase) && statSync(absBase).isDirectory()) {
      for (const cand of RESOLVE_EXT) {
        if (existsSync(path.join(absBase, `index${cand}`))) return true;
      }
    }
  } catch { /* fall through */ }
  return false;
}

// --- specifier extraction on comment-stripped source ---
const stripComments = stripCommentsKeepStrings;

const RE_FROM = /(?:^|[;{}\s])(?:import|export)\s[^'";]*?\bfrom\s*['"]([^'"]+)['"]/g;
const RE_SIDE = /^\s*import\s*['"]([^'"]+)['"]/gm;
const RE_DYN = /(?<![.\w$])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const RE_REQ = /(?<![.\w$])require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

function specifiersOf(text) {
  const out = [];
  for (const re of [RE_FROM, RE_SIDE, RE_DYN, RE_REQ]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) out.push(m[1]);
  }
  return out;
}

function bareRoot(spec) {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

const failures = [];
let checked = 0;
let excludedFiles = 0;
let exceptionHits = 0;
const exceptionSet = new Set(EXCEPTIONS);

const srcFiles = allFiles.filter((p) => SRC_EXT.has(path.extname(p)));

for (const file of srcFiles) {
  // Windows: path.relative uses backslashes, but every exclusion and exception entry is written with "/".
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  if (EXCLUDE_TREES.some((t) => rel.startsWith(t))) {
    excludedFiles++;
    continue;
  }
  if (exceptionSet.has(rel)) {
    exceptionHits++;
    continue;
  }
  let text;
  try {
    text = stripComments(readFileSync(file, "utf8"));
  } catch {
    continue;
  }
  const dir = path.dirname(file);
  for (let spec of specifiersOf(text)) {
    checked++;
    if (ALLOWED_PREFIX.some((p) => spec.startsWith(p))) continue;
    if (NODE_BUILTINS.has(spec)) continue;
    if (spec.startsWith("#")) {
      const np = nearestPkgJson(dir);
      const imports = np?.data?.imports;
      if (imports && resolveViaMap(spec, imports, np.dir)) continue;
      failures.push(`${rel}: unresolved subpath import "${spec}" (no matching "imports" key)`);
      continue;
    }
    if (spec.startsWith("./") || spec.startsWith("../") || spec === "." || spec === "..") {
      if (!resolveAsFile(path.resolve(dir, spec))) {
        failures.push(`${rel}: unresolved relative "${spec}"`);
      }
      continue;
    }
    const aliased = aliasCandidates(spec, dir);
    if (aliased) {
      if (!aliased.some((t) => resolveAsFile(t))) {
        failures.push(`${rel}: unresolved alias "${spec}"`);
      }
      continue;
    }
    for (const fb of FALLBACK_ALIASES) {
      if (!spec.startsWith(fb.prefix)) continue;
      const abs = path.join(ROOT, fb.target, spec.slice(fb.prefix.length));
      if (!resolveAsFile(abs)) {
        failures.push(`${rel}: unresolved alias "${spec}" (vitest/esbuild alias -> ${fb.target})`);
      }
      // matched a fallback alias: handled either way
      spec = null;
      break;
    }
    if (spec === null) continue;
    const root = bareRoot(spec);
    if (ALLOWED_EXTERNAL.has(root)) continue;
    const wsMain = workspacePkgs.get(root);
    if (wsMain) {
      const sub = spec.slice(root.length);
      const copies = [wsMain, ...wsMain.alts];
      const resolvesIn = (ws) => {
        if (!sub) return true;
        if (ws.exports && typeof ws.exports === "object") {
          return resolveViaMap(`.${sub}`, ws.exports, ws.dir) || resolveAsFile(path.join(ws.dir, sub));
        }
        if (!ws.exports) return resolveAsFile(path.join(ws.dir, sub));
        return true;
      };
      if (!copies.some(resolvesIn)) {
        const ws = wsMain;
        const key = `.${sub}`;
        const exp = ws.exports && typeof ws.exports === "object" ? ws.exports : {};
        failures.push(`${rel}: "${spec}" matches no exports key/pattern of ${root} and no file fallback (package copies: ${copies.map((c) => path.relative(ROOT, c.dir).split(path.sep).join("/")).join(", ")}; exports key present: ${Object.prototype.hasOwnProperty.call(exp, key)}; target: ${JSON.stringify(exp[key] ?? null)})`);
      }
      continue;
    }
    if (declaredDeps.has(root) || installed.has(root)) continue;
    failures.push(`${rel}: unknown package "${spec}" (not a workspace package, not declared, not installed)`);
  }
}

console.log(`[import-sweep] files scanned: ${srcFiles.length - excludedFiles - exceptionHits} (${excludedFiles} doc/example files excluded, ${exceptionHits} dated exceptions pending user decision)`);
console.log(`[import-sweep] specifiers checked: ${checked}`);
console.log(`[import-sweep] workspace packages: ${workspacePkgs.size}, declared deps: ${declaredDeps.size}, installed roots: ${installed.size}`);
if (failures.length > 0) {
  console.log(`[import-sweep] FAILURES: ${failures.length}`);
  const cap = process.env.SWEEP_FULL ? failures.length : 100;
  for (const f of failures.slice(0, cap)) console.log(`  FAIL ${f}`);
  if (failures.length > cap) console.log(`  ... and ${failures.length - cap} more`);
  process.exit(1);
}
console.log("[import-sweep] CLEAN: every import specifier resolves");
