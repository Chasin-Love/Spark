/**
 * Lifecycle management of the CUA permission drag floating window.
 *
 * This window has four non-negotiable properties, all from measurement:
 *
 * 1. **It must not activate its own app** (`type: "panel"` + `focusable: false`, both required). It floats above
 *    System Settings, and the user drags between it and the settings page. With focusable alone, a click still activates Spark.app,
 *    focus jumps to the main window, and the onboarding flow breaks on the spot - see the comments on `createRealCuaPermissionPanelWindow`.
 * 2. **It must stay above System Settings** (`alwaysOnTop(true, "screen-saver")`). The ordinary `floating` level gets covered
 *    when the settings page activates.
 * 3. **Stop tracking position after the drag lands** (`freezePosition()`). System Settings then pops a modal hint, and continued tracking would make the
 *    floating window chase the hint box and end up beneath it.
 * 4. **Every terminal state must destroy**. The PiP panel once lingered out of nowhere for lack of explicit start/stop boundaries; here show/hide/destroy
 *    are explicit, and destroy is idempotent and stops the positioning data source.
 *
 * The real BrowserWindow is injected via `createWindow`, so the lifecycle and positioning logic can be unit-tested without Electron.
 */

import type { CuaPermissionKind, Locale } from "@spark/shared";
import { resolvePanelBounds, type PanelSize, type Rect } from "./cuaPermissionPanelPositioner.js";

/** The minimal window capability surface the floating window needs, easy for test doubles to implement. */
export interface CuaPermissionPanelWindow {
  onceReadyToShow(callback: () => void): void;
  setBounds(bounds: Rect): void;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface CreateCuaPermissionDragPanelOptions {
  createWindow: (initialBounds: Rect) => CuaPermissionPanelWindow;
  getDisplayWorkArea: () => Rect;
  /** Data source for the System Settings window bounds; fail-open to the screen bottom when missing or throwing. */
  getSettingsBounds?: () => Rect | null;
  /** Release the data source above (usually killing the resident child process). */
  stopSettingsBounds?: () => void;
  /** The app icon (data URL) shown on the floating window tile; the page falls back to a built-in placeholder graphic when absent. */
  getIconDataUrl?: () => string | null;
  /** Spark's current UI language. Re-read on every show; the floating window is forbidden to guess the system language. */
  getLocale: () => Locale;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };
  panelSize?: PanelSize;
  repositionIntervalMs?: number;
}

export interface CuaPermissionDragPanel {
  show(permission: CuaPermissionKind): void;
  /**
   * Stop position tracking while keeping the window visible and draggable.
   *
   * After the drag lands, System Settings pops a modal hint ("...may not be able to record..."); continued tracking would make the floating window
   * chase the hint box and tuck itself beneath it. After one drag the position should hold - the user's attention is on System Settings by then,
   * and any further movement only disturbs. The next permission stage's `show()` automatically resumes tracking.
   */
  freezePosition(): void;
  hide(): void;
  destroy(): void;
}

export const CUA_PERMISSION_PANEL_STATE_CHANNEL = "spark:cua-permission-panel-state";

const DEFAULT_PANEL_SIZE: PanelSize = { width: 560, height: 124 };
// A 0.15s tracking interval balances position-sync cost against panel responsiveness while the settings page is being dragged.
const DEFAULT_REPOSITION_INTERVAL_MS = 150;

export function createCuaPermissionDragPanel(
  options: CreateCuaPermissionDragPanelOptions,
): CuaPermissionDragPanel {
  const panelSize = options.panelSize ?? DEFAULT_PANEL_SIZE;
  const intervalMs = options.repositionIntervalMs ?? DEFAULT_REPOSITION_INTERVAL_MS;

  let window: CuaPermissionPanelWindow | null = null;
  let timer: NodeJS.Timeout | null = null;
  let lastBounds: Rect | null = null;
  let destroyed = false;

  function readSettingsBounds(): Rect | null {
    if (!options.getSettingsBounds) return null;
    try {
      return options.getSettingsBounds();
    } catch (error) {
      // fail-open: snapping is only a visual enhancement, and a data source problem must never take the authorization onboarding down.
      options.logger.warn(
        "[cua-permission-panel] settings bounds source failed; falling back to screen bottom",
        error instanceof Error ? error.message : String(error),
      );
      return null;
    }
  }

  function sameRect(a: Rect | null, b: Rect): boolean {
    return a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  }

  function reposition(): void {
    if (!window || window.isDestroyed()) return;
    const bounds = resolvePanelBounds({
      settings: readSettingsBounds(),
      display: options.getDisplayWorkArea(),
      panel: panelSize,
    });
    // setBounds every tick causes visible jitter; only move when the target rectangle really changed.
    if (sameRect(lastBounds, bounds)) return;
    lastBounds = bounds;
    window.setBounds(bounds);
  }

  function startTracking(): void {
    if (timer) return;
    timer = setInterval(reposition, intervalMs);
    // Position tracking must never block process exit.
    timer.unref?.();
  }

  function stopTracking(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  return {
    show(permission: CuaPermissionKind): void {
      if (destroyed) destroyed = false;
      const initialBounds = resolvePanelBounds({
        settings: readSettingsBounds(),
        display: options.getDisplayWorkArea(),
        panel: panelSize,
      });
      lastBounds = initialBounds;

      if (!window || window.isDestroyed()) {
        window = options.createWindow(initialBounds);
        window.onceReadyToShow(() => {
          if (!window || window.isDestroyed()) return;
          window.setBounds(lastBounds ?? initialBounds);
          // The floating window is a standalone static renderer outside the main React Intl tree; without the locale passed,
          // even an English Spark would show hardcoded Chinese. Send the current locale before showing, avoiding a Chinese-fallback flash.
          window.send(CUA_PERMISSION_PANEL_STATE_CHANNEL, {
            permission,
            locale: options.getLocale(),
            iconDataUrl: options.getIconDataUrl?.() ?? null,
          });
          window.showInactive();
          startTracking();
        });
        return;
      }

      window.setBounds(initialBounds);
      window.send(CUA_PERMISSION_PANEL_STATE_CHANNEL, {
        permission,
        locale: options.getLocale(),
        iconDataUrl: options.getIconDataUrl?.() ?? null,
      });
      window.showInactive();
      startTracking();
    },

    hide(): void {
      stopTracking();
      if (window && !window.isDestroyed()) window.hide();
    },

    freezePosition(): void {
      stopTracking();
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      stopTracking();
      if (window && !window.isDestroyed()) window.destroy();
      window = null;
      lastBounds = null;
      options.stopSettingsBounds?.();
    },
  };
}

/**
 * The real window factory for production. The property combination is the minimal workable set found by measurement, each with a reason:
 *   frame:false + transparent  - rounded floating-layer look
 *   type:"panel"               - NSPanel + NSWindowStyleMaskNonactivatingPanel:
 *                                 clicking this window **does not activate its app**
 *   focusable:false            - the window itself takes no focus
 *   skipTaskbar:true           - not in Dock/app switcher
 *   show:false + showInactive  - shown but not activated
 *   alwaysOnTop("screen-saver")- above the System Settings window; the floating level would get covered
 *
 * `type` and `focusable` must **both** be present - a pit already stepped into: the first version set only focusable:false, and clicking the floating window
 * moved focus to Spark's main window. Three-way comparison, measured:
 *   focusable:false alone          -> the app still activates, focus lands on the app's next focusable window (the main window)
 *   type:panel alone (focusable defaults true) -> the panel itself takes focus and activates the app, System Settings still gets backgrounded
 *   both together                  -> zero focus events on click, System Settings stays foreground
 * In other words, focusable governs "the window takes no focus", type:panel governs "the app does not activate"; missing either half breaks it.
 */
export function createRealCuaPermissionPanelWindow(deps: {
  BrowserWindow: typeof import("electron").BrowserWindow;
  app: Pick<typeof import("electron").app, "isPackaged">;
  preloadPath: string;
  rendererDir: string;
  rendererDevUrl?: string | undefined;
}): (initialBounds: Rect) => CuaPermissionPanelWindow {
  return (initialBounds: Rect) => {
    const win = new deps.BrowserWindow({
      ...initialBounds,
      // macOS: NSPanel with NSWindowStyleMaskNonactivatingPanel - see the comment above;
      // this is the necessary condition for "clicking the floating window does not kick System Settings to the background".
      type: "panel",
      frame: false,
      transparent: true,
      hasShadow: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      focusable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        preload: deps.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    // Consistent with the main window: production builds always load renderer resources from inside the signed package.
    if (!deps.app.isPackaged && deps.rendererDevUrl) {
      void win.loadURL(`${deps.rendererDevUrl}/cua-permission-panel.html`);
    } else {
      void win.loadFile(`${deps.rendererDir}/cua-permission-panel.html`);
    }

    return {
      onceReadyToShow(callback: () => void) {
        win.once("ready-to-show", callback);
      },
      setBounds(bounds: Rect) {
        win.setBounds(bounds);
      },
      showInactive() {
        win.showInactive();
        win.setAlwaysOnTop(true, "screen-saver");
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      },
      hide() {
        win.hide();
      },
      destroy() {
        win.destroy();
      },
      isDestroyed: () => win.isDestroyed(),
      send(channel: string, payload: unknown) {
        if (!win.isDestroyed()) win.webContents.send(channel, payload);
      },
    };
  };
}
