import { describe, expect, it } from "vitest";
import { countExportable, exportFileName, rowsToMarkdown } from "../src/lib/conversationExport";
describe("chat export", () => {
  const rows = [
    { kind: "userInput", origin: "realUser", text: "Why does it crash?" },
    { kind: "reasoning", text: "thinking..." },
    { kind: "toolCall", text: "ls" },
    { kind: "assistantText", text: "Because of X." },
    { kind: "userInput", origin: "synthetic", text: "system note" },
    { kind: "assistantText", text: "   " },
  ];
  it("keeps only the person and assistant words, in order", () => {
    const md = rowsToMarkdown(rows, "Bug chat", new Date("2026-12-05T01:00:00Z"));
    expect(md).toContain("# Bug chat");
    expect(md.indexOf("## You")).toBeLessThan(md.indexOf("## Assistant"));
    expect(md).toContain("Why does it crash?");
    expect(md).toContain("Because of X.");
    expect(md).not.toContain("thinking");
    expect(md).not.toContain("system note");
    expect(md).toContain("2026-12-05 01:00 UTC");
  });
  it("counts and handles an empty chat", () => {
    expect(countExportable(rows)).toBe(2);
    expect(rowsToMarkdown([], "", new Date())).toContain("No messages to export");
  });
  it("makes a safe file name", () => {
    expect(exportFileName(new Date(2026, 11, 5, 1, 7))).toBe("spark-chat-2026-12-05-0107.md");
  });
});
