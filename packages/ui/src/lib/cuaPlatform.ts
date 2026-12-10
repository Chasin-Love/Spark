import type { IPlatformService } from "@spark/shared";

// Only macOS has TCC permissions, authorization guidance and Helper state polling; a Windows local desktop reuses only the
// zcode-cua plugin master switch and reads neither TCC nor Helper state. Linux, plain Web and phone remote control show no computer-control settings.
// So the permission dialog, the precheck and the Helper state polling must all first judge that the local side is a macOS desktop.
// Judged by navigator.userAgent, with iOS explicitly excluded (the iPhone/iPad UA contains the Macintosh substring).
//
// Changed from a module-level constant to a lazy function. The constant was evaluated at module import time, so UA-branching unit tests
// could not cover multiple platforms in one process (changing navigator.userAgent does nothing to an already-evaluated constant). Runtime behavior is equivalent:
// in a real environment the UA does not change midway.
function isMacOsDesktopUserAgent(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Macintosh|Mac OS X/.test(navigator.userAgent) &&
    !/iPhone|iPad|iPod/.test(navigator.userAgent)
  );
}

function isWindowsDesktopUserAgent(): boolean {
  return typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);
}

/**
 * The real platform capability gate of the CUA permission UI.
 *
 * Looking only at the UA would misjudge macOS Safari/Web as a desktop and open a permission dialog that can run no local IPC.
 * The desktop preload injects the onboarding methods only when that capability is present, so UA + capability must both hold.
 */
export function supportsLocalMacCuaPermissionOnboarding(
  platform: Pick<IPlatformService, "openCuaPermissionOnboarding"> | null | undefined,
): boolean {
  return isMacOsDesktopUserAgent() && typeof platform?.openCuaPermissionOnboarding === "function";
}

/**
 * The CUA capability gate of a Windows local desktop (symmetric with the mac gate above).
 *
 * Windows has no TCC and reads no Helper permissions, so openCuaPermissionOnboarding cannot be the capability criterion;
 * executeDesktopCommand is used instead — it is injected only by the desktop preload and rules out plain browsers on Windows.
 */
export function supportsLocalWindowsCuaEntry(
  platform: Pick<IPlatformService, "executeDesktopCommand"> | null | undefined,
): boolean {
  return isWindowsDesktopUserAgent() && typeof platform?.executeDesktopCommand === "function";
}
