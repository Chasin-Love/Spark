import type { BrowserWindow, Rectangle } from "electron";

/**
 * Spark: on Windows a frameless window that the OS maximizes sits partly outside the screen (invisible resize border), so the
 * 8px frame around the card is cut off on some sides. Measuring that overshoot was not reliable. Instead Spark owns the bounds:
 * "maximized" is a normal window whose bounds are exactly the display work area, so the 8px frame is always fully on screen.
 * No electron runtime import here, so the logic can be tested with fake windows.
 */
type WorkAreaOf = (bounds: Rectangle) => Rectangle;

const owned = new WeakMap<BrowserWindow, { restore: Rectangle; workAreaOf: WorkAreaOf }>();

export function isOwnedMaximized(win: BrowserWindow): boolean {
  return owned.has(win);
}

/** Fill the display work area with a normal (not OS-maximized) window. */
export function enterOwnedMaximize(win: BrowserWindow, workAreaOf: WorkAreaOf, restoreBounds?: Rectangle): void {
  if (win.isDestroyed() || owned.has(win)) return;
  const restore = restoreBounds ?? win.getBounds();
  owned.set(win, { restore, workAreaOf });
  win.setBounds(workAreaOf(restore));
  win.emit("maximize");
}

/** Back to the size before the owned maximize. */
export function leaveOwnedMaximize(win: BrowserWindow): void {
  const entry = owned.get(win);
  if (!entry || win.isDestroyed()) return;
  owned.delete(win);
  win.setBounds(entry.restore);
  win.emit("unmaximize");
}

/** The user dragged or resized the window by hand: it is no longer "maximized". */
export function dropOwnedMaximize(win: BrowserWindow): void {
  if (!owned.delete(win) || win.isDestroyed()) return;
  win.emit("unmaximize");
}

/** Keep the owned window glued to the work area when the display or taskbar changes. */
export function refitOwnedMaximize(win: BrowserWindow): void {
  const entry = owned.get(win);
  if (!entry || win.isDestroyed()) return;
  const target = entry.workAreaOf(win.getBounds());
  const b = win.getBounds();
  if (b.x !== target.x || b.y !== target.y || b.width !== target.width || b.height !== target.height) {
    win.setBounds(target);
  }
}

/**
 * Wire it up for one window (Windows only). A native maximize (button, double-click on the title area, Win+Up) is turned
 * into the owned one. Returns the toggle used by the maximize/restore command.
 */
export function installOwnedMaximize(win: BrowserWindow, workAreaOf: WorkAreaOf): void {
  // v114 (item 27): dragging the window to the top edge makes Windows maximize it when the mouse is released, while the OS move loop
  // is still finishing. Resizing the window inside that moment (unmaximize + setBounds) was overwritten or shifted by the OS, so the
  // window landed too high, too far left or too far down. When the maximize comes out of a drag, wait until the OS is done
  // ("moved", or a short timeout) and only then convert to the owned bounds.
  let dragging = false;
  let pending = false;
  const convert = () => {
    pending = false;
    if (owned.has(win) || win.isDestroyed() || !win.isMaximized()) return;
    const normal = win.getNormalBounds();
    win.unmaximize();
    enterOwnedMaximize(win, workAreaOf, normal);
  };
  win.on("maximize", () => {
    if (owned.has(win) || !win.isMaximized() || win.isDestroyed()) return;
    if (!dragging) {
      convert();
      return;
    }
    if (pending) return;
    pending = true;
    let done = false;
    const once = () => {
      if (done) return;
      done = true;
      dragging = false;
      setTimeout(convert, 50);
    };
    win.once("moved", once);
    setTimeout(once, 500);
  });
  win.on("moved", () => {
    dragging = false;
  });
  // will-resize and will-move fire only for user actions, not for our own setBounds.
  win.on("will-resize", () => dropOwnedMaximize(win));
  win.on("will-move", () => {
    dragging = true;
    dropOwnedMaximize(win);
  });
}

/** Maximize/restore command. Returns true when it handled the request. */
export function toggleOwnedMaximize(win: BrowserWindow, workAreaOf: WorkAreaOf): boolean {
  if (owned.has(win)) {
    leaveOwnedMaximize(win);
    return true;
  }
  if (win.isMaximized()) return false; // native path will convert it through the event
  enterOwnedMaximize(win, workAreaOf);
  return true;
}
