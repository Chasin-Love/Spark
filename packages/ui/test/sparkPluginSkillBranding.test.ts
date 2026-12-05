// Spark item 31: model-visible bundled skill/command text must say Spark, not ZCode.
// Protected (load-bearing, never renamed): real identifiers (zcode-python,
// spark_libreoffice.py, zcode-plugins-official, zcode.json, .zcode-site.json,
// mcp__* tool names, skill `name:` frontmatter), the window.zcode bridge global,
// the vendor service name "ZCode Sites", Apache 4(b) "Modified by ZCode" notices,
// and historical references to old ACP-era Spark sessions being restored.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGES_DIR = join(__dirname, "../../../apps/spark-cli/packages");

function* walkMd(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walkMd(full);
    else if (entry.endsWith(".md")) yield full;
  }
}

/** Model-visible markdown shipped inside plugins: skills and commands dirs. */
function* modelVisibleMd(): Generator<string> {
  for (const pkg of readdirSync(PACKAGES_DIR)) {
    const pkgDir = join(PACKAGES_DIR, pkg);
    if (!statSync(pkgDir).isDirectory() || !pkg.endsWith("-plugin")) continue;
    for (const sub of ["skills", "commands"]) {
      const dir = join(pkgDir, sub);
      try {
        yield* walkMd(dir);
      } catch {
        // no such dir
      }
    }
  }
}

function stripProtected(text: string): string {
  let t = text;
  t = t.replace(/`[^`\n]*`/g, ""); // backticked code/identifiers
  t = t.replace(/[\w$./-]*zcode[_-][\w.-]*/g, ""); // real identifiers: zcode-python, spark_libreoffice.py, zcode-site, zcode_plugins...
  t = t.replace(/window\\?\.zcode[\w\\.*]*/g, ""); // real bridge global, plain or backslash-escaped
  t = t.replace(/ZCode Sites/g, ""); // vendor hosting service name
  t = t.replace(/^.*Modified by ZCode.*$/gm, ""); // Apache 4(b) attribution lines
  t = t.replace(/ACP-era ZCode/g, ""); // historical: old data really was vendor ZCode
  t = t.replace(/legacy ZCode session/g, ""); // historical
  t = t.replace(/zcode-configuration-guide/g, ""); // skill directory/name identifier
  return t;
}

describe("bundled plugin skill and command text says Spark, not ZCode", () => {
  it("no unprotected ZCode/zcode survives in model-visible plugin markdown", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of modelVisibleMd()) {
      scanned += 1;
      const cleaned = stripProtected(readFileSync(file, "utf8"));
      if (/ZCode|zcode/.test(cleaned)) {
        const line = cleaned
          .split("\n")
          .find((l) => /ZCode|zcode/.test(l));
        offenders.push(`${file}: ${line?.trim().slice(0, 120)}`);
      }
    }
    expect(scanned).toBeGreaterThan(50); // guard: the scan really covered the plugins
    expect(offenders).toEqual([]);
  });

  it("skill descriptions handed to the model name Spark", () => {
    const guide = readFileSync(
      join(
        PACKAGES_DIR,
        "zcode-guide-plugin/skills/zcode-configuration-guide/SKILL.md",
      ),
      "utf8",
    );
    expect(guide).toContain("# Spark Configuration Guide");
    const xlsxViewer = readFileSync(
      join(PACKAGES_DIR, "spreadsheets-plugin/skills/xlsx-viewer/SKILL.md"),
      "utf8",
    );
    expect(xlsxViewer).toContain("Spark Desktop local workspaces");
  });
});
