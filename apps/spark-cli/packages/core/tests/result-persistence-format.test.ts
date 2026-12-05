import { describe, expect, it } from "vitest";
import { truncateMiddleForModel } from "../src/tool/result-persistence-format.js";

const HEAD_CHARS = 5_000;
const TAIL_CHARS = 5_000;
const marker = (count: string) => `\n\n... [${count} characters truncated] ...\n\n`;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe("truncateMiddleForModel", () => {
  it("keeps text within the limit plus slack unchanged", () => {
    const text = "x".repeat(10_000 + 1_024);
    expect(truncateMiddleForModel(text)).toBe(text);
  });

  it("adds the recorded counts of nested truncation markers to the new count", () => {
    const head = "h".repeat(HEAD_CHARS);
    const tail = "t".repeat(TAIL_CHARS);
    const first = marker("300");
    const second = marker("4500");
    const text = `${head}${"m".repeat(1_000)}${first}${"m".repeat(500)}${second}${"m".repeat(500)}${tail}`;

    // The cut-away middle section already has two truncation notes: the number accumulates by the original character counts they recorded, reflecting the original length.
    const removed = text.length - HEAD_CHARS - TAIL_CHARS;
    const expected = removed - first.length - second.length + 300 + 4_500;
    expect(truncateMiddleForModel(text)).toBe(
      `${head}\n\n... [${expected} characters truncated] ...\n\n${tail}`,
    );
  });

  it("does not trust markers whose count is too long or shorter than the marker itself", () => {
    const head = "h".repeat(HEAD_CHARS);
    const tail = "t".repeat(TAIL_CHARS);
    // A 16-digit number is beyond the trusted range; 5 is smaller than the length of the note itself; both are counted as ordinary text.
    const text = `${head}${"m".repeat(1_000)}${marker("1234567890123456")}${marker("5")}${"m".repeat(1_000)}${tail}`;

    const removed = text.length - HEAD_CHARS - TAIL_CHARS;
    expect(truncateMiddleForModel(text)).toBe(
      `${head}\n\n... [${removed} characters truncated] ...\n\n${tail}`,
    );
  });

  it("drops half surrogate pairs at both cut points", () => {
    // The head cut point falls in the middle of 😀, and the tail cut point in the middle of 🎉: both half characters are discarded, and no lone surrogate is produced.
    const head = `${"h".repeat(HEAD_CHARS - 1)}😀`;
    const tail = `🎉${"t".repeat(TAIL_CHARS - 1)}`;
    const text = `${head}${"m".repeat(2_000)}${tail}`;

    const result = truncateMiddleForModel(text);

    expect(LONE_SURROGATE.test(result)).toBe(false);
    expect(result.startsWith(`${"h".repeat(HEAD_CHARS - 1)}\n\n... [`)).toBe(true);
    expect(result.endsWith(`] ...\n\n${"t".repeat(TAIL_CHARS - 1)}`)).toBe(true);
    const removed = text.length - (HEAD_CHARS - 1) - (TAIL_CHARS - 1);
    expect(result).toContain(`[${removed} characters truncated]`);
  });
});
