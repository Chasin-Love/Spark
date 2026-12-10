// v143: decides whether the floating (auto-hide) sidebar must stay open after the pointer left.
// A visible menu always keeps it open. Keyboard focus inside it keeps it open only when the
// last input was the keyboard. After a mouse click, Radix hands focus back to the menu trigger
// by script and the browser can still report :focus-visible on it, which used to pin the
// sidebar open until the user clicked elsewhere.
export function shouldKeepSidebarOpen(input: {
  menuVisible: boolean;
  focusVisibleInside: boolean;
  lastInputWasKeyboard: boolean;
}): boolean {
  if (input.menuVisible) return true;
  return input.focusVisibleInside && input.lastInputWasKeyboard;
}
