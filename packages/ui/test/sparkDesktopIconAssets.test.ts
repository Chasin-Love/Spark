import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

// Guard for 7az42: the desktop window/taskbar icon code (windowsTaskbarIcon.ts, index.ts)
// points at packages/desktop/build/icon*. The Spark-branded assets were created in the
// rebrand but must actually be present in the shipped tree, or dev runs fall back to the
// Electron atom icon. Pin the key assets by sha256 so a silent revert to vendor art fails.

function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const PINNED: Record<string, string> = {
  // icon.ico carries his chosen yin-yang logo (v12); the pin follows the current bytes.
  // The guard's purpose stands: a silent revert to vendor art still fails here.
  "packages/desktop/build/icon.ico":
    "9c87eff620585bed379669b21d527e8dca32cdcd2ff386c5cd1c381e1cb649c9",
  "packages/desktop/build/icon.png":
    "d6faf4294ae028c9974f69c6e1c029abc19e0508968d83de99c071ffa2c80f17",
  "packages/desktop/build/icon_windows.png":
    "d6faf4294ae028c9974f69c6e1c029abc19e0508968d83de99c071ffa2c80f17",
};

const MUST_EXIST = [
  "packages/desktop/build/icons/512x512.png",
  "packages/desktop/build/icons/256x256.png",
  "packages/desktop/build/icons/128x128.png",
  "packages/desktop/build/icons/64x64.png",
  "packages/desktop/build/icons/48x48.png",
  "packages/desktop/build/icons/32x32.png",
  "packages/desktop/build/icons/24x24.png",
  "packages/desktop/build/icons/16x16.png",
  "packages/desktop/build/icons/1024x1024.png",
  "packages/desktop/build/icon.icns",
  "packages/desktop/build/icon_installer.ico",
  "packages/desktop/build/icon_installer.png",
  "packages/desktop/build/icon_installer.icns",
];

describe("spark desktop icon assets", () => {
  it("key Spark icon assets are present with their pinned bytes", () => {
    for (const [path, expected] of Object.entries(PINNED)) {
      expect(existsSync(path), `${path} missing`).toBe(true);
      expect(sha256(path), `${path} bytes changed`).toBe(expected);
    }
  });

  it("every size variant needed by the window, installer and Linux integration exists", () => {
    for (const path of MUST_EXIST) {
      expect(existsSync(path), `${path} missing`).toBe(true);
    }
  });
});
