import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve(__dirname, "../src/v4/ConversationShareReadonlyTimeline.tsx"), "utf8");
describe("share folder names", () => {
  it("new name first, old name second", () => {
    expect(src).toContain('export const SHARE_DIR_NAMES = [".spark-share", ".forge-share"] as const;');
  });
  it("path check uses the list, not one hard-coded name", () => {
    expect(src).toContain('SHARE_DIR_NAMES as readonly string[]).includes(segments[0] ?? "")');
    expect(src).not.toContain('segments[0] !== ".forge-share"');
  });
});
