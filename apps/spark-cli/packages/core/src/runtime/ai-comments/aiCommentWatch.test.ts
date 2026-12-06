import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { extractTriggerComments, settleTriggerComment } from "./aiCommentWatch.js";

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
