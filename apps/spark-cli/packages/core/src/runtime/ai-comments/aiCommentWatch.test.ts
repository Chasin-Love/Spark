import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AI_COMMENT_WATCH_EXTENSIONS, extractTriggerComments, settleTriggerComment } from "./aiCommentWatch.js";

describe("extractTriggerComments", () => {
  it("finds AI! and AI? line comments with their text and line number", () => {
    const content = [
      "const a = 1;",
      "// rename this to total AI!",
      "  // why twice? AI?",
      "const b = 2; // inline marker AI!",
    ].join("\n");
    const found = extractTriggerComments(content);
    expect(found).toHaveLength(3);
    expect(found[0]).toMatchObject({ line: 2, kind: "act", text: "rename this to total" });
    expect(found[1]).toMatchObject({ line: 3, kind: "answer", text: "why twice?" });
    expect(found[2]).toMatchObject({ line: 4, kind: "act", text: "inline marker" });
  });

  it("ignores settled AI. comments, non-trigger comments and block comments", () => {
    const content = [
      "// already done AI.",
      "// AILMENTS are not triggers",
      "/* block AI! */",
      "// no marker here",
    ].join("\n");
    expect(extractTriggerComments(content)).toHaveLength(0);
  });

  it("keeps keys stable for snapshot diffing", () => {
    const content = "// do it AI!\n";
    const first = extractTriggerComments(content);
    const second = extractTriggerComments(content);
    expect(first[0].key).toBe(second[0].key);
  });

  it("reads # comments in python, shell and yaml, and keeps the marker rule", () => {
    const py = extractTriggerComments("x = 1\n# rename this AI!\n# why? AI?\n", ".py");
    expect(py).toMatchObject([
      { line: 2, kind: "act", text: "rename this" },
      { line: 3, kind: "answer", text: "why?" },
    ]);
    expect(extractTriggerComments("# fix it AI!\n", ".sh")).toHaveLength(1);
    expect(extractTriggerComments("key: value # fix it AI!\n", ".yaml")).toHaveLength(1);
    // A # comment in a .ts file is not a comment at all there.
    expect(extractTriggerComments("# fix it AI!\n", ".ts")).toHaveLength(0);
  });

  it("reads -- comments in sql and lua, and ; comments in ini", () => {
    expect(extractTriggerComments("select 1; -- fix this AI!\n", ".sql")).toMatchObject([{ kind: "act", text: "fix this" }]);
    expect(extractTriggerComments("-- what does this return? AI?\n", ".lua")).toHaveLength(1);
    expect(extractTriggerComments("[section] ; fix it AI!\n", ".ini")).toMatchObject([{ kind: "act", text: "fix it" }]);
  });

  it("reads one-line block comments in css and markup, and never a multi-line block", () => {
    expect(extractTriggerComments("/* center this AI! */\n", ".css")).toMatchObject([{ kind: "act", text: "center this" }]);
    expect(extractTriggerComments("<!-- fix the title AI? -->\n", ".html")).toMatchObject([{ kind: "answer", text: "fix the title" }]);
    expect(extractTriggerComments("<p>x</p> <!-- fix it AI! -->\n", ".vue")).toHaveLength(1);
    // A block that spans two lines never fires.
    expect(extractTriggerComments("/* fix it\n   AI! */\n", ".css")).toHaveLength(0);
    // A // trigger in a .css file is not a comment there.
    expect(extractTriggerComments("// fix it AI!\n", ".css")).toHaveLength(0);
  });

  it("reads // in the wider C-family and php takes both // and #", () => {
    for (const ext of [".go", ".rs", ".java", ".cs", ".swift", ".kt", ".cpp"]) {
      expect(extractTriggerComments("// fix it AI!\n", ext), ext).toHaveLength(1);
    }
    expect(extractTriggerComments("// fix it AI!\n", ".php")).toHaveLength(1);
    expect(extractTriggerComments("# fix it AI!\n", ".php")).toHaveLength(1);
  });

  it("declares the full supported type list, GDScript uses #", () => {
    expect(AI_COMMENT_WATCH_EXTENSIONS).toContain(".gd");
    expect(extractTriggerComments("# fix it AI!\n", ".gd")).toHaveLength(1);
    expect(AI_COMMENT_WATCH_EXTENSIONS.length).toBeGreaterThanOrEqual(40);
    for (const ext of AI_COMMENT_WATCH_EXTENSIONS) expect(ext).toMatch(/^\.[a-z0-9]+$/);
  });
});

describe("settleTriggerComment", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "aiwatch-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("rewrites AI! to AI. on the given line only", async () => {
    const file = join(dir, "a.ts");
    await writeFile(file, "// one AI!\n// two AI?\n", "utf8");
    expect(await settleTriggerComment(file, 1)).toBe(true);
    expect(await readFile(file, "utf8")).toBe("// one AI.\n// two AI?\n");
  });

  it("returns false for a missing file and never throws", async () => {
    expect(await settleTriggerComment(join(dir, "gone.ts"), 3)).toBe(false);
  });
});
