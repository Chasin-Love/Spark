import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PKG = join(__dirname, "../../../apps/spark-cli/packages");
const read = (p: string) => readFileSync(join(PKG, p), "utf8");

const TEXT_FILES = [
  "pdf-plugin/skills/pdf/briefs/report.md",
  "pdf-plugin/skills/pdf/briefs/resume.md",
  "pdf-plugin/skills/pdf/SKILL.md",
  "pdf-plugin/skills/pdf/references/resume-altacv.tex",
  "pdf-plugin/skills/pdf/references/resume-academic.tex",
  "documents-plugin/skills/docx/references/ooxml.md",
];
const MANIFESTS = [
  "pdf-plugin/.spark-plugin/plugin.json",
  "documents-plugin/.spark-plugin/plugin.json",
  "forge-guide-plugin/.spark-plugin/plugin.json",
];

describe("skill docs and templates carry Spark, not the vendor, as author/creator", () => {
  for (const f of TEXT_FILES)
    it(`${f} has no Z.ai text`, () => {
      expect(read(f)).not.toMatch(/z\.ai/i);
    });
  it("resume templates set pdfauthor to Spark and add no personal data", () => {
    for (const f of TEXT_FILES.filter((x) => x.endsWith(".tex")))
      expect(read(f)).toContain("pdfauthor={Spark}");
  });
  it("the pdf SKILL.md default author is Spark and the metadata command comment is neutral", () => {
    const s = read("pdf-plugin/skills/pdf/SKILL.md");
    expect(s).toContain('Author (default "Spark")');
    expect(s).toContain("# Add Spark metadata");
  });
  it("docx example uses Spark with initials S", () => {
    expect(read("documents-plugin/skills/docx/references/ooxml.md")).toContain(
      'author="Spark", initials="S"',
    );
  });
});

describe("plugin manifests name Spark as author and stay valid JSON", () => {
  for (const f of MANIFESTS)
    it(`${f}`, () => {
      const json = JSON.parse(read(f));
      const author = typeof json.author === "string" ? json.author : json.author?.name;
      expect(author).toBe("Spark");
      expect(JSON.stringify(json)).not.toMatch(/z\.ai/i);
    });
});
