import { release } from "node:os";
import type { CuaOsSupport } from "@spark/shared";

// Promise floor = max(Helper Info.plist LSMinimumSystemVersion 12.0, SEA binary minos 11.0).
// The 2026-08 incident: without the floor check, users on older macOS only saw authorization repeatedly unresponsive
// (the true cause was LaunchServices -10825 refusing to launch the Helper).
export const CUA_MINIMUM_MACOS_VERSION = "12.0";
// The floor is linked to the upstream forge-cua helperAppBundle.ts Info.plist LSMinimumSystemVersion (12.0);
// bumping either side must sync the remaining constants.
const CUA_MINIMUM_DARWIN_MAJOR = 21; // Darwin major - 9 = macOS major（21↔12, 22↔13）

export function darwinMajorToMacosMajor(major: number): number {
  return major - 9;
}

export function resolveCuaOsSupport(
  platform = process.platform,
  darwinRelease = release(),
): CuaOsSupport {
  if (platform !== "darwin") return { kind: "not-applicable" };
  const major = Number.parseInt(darwinRelease.split(".")[0] ?? "0", 10);
  if (Number.isNaN(major)) return { kind: "supported" };
  if (major < CUA_MINIMUM_DARWIN_MAJOR) {
    return {
      kind: "macos-below-minimum",
      minimumMacOs: CUA_MINIMUM_MACOS_VERSION,
      currentMacOs: String(darwinMajorToMacosMajor(major)),
    };
  }
  return { kind: "supported" };
}
