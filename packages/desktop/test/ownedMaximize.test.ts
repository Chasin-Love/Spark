import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  dropOwnedMaximize,
  enterOwnedMaximize,
  installOwnedMaximize,
  isOwnedMaximized,
  leaveOwnedMaximize,
  refitOwnedMaximize,
  toggleOwnedMaximize,
} from "../src/main/desktopOwnedMaximize.js";

type R = { x: number; y: number; width: number; height: number };
const WORK: R = { x: 0, y: 0, width: 1600, height: 860 };

function fakeWindow(start: R) {
  const em = new EventEmitter() as EventEmitter & Record<string, unknown>;
  let bounds = { ...start };
  let nativeMax = false;
  let normal = { ...start };
  em.getBounds = () => ({ ...bounds });
  em.setBounds = (b: R) => {
    bounds = { ...b };
  };
  em.getNormalBounds = () => ({ ...normal });
  em.isDestroyed = () => false;
  em.isMaximized = () => nativeMax;
  em.unmaximize = () => {
    nativeMax = false;
    bounds = { ...normal };
    em.emit("unmaximize");
  };
  // what the OS does on a native maximize: remembers normal bounds, sits 8px outside the work area
  em.osMaximize = () => {
    normal = { ...bounds };
    nativeMax = true;
    bounds = { x: -8, y: -8, width: WORK.width + 16, height: WORK.height + 16 };
    em.emit("maximize");
  };
  return em as never as import("electron").BrowserWindow & { osMaximize(): void };
}
const workAreaOf = () => ({ ...WORK });

describe("owned maximize (Windows frame fix)", () => {
  it("toggle maximizes to exactly the work area, with no hidden pixels, and restores", () => {
    const win = fakeWindow({ x: 100, y: 80, width: 1200, height: 800 });
    expect(toggleOwnedMaximize(win, workAreaOf)).toBe(true);
    expect(win.getBounds()).toEqual(WORK);
    expect(isOwnedMaximized(win)).toBe(true);
    expect(toggleOwnedMaximize(win, workAreaOf)).toBe(true);
    expect(win.getBounds()).toEqual({ x: 100, y: 80, width: 1200, height: 800 });
    expect(isOwnedMaximized(win)).toBe(false);
  });
  it("turns an OS maximize (button, double-click, Win+Up) into the owned bounds", () => {
    const win = fakeWindow({ x: 100, y: 80, width: 1200, height: 800 });
    installOwnedMaximize(win, workAreaOf);
    win.osMaximize();
    expect(win.getBounds()).toEqual(WORK); // not x:-8
    expect(win.isMaximized()).toBe(false);
    expect(isOwnedMaximized(win)).toBe(true);
    leaveOwnedMaximize(win);
    expect(win.getBounds()).toEqual({ x: 100, y: 80, width: 1200, height: 800 });
  });
  it("a manual drag or resize ends the maximized state", () => {
    const win = fakeWindow({ x: 100, y: 80, width: 1200, height: 800 });
    installOwnedMaximize(win, workAreaOf);
    enterOwnedMaximize(win, workAreaOf);
    win.emit("will-resize");
    expect(isOwnedMaximized(win)).toBe(false);
    enterOwnedMaximize(win, workAreaOf);
    dropOwnedMaximize(win);
    expect(isOwnedMaximized(win)).toBe(false);
  });
  it("refits when the work area changes (taskbar moved)", () => {
    const win = fakeWindow({ x: 0, y: 0, width: 1200, height: 800 });
    let work = { ...WORK };
    enterOwnedMaximize(win, () => ({ ...work }));
    work = { x: 0, y: 0, width: 1600, height: 820 };
    refitOwnedMaximize(win);
    expect(win.getBounds()).toEqual(work);
  });
  it("reports maximized to the UI events", () => {
    const win = fakeWindow({ x: 0, y: 0, width: 1200, height: 800 });
    const seen: string[] = [];
    win.on("maximize", () => seen.push("max"));
    win.on("unmaximize", () => seen.push("unmax"));
    enterOwnedMaximize(win, workAreaOf);
    leaveOwnedMaximize(win);
    expect(seen).toEqual(["max", "unmax"]);
  });
});

describe("item 27: maximize that ends a drag waits for the OS", () => {
  it("does not touch the window until moved or the timeout", async () => {
    vi.useFakeTimers();
    const win = fakeWindow({ x: 100, y: 100, width: 800, height: 600 });
    installOwnedMaximize(win, workAreaOf);
    win.emit("will-move");
    win.osMaximize();
    expect(isOwnedMaximized(win)).toBe(false);
    win.emit("moved");
    vi.advanceTimersByTime(60);
    expect(isOwnedMaximized(win)).toBe(true);
    vi.useRealTimers();
  });
});
