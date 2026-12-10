/**
 * Shortcut display labels - binding string -> platform display formatting.
 * Split out of bindings.ts (the display layer is independent of matching/recording/conflict, and bindings.ts has a max-lines gate).
 */
import { parseShortcutBinding } from "@spark/shared";

import {
  isAppleKeyboardPlatform,
  type KeyboardShortcutPlatformInfo,
} from "../lib/keyboardShortcuts.js";

/**
 * Binding string -> per-key tokens (for keycap rendering on the settings page): macOS ["⇧","⌘","P"],
 * Windows/Linux ["Ctrl","Shift","P"]. Label display and keycap rendering share the same token sequence,
 * so the ordering convention exists in only one place; each token renders its own Kbd keycap, so the size does not drift with content.
 */
export function formatShortcutBindingLabelParts(
  binding: string,
  platformInfo?: KeyboardShortcutPlatformInfo,
): string[] {
  const parsed = parseShortcutBinding(binding);
  if (parsed === null) {
    return [binding];
  }

  const displayKey =
    parsed.key === "=" ? "+" : parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key;
  const isApple = isAppleKeyboardPlatform(platformInfo);

  if (isApple) {
    // Apple convention modifier order: Ctrl Alt Shift Cmd
    const parts: string[] = [];
    if (parsed.altGr) {
      parts.push("⌃", "⌥");
    } else {
      if (parsed.ctrl) {
        parts.push("⌃");
      }
      if (parsed.alt) {
        parts.push("⌥");
      }
    }
    if (parsed.shift) {
      parts.push("⇧");
    }
    if (parsed.cmdOrCtrl) {
      parts.push("⌘");
    }
    parts.push(displayKey);
    return parts;
  }

  const parts: string[] = [];
  if (parsed.cmdOrCtrl || parsed.ctrl) {
    parts.push("Ctrl");
  }
  if (parsed.altGr) {
    parts.push("Alt");
  } else if (parsed.alt) {
    parts.push("Alt");
  }
  if (parsed.shift) {
    parts.push("Shift");
  }
  parts.push(displayKey);
  return parts;
}

/**
 * Binding string -> platform display label. macOS uses the symbol style (Cmd K, Ctrl Alt Shift Cmd P), Windows/Linux use the
 * Ctrl+Shift+P style; "=" is shown as "+" (zoom semantics), named keys as they are.
 */
export function formatShortcutBindingLabel(
  binding: string,
  platformInfo?: KeyboardShortcutPlatformInfo,
): string {
  return formatShortcutBindingLabelParts(binding, platformInfo).join(
    isAppleKeyboardPlatform(platformInfo) ? " " : "+",
  );
}
