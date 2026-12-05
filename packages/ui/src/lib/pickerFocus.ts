export function isCoarseTouchDevice(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }

  return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function shouldRestoreChatInputFocusAfterPickerClose({
  isCoarseTouchDevice: coarseTouch,
}: {
  isCoarseTouchDevice: boolean;
}): boolean {
  // On a touch phone, after the toolbar popover closes, sending focus back to the contenteditable
  // would pop the system soft keyboard up again over the remote-control UI; on desktop the keep-typing keyboard flow after close is preserved.
  return !coarseTouch;
}
