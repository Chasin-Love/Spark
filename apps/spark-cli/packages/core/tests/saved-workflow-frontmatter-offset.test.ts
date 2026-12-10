import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseSavedWorkflow,
  resolveSavedWorkflow,
  saveSavedWorkflow,
  serializeSavedWorkflow,
} from "../src/tool/handlers/saved-workflows/index.js";

// docs/dynamic-workflow/launch.md "Diagnostics in file lines": diagnostics must be reported by **file line**,
// while compilation looks at the body. The constant by which the two line numbering schemes differ can only be given by the parser - making every call site count it itself
// is exactly the standard birthplace of "the diagnostic line number does not match the file".

describe("parseSavedWorkflow — bodyLineOffset", () => {
  it("正文之前的行数 = 起始标记 + YAML + 终止行", () => {
    const source = serializeSavedWorkflow({ description: "d" }, "return 1;\n");
    const parsed = parseSavedWorkflow(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    // Header line + `description: d` + terminator line = 3.
    expect(parsed.bodyLineOffset).toBe(3);
    // The definition of the offset is this equation: body line n = file line n + offset.
    const fileLines = source.split("\n");
    expect(fileLines[parsed.bodyLineOffset]).toBe("return 1;");
  });

  it("前导空行也算进去", () => {
    const source = `\n\n${serializeSavedWorkflow({ description: "d" }, "return 1;\n")}`;
    const parsed = parseSavedWorkflow(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.bodyLineOffset).toBe(5);
    expect(source.split("\n")[parsed.bodyLineOffset]).toBe("return 1;");
  });

  it("多行 args 声明同样对得上", () => {
    const source = serializeSavedWorkflow(
      { description: "d", args: { pr: { type: "string", required: true } } },
      "const x = 1;\nreturn x;\n",
    );
    const parsed = parseSavedWorkflow(source);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(source.split("\n")[parsed.bodyLineOffset]).toBe("const x = 1;");
    expect(source.split("\n")[parsed.bodyLineOffset + 1]).toBe("return x;");
  });
});

describe("resolveSavedWorkflow — source / bodyLineOffset", () => {
  it("带回文件原文（草稿拷贝拿的就是它）与偏移", () => {
    const cwd = mkdtempSync(join(tmpdir(), "dwf-frontmatter-"));
    try {
      const { path } = saveSavedWorkflow({
        cwd,
        name: "nightly",
        meta: { description: "d" },
        script: "return 1;\n",
      });
      const found = resolveSavedWorkflow({ cwd, name: "nightly" });
      expect(found.ok).toBe(true);
      if (!found.ok) return;
      expect(found.path).toBe(path);
      // Original text = metadata block + body, byte for byte; re-serializing would make hand-written YAML formatting drift in the copy.
      expect(found.source).toBe(serializeSavedWorkflow({ description: "d" }, "return 1;\n"));
      expect(found.source.split("\n")[found.bodyLineOffset]).toBe("return 1;");
    } finally {
      rmSync(cwd, { force: true, recursive: true });
    }
  });
});
