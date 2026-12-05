import { describe, expect, it } from "vitest";
import { measureMaximizedOverscan } from "../src/main/desktopWindowChromeState.js";

const work = { x: 0, y: 0, width: 1600, height: 860 };
const win = (maximized: boolean, b: { x: number; y: number; width: number; height: number }) => ({
  isMaximized: () => maximized,
  getContentBounds: () => b,
});

describe("maximized Windows overscan", () => {
  it("measures the hidden pixels on every side", () => {
    const o = measureMaximizedOverscan(win(true, { x: -8, y: -8, width: 1616, height: 876 }), work, "win32");
    expect(o).toMatchObject({ left: 8, top: 8, right: 8, bottom: 8, contentWidth: 1616, contentHeight: 876 });
  });
  it("is zero when the window sits exactly in the work area", () => {
    const o = measureMaximizedOverscan(win(true, { ...work }), work, "win32");
    expect(o).toMatchObject({ left: 0, top: 0, right: 0, bottom: 0 });
  });
  it("is null when not maximized or not Windows", () => {
    expect(measureMaximizedOverscan(win(false, { ...work }), work, "win32")).toBeNull();
    expect(measureMaximizedOverscan(win(true, { ...work }), work, "linux")).toBeNull();
    expect(measureMaximizedOverscan(win(true, { ...work }), null, "win32")).toBeNull();
  });
  it("caps an absurd value", () => {
    const o = measureMaximizedOverscan(win(true, { x: -500, y: 0, width: 2100, height: 860 }), work, "win32");
    expect(o?.left).toBe(24);
  });
});
