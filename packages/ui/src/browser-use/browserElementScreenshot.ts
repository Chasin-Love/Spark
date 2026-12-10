import type { CaptureBrowserGuestPageRequest, CaptureBrowserGuestPageResult } from "@spark/shared";
import type { WebElementRect } from "@/lib/webElementContext.js";

// Pick-element-with-screenshot (docs/browser-use/2026-11-03-browser-element-screenshot-and-live-reload-spec.md).
// The renderer-side <webview>.capturePage() natively crashes the renderer, so like PNG export it is handed to main for frame capture,
// and main crops by the CSS rect and the measured "frame / CSS viewport" ratio, with DPR, Windows fractional scaling and free sizing all converted in main at one place.

/**
 * Wait two frames before reading the viewport: the picker script has removed the highlight layer before resolving, but the removed picture enters the frame only at the next composite;
 * without the wait, the screenshot carries the blue highlight box.
 */
const READ_VIEWPORT_AFTER_PAINT_SCRIPT = `new Promise((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    resolve({ width: window.innerWidth, height: window.innerHeight });
  }));
})`;

export interface BrowserElementScreenshotWebview {
  getWebContentsId(): number;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
}

function readViewport(value: unknown): { width: number; height: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const { width, height } = value as { width?: unknown; height?: unknown };
  return typeof width === "number" && typeof height === "number" && width > 0 && height > 0
    ? { width, height }
    : null;
}

export async function captureBrowserElementScreenshot({
  captureGuestPage,
  rect,
  webview,
}: {
  captureGuestPage: (
    request: CaptureBrowserGuestPageRequest,
  ) => Promise<CaptureBrowserGuestPageResult>;
  rect: WebElementRect;
  webview: BrowserElementScreenshotWebview;
}): Promise<ArrayBuffer | null> {
  const webContentsId = webview.getWebContentsId();
  if (!(webContentsId > 0)) return null;
  const viewport = readViewport(await webview.executeJavaScript(READ_VIEWPORT_AFTER_PAINT_SCRIPT));
  if (!viewport) return null;
  const result = await captureGuestPage({
    webContentsId,
    clip: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
    },
  });
  if (!result.success || !result.data) throw new Error(result.error ?? "capture_failed");
  return result.data;
}
