/**
 * Minimal abstraction of the controlled view: the executor depends only on these methods, easy to unit-test with stubs (no real Electron webContents needed).
 * The real implementation is provided by browserGuestManager using the `<webview>` guest's webContents + webContents.debugger.
 */
export interface ControlledViewWebContents {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  /**
   * Execute a script in the page context and return the last expression's value (structured clone).
   * Wired by browserGuestManager to `guest.executeJavaScript(script, true)` (userGesture=true, consistent with element-picker).
   */
  executeJavaScript(script: string): Promise<unknown>;
  sendInputEvent(event: ControlledViewKeyInputEvent): void;
}

export interface ControlledViewKeyInputEvent {
  type: "keyDown" | "keyUp" | "char";
  keyCode: string;
  modifiers?: Array<"alt" | "control" | "meta" | "shift">;
}

export interface ControlledViewCdp {
  /** Pass-through of webContents.debugger.sendCommand; sessionId targets a cross-process iframe/OOPIF. */
  send(method: string, params?: unknown, sessionId?: string): Promise<unknown>;
}

export interface ControlledView {
  webContents: ControlledViewWebContents;
  cdp: ControlledViewCdp;
  /**
   * A viewport screenshot already composited by the host compositor. Only for plain screenshots without clip and not fullPage;
   * the Desktop production implementation reads the guest surface directly in the main process, avoiding CDP tiling of small surfaces on Windows.
   */
  captureViewportScreenshot?: () => Promise<string | undefined>;
  /**
   * A free-size guest's visible surface keeps the host backing scale; the screenshot target is still computed in CSS px.
   * The executor reads CDP layout metrics and validates the actual raster only when this flag is on.
   */
  normalizeScreenshotToCssPixels?: boolean;
  /**
   * High-quality downscaling capability provided by the host image engine. The core executor does not depend on Electron directly;
   * the Desktop production assembly uses nativeImage, and tests and other hosts can inject an equivalent implementation.
   */
  resizeScreenshotToCssPixels?: (
    base64Png: string,
    target: { height: number; width: number },
  ) => Promise<string | undefined> | string | undefined;
}

export interface BrowserPoint {
  cx: number;
  cy: number;
}
