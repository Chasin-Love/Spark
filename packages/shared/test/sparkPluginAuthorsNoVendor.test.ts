import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PKG = join(__dirname, "../../../apps/spark-cli/packages");
const read = (p: string) => readFileSync(join(PKG, p), "utf8");

const MANIFESTS = [
  "android-emulator-plugin/.spark-plugin/plugin.json",
  "browser-use-plugin/.spark-plugin/plugin.json",
  "design-plugin/.spark-plugin/plugin.json",
  "design-plugin/.claude-plugin/plugin.json",
  "ios-simulator-plugin/.spark-plugin/plugin.json",
  "node-repl-host/.spark-plugin/plugin.json",
  "plugin-creator-plugin/.spark-plugin/plugin.json",
  "presentations-plugin/.spark-plugin/plugin.json",
  "restore-legacy-sessions-plugin/.spark-plugin/plugin.json",
  "skill-creator-plugin/.spark-plugin/plugin.json",
  "spreadsheets-plugin/.spark-plugin/plugin.json",
  "spark-cua-plugin/.spark-plugin/plugin.json",
  "zcode-site-plugin/.spark-plugin/plugin.json",
];
const NO_VENDOR_TEXT = [
  "documents-plugin/skills/docx/SKILL.md",
  "presentations-plugin/skills/pptx/SKILL.md",
  "spreadsheets-plugin/skills/xlsx/SKILL.md",
  "documents-plugin/skills/docx/setup.sh",
  "pdf-plugin/skills/pdf/scripts/setup.sh",
  "spreadsheets-plugin/skills/xlsx/setup.sh",
  "spreadsheets-plugin/skills/xlsx/engines/design.md",
  "spreadsheets-plugin/skills/xlsx/scenes/finance.md",
  "spreadsheets-plugin/skills/xlsx/scenes/vba.md",
  "documents-plugin/skills/docx/scripts/document.py",
];

describe("plugin manifests name Spark as author", () => {
  for (const f of MANIFESTS)
    it(f, () => {
      const json = JSON.parse(read(f));
      const author = typeof json.author === "string" ? json.author : json.author?.name;
      expect(author).toBe("Spark");
      expect(JSON.stringify(json)).not.toMatch(/z\.ai/i);
    });
});

describe("skill front matter, setup headers, docs and script defaults carry no vendor author", () => {
  for (const f of NO_VENDOR_TEXT)
    it(f, () => {
      expect(read(f)).not.toMatch(/z\.ai/i);
    });
  it("docx script defaults are Spark / S", () => {
    expect(read("documents-plugin/skills/docx/scripts/document.py")).toContain(
      'author: str = "Spark", initials: str = "S"',
    );
  });
});

describe("official plugin definitions use a Spark author with no vendor link", () => {
  const src = read("bootstrap/src/app/official-plugin-definitions.ts");
  it("ZAI_AUTHOR is Spark without a url", () => {
    expect(src).toContain('const ZAI_AUTHOR = { name: "Spark" } as const;');
  });
  it("the only z.ai text left is the gated vendor CDN", () => {
    const hits = src.split("\n").filter((l) => /z\.ai/i.test(l));
    expect(hits.every((l) => l.includes("cdn-zcode.z.ai"))).toBe(true);
  });
});
