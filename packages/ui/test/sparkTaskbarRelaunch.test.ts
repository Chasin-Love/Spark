import { describe, expect, it, vi } from "vitest";
import { applyWindowsTaskbarIcon } from "../../desktop/src/main/windowsTaskbarIcon.js";

const base = {
  platform: "win32",
  isPackaged: false,
  icoPath: "C:/x/build/icon.ico",
  appId: "spark.app",
  fileExists: () => true,
};

describe("Windows taskbar icon, relaunch details", () => {
  it("passes the relaunch command and display name together with the icon", () => {
    const win = { setIcon: vi.fn(), setAppDetails: vi.fn() };
    applyWindowsTaskbarIcon(win, {
      ...base,
      relaunchCommand: '"C:/x/electron.exe" "C:/x"',
      relaunchDisplayName: "Spark",
    });
    expect(win.setAppDetails).toHaveBeenCalledWith({
      appId: "spark.app",
      appIconPath: "C:/x/build/icon.ico",
      appIconIndex: 0,
      relaunchCommand: '"C:/x/electron.exe" "C:/x"',
      relaunchDisplayName: "Spark",
    });
  });

  it("never passes only one of the two (Windows would ignore both)", () => {
    const win = { setIcon: vi.fn(), setAppDetails: vi.fn() };
    applyWindowsTaskbarIcon(win, { ...base, relaunchCommand: "x" });
    applyWindowsTaskbarIcon(win, { ...base, relaunchDisplayName: "Spark" });
    for (const call of win.setAppDetails.mock.calls) {
      expect(call[0]).not.toHaveProperty("relaunchCommand");
      expect(call[0]).not.toHaveProperty("relaunchDisplayName");
    }
  });
});
