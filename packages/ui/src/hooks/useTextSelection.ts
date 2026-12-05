import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/** Unifies the listening for mouse, keyboard and touch selections; after the scope changes, an old selection must not be routed to the new task. */
export function useTextSelection<T>({
  rootRef,
  enabled,
  inspect,
  scopeKey,
  observeSelectionChange = false,
  repositionOnScroll = false,
}: {
  rootRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  inspect: () => T | null;
  scopeKey: unknown;
  observeSelectionChange?: boolean;
  /**
   * On scroll, recheck the selection and update the position instead of closing. The conversation timeline follows scroll automatically while an answer is being output
   * (it dispatches scroll even when the position does not change), and treating "scroll means close" would make the floating layer disappear as soon as it appears.
   * When the selection scrolls out of the visible range, inspect returns null and hides it.
   */
  repositionOnScroll?: boolean;
}) {
  const [snapshot, setSnapshot] = useState<{ scopeKey: unknown; value: T } | null>(null);
  const frameRef = useRef(0);
  // The user actively closed the floating layer (Esc, or clicked an action in the floating layer).
  // Cause of the problem: closing only cleared the floating layer state, and the selection on the page was still there. After scroll was changed to "recheck the selection", the next scroll
  // or container size change would read the same selection again and bring back the floating layer the user had just closed.
  // Once set, scroll and size changes no longer reopen the floating layer; it is reset only when the user operates the selection again (mouse, touch, keyboard, or the selection collapsing).
  const dismissedRef = useRef(false);
  const hide = useCallback(() => {
    window.cancelAnimationFrame(frameRef.current);
    setSnapshot(null);
  }, []);
  const close = useCallback(() => {
    dismissedRef.current = true;
    hide();
  }, [hide]);
  useEffect(() => {
    dismissedRef.current = false;
    hide();
    const root = rootRef.current;
    if (!root || !enabled) return;
    const schedule = () => {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = window.requestAnimationFrame(() => {
        const value = inspect();
        setSnapshot(value ? { scopeKey, value } : null);
      });
    };
    /** The user operated the selection: clear "closed" and decide whether to show based on the new selection. */
    const onUserSelect = () => {
      dismissedRef.current = false;
      schedule();
    };
    /** The position may have changed: only update a floating layer that is already shown (or temporarily hidden because it scrolled out of view), and do not reopen one the user closed. */
    const reposition = () => {
      if (!dismissedRef.current) schedule();
    };
    const onKey = (event: KeyboardEvent) => (event.key === "Escape" ? close() : onUserSelect());
    const onSelection = () => {
      if (window.getSelection()?.isCollapsed) {
        dismissedRef.current = false;
        hide();
      } else if (observeSelectionChange) {
        onUserSelect();
      }
    };
    const onScroll = repositionOnScroll ? reposition : hide;
    root.addEventListener("mouseup", onUserSelect);
    root.addEventListener("touchend", onUserSelect, { passive: true });
    document.addEventListener("keyup", onKey);
    document.addEventListener("selectionchange", onSelection);
    root.addEventListener("scroll", onScroll, { passive: true, capture: true });
    window.addEventListener("resize", hide);
    // Opening/collapsing the sidebar does not trigger window resize and does not necessarily trigger scroll, but after the timeline narrows the text reflows,
    // and a floating layer left in place would point to the wrong position; a floating layer that follows the selection is likewise repositioned after the container size changes.
    const resize =
      repositionOnScroll && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(reposition)
        : null;
    resize?.observe(root);
    return () => {
      resize?.disconnect();
      window.cancelAnimationFrame(frameRef.current);
      root.removeEventListener("mouseup", onUserSelect);
      root.removeEventListener("touchend", onUserSelect);
      document.removeEventListener("keyup", onKey);
      document.removeEventListener("selectionchange", onSelection);
      root.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", hide);
    };
  }, [
    close,
    enabled,
    hide,
    inspect,
    observeSelectionChange,
    repositionOnScroll,
    rootRef,
    scopeKey,
  ]);
  return {
    state: enabled && snapshot && snapshot.scopeKey === scopeKey ? snapshot.value : null,
    close,
  };
}
