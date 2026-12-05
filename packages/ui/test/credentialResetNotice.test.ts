import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("item 6 (A): automatic credential reset tells the user", () => {
  it("shows a non-blocking notice when the store is reset, and names the backup", () => {
    const s = readFileSync(join(__dirname, "../../desktop/src/main/index.ts"), "utf8");
    const i = s.indexOf('if (status === "reset") {');
    expect(i).toBeGreaterThan(0);
    const block = s.slice(i, i + 1200);
    expect(block).toContain("dialog");
    expect(block).toContain("showMessageBox(");
    expect(block).not.toContain("showMessageBoxSync");
    expect(block).toContain("key-unavailable");
  });
});
