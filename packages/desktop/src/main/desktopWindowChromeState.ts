import { release as readPlatformRelease } from "node:os";
import type { DesktopWindowChromeState } from "@spark/shared";

const WINDOWS_11_FIRST_BUILD = 22000;

export function resolveMacOSMajorVersion(
  platform: NodeJS.Platform,
  platformRelease: string,
): number | null {
  if (platform !== "darwin") return null;

  const darwinMajor = Number.parseInt(platformRelease.split(".")[0] ?? "", 10);
  if (!Number.isFinite(darwinMajor)) return null;

  // From Tahoe on, the product version jumps from 15 to 26, so the old Darwin - 9 mapping no longer applies.
  return darwinMajor >= 25 ? darwinMajor + 1 : darwinMajor - 9;
}

export function supportsNativeWindowsRoundedCorners(
  platform: NodeJS.Platform,
  platformRelease: string,
): boolean {
  if (platform !== "win32") return false;

  const build = Number.parseInt(platformRelease.split(".")[2] ?? "", 10);
  return Number.isFinite(build) && build >= WINDOWS_11_FIRST_BUILD;
}

export function resolveDesktopWindowChromeState(
  isMaximized: boolean,
  platform: NodeJS.Platform = process.platform,
  platformRelease: string = readPlatformRelease(),
  overscan: DesktopWindowChromeState["overscan"] = null,
): DesktopWindowChromeState {
  return {
    isMaximized,
    overscan,
    macOSMajorVersion: resolveMacOSMajorVersion(platform, platformRelease),
    supportsNativeRoundedCorners: supportsNativeWindowsRoundedCorners(platform, platformRelease),
  };
}

const MAX_OVERSCAN_DIP = 24;

/** Hidden pixels of a maximized window on each side, measured against the display work area. Null when not applicable. */
export function measureMaximizedOverscan(
  win: {
    isMaximized(): boolean;
    getContentBounds(): { x: number; y: number; width: number; height: number };
  },
  workArea: { x: number; y: number; width: number; height: number } | null,
  platform: NodeJS.Platform = process.platform,
): DesktopWindowChromeState["overscan"] {
  if (platform !== "win32" || !workArea || !win.isMaximized()) return null;
  const b = win.getContentBounds();
  const clamp = (v: number) => Math.max(0, Math.min(MAX_OVERSCAN_DIP, Math.round(v)));
  return {
    left: clamp(workArea.x - b.x),
    top: clamp(workArea.y - b.y),
    right: clamp(b.x + b.width - (workArea.x + workArea.width)),
    bottom: clamp(b.y + b.height - (workArea.y + workArea.height)),
    contentWidth: b.width,
    contentHeight: b.height,
  };
}
