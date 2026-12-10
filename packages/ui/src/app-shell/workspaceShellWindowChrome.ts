interface WorkspaceShellWindowChromeOptions {
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isLinuxDesktop?: boolean;
  macOSMajorVersion?: number | null;
  isWindowsMaximized: boolean;
  supportsNativeRoundedCorners: boolean | null;
}

type WorkspaceShellPlatformRadiusOptions = Pick<
  WorkspaceShellWindowChromeOptions,
  "isMacDesktop" | "isWindowsDesktop" | "isLinuxDesktop" | "macOSMajorVersion"
>;

export function resolveWorkspaceShellPanelRadiusPx({
  isMacDesktop,
  isWindowsDesktop,
  macOSMajorVersion,
}: WorkspaceShellPlatformRadiusOptions): number {
  // Spark Zen bezel step 1: 8 px (Zen uses a 7 px base radius with an 8 px gap), matching the 8 px frame and the Windows 11 window corner.
  if (isWindowsDesktop) return 8;
  // Ignoring the macOS version would make Sequoia's inner 12px rounding clash with the native window's small rounding.
  // Keep the 4px outer margin; old systems and unknown versions use 6px, and only a positively identified Tahoe 26+ uses 12px.
  if (isMacDesktop) return (macOSMajorVersion ?? 0) >= 26 ? 12 : 6;
  return 12;
}

export function resolveWorkspaceShellResizeHandleInsetPx(
  options: WorkspaceShellPlatformRadiusOptions,
): number {
  return resolveWorkspaceShellPanelRadiusPx(options) + (options.isWindowsDesktop ? 8 : 4);
}

export function resolveWorkspaceShellWindowChromeClass({
  isMacDesktop,
  isWindowsDesktop,
  isLinuxDesktop,
  macOSMajorVersion,
  supportsNativeRoundedCorners,
}: WorkspaceShellWindowChromeOptions): string {
  // Linux uses xl consistently with the settings page; the panel already has its own margin and does not serve as the system window's outer edge.
  if (isLinuxDesktop) return "rounded-xl border border-border";
  if (!isWindowsDesktop) {
    const radius = resolveWorkspaceShellPanelRadiusPx({ isMacDesktop, macOSMajorVersion });
    return radius === 6 ? "rounded-md border border-border" : "rounded-xl border border-border";
  }

  if (supportsNativeRoundedCorners === null) {
    // When the bridge is unavailable or the first query has not completed, "unknown" must not be interpreted directly as Windows 10.
    // Keep the pre-change styling, avoiding Win11 permanently degrading to a square-corner look on the failure path.
    return "rounded-[8px] border border-border";
  }

  if (!supportsNativeRoundedCorners) {
    // Drawing the right-side rounding uniformly by Windows platform would fake a window outline on Windows 10,
    // which does not support native rounding. Only straighten the right outer corners; the panel's original three weak borders must not be deleted in passing.
    return "rounded-l-[8px] border border-border";
  }

  // The old maximized rule treated the panel as the system window's outer edge, clearing the rounding and the three borders.
  // The panel now has its own platform margin, and maximized state must also keep the full rounding and borders.
  // Writing pixel rounding directly would bypass the design token; the Windows panel reuses rounded-md (6px by default).
  return "rounded-[8px] border border-border";
}
