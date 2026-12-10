/* eslint-disable max-lines -- desktop window chrome, webview security policy and popup routing share one BrowserWindow lifecycle context. */
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, screen, shell } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type {
  ContextMenuParams,
  DownloadItem,
  Event,
  Input,
  MenuItemConstructorOptions,
  WebContents,
  WindowOpenHandlerResponse,
} from "electron";
import type { DesktopTitleBarTheme, Locale } from "@spark/shared";
import {
  DEFAULT_LOCALE,
  desktopMenuMessageIds,
  getDesktopMenuMessage,
  isTrustedCodingPlanWebviewOrigin,
  isTrustedRewardsUrl,
  PlatformChannels,
} from "@spark/shared";
import { loadWindow, type WindowBootstrapOptions } from "./desktopHostProcess.js";
import {
  buildWindowsTitleBarOverlayForZoomLevel,
  hasCustomWindowsControls,
  registerCustomWindowsControls,
  MACOS_TRAFFIC_LIGHT_BASE_POSITION,
  syncWindowControlsOverlayForZoomLevel,
} from "./desktopWindowButtonPosition.js";
import {
  clampDesktopZoomLevel,
  resolveDesktopZoomFactorForLevel,
  resolveDesktopZoomLevelFromFactor,
} from "./desktopZoom.js";
import { measureMaximizedOverscan, resolveDesktopWindowChromeState } from "./desktopWindowChromeState.js";
import {
  enterOwnedMaximize,
  installOwnedMaximize,
  isOwnedMaximized,
  refitOwnedMaximize,
} from "./desktopOwnedMaximize.js";
import {
  MIN_DESKTOP_WINDOW_HEIGHT,
  MIN_DESKTOP_WINDOW_WIDTH,
  resolveDesktopWindowSize,
  type DesktopWindowSize,
} from "./desktopWindowSize.js";
import { getPluginSandboxHost, isPluginSandboxSrc } from "./pluginSandbox/index.js";
import { installEmbeddedBrowserBluetoothDeviceGuard } from "./embeddedBrowserBluetoothGuard.js";
import { getEmbeddedBrowserDevicePicker } from "./embeddedBrowserPermissionUiBridge.js";
// CDP-on-guest pivot: the built-in browser renders via `<webview>` again, so the host BrowserWindow must re-enable webviewTag
// and do guest hardening + URL whitelist + popup routing back to internal tabs in will/did-attach-webview.
const ALLOWED_EMBEDDED_BROWSER_PROTOCOLS = new Set([
  "about:",
  "data:",
  "http:",
  "https:",
  "forge-browser-restore:",
  "forge-html:",
]);
const ALLOWED_EMBEDDED_BROWSER_NEW_WINDOW_PROTOCOLS = new Set(["http:", "https:"]);
const EXTERNAL_BROWSER_DISPOSITIONS = new Set(["background-tab"]);
const CODING_PLAN_ZAI_PAYPAL_RELAY_HOSTS = new Set(["api.z.ai", "api.z.ai"]);
const embeddedBrowserJavaScriptDialogPreloadPath = join(
  import.meta.dirname,
  "../preload/embeddedBrowserJavaScriptDialog.cjs",
);
// The Coding Plan official-site page's dedicated preload: mounts window.forgeBridge so the site can send back the purchase-complete signal.
const codingPlanWebviewPreloadPath = join(import.meta.dirname, "../preload/codingPlanWebview.cjs");

/**
 * Judge whether a webview loads the Coding Plan official purchase page (/coding-plan?...&embedded=app).
 * Used in will-attach-webview to switch such a webview's preload to codingPlanWebviewPreloadPath,
 * while other webviews (like the built-in browser) keep embeddedBrowserJavaScriptDialogPreloadPath.
 */
function isCodingPlanEmbeddedWebviewSrc(src: string | undefined): boolean {
  if (!src) return false;
  try {
    const url = new URL(src);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (
      !isTrustedCodingPlanWebviewOrigin(url.origin, {
        e2eStoreBridgeEnabled: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
      })
    ) {
      return false;
    }
    if (url.pathname !== "/coding-plan") return false;
    const embedded = url.searchParams.get("embedded");
    return embedded === "app";
  } catch {
    return false;
  }
}

/**
 * Loosely judge whether a webview's current URL belongs to the coding-plan purchase page.
 *
 * When the setWindowOpenHandler callback fires, the webview may already have locale-redirected
 * (/coding-plan -> /cn/coding-plan), so pathname matches with includes.
 * embedded=app remains a hard condition, avoiding misjudging the built-in browser's external links.
 */
function isCodingPlanWebviewUrl(src: string | undefined): boolean {
  if (!src) return false;
  try {
    const url = new URL(src);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (
      !isTrustedCodingPlanWebviewOrigin(url.origin, {
        e2eStoreBridgeEnabled: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
      })
    ) {
      return false;
    }
    if (!url.pathname.includes("coding-plan")) return false;
    return url.searchParams.get("embedded") === "app";
  } catch {
    return false;
  }
}

function isCodingPlanPaymentCallbackUrl(src: string | undefined): boolean {
  if (!src) return false;
  try {
    const url = new URL(src);
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    if (
      !isTrustedCodingPlanWebviewOrigin(url.origin, {
        e2eStoreBridgeEnabled: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
      })
    ) {
      return false;
    }
    if (!url.pathname.endsWith("/coding-plan/payment/callback")) return false;
    const returnTo = url.searchParams.get("returnTo");
    if (!returnTo) return false;
    const target = new URL(returnTo, url.origin);
    return target.origin === url.origin && isCodingPlanWebviewUrl(target.toString());
  } catch {
    return false;
  }
}

function isLinuxDesktopWindow() {
  return process.platform === "linux";
}

function buildDesktopWindowVisualOptions() {
  if (process.platform === "darwin") {
    return {
      backgroundColor: "#00000000",
      titleBarStyle: "hidden" as const,
      trafficLightPosition: MACOS_TRAFFIC_LIGHT_BASE_POSITION,
      vibrancy: "under-window" as const,
      visualEffectState: "active" as const,
    };
  }

  if (process.platform === "win32") {
    return {
      backgroundColor: "#00000000",
      // Windows window operations are drawn by the renderer; the native title bar is disabled to avoid two sets of buttons.
      frame: false,
      backgroundMaterial: "acrylic" as const,
    };
  }

  return {
    // An opaque BrowserWindow would fill the renderer's rounded-corner clipping back into right-angled black,
    // and the Linux shell could not form concentric arcs with the inner 12px panel. The transparent background only exposes the four corners;
    // the renderer root surface still uses an opaque token, keeping desktop background colors out of the sidebar.
    backgroundColor: "#00000000",
    transparent: true,
    // A Linux native title bar would duplicate the renderer's self-drawn top menu; with the frame hidden, use custom window controls uniformly.
    frame: false,
    // Some Linux window managers draw extra outer shadow/border for frameless windows,
    // which the user sees as a black line along the window edge. Disable the system shadow only on Linux, avoiding any effect on macOS/Windows native materials.
    hasShadow: false,
  };
}

export function applyAppIcon(iconPath: string) {
  if (process.platform !== "darwin" || app.dock == null) {
    return;
  }

  // TypeScript does not narrow app.dock automatically from process.platform === "darwin".
  // app.dock's type can still be undefined by definition, and calling it directly keeps reporting ts(18048).
  // Merge the platform check and the null check here, matching runtime semantics and letting the type system know the Dock definitely exists.
  const dockIcon = nativeImage.createFromPath(iconPath);
  if (!dockIcon.isEmpty()) {
    app.dock.setIcon(dockIcon);
  }
}

function syncWindowFullscreenState(targetWindow: BrowserWindow) {
  if (targetWindow.isDestroyed()) {
    return;
  }

  targetWindow.webContents.send(
    PlatformChannels.WindowFullscreenChanged,
    targetWindow.isFullScreen(),
  );
}

// Native cursor tracker (same idea as Zen's ZenMouseTracker): over an Electron drag region the page gets no
// pointer events, so a bezel strip cannot be both a window-drag area and a hover trigger from the page.
// Main polls the real cursor and forwards window-relative coordinates, but only near the top/left edges
// (and once more when the cursor leaves that zone), so quiet mouse movement elsewhere sends nothing.
const EDGE_TRACK_INTERVAL_MS = 30;
const EDGE_TRACK_TOP_PX = 80;
const EDGE_TRACK_LEFT_PX = 420;
const EDGE_OVERSHOOT_PX = 6;

function startWindowEdgeCursorTracking(targetWindow: BrowserWindow) {
  if (process.platform === "darwin") return;
  let last: { x: number; y: number; inside: boolean } | null = null;
  let wasNear = false;
  const timer = setInterval(() => {
    if (targetWindow.isDestroyed()) {
      clearInterval(timer);
      return;
    }
    if (!targetWindow.isVisible() || targetWindow.isMinimized()) return;
    const point = screen.getCursorScreenPoint();
    const bounds = targetWindow.getContentBounds();
    // A maximized Windows window is placed outside the work area by the invisible resize border (about 7-8px),
    // so its content bounds have a negative origin and naive subtraction lands every edge coordinate ~8px off.
    // Measured against the display work area instead, which is exactly the visible content top-left when maximized.
    const maximized = targetWindow.isMaximized();
    const origin = maximized ? screen.getDisplayNearestPoint(point).workArea : bounds;
    const rawX = point.x - origin.x;
    const rawY = point.y - origin.y;
    // v43 overshoot tolerance: a hard push past the top or left edge (up to 6px outside) still counts as touching
    // that edge, so the bar or sidebar does not flick closed when the pointer overshoots.
    const withinX = rawX >= -EDGE_OVERSHOOT_PX && rawX < origin.width;
    const withinY = rawY >= -EDGE_OVERSHOOT_PX && rawY < origin.height;
    const x = Math.max(0, rawX);
    const y = Math.max(0, rawY);
    const inside = withinX && withinY && (rawX >= 0 || rawY >= 0 || (rawX >= -EDGE_OVERSHOOT_PX && rawY >= -EDGE_OVERSHOOT_PX));
    const near = inside && (y <= EDGE_TRACK_TOP_PX || x <= EDGE_TRACK_LEFT_PX);
    if (!near && !wasNear) return;
    wasNear = near;
    if (last && last.x === x && last.y === y && last.inside === inside) return;
    last = { x, y, inside };
    // v47: positions are window DIPs, the renderer compares against CSS px. Divide by the page zoom so they agree when the app is zoomed.
    const zoom = targetWindow.webContents.getZoomFactor() || 1;
    targetWindow.webContents.send(PlatformChannels.WindowEdgeCursor, { x: x / zoom, y: y / zoom, inside });
  }, EDGE_TRACK_INTERVAL_MS);
  targetWindow.on("closed", () => clearInterval(timer));
}

function syncDesktopWindowChromeState(targetWindow: BrowserWindow) {
  if (targetWindow.isDestroyed()) return;

  const send = () => {
    if (targetWindow.isDestroyed()) return;
    targetWindow.webContents.send(
      PlatformChannels.DesktopWindowChromeStateChanged,
      resolveWindowChromeStateWithOverscan(targetWindow),
    );
  };
  send();
  // The maximized bounds can settle a moment after the event; send the measured overscan once more.
  setTimeout(send, 200);
}

export function resolveWindowChromeStateWithOverscan(targetWindow: BrowserWindow) {
  let workArea: { x: number; y: number; width: number; height: number } | null = null;
  try {
    workArea = screen.getDisplayMatching(targetWindow.getBounds()).workArea;
  } catch {
    workArea = null;
  }
  return resolveDesktopWindowChromeState(
    targetWindow.isMaximized() || isOwnedMaximized(targetWindow),
    process.platform,
    undefined,
    measureMaximizedOverscan(targetWindow, workArea),
  );
}

export function getWindowOverlayTheme(): Exclude<DesktopTitleBarTheme, "system"> {
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

export function applyWindowsTitleBarTheme(
  targetWindow: BrowserWindow,
  theme: DesktopTitleBarTheme,
) {
  if (
    process.platform !== "win32" ||
    targetWindow.isDestroyed() ||
    hasCustomWindowsControls(targetWindow)
  ) {
    return;
  }

  const resolvedTheme = theme === "system" ? getWindowOverlayTheme() : theme;
  const zoomLevel = resolveDesktopZoomLevelFromFactor(targetWindow.webContents.getZoomFactor());
  targetWindow.setTitleBarOverlay(
    buildWindowsTitleBarOverlayForZoomLevel(zoomLevel, resolvedTheme),
  );
}

function attachWindowsWindowRepaint(targetWindow: BrowserWindow) {
  if (process.platform !== "win32") {
    return;
  }

  let pendingRepaintTimer: ReturnType<typeof setTimeout> | null = null;
  const repaint = () => {
    if (targetWindow.isDestroyed() || targetWindow.webContents.isDestroyed()) {
      return;
    }

    targetWindow.webContents.invalidate();
  };

  const scheduleRepaint = () => {
    repaint();
    if (pendingRepaintTimer !== null) {
      clearTimeout(pendingRepaintTimer);
    }
    pendingRepaintTimer = setTimeout(() => {
      pendingRepaintTimer = null;
      repaint();
    }, 32);
  };

  targetWindow.on("resized", () => {
    // After a manual stretch ends on Windows, Electron/Chromium occasionally updates only the window bounds
    // while the renderer's last frame never fully repaints, leaving the host background color in the newly extended area. resized is a low-frequency end event;
    // add one full window repaint here, ensuring the content layer refills to the final viewport size.
    scheduleRepaint();
  });
  targetWindow.on("show", () => {
    // After a Windows Acrylic window is hidden to tray and shown again, it may keep reusing an invalid composition surface,
    // with renderer and host still alive but the window showing only the host background color; reuse resize's bounded double-frame repaint without reloading the renderer or session.
    scheduleRepaint();
  });
  targetWindow.on("focus", () => {
    // Bug cause (ZCT-202610-E0C5B48D): after the window is fully covered by other programs, Chromium's Windows
    // occlusion detection (native window occlusion) marks it occluded, stops committing frames and pauses timers;
    // under some Intel iGPU driver combinations, switching back to the foreground (Alt-Tab / clicking a notification / clicking the window) does not recompute the occlusion state,
    // and the picture stays on the last frame like a screenshot. That path triggers only focus, not show/resized, so neither the tray-restore
    // nor the manual-stretch patch covers it. The user dragging the window or clicking the title bar restores it, proving one forced repaint frame
    // breaks the residual state; add the same bounded double-frame repaint on focus, automating the user's manual recovery.
    scheduleRepaint();
  });
}

function isAllowedEmbeddedBrowserUrl(url: string): boolean {
  try {
    return ALLOWED_EMBEDDED_BROWSER_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

function isAllowedEmbeddedBrowserNewWindowUrl(url: string): boolean {
  try {
    return ALLOWED_EMBEDDED_BROWSER_NEW_WINDOW_PROTOCOLS.has(new URL(url).protocol);
  } catch {
    return false;
  }
}

// A window mounting the window.spark preload (main window, update status window) may navigate at top level only within the app's own render entry.
// A Mermaid SVG's <a xlink:href> bypasses the app link component and top-level-navigates inside the window on click, so intercept uniformly at the main-process navigation boundary.
// Sub frames get no preload (nodeIntegrationInSubFrames is off) and are out of scope.
export function guardWindowNavigation(
  webContents: WebContents,
  logger: { warn: (...args: unknown[]) => void },
): void {
  webContents.on("will-navigate", (event, url) => {
    if (isAppOriginMainWindowUrl(url)) return;
    event.preventDefault();
    logger.warn("[desktop-window] blocked window top-level navigation");
  });
}

// The main window's top-level navigation may stay only at the app's own render entry. The condition matches desktopHostProcess's loadWindow:
// a production package ignores the inherited ELECTRON_RENDERER_URL, avoiding a dev address being treated as a trusted source.
function isAppOriginMainWindowUrl(url: string): boolean {
  try {
    const target = new URL(url);
    if (!app.isPackaged && process.env["ELECTRON_RENDERER_URL"]) {
      return target.origin === new URL(process.env["ELECTRON_RENDERER_URL"]).origin;
    }
    // The directory prefix carries a trailing "/", avoiding a same-prefix sibling directory being misjudged as the app directory.
    const rendererPrefix = `${pathToFileURL(join(import.meta.dirname, "../renderer")).href}/`;
    return target.href.startsWith(rendererPrefix);
  } catch {
    return false;
  }
}

function isPaypalHostname(hostname: string): boolean {
  return hostname === "paypal.com" || hostname.endsWith(".paypal.com");
}

function isCodingPlanPaypalNavigationUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return false;
    if (isPaypalHostname(parsed.hostname)) return true;
    // The backend-issued PayPal approveUrl may first point at the Z.AI payment API relay address,
    // which then 302s to PayPal. The relay URL must also stay in the current webview, or the system browser takes over.
    return (
      CODING_PLAN_ZAI_PAYPAL_RELAY_HOSTS.has(parsed.hostname) &&
      parsed.pathname.startsWith("/api/pay/paypal/")
    );
  } catch {
    return false;
  }
}

function isAllowedCodingPlanEmbeddedNavigationUrl(url: string): boolean {
  return (
    isCodingPlanWebviewUrl(url) ||
    isCodingPlanPaypalNavigationUrl(url) ||
    isCodingPlanPaymentCallbackUrl(url)
  );
}

function hasExternalBrowserModifier(input: Input): boolean {
  const modifiers = new Set(input.modifiers ?? []);
  return (
    input.meta === true ||
    input.control === true ||
    modifiers.has("meta") ||
    modifiers.has("command") ||
    modifiers.has("cmd") ||
    modifiers.has("control") ||
    modifiers.has("ctrl")
  );
}

function isExternalBrowserModifierKey(input: Input): boolean {
  const key = input.key.toLowerCase();
  const code = input.code.toLowerCase();
  return (
    key === "meta" ||
    key === "control" ||
    code === "metaleft" ||
    code === "metaright" ||
    code === "controlleft" ||
    code === "controlright"
  );
}

function shouldOpenEmbeddedBrowserRequestExternally(input: {
  disposition: string;
  externalBrowserModifierActive: boolean;
}): boolean {
  return (
    input.externalBrowserModifierActive || EXTERNAL_BROWSER_DISPOSITIONS.has(input.disposition)
  );
}

function attachEmbeddedBrowserWindowOpenHandler(options: {
  hostWebContents: WebContents;
  guestWebContents: WebContents;
  isCodingPlanGuest: boolean;
  isRewardsGuest: boolean;
  resolveBrowserViewOwner?: (webContentsId: number) =>
    | {
        workspaceKey: string;
        remoteSessionId?: string;
        sessionId: string;
        browserId: string;
        browserGeneration: number;
        tabId: string;
      }
    | undefined;
  logger: { warn: (...args: unknown[]) => void };
}) {
  // A download response makes loadURL reject with ERR_FAILED; use the real download event to tell it from a network failure.
  const downloadSession = options.guestWebContents.session;
  const onDownload = (_event: Event, item: DownloadItem, contents: WebContents) => {
    if (contents !== options.guestWebContents || options.hostWebContents.isDestroyed()) return;
    options.hostWebContents.send(PlatformChannels.BrowserViewDownloadStarted, {
      webContentsId: contents.id,
      urls: item.getURLChain(),
    });
  };
  downloadSession.on("will-download", onDownload);
  options.guestWebContents.once("destroyed", () => {
    downloadSession.removeListener("will-download", onDownload);
  });
  let externalBrowserModifierActive = false;

  options.guestWebContents.on("before-input-event", (_event, input) => {
    // On some platforms keyUp may still carry a modifier flag, and recording the latest modifiers directly
    // would stick the "open in system browser" state, making later ordinary clicks also open externally.
    if (input.type === "keyUp" && isExternalBrowserModifierKey(input)) {
      externalBrowserModifierActive = false;
      return;
    }

    externalBrowserModifierActive = hasExternalBrowserModifier(input);
  });

  options.guestWebContents.setWindowOpenHandler((details): WindowOpenHandlerResponse => {
    const { url, disposition } = details;
    if (!isAllowedEmbeddedBrowserNewWindowUrl(url)) {
      options.logger.warn(`[browser-pane] blocked unsupported webview popup url: ${url}`);
      return { action: "deny" };
    }

    // The Coding Plan webview's external links (terms/admin etc. target=_blank) launch the system default browser directly,
    // not routed to an internal Browser tab (aligned with native purchase-panel behavior). When the callback fires, the webview URL has already
    // finished loading and may have become /cn/coding-plan via locale redirect, so judge loosely.
    // The payment link goes via location.href (not triggering setWindowOpenHandler) and is unaffected.
    const guestUrl =
      typeof options.guestWebContents.getURL === "function"
        ? options.guestWebContents.getURL()
        : "";
    const shouldRouteCodingPlanPopup =
      options.isCodingPlanGuest ||
      isCodingPlanWebviewUrl(guestUrl) ||
      isCodingPlanPaypalNavigationUrl(guestUrl);
    if (shouldRouteCodingPlanPopup) {
      if (isAllowedCodingPlanEmbeddedNavigationUrl(url)) {
        // PayPal authorization/callback is part of the Coding Plan purchase flow and must not go to the system browser,
        // or the authorization bounce would leave the current webview and lose the purchase context. The popup form is changed to navigate the current guest instead.
        void options.guestWebContents.loadURL(url).catch((error: unknown) => {
          options.logger.warn(
            "[browser-pane] failed to load coding-plan embedded popup in webview",
            {
              error: error instanceof Error ? error.message : String(error),
              url,
            },
          );
        });
        return { action: "deny" };
      }
      void shell.openExternal(url).catch((error: unknown) => {
        options.logger.warn("[browser-pane] failed to open coding-plan popup externally", {
          error: error instanceof Error ? error.message : String(error),
          url,
        });
      });
      return { action: "deny" };
    }

    if (
      shouldOpenEmbeddedBrowserRequestExternally({
        disposition,
        externalBrowserModifierActive,
      })
    ) {
      void shell.openExternal(url).catch((error: unknown) => {
        options.logger.warn("[browser-pane] failed to open webview popup externally", {
          error: error instanceof Error ? error.message : String(error),
          url,
        });
      });
      return { action: "deny" };
    }

    const owner = options.resolveBrowserViewOwner?.(options.guestWebContents.id);
    options.hostWebContents.send(PlatformChannels.OpenBrowserUrl, {
      disposition,
      url,
      ...(owner
        ? {
            workspaceKey: owner.workspaceKey,
            ...(owner.remoteSessionId ? { remoteSessionId: owner.remoteSessionId } : {}),
            sessionId: owner.sessionId,
            browserId: owner.browserId,
            browserGeneration: owner.browserGeneration,
            sourceTabId: owner.tabId,
          }
        : {}),
    });
    return { action: "deny" };
  });

  options.guestWebContents.on("will-navigate", (event, url) => {
    if (options.isRewardsGuest) {
      if (
        isTrustedRewardsUrl(url, {
          dev: !app.isPackaged,
          e2e: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
          allowVendor: process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1",
        })
      )
        return;
      // The invite page leaving the trusted path must open externally; a third-party page must not use the container with injected credentials.
      event.preventDefault();
      if (isAllowedEmbeddedBrowserNewWindowUrl(url))
        void shell
          .openExternal(url)
          .catch(() => options.logger.warn("[rewards] external navigation failed"));
      return;
    }
    const guestUrl =
      typeof options.guestWebContents.getURL === "function"
        ? options.guestWebContents.getURL()
        : "";
    const shouldGuardCodingPlanNavigation =
      options.isCodingPlanGuest ||
      isCodingPlanWebviewUrl(guestUrl) ||
      isCodingPlanPaypalNavigationUrl(guestUrl);
    if (!shouldGuardCodingPlanNavigation || isCodingPlanWebviewUrl(url)) {
      return;
    }
    if (!isAllowedEmbeddedBrowserNewWindowUrl(url)) {
      options.logger.warn(`[browser-pane] blocked unsupported coding-plan navigation url: ${url}`);
      event.preventDefault();
      return;
    }
    if (isAllowedCodingPlanEmbeddedNavigationUrl(url)) {
      // When the official site starts PayPal authorization via location.href, a main-frame navigation is triggered.
      // PayPal/relay/trusted-site bounce-backs need to stay in the current webview so the later callback subscription keeps working.
      return;
    }

    // The Coding Plan dedicated preload persists across later main-frame navigations.
    // When leaving the trusted purchase page, the guest navigation must be blocked and handed to the system browser, avoiding a third-party page inheriting forgeBridge.
    event.preventDefault();
    void shell.openExternal(url).catch((error: unknown) => {
      options.logger.warn("[browser-pane] failed to open coding-plan navigation externally", {
        error: error instanceof Error ? error.message : String(error),
        url,
      });
    });
  });
}

function buildTextContextMenuTemplate(
  params: ContextMenuParams,
  locale: Locale,
): MenuItemConstructorOptions[] {
  if (params.isEditable) {
    const getLabel = (id: (typeof desktopMenuMessageIds)[keyof typeof desktopMenuMessageIds]) =>
      getDesktopMenuMessage(locale, id);

    return [
      {
        label: getLabel(desktopMenuMessageIds.editUndo),
        role: "undo",
        enabled: params.editFlags.canUndo,
      },
      {
        label: getLabel(desktopMenuMessageIds.editRedo),
        role: "redo",
        enabled: params.editFlags.canRedo,
      },
      { type: "separator" },
      {
        label: getLabel(desktopMenuMessageIds.editCut),
        role: "cut",
        enabled: params.editFlags.canCut,
      },
      {
        label: getLabel(desktopMenuMessageIds.editCopy),
        role: "copy",
        enabled: params.editFlags.canCopy,
      },
      {
        label: getLabel(desktopMenuMessageIds.editPaste),
        role: "paste",
        enabled: params.editFlags.canPaste,
      },
      {
        label: getLabel(desktopMenuMessageIds.editDelete),
        role: "delete",
        enabled: params.editFlags.canDelete,
      },
      { type: "separator" },
      {
        label: getLabel(desktopMenuMessageIds.editSelectAll),
        role: "selectAll",
        enabled: params.editFlags.canSelectAll,
      },
    ];
  }

  if (params.selectionText.trim().length > 0) {
    return [{ role: "copy", enabled: params.editFlags.canCopy }];
  }

  return [];
}

// v154: the welcome animation needs the main window to stay hidden (no glass/acrylic window visible) until the
// animation overlay has drawn its first frame. holdNextWindowHidden() makes the next main window start hidden.
let holdNext = false;
const heldWindows = new Set<BrowserWindow>();
export function holdNextWindowHidden(): void {
  holdNext = true;
}
export function cancelHoldNextWindowHidden(): void {
  holdNext = false;
}
export function isWindowHeld(win: BrowserWindow): boolean {
  return heldWindows.has(win);
}
/**
 * Shows every held window. With fadeInAfterMs (negative = stay invisible until the caller sets opacity 1) the window is shown at opacity 0 (so no frame of it can appear) and
 * becomes visible after that delay; used while the welcome overlay is already covering the screen. Safe to call many times.
 */
export function releaseHeldWindows(options?: { fadeInAfterMs?: number; plain?: boolean }): number {
  let n = 0;
  const delay = options?.fadeInAfterMs ?? 0;
  for (const w of [...heldWindows]) {
    heldWindows.delete(w);
    if (w.isDestroyed()) continue;
    if (options?.plain) {
      // Shown as it is, without touching opacity: no layered-window attribute on the Acrylic window. The welcome overlay already covers it.
      w.showInactive();
    } else if (delay !== 0) {
      w.setOpacity(0);
      w.show();
      if (delay < 0) {
        // stays invisible (but alive and painting) until the caller makes it visible, e.g. under the final fade
        n += 1;
        continue;
      }
      setTimeout(() => {
        if (!w.isDestroyed()) w.setOpacity(1);
      }, delay);
    } else {
      w.setOpacity(1);
      w.show();
    }
    n += 1;
  }
  return n;
}

export function createBrowserWindow(options: {
  iconPath: string;
  preloadPath: string;
  title?: string;
  bootstrap?: WindowBootstrapOptions;
  logger: { warn: (...args: unknown[]) => void };
  /** Desktop device identifier (SHA-256 based on the userData path), for the renderer to read synchronously */
  deviceMid?: string;
  /** The persisted desktop page-zoom step; applied at window creation, avoiding a first screen back at default size. */
  initialDesktopZoomLevel?: number;
  /** The last normal window size and maximized state read by the main-process settings service. */
  initialWindowSize?: DesktopWindowSize;
  /** Read every time a native menu pops up, ensuring no window rebuild is needed after an app language switch. */
  currentApplicationLocale?: () => Locale;
  resolveBrowserViewOwner?: (webContentsId: number) =>
    | {
        workspaceKey: string;
        remoteSessionId?: string;
        sessionId: string;
        browserId: string;
        browserGeneration: number;
        tabId: string;
      }
    | undefined;
}): BrowserWindow {
  const initialDesktopZoomLevel = clampDesktopZoomLevel(options.initialDesktopZoomLevel ?? 0);
  const initialDesktopZoomFactor = resolveDesktopZoomFactorForLevel(initialDesktopZoomLevel);
  const initialWindowSize = resolveDesktopWindowSize(
    options.initialWindowSize,
    screen.getPrimaryDisplay().workAreaSize,
  );
  const startHidden = holdNext;
  holdNext = false;
  const win = new BrowserWindow({
    show: !startHidden,
    width: initialWindowSize.width,
    height: initialWindowSize.height,
    minWidth: MIN_DESKTOP_WINDOW_WIDTH,
    // A 1280x720 desktop's usable height is usually under 768, and too high a minimum height would leave the user unable to shrink the window further.
    minHeight: MIN_DESKTOP_WINDOW_HEIGHT,
    title: options.title,
    icon: options.iconPath,
    // After Linux frameless, some desktop environments may still show Electron's native menu bar; auto-hide it to avoid two menus at the top.
    autoHideMenuBar: isLinuxDesktopWindow(),
    ...buildDesktopWindowVisualOptions(),
    webPreferences: {
      preload: options.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      // CDP-on-guest pivot: the built-in browser renders via `<webview>` again, so the host must enable webviewTag.
      webviewTag: true,
      // Permanent backgroundThrottling=false would wake the whole-window renderer, all webview guests
      // and the GPU. The window keeps default throttling; only the owner renderer and the current target guest are woken temporarily during capture.
      zoomFactor: initialDesktopZoomFactor,
      // Pass deviceMid through to the preload, so the renderer can read it synchronously before React renders
      additionalArguments: [`--device-id=${options.deviceMid ?? ""}`],
    },
  });

  if (startHidden) heldWindows.add(win);
  // The document renderer once called window.open directly, bypassing the DOM link check; the main window creates no unmanaged native child windows.
  // Legitimate external links reuse the existing Browser routing, and each guest stays governed by its own policy.
  win.webContents.setWindowOpenHandler(({ url, disposition }) => {
    if (isAllowedEmbeddedBrowserNewWindowUrl(url)) {
      win.webContents.send(PlatformChannels.OpenBrowserUrl, { url, disposition });
    } else {
      options.logger.warn("[desktop-window] blocked unsupported popup protocol");
    }
    return { action: "deny" };
  });

  // ZP-20261105-19 / ZP-20261110-03: after a window mounting the window.spark preload navigates to a remote page,
  // that page gains all privileged IPC. A remote link is only logged, never auto-opened externally: the guard only intercepts; how the link opens is the UI layer's decision.
  guardWindowNavigation(win.webContents, options.logger);

  // Zoom commands used to change only the current running window, with no recovery after restart.
  // At window creation, the main process applies the desktop zoom step from setting.json first, also overriding any per-host zoom Chromium may have left over.
  win.webContents.setZoomFactor(initialDesktopZoomFactor);
  if (process.platform === "win32") registerCustomWindowsControls(win);
  syncWindowControlsOverlayForZoomLevel(win, initialDesktopZoomLevel);

  const ownedWorkAreaOf = (bounds: { x: number; y: number; width: number; height: number }) =>
    screen.getDisplayMatching(bounds).workArea;
  if (process.platform === "win32") {
    // Spark: own the maximized bounds so the 8px frame is never cut off by the OS invisible resize border.
    installOwnedMaximize(win, ownedWorkAreaOf);
    const refit = () => refitOwnedMaximize(win);
    screen.on("display-metrics-changed", refit);
    win.on("closed", () => screen.removeListener("display-metrics-changed", refit));
  }
  if (initialWindowSize.maximized) {
    if (process.platform === "win32") {
      enterOwnedMaximize(win, ownedWorkAreaOf);
    } else {
      win.maximize();
    }
  }

  win.on("enter-full-screen", () => {
    syncWindowFullscreenState(win);
  });
  win.on("leave-full-screen", () => {
    syncWindowFullscreenState(win);
  });
  startWindowEdgeCursorTracking(win);
  win.on("maximize", () => syncDesktopWindowChromeState(win));
  win.on("unmaximize", () => syncDesktopWindowChromeState(win));
  attachWindowsWindowRepaint(win);
  // will-attach and did-attach pair in order; queue elements record the guest kind, and did-attach dispatches policy from it.
  const pendingWebviewGuestKinds: Array<
    | { kind: "browser" | "codingPlan"; isRewards: boolean }
    | { kind: "pluginSandbox"; sandboxId: string }
  > = [];

  win.webContents.once("did-finish-load", () => {
    // When a production package navigates with loadFile(file://...), Chromium may replay after the page finishes loading
    // origin-level zoom state, overwriting the persisted zoom set during window creation back to the default.
    // After did-finish-load, replay once per setting.json's step, ensuring production packages and dev localhost behave the same.
    win.webContents.setZoomFactor(initialDesktopZoomFactor);
    syncWindowControlsOverlayForZoomLevel(win, initialDesktopZoomLevel);
    syncWindowFullscreenState(win);
  });
  win.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      // On a navigation failure the CDP target metadata may still hold the original file:// URL while the renderer's
      // actual document has already entered chrome-error://; recording the main-frame failure is the only way to locate the real navigation root cause.
      options.logger.warn("[desktop-window] renderer did-fail-load", {
        errorCode,
        errorDescription,
        validatedURL,
        webContentsId: win.webContents.id,
      });
    },
  );

  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    // CDP replaces the UI after the native Dialog is already created, and macOS may still show the already-queued
    // Chromium NSAlert. The fixed preload intercepts before every frame calls the native API, and the isolated world only
    // exposes the alert/confirm sync bridge; the page's main world still has no Node or arbitrary IPC capability.
    //
    // Exception for the Coding Plan official-site page: it needs window.forgeBridge to send back the purchase-complete signal,
    // so it uses a dedicated preload (codingPlanWebview.ts); other webviews keep the native Dialog bridge.
    const targetUrl = params.src ?? "about:blank";
    // Plugin UI sandbox guest: a separate branch, not using the built-in browser's preload / allowpopups / protocol whitelist.
    if (isPluginSandboxSrc(targetUrl)) {
      const host = getPluginSandboxHost();
      const decision = host?.configureGuest({
        webPreferences,
        params,
        ownerWebContentsId: win.webContents.id,
      });
      if (!decision?.ok) {
        options.logger.warn(
          `[plugin-sandbox] blocked webview attach: ${decision ? decision.reason : "host-not-installed"}`,
        );
        event.preventDefault();
        return;
      }
      pendingWebviewGuestKinds.push({ kind: "pluginSandbox", sandboxId: decision.sandboxId });
      return;
    }
    const isCodingPlanWebview = isCodingPlanEmbeddedWebviewSrc(targetUrl);
    webPreferences.preload = isCodingPlanWebview
      ? codingPlanWebviewPreloadPath
      : embeddedBrowserJavaScriptDialogPreloadPath;
    const isRewardsWebview = isTrustedRewardsUrl(targetUrl, {
      dev: !app.isPackaged,
      e2e: process.env.VITE_SPARK_E2E_STORE_BRIDGE === "1",
      allowVendor: process.env.SPARK_ALLOW_VENDOR_ENDPOINTS === "1",
    });
    if (isRewardsWebview) {
      webPreferences.preload = join(import.meta.dirname, "../preload/rewardsWebview.cjs");
      if (!app.isPackaged)
        webPreferences.additionalArguments = [
          ...(webPreferences.additionalArguments ?? []),
          "--spark-rewards-dev",
        ];
    }
    webPreferences.contextIsolation = true;
    webPreferences.nodeIntegration = false;
    webPreferences.nodeIntegrationInSubFrames = true;
    webPreferences.sandbox = true;

    delete params.preload;
    delete params.nodeintegration;
    // nodeIntegrationInSubFrames is a guest-creation-time preference; both the derived WebPreferences and the original attach
    // parameter are fixed to true, ensuring a sub frame with a real navigation loads the same preload before page scripts.
    // A src-less inherited empty frame does not trigger the preload; the same-origin frame observer inside the preload takes over.
    params.nodeintegrationinsubframes = "true";
    delete params.disablewebsecurity;
    delete params.allowpopups;

    // Fully disabling popup for target=_blank/window.open inside a webview would show as dead clicks;
    // leaving Electron's default handling would create a BrowserWindow detached from Spark. The host re-enables
    // allowpopups here, uniformly denies default window creation with setWindowOpenHandler in did-attach-webview,
    // then routes legitimate URLs to an internal Browser tab or the system browser.
    params.allowpopups = "true";

    if (!isAllowedEmbeddedBrowserUrl(targetUrl)) {
      options.logger.warn(`[browser-pane] blocked unsupported webview url: ${targetUrl}`);
      event.preventDefault();
      return;
    }

    pendingWebviewGuestKinds.push({
      kind: isCodingPlanWebview ? "codingPlan" : "browser",
      isRewards: isRewardsWebview,
    });
  });

  win.webContents.on("did-attach-webview", (_event, guestWebContents) => {
    const guestKind = pendingWebviewGuestKinds.shift() ?? {
      kind: "browser" as const,
      isRewards: false,
    };
    if (guestKind.kind === "pluginSandbox") {
      getPluginSandboxHost()?.attachGuest({
        guest: guestWebContents,
        hostWebContents: win.webContents,
        sandboxId: guestKind.sandboxId,
      });
      return;
    }
    attachEmbeddedBrowserWindowOpenHandler({
      guestWebContents,
      hostWebContents: win.webContents,
      resolveBrowserViewOwner: options.resolveBrowserViewOwner,
      // PayPal/relay 30x redirects are not guaranteed to fire will-navigate on every hop.
      // A Coding Plan guest's identity must stick to its initial src; the current URL must not unlock the guard.
      isCodingPlanGuest: guestKind.kind === "codingPlan",
      isRewardsGuest: guestKind.isRewards,
      logger: options.logger,
    });
    // The Bluetooth device-selection event hangs on the guest WebContents (Session only covers hid/usb/serial);
    // install the guard only for built-in browser guests, blocking Electron's default behavior of silently granting the first device when unlistened.
    if (guestKind.kind === "browser") {
      installEmbeddedBrowserBluetoothDeviceGuard(guestWebContents, options.logger.warn, {
        devicePicker: getEmbeddedBrowserDevicePicker(),
        hostWebContentsId: win.webContents.id,
      });
    }
  });

  win.webContents.on("context-menu", (_event, params) => {
    // Setting only the Electron role makes menu copy follow the system/Electron language, possibly inconsistent with the app language.
    // Read the current locale and set labels explicitly on every right-click; the next open after a language switch takes effect.
    const template = buildTextContextMenuTemplate(
      params,
      options.currentApplicationLocale?.() ?? DEFAULT_LOCALE,
    );

    if (!app.isPackaged) {
      if (template.length > 0) {
        template.push({ type: "separator" });
      }
      template.push({
        label: "Inspect Element",
        click: () => {
          win.webContents.inspectElement(params.x, params.y);
        },
      });
    }

    if (template.length === 0) {
      return;
    }

    // To avoid double-popup with DOM context menus like the terminal's, production used to never show the Electron native menu;
    // but plain text selections and input boxes have no DOM menu, making right-click copy/paste look disabled. Add the native menu only under text-editing semantics here.
    Menu.buildFromTemplate(template).popup({ window: win });
  });

  void Promise.resolve(loadWindow(win, "index", options.bootstrap)).catch((error: unknown) => {
    // The navigation Promise returned by loadFile/loadURL used to be discarded, so a navigation failure during long runs
    // showed only as a chrome-error page, with no original exception in the main-process log to trace.
    options.logger.warn("[desktop-window] renderer navigation rejected", error);
  });
  return win;
}
