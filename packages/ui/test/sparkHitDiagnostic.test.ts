import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isDiagnosticShortcut,
  predictRegionAt,
  renderRegionMap,
  type RegionEntry,
} from "../src/lib/sparkHitDiagnostic.js";

const src = (f: string) => readFileSync(resolve(__dirname, "../src", f), "utf8");
const box = (region: "drag" | "no-drag", l: number, t: number, r: number, b: number, label = region): RegionEntry => ({
  region, left: l, top: t, right: r, bottom: b, label,
});

describe("v138 hit diagnostic: Chromium region rule", () => {
  it("a later drag element over a no-drag button wins (the suspected bug)", () => {
    const entries = [box("drag", 0, 0, 300, 48), box("no-drag", 260, 10, 288, 38), box("drag", 250, 0, 300, 20)];
    expect(predictRegionAt(entries, 274, 15).final).toBe("drag");
    expect(predictRegionAt(entries, 274, 30).final).toBe("no-drag");
  });
  it("a no-drag element carves its box out of an earlier drag strip", () => {
    const entries = [box("drag", 0, 0, 300, 48), box("no-drag", 260, 10, 288, 38)];
    expect(predictRegionAt(entries, 274, 24).final).toBe("no-drag");
    expect(predictRegionAt(entries, 10, 24).final).toBe("drag");
    expect(predictRegionAt(entries, 10, 60).final).toBe("none");
  });
  it("the map draws D, . and -", () => {
    const m = renderRegionMap([box("drag", 0, 0, 4, 2), box("no-drag", 2, 0, 4, 2)], 0, 0, 6, 2, 1);
    expect(m).toBe("DD..--\nDD..--");
  });
  it("shortcut is Ctrl+Alt+Shift+H", () => {
    expect(isDiagnosticShortcut({ ctrlKey: true, altKey: true, shiftKey: true, key: "H", code: "KeyH" })).toBe(true);
    expect(isDiagnosticShortcut({ ctrlKey: true, altKey: false, shiftKey: true, key: "H", code: "KeyH" })).toBe(false);
  });
  it("is installed from the shell layout and says it is a prediction on screen", () => {
    expect(src("app-shell/WorkspaceShellLayout.tsx")).toContain("installSparkHitDiagnostic(SPARK_DELIVERY_ID)");
    expect(src("lib/sparkHitDiagnostic.ts")).toContain("A prediction, not a measurement");
  });
});

describe("v138 (c): the sidebar header strip no longer covers the dots with drag", () => {
  const s = src("project-sidebar/index.tsx");
  it("the strip itself is not a drag region; a separate grab area precedes the no-drag menu slot", () => {
    expect(s).not.toMatch(/h-12 shrink-0 items-center justify-end pr-3 \[app-region:drag\]/);
    const grab = s.indexOf('data-testid="sidebar-header-grab"');
    const slot = s.indexOf('data-testid="sidebar-menu-nodrag-slot"');
    const menu = s.indexOf("<SidebarWorkspaceMenu />");
    expect(grab).toBeGreaterThan(0);
    expect(slot).toBeGreaterThan(grab);
    expect(menu).toBeGreaterThan(slot);
    expect(s.slice(grab, slot)).toContain("[app-region:drag]");
    expect(s.slice(slot, menu)).toContain("[app-region:no-drag]");
  });
});

import { probeBand } from "../src/lib/sparkHitDiagnostic.js";
describe("v139 root cause: the auto-hide header drag strip covered the revealed sidebar", () => {
  const hdr = src("WorkspaceHeader.tsx");
  const shell = src("app-shell/WorkspaceShellLayout.tsx");
  it("header drag is switched off while the floating sidebar is revealed", () => {
    expect(hdr).toContain('dragSuppressed ? "[app-region:no-drag]" : "[app-region:drag]"');
    expect(hdr).not.toContain("overflow-hidden px-2 py-0.5 [app-region:drag]");
    expect(shell).toContain("dragSuppressed={sidebarAutoHideActive && !isSidebarVisible && sidebarHoverRevealed}");
  });
  it("replaying the real layout order: header drag (36px, later in DOM) covers the top of the sidebar button, unless suppressed", () => {
    const sidebarStrip = box("drag", 8, 8, 308, 56);
    const button = box("no-drag", 270, 19, 298, 47);
    const headerDrag = box("drag", 0, 0, 1536, 36);
    const before = [sidebarStrip, button, headerDrag];
    expect(predictRegionAt(before, 284, 25).final).toBe("drag");
    expect(predictRegionAt(before, 284, 40).final).toBe("no-drag");
    const after = [sidebarStrip, button, box("no-drag", 0, 0, 1536, 36)];
    expect(predictRegionAt(after, 284, 25).final).toBe("no-drag");
  });
  it("probe bands", () => {
    const r = { left: 0, right: 28, top: 0, bottom: 30 };
    expect(probeBand(r, 14, 3)).toBe("top");
    expect(probeBand(r, 14, 15)).toBe("middle");
    expect(probeBand(r, 14, 28)).toBe("bottom");
    expect(probeBand(r, 80, 15)).toBeNull();
  });
});
