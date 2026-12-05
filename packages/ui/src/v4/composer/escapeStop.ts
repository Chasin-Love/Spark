// composer parity: the ignore judgment for Esc -> stop (pure function, no host dependency).
export function shouldIgnoreEscapeForStopGeneration(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) {
    return true;
  }

  const path = event.composedPath();
  return path.some((target) => {
    if (!target || typeof target !== "object") {
      return false;
    }

    const maybeElement = target as {
      dataset?: { slot?: string };
      getAttribute?: (name: string) => string | null;
    };
    return (
      // When the Cmd/Ctrl+P file picker popup is closed with Escape, the same event continues to
      // bubble to the window; recognize the Radix/Dialog event path and skip stopping the task, so "closing the popup" does not wrongly stop generation.
      maybeElement.dataset?.slot === "dialog-content" ||
      maybeElement.getAttribute?.("role") === "dialog"
    );
  });
}
