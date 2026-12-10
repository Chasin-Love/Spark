// Spark item 31: model-visible bundled skill/command text must say Spark, not Forge.
// Protected (load-bearing, never renamed): real identifiers (forge-python,
// spark_libreoffice.py, spark-plugins-official, forge.json, .forge-site.json,
// mcp__* tool names, skill `name:` frontmatter), the window.spark bridge global,
// the vendor service name "Forge Sites", Apache 4(b) "Modified by Forge" notices,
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
  t = t.replace(/[\w$./-]*forge[_-][\w.-]*/g, ""); // real identifiers: forge-python, spark_libreoffice.py, forge-site, forge_plugins...
  t = t.replace(/window\\?\.forge[\w\\.*]*/g, ""); // real bridge global, plain or backslash-escaped
  t = t.replace(/Forge Sites/g, ""); // vendor hosting service name
  t = t.replace(/^.*Modified by Forge.*$/gm, ""); // Apache 4(b) attribution lines
  t = t.replace(/ACP-era Forge/g, ""); // historical: old data really was vendor Forge
  t = t.replace(/legacy Forge session/g, ""); // historical
  t = t.replace(/forge-configuration-guide/g, ""); // skill directory/name identifier
  return t;
}

describe("bundled plugin skill and command text says Spark, not Forge", () => {
  it("no unprotected Forge/forge survives in model-visible plugin markdown", () => {
    const offenders: string[] = [];
    let scanned = 0;
    for (const file of modelVisibleMd()) {
      scanned += 1;
      const cleaned = stripProtected(readFileSync(file, "utf8"));
      if (/Forge|forge/.test(cleaned)) {
        const line = cleaned
          .split("\n")
          .find((l) => /Forge|forge/.test(l));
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
        "forge-guide-plugin/skills/forge-configuration-guide/SKILL.md",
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
