import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// v138: the v136 slot wrapper was reverted (v136 did not fix the "..." and was reported worse).
describe("v138 three-dots button is back to the v135 shape", () => {
  it("has no v136 slot wrapper", () => {
    const s = readFileSync(resolve(__dirname, "../src/SidebarWorkspaceMenu.tsx"), "utf8");
    expect(s).not.toContain("sidebar-workspace-menu-slot");
    expect(s).toContain("[app-region:no-drag]");
  });
});
