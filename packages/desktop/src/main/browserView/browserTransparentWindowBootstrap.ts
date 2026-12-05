export interface BrowserWindowForTransparentBootstrap {
  isDestroyed(): boolean;
  isVisible?(): boolean;
  isMinimized?(): boolean;
  isFocused?(): boolean;
  getOpacity?(): number;
  setOpacity?(opacity: number): void;
  showInactive?(): void;
  hide?(): void;
  setSkipTaskbar?(skip: boolean): void;
  on?(event: "focus", listener: () => void): void;
  removeListener?(event: "focus", listener: () => void): void;
}

export interface TransparentWindowBootstrap {
  release(): void;
}

/**
 * The bounded presentation grace between showInactive and the Viz surface being established: a same-turn readback throws
 * UnknownVizError (and once SIGSEGV'd under concurrency). Every "capture right after showInactive" path
 * (activity pump, full capture) must obey the same constant.
 */
export const TRANSPARENT_WINDOW_PRESENTATION_GRACE_MS = 100;

/**
 * Provide one user-invisible window-level presentation for a guest created only after macOS hide-close.
 *
 * Returning undefined means no bootstrap is needed, false means the current window cannot safely bootstrap.
 */
export function startBrowserScreenshotTransparentWindowBootstrap(options: {
  win: BrowserWindowForTransparentBootstrap;
  enabled: boolean;
  windowId: number;
  webContentsId: number;
  requestId: string;
  hideTaskbarDuringBootstrap?: boolean;
  log?(message: string): void;
}): TransparentWindowBootstrap | false | undefined {
  const { win } = options;
  if (!options.enabled || win.isVisible?.() !== false || win.isMinimized?.() === true) {
    return undefined;
  }
  if (
    !win.isFocused ||
    !win.getOpacity ||
    !win.setOpacity ||
    !win.showInactive ||
    !win.hide ||
    !win.on ||
    !win.removeListener ||
    (options.hideTaskbarDuringBootstrap && !win.setSkipTaskbar)
  ) {
    options.log?.(
      `[browser-screenshot-activity] transparent bootstrap unavailable windowId=${options.windowId} webContentsId=${options.webContentsId} requestId=${options.requestId}`,
    );
    return false;
  }

  let originalOpacity: number;
  try {
    originalOpacity = win.getOpacity();
  } catch {
    options.log?.(
      `[browser-screenshot-activity] transparent bootstrap opacity read failed windowId=${options.windowId}`,
    );
    return false;
  }

  let released = false;
  let taskbarHidden = false;
  const release = (preserveVisibility: boolean) => {
    if (released) return;
    released = true;
    try {
      win.removeListener?.("focus", handleFocus);
    } catch {
      options.log?.(
        `[browser-screenshot-activity] transparent bootstrap listener cleanup failed windowId=${options.windowId}`,
      );
    }
    if (win.isDestroyed()) return;

    try {
      if (!preserveVisibility && !win.isFocused?.()) {
        win.hide?.();
      }
    } catch {
      options.log?.(
        `[browser-screenshot-activity] transparent bootstrap hide failed windowId=${options.windowId}`,
      );
    } finally {
      if (!win.isDestroyed()) {
        try {
          win.setOpacity?.(originalOpacity);
        } catch {
          options.log?.(
            `[browser-screenshot-activity] transparent bootstrap opacity restore failed windowId=${options.windowId}`,
          );
        }
        if (taskbarHidden) {
          try {
            win.setSkipTaskbar?.(false);
          } catch {
            options.log?.(
              `[browser-screenshot-activity] transparent bootstrap taskbar restore failed windowId=${options.windowId}`,
            );
          }
        }
      }
    }
  };
  const handleFocus = () => {
    // The transparent bootstrap may race the user proactively restoring the window from Dock/second-instance.
    // focus means window ownership is back with the user; here only the transparency is restored, and later Ready/release must not hide again.
    release(true);
  };

  try {
    // A guest attached only after the owner hid never got a compositor first frame; the capturer count
    // can only maintain an existing surface. It must go transparent first, then showInactive, giving the guest one invisible presentation
    // opportunity, and restore the original window state at Ready/release.
    if (options.hideTaskbarDuringBootstrap) {
      win.setSkipTaskbar?.(true);
      taskbarHidden = true;
    }
    win.setOpacity(0);
    win.on("focus", handleFocus);
    win.showInactive();
  } catch {
    release(true);
    options.log?.(
      `[browser-screenshot-activity] transparent bootstrap failed windowId=${options.windowId} webContentsId=${options.webContentsId} requestId=${options.requestId}`,
    );
    return false;
  }

  return { release: () => release(false) };
}
