// Spark item 32 (user mandate via WhatsApp reply 23:59 Nov 30, relayed by main: scrub EVERYWHERE): no unprotected ZCode/zcode survives in any
// prose file in the repo (docs, READMEs, AGENTS.md, non-English files, assets).
// Protected (load-bearing, never renamed): backticked code, fenced code blocks
// (CLI examples may name the real binary), URLs, window.spark bridge globals,
// glued identifiers (zcode-python, spark_libreoffice.py, zcode-plugins-official,
// zcode.json, .zcode-site.json, apps/spark-cli paths, ZCODE_* build variables),
// mcp__* tool names, skill `name:` frontmatter, Apache/license/copyright
// attribution lines, and XML attribute values (deep-link schemes, package ids,
// style refs). Build scripts (*.txt CMake files) are out of scope: identifiers.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, extname, relative } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = join(__dirname, "../../..");
const EXTS = new Set([".md", ".html", ".xml", ".xlb", ".yaml", ".yml", ".rst"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "out", "zcode-site-plugin"]); // zcode-site-plugin: removed-from-product plugin source deliberately held unshipped (logbook #242)

function* walk(dir: string, exts: Set<string> = EXTS): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walk(full, exts);
    else if (exts.has(extname(entry).toLowerCase())) yield full;
  }
}

function stripProtected(text: string, isXml: boolean): string {
  let t = text;
  t = t.replace(/^.*spark-brand-keep:.*$/gm, ""); // explicit per-line KEEP with documented reason (historical accuracy, wire names)
  // Fences must go before inline code: stripping `...` first eats two of the three fence backticks,
  // so the fence patterns below would never match and protected CLI examples would false-positive.
  t = t.replace(/^```[\s\S]*?^```/gm, ""); // fenced code blocks
  t = t.replace(/^~~~[\s\S]*?^~~~/gm, "");
  t = t.replace(/`[^`\n]*`/g, ""); // inline code/identifiers
  t = t.replace(/https?:\/\/[^\s)\]"'<>]+/g, ""); // URLs
  t = t.replace(/window\\?\.zcode[\w\\.*]*/g, ""); // bridge global
  t = t.replace(/[\w$.\/-]*zcode[._\/-][A-Za-z0-9][\w$.\/-]*/g, ""); // lowercase path/package glue (zcode.json, zcode-cli, zcode.z.ai); separator needs an alphanumeric continuation so sentence-ending "ZCode." stays visible
  t = t.replace(/[\w$.\/-]*[.\/-]zcode[\w$.\/-]*/g, ""); // prefix-glued lowercase (apps/spark-cli)
  t = t.replace(/ZCODE_[A-Z0-9_]+/g, ""); // env/const identifiers
  t = t.replace(/ZCODE\\_[A-Za-z0-9_*\\]*/g, ""); // md-escaped env vars (ZCODE\_*)
  t = t.replace(/X-ZCode-[\w-]*/g, ""); // live wire headers (X-ZCode-App-Version, X-ZCode-Official-Endpoint-Error, X-ZCode-Authorization) - renaming breaks the vendor protocol
  t = t.replace(/zai-org\/ZCode/g, ""); // upstream GitHub repo path
  t = t.replace(/,?\s+no?t? ZCode/g, ""); // guard-intent meta phrases ("must say Spark, not ZCode")
  t = t.replace(/ZCode[A-Z][A-Za-z0-9_$]*/g, ""); // PascalCase identifiers (SparkAppLogo)
  t = t.replace(/zcode[A-Z][A-Za-z0-9_$]*/g, ""); // camelCase identifiers starting with zcode (sparkSessionSettingsToSparkConfigOptions)
  t = t.replace(/ZCode [Pp]rotocol/g, ""); // kept protocol name (logbook #243 flagged keeper)
  t = t.replace(/zcode\.\*/g, ""); // telemetry attribute namespace glob (zcode.*)
  t = t.replace(/zcode\.<[^>]*>/g, ""); // telemetry schema templates (zcode.<span>.<prop>)
  t = t.replace(/zcode\\-/g, ""); // md-escaped hyphen paths (zcode\-protocol)
  t = t.replace(/[\w$]+zcode[\w$]+/gi, "");
  t = t.replace(/mcp__[\w-]*zcode[\w-]*/gi, ""); // tool names
  t = t.replace(/^\s*name:\s*.*zcode.*$/gim, ""); // skill frontmatter
  t = t.replace(/^.*Modified by ZCode.*$/gm, ""); // Apache 4(b) attribution
  t = t.replace(/^.*(Copyright|License|licensed under).*zcode.*$/gim, ""); // legal
  if (isXml) t = t.replace(/="[^"]*zcode[^"]*"/gi, ""); // attribute values
  return t;
}

describe("repo-wide prose says Spark, not ZCode (item 32)", () => {
  it("no unprotected ZCode/zcode survives in any prose file", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of walk(REPO_ROOT)) {
      const text = readFileSync(file, "utf8");
      if (!/zcode/i.test(text)) continue;
      scanned += 1;
      const isXml = [".xml", ".xlb"].includes(extname(file).toLowerCase());
      const cleaned = stripProtected(text, isXml);
      if (/zcode/i.test(cleaned)) {
        const line = cleaned.split("\n").find((l) => /zcode/i.test(l));
        offenders.push(
          `${relative(REPO_ROOT, file)}: ${line?.trim().slice(0, 300)}`,
        );
      }
    }
    expect(scanned).toBeGreaterThan(100); // guard: the scan really walked the repo
    // Ratchet (temporary): known parked leftovers - historical old-install artifact names
    // (legacy .exe / appData paths in migration and runbook docs), vendor product pairings
    // where renaming changes meaning (legacy/Z.AI OAuth flow, vendor-paired CLI names), and
    // lines queued for per-line classification (A2 sweep, scoping doc A2-STRING-SWEEP-SCOPING.md).
    // Exact set equality: scrubbing a file REQUIRES removing it here in the same commit;
    // any NEW offender file fails this guard.
    const offenderFiles = [...new Set(offenders.map((o) => o.split(":")[0]))].sort();
    const known = new Set(KNOWN_PROSE_LEFTOVER_FILES);
    expect(offenderFiles.filter((f) => !known.has(f))).toEqual([]);
    expect(KNOWN_PROSE_LEFTOVER_FILES.filter((f) => !offenderFiles.includes(f))).toEqual([]);
  });
});

const KNOWN_PROSE_LEFTOVER_FILES = [
  "apps/spark-cli/docs/design/v2/auth-login.md", // B3: vendor pairing "ZCode/Z.AI CLI OAuth device flow" - renaming changes meaning, his call
  "apps/spark-cli/docs/design/v2/commands.md", // B3: same vendor pairing, x2 lines
  "apps/spark-cli/docs/design/v2/network-capture-debug.md", // B3: "Jcode/ZCode CLI" vendor pairing, x3 lines
];

const LOCALE_FILES = [
  "packages/ui/src/i18n/locales/en-US.ts",
];

/** Locale-specific protections: i18n keys, import lines, deep links, identifiers. */
function stripProtectedLocale(text: string): string {
  let t = text;
  t = t.replace(/^\s*import .*$/gm, ""); // import lines (module paths)
  t = t.replace(/"[A-Za-z0-9_.$-]*"\s*:/g, ""); // i18n keys
  t = t.replace(/https?:\/\/[^\s)\]"'<>]+/g, "");
  t = t.replace(/[a-z][a-z0-9+.-]*:\/\/[\w./?#&=%-]*zcode[\w./?#&=%-]*/gi, "");
  t = t.replace(/window\\?\.zcode[\w\\.*]*/g, "");
  t = t.replace(/[\w$.\/-]*zcode[._\/-][A-Za-z0-9][\w$.\/-]*/g, ""); // lowercase path glue only; sentence-ending "ZCode." and escaped-newline "ZCode\n" stay visible
  t = t.replace(/[\w$.\/-]*[.\/-]zcode[\w$.\/-]*/g, "");
  t = t.replace(/ZCODE_[A-Z0-9_]+/g, "");
  t = t.replace(/X-ZCode-[\w-]*/g, "");
  t = t.replace(/zai-org\/ZCode/g, "");
  t = t.replace(/[A-Za-z0-9_$]+zcode[A-Za-z0-9_$]+/gi, "");
  t = t.replace(/mcp__[\w-]*zcode[\w-]*/gi, "");
  return t;
}

describe("locale UI strings say Spark, not ZCode (item 32b)", () => {
  it("no unprotected ZCode/zcode survives in locale values", () => {
    const offenders: string[] = [];
    for (const rel of LOCALE_FILES) {
      const text = readFileSync(join(REPO_ROOT, rel), "utf8");
      const cleaned = stripProtectedLocale(text);
      if (/zcode/i.test(cleaned)) {
        const line = cleaned.split("\n").find((l) => /zcode/i.test(l));
        offenders.push(`${rel}: ${line?.trim().slice(0, 300)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

const CODE_EXTS = new Set([".ts", ".tsx", ".mjs", ".js", ".py", ".sh", ".kt"]);
const HASH_COMMENT = new Set([".py", ".sh"]);

/** Comment protections: URLs, glued identifiers, camelCase tokens (useSparkSessionStore,
 *  SparkIntlProvider, zcodeMobilePage, bizCode), CONST names, mcp__ tools, legal lines. */
function stripProtectedComment(text: string): string {
  let t = text;
  t = t.replace(/`[^`\n]*`/g, ""); // inline code/identifiers inside comments
  t = t.replace(/,?\s+no?t? ZCode/g, ""); // guard-intent meta phrases ("must say Spark, not ZCode")
  t = t.replace(/https?:\/\/[^\s)\]"'<>]+/g, "");
  t = t.replace(/window\\?\.zcode[\w\\.*]*/g, "");
  t = t.replace(/[\w$.\/-]*zcode[._\/-][A-Za-z0-9][\w$.\/-]*/g, ""); // lowercase path glue only; sentence-ending "ZCode." and escaped-newline "ZCode\n" stay visible
  t = t.replace(/[\w$.\/-]*[.\/-]zcode[\w$.\/-]*/g, "");
  t = t.replace(/ZCODE_[A-Z0-9_]+/g, "");
  t = t.replace(/X-ZCode-[\w-]*/g, "");
  t = t.replace(/zai-org\/ZCode/g, "");
  t = t.replace(/zcode-(?=[*）)\]\}\s])/g, ""); // bare prefix mentions ("zcode-* title glob", "deliberately without zcode-")
  t = t.replace(/[A-Za-z0-9_$]+zcode[A-Za-z0-9_$]+/gi, "");
  t = t.replace(/[A-Za-z0-9_$]+zcode\b/gi, ""); // bizCode-style field names
  t = t.replace(/zcode[A-Z][A-Za-z0-9_$]*/g, "");
  t = t.replace(/ZCode[A-Z][A-Za-z0-9_$]*/g, "");
  t = t.replace(/ZCODE[A-Z0-9_$]*/g, "");
  t = t.replace(/mcp__[\w-]*zcode[\w-]*/gi, "");
  t = t.replace(/^.*Modified by ZCode.*$/gm, "");
  t = t.replace(/^.*(Copyright|License|SPDX|licensed under).*zcode.*$/gim, "");
  return t;
}

function* fullLineComments(lines: string[], ext: string): Generator<string> {
  let inblock = false;
  for (const l of lines) {
    const s = l.trim();
    let isComment = false;
    if (inblock) {
      isComment = true;
      if (s.includes("*/")) inblock = false;
    } else if (s.startsWith("//") || s.startsWith("/*") || s.startsWith("*")) {
      isComment = true;
      if (s.startsWith("/*") && !s.includes("*/")) inblock = true;
    } else if (HASH_COMMENT.has(ext) && s.startsWith("#")) {
      isComment = true;
    }
    if (isComment) yield l;
  }
}

describe("code comments say Spark, not ZCode (item 32c)", () => {
  it("no unprotected ZCode/zcode survives in full-line comments", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of walk(REPO_ROOT, CODE_EXTS)) {
      const ext = extname(file).toLowerCase();
      const text = readFileSync(file, "utf8");
      if (!/zcode/i.test(text)) continue;
      scanned += 1;
      for (const comment of fullLineComments(text.split("\n"), ext)) {
        const cleaned = stripProtectedComment(comment);
        if (/zcode/i.test(cleaned)) {
          offenders.push(
            `${relative(REPO_ROOT, file)}: ${comment.trim().slice(0, 110)}`,
          );
          break;
        }
      }
    }
    expect(scanned).toBeGreaterThan(100); // guard: really walked code files
    expect(offenders).toEqual([]);
  });
});

const SELF_TESTS = new Set([
  "sparkRepoWideBranding.test.ts",
  "sparkPluginSkillBranding.test.ts",
]);

function findTrailingComment(line: string, marker: string): number | null {
  if (line.includes("`") || line.includes("${")) return null; // template: ambiguous
  let inS = false;
  let inD = false;
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (c === "\\" && (inS || inD)) {
      i += 2;
      continue;
    }
    if (inS) {
      if (c === "'") inS = false;
    } else if (inD) {
      if (c === '"') inD = false;
    } else {
      if (c === "'") inS = true;
      else if (c === '"') inD = true;
      else if (line.startsWith(marker, i)) {
        if (i > 0 && line[i - 1] === ":") return null; // protocol-ish
        return i;
      } else if (c === "/" && marker === "//") return null; // regex/division: skip line
    }
    i += 1;
  }
  return null;
}

describe("trailing and JSX comments say Spark, not ZCode (item 32d)", () => {
  it("no unprotected ZCode/zcode survives in trailing or JSX comments", () => {
    const offenders: string[] = [];
    for (const file of walk(REPO_ROOT, CODE_EXTS)) {
      if (SELF_TESTS.has(file.split("/").pop() ?? "")) continue;
      const ext = extname(file).toLowerCase();
      const text = readFileSync(file, "utf8");
      if (!/zcode/i.test(text)) continue;
      const marker = HASH_COMMENT.has(ext) ? "#" : "//";
      let inblock = false;
      for (const l of text.split("\n")) {
        const s = l.trim();
        let comment: string | null = null;
        if (inblock) {
          comment = l;
          if (s.includes("*/")) inblock = false;
        } else if (s.startsWith("{/*")) {
          comment = l;
          if (!s.includes("*/}")) inblock = true;
        } else if (
          s.startsWith("//") ||
          s.startsWith("/*") ||
          s.startsWith("*") ||
          (HASH_COMMENT.has(ext) && s.startsWith("#"))
        ) {
          if (s.startsWith("/*") && !s.includes("*/")) inblock = true;
          continue; // full-line comments: covered by item 32c suite
        } else {
          const idx = findTrailingComment(l, marker);
          if (idx !== null) comment = l.slice(idx);
        }
        if (comment !== null && /zcode/i.test(stripProtectedComment(comment))) {
          offenders.push(
            `${relative(REPO_ROOT, file)}: ${comment.trim().slice(0, 110)}`,
          );
          break;
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
