import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { shouldKeepSidebarOpen } from "../src/lib/sidebarAutoHideKeepOpen";

describe("v143 floating sidebar stays open only when it should", () => {
  it("a visible menu keeps it open", () => {
    expect(shouldKeepSidebarOpen({ menuVisible: true, focusVisibleInside: false, lastInputWasKeyboard: false })).toBe(true);
  });
  it("after a mouse click on the ... menu, focus-visible on the trigger does NOT pin it (the bug)", () => {
    expect(shouldKeepSidebarOpen({ menuVisible: false, focusVisibleInside: true, lastInputWasKeyboard: false })).toBe(false);
  });
  it("keyboard focus inside keeps it open", () => {
    expect(shouldKeepSidebarOpen({ menuVisible: false, focusVisibleInside: true, lastInputWasKeyboard: true })).toBe(true);
  });
  it("nothing open, no focus: it hides", () => {
    expect(shouldKeepSidebarOpen({ menuVisible: false, focusVisibleInside: false, lastInputWasKeyboard: true })).toBe(false);
  });
  it("the layout uses the helper and tracks pointerdown", () => {
    const s = readFileSync(new URL("../src/app-shell/WorkspaceShellLayout.tsx", import.meta.url), "utf8");
    expect(s).toContain("shouldKeepSidebarOpen(");
    expect(s).toContain('"pointerdown", onPointer, true');
  });
});
