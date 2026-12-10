type AppBadgeSetter = (count: number) => void;

export function parseWindowUnreadCount(payload: unknown): number | null {
  if (typeof payload !== "number" || !Number.isInteger(payload) || payload < 0) {
    return null;
  }

  return payload;
}

// The unread counts windows report are unified as the "global authoritative tree count" (same source as the sidebar blue dot), not a window-private value:
// with multiple windows all reporting the same number, take max instead of summing, avoiding badge doubling when multiple main windows open up later.
export function maxWindowUnreadCounts(windowUnreadCountMap: ReadonlyMap<number, number>): number {
  let maxUnreadCount = 0;

  for (const unreadCount of windowUnreadCountMap.values()) {
    maxUnreadCount = Math.max(maxUnreadCount, unreadCount);
  }

  return maxUnreadCount;
}

// App-level badge: macOS Dock / Linux LauncherEntry. Spec: docs/desktop/windows-taskbar-unread-badge.md
export function supportsAppUnreadBadge(platform: NodeJS.Platform): boolean {
  return platform === "darwin" || platform === "linux";
}

// Windows' app.setBadgeCount is a no-op; the taskbar badge goes through the window-level overlay (setOverlayIcon).
export function supportsWindowOverlayBadge(platform: NodeJS.Platform): boolean {
  return platform === "win32";
}

// The taskbar overlay image is drawn by the main process itself and accepts only string text; 0 returns null to remove the badge.
export function resolveBadgeOverlayLabel(totalUnreadCount: number): string | null {
  if (!Number.isInteger(totalUnreadCount) || totalUnreadCount <= 0) {
    return null;
  }

  return totalUnreadCount > 9 ? "9+" : String(totalUnreadCount);
}

export function syncUnreadBadgeForPlatform(options: {
  platform: NodeJS.Platform;
  totalUnreadCount: number;
  setBadgeCount: AppBadgeSetter;
  applyOverlay: (label: string | null) => void;
}): void {
  if (supportsAppUnreadBadge(options.platform)) {
    options.setBadgeCount(options.totalUnreadCount);
    return;
  }

  if (supportsWindowOverlayBadge(options.platform)) {
    options.applyOverlay(resolveBadgeOverlayLabel(options.totalUnreadCount));
  }
}

// ---- Windows taskbar overlay badge image (pure pixel rendering, no electron dependency, easy to unit-test) ----
// Historical note: the overlay once drew a numeric bubble (5x7 dot-matrix font); in 2026-10 it switched to a pure red dot and numeric rendering
// has had no consumer since, so the font and anchor parameters were deleted together; the count goes only into the accessibility description.

const BADGE_CIRCLE_COLOR = { red: 229, green: 57, blue: 53 } as const;

export interface AntialiasedDotOptions {
  size: number;
  centerX: number;
  centerY: number;
  radius: number;
  supersample?: number;
}

/** A 4x-supersampled pure-red premultiplied BGRA dot; for the taskbar overlay. */
export function renderAntialiasedStatusDotPixels(options: AntialiasedDotOptions): Uint8Array {
  const supersample = options.supersample ?? 4;
  const pixels = new Uint8Array(options.size * options.size * 4);
  const samplesPerPixel = supersample * supersample;

  for (let y = 0; y < options.size; y += 1) {
    for (let x = 0; x < options.size; x += 1) {
      let coveredSamples = 0;
      for (let sy = 0; sy < supersample; sy += 1) {
        for (let sx = 0; sx < supersample; sx += 1) {
          const sampleX = x + (sx + 0.5) / supersample;
          const sampleY = y + (sy + 0.5) / supersample;
          const dx = sampleX - options.centerX;
          const dy = sampleY - options.centerY;
          if (dx * dx + dy * dy <= options.radius * options.radius) coveredSamples += 1;
        }
      }

      if (coveredSamples === 0) continue;
      const coverage = coveredSamples / samplesPerPixel;
      const offset = (y * options.size + x) * 4;
      // Premultiplied alpha: anti-aliased edges keep the same red, never blending with the background into white or dirty edges.
      pixels[offset] = Math.round(BADGE_CIRCLE_COLOR.blue * coverage);
      pixels[offset + 1] = Math.round(BADGE_CIRCLE_COLOR.green * coverage);
      pixels[offset + 2] = Math.round(BADGE_CIRCLE_COLOR.red * coverage);
      pixels[offset + 3] = Math.round(coverage * 255);
    }
  }

  return pixels;
}

/**
 * The Windows taskbar overlay always shows 16x16. Handing a hard-edged 32px circle to the Shell for scaling produces
 * blur/notches; here we supersample at the target size, generating a pure-red, anti-aliased premultiplied BGRA dot.
 * scale=1 yields the native 16px representation, scale=2 the 32px high-DPI representation.
 */
export type TaskbarOverlayLayout = "windows-10" | "windows-11";

export function renderTaskbarStatusDotPixels(
  scale: 1 | 2 = 1,
  layout: TaskbarOverlayLayout = "windows-11",
): Uint8Array {
  // Two generations of Windows Shell land a 16x16 overlay differently on the taskbar:
  // Win10 needs bottom-right anchoring inside the canvas; Win11 already places the whole overlay at the icon corner and needs in-canvas centering,
  // otherwise a double offset forms. No fixed circle center can match both taskbar generations.
  const center = layout === "windows-10" ? 11.25 : 8;
  return renderAntialiasedStatusDotPixels({
    size: 16 * scale,
    centerX: center * scale,
    centerY: center * scale,
    radius: 3.5 * scale,
  });
}

// Require only the "window with a taskbar button" capability, making fake windows easy to inject in unit tests;
// setting an overlay on skipTaskbar windows (the CUA indicator etc.) has no side effects, so they need no one-by-one exclusion.
export type TaskbarOverlayWindow = {
  isDestroyed(): boolean;
  setOverlayIcon(overlay: unknown, description: string): void;
};

export function applyTaskbarOverlayToWindows(options: {
  label: string | null;
  windows: Iterable<TaskbarOverlayWindow>;
  badgeImageForLabel: (label: string) => unknown;
}): void {
  const image = options.label ? options.badgeImageForLabel(options.label) : null;
  const description = options.label ? `${options.label} unread tasks` : "";

  for (const win of options.windows) {
    if (win.isDestroyed()) {
      continue;
    }

    win.setOverlayIcon(image, description);
  }
}

// The badge changes only on task completion/viewing, at event-level frequency; badge images are cached by label to avoid repeated rendering.
// The electron side (BrowserWindow.getAllWindows / nativeImage.createFromBitmap) is injected by desktopWindowLifecycle.
export function createWindowsTaskbarOverlayApplier(deps: {
  getAllWindows: () => Iterable<TaskbarOverlayWindow>;
  createBadgeImage: (label: string) => unknown;
}): (label: string | null) => void {
  const badgeImageCache = new Map<string, unknown>();

  return (label) => {
    applyTaskbarOverlayToWindows({
      label,
      windows: deps.getAllWindows(),
      badgeImageForLabel: (cachedLabel) => {
        const cachedImage = badgeImageCache.get(cachedLabel);
        if (cachedImage) {
          return cachedImage;
        }

        const image = deps.createBadgeImage(cachedLabel);
        badgeImageCache.set(cachedLabel, image);
        return image;
      },
    });
  };
}
