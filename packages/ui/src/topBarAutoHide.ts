import { useEffect, useSyncExternalStore } from "react";
import { isNativeEdgeCursorAvailable, onNativeEdgeCursor } from "@/nativeEdgeCursor.js";

/**
 * Auto-hiding top bar (Windows/Linux desktop). Default ON again in v8 (Chasin asked for the single merged row hidden until the top edge is touched; "0" turns it off). When enabled, the bar is collapsed until the
 * mouse reaches the top edge of the window, then it slides in as one row (Spark buttons
 * just left of minimize / maximize / close). Disable with localStorage "spark.topBarAutoHide" = "0".
 */
const STORAGE_KEY = "spark.topBarAutoHide";
// The packaged Windows/Linux window is frameless and Chromium owns the first ~4-8px inside each edge as a
// non-client resize zone that never delivers mouse events to the page (same finding as the sidebar hover strip).
// A 4px trigger sat inside that dead zone, so the bar only appeared where a no-drag button happened to be (right side).
// Trigger at 12px, and also expose a real full-width hover strip (see requestTopBarReveal).
// v12 (Zen compact-mode numbers): Zen keeps an 8px strip (--zen-element-separation) at the top and reveals on hover over it.
// With the native cursor feed that strip is both drag area and hover target, so the trigger is 8px; the pointer-event
// fallback (no native feed) keeps the wide zone because Chromium swallows the first pixels at a frameless edge.
// v15: the visible 8px collapsed strip sits BELOW a 6px drag spacer (WorkspaceShellLayout top spacer), and a maximized
// Windows window adds its own offset, so an 8px trigger covered only the spacer and a sliver of the strip. 16px covers
// the spacer plus the whole strip with slack.
const EDGE_REVEAL_NATIVE_PX = 16;
const EDGE_REVEAL_FALLBACK_PX = 32;
const KEEP_OPEN_PX = 58; // 6px top spacer + the revealed 48px bar, plus slack
// v11: hide starts 50 ms after the pointer leaves (v9 was 600, v10 was 200; Chasin wants collapse within ~150 ms).
// Zen with its native mouse tracker hides immediately on leave (its 1000 ms toolbar-hide-after-hover is only a fallback).
const HIDE_DELAY_MS = 0;
// While a menu is open the hide timer re-polls at this interval instead of giving up.
const POPUP_REPOLL_MS = 100;

let revealed = false;
const listeners = new Set<() => void>();

function setRevealed(next: boolean) {
  if (revealed === next) return;
  revealed = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Called by the full-width hover strip: reveal at once, no pointer-position guesswork. */
export function requestTopBarReveal() {
  setRevealed(true);
}

export function isTopBarAutoHideEnabled(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function hasOpenPopup(): boolean {
  // v11: only a popup that is actually on screen counts. Mounted-but-closed Radix content
  // (role=menu/dialog/listbox nodes kept in the DOM) used to pin the bar open.
  const nodes = document.querySelectorAll(
    '[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"],[data-radix-popper-content-wrapper]',
  );
  for (const node of nodes) {
    if ((node as HTMLElement).getClientRects().length > 0) return true;
  }
  return false;
}

/** Returns whether the bar is currently revealed; installs the pointer tracking while enabled. */
export function useTopBarRevealed(enabled: boolean): boolean {
  const value = useSyncExternalStore(
    subscribe,
    () => revealed,
    () => false,
  );
  useEffect(() => {
    if (!enabled) return undefined;
    let hideTimer: ReturnType<typeof setTimeout> | null = null;
    const clearHide = () => {
      if (hideTimer !== null) clearTimeout(hideTimer);
      hideTimer = null;
    };
    const scheduleHide = () => {
      if (hideTimer !== null) return;
      hideTimer = setTimeout(() => {
        hideTimer = null;
        if (hasOpenPopup()) {
          // A menu/tooltip from the bar is open: keep the bar, re-check shortly.
          hideTimer = setTimeout(() => {
            hideTimer = null;
            if (!hasOpenPopup()) setRevealed(false);
            else scheduleHide();
          }, POPUP_REPOLL_MS);
          return;
        }
        setRevealed(false);
      }, HIDE_DELAY_MS);
    };
    // v11: pointer position drives everything; mouseleave is only the fallback for exits
    // too fast for another pointermove to fire inside the window.
    const handleY = (clientY: number) => {
      if (clientY <= (isNativeEdgeCursorAvailable() ? EDGE_REVEAL_NATIVE_PX : EDGE_REVEAL_FALLBACK_PX)) {
        clearHide();
        setRevealed(true);
        return;
      }
      if (!revealed) return;
      if (clientY <= KEEP_OPEN_PX || hasOpenPopup()) {
        clearHide();
        return;
      }
      scheduleHide();
    };
    const onMove = (event: PointerEvent) => handleY(event.clientY);
    // Native feed: also fires while the pointer is over a drag region (the bezel strip or the revealed bar).
    const offNative = onNativeEdgeCursor((cursor) => {
      if (!cursor.inside) {
        if (revealed) scheduleHide();
        return;
      }
      handleY(cursor.y);
    });
    const onLeaveWindow = () => {
      // v11: leaving through ANY edge, including the top, starts the hide timer.
      // v9/v10 re-revealed the bar on a top-edge exit and started no timer, so the bar
      // stayed open until the pointer came back in and moved down.
      if (revealed) scheduleHide();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeaveWindow);
    return () => {
      clearHide();
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeaveWindow);
      offNative();
      setRevealed(false);
    };
  }, [enabled]);
  return enabled ? value : true;
}
