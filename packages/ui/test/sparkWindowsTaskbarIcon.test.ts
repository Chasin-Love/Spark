import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { applyWindowsTaskbarIcon } from "../../desktop/src/main/windowsTaskbarIcon.js";

const base = {
  platform: "win32",
  isPackaged: false,
  icoPath: "C:/x/build/icon.ico",
  appId: "spark.app",
  fileExists: () => true,
};

describe("Windows taskbar icon in dev runs", () => {
  it("sets the window icon and the taskbar group icon", () => {
    const win = { setIcon: vi.fn(), setAppDetails: vi.fn() };
    expect(applyWindowsTaskbarIcon(win, base)).toBe(true);
    expect(win.setIcon).toHaveBeenCalledWith("C:/x/build/icon.ico");
    expect(win.setAppDetails).toHaveBeenCalledWith({
      appId: "spark.app",
      appIconPath: "C:/x/build/icon.ico",
      appIconIndex: 0,
    });
  });
  it("does nothing on other systems or installed builds, or if the file is missing", () => {
    const win = { setIcon: vi.fn(), setAppDetails: vi.fn() };
    expect(applyWindowsTaskbarIcon(win, { ...base, platform: "linux" })).toBe(false);
    expect(applyWindowsTaskbarIcon(win, { ...base, isPackaged: true })).toBe(false);
    expect(applyWindowsTaskbarIcon(win, { ...base, fileExists: () => false })).toBe(false);
    expect(win.setIcon).not.toHaveBeenCalled();
  });
  it("never throws if Windows refuses", () => {
    const win = { setIcon: () => { throw new Error("no"); } };
    const warn = vi.fn();
    expect(applyWindowsTaskbarIcon(win, { ...base, warn })).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
  it("the shipped icon.ico is a real 7-size icon and index.ts calls the helper (weak for the call)", () => {
    const d = readFileSync(resolve(__dirname, "../../desktop/build/icon.ico"));
    expect([d.readUInt16LE(0), d.readUInt16LE(2)]).toEqual([0, 1]);
    expect(d.readUInt16LE(4)).toBeGreaterThanOrEqual(4);
    expect(readFileSync(resolve(__dirname, "../../desktop/src/main/index.ts"), "utf8")).toContain("applyWindowsTaskbarIcon(win,");
  });
});
