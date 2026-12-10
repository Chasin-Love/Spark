import { describe, expect, it } from "vitest";
import {
  extractSparkFileCitationDirectives,
  projectSparkFileCitations,
} from "@/lib/sparkFileCitation";
import { projectAssistantCodeComments } from "@/lib/assistantCodeComment";

describe("29 spark-file-citation is understood next to the old name", () => {
  it("finds a citation with the new and the old name", () => {
    const a = extractSparkFileCitationDirectives('see ::spark-file-citation{path="/a/b.md"}');
    const b = extractSparkFileCitationDirectives('see ::zcode-file-citation{path="/a/b.md"}');
    expect(a.length).toBe(1);
    expect(a[0]?.path).toBe("/a/b.md");
    expect(b[0]?.path).toBe("/a/b.md");
  });
  it("hides an unfinished new-name citation while streaming", () => {
    const out = projectSparkFileCitations('hello ::spark-file-citation{path="/a', { streaming: true });
    expect(out.visibleText).toBe("hello ");
  });
  it("code comments projection treats the new name like the old one", () => {
    const o = projectAssistantCodeComments('hello ::zcode-file-citation{path="/a', { streaming: true });
    const n = projectAssistantCodeComments('hello ::spark-file-citation{path="/a', { streaming: true });
    expect(n.visibleText).toBe(o.visibleText);
  });
});

import { readFileSync } from "node:fs";
describe("29 prompts emit the neutral name", () => {
  const base = new URL("../../../apps/spark-cli/packages/", import.meta.url);
  for (const f of ["spreadsheets-plugin/skills/xlsx", "presentations-plugin/skills/pptx", "documents-plugin/skills/docx", "pdf-plugin/skills/pdf"]) {
    it(f, () => {
      const t = readFileSync(new URL(f + "/SKILL.md", base), "utf8");
      expect(t).toContain("spark-file-citation");
      expect(t).not.toContain("zcode-file-citation");
    });
  }
});
