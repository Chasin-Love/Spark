/**
 * Composer-scope shortcut resolution - a standalone module, whose only consumer is
 * the keyboard behavior plugin of LexicalChatInput; useAppKeyboard / the menu / the Web fallback listener have zero awareness of
 * composer commands. It depends only on the kernel matcher, not on DOM / React, and can be unit tested independently.
 */
import type { ShortcutBindingEvent } from "./bindings.js";
import { matchesShortcutBinding } from "./bindings.js";

/** The slice of composer-scope commands in the effective table (only these two matter, to avoid pulling in the full table's type dependency). */
export interface ComposerEffectiveBindings {
  readonly composerSend: readonly string[];
  readonly composerInsertNewline: readonly string[];
}

/** The final action of an Enter-family event inside the composer. */
export type ComposerKeyAction = "send" | "newline";

/**
 * Resolve the composer action by the effective table (rebinding layer, a unified open policy).
 *
 * Match against all effective bindings of `composerInsertNewline` / `composerSend` (newline is judged first:
 * an editing operation wrongly sending costs more) - **not limited to the Enter family**: the user may bind send to F9 or any key,
 * consistent with the open policy of other commands; on a hit return the action, and when nothing hits return null (the caller takes the existing main chain).
 *
 * The runtime gates of the send action (submitDisabled / mobile viewport enterSubmits / empty input /
 * reverse-delivery yielding) are enforced by the caller; this function only answers the part that "the key table decides".
 */
export function resolveComposerKeyAction(
  event: Pick<ShortcutBindingEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
  effective: ComposerEffectiveBindings,
  platformInfo?: { platform?: string; userAgent?: string },
): ComposerKeyAction | null {
  for (const binding of effective.composerInsertNewline ?? []) {
    if (matchesShortcutBinding(event, binding, platformInfo)) {
      return "newline";
    }
  }
  for (const binding of effective.composerSend ?? []) {
    if (matchesShortcutBinding(event, binding, platformInfo)) {
      return "send";
    }
  }
  return null;
}

/**
 * Whether a bare Enter should fall back to a newline (a pre-check of the main chain):
 * when the user has rebound `composerSend` away (the effective bindings no longer contain bare Enter, including an explicit empty array = unset),
 * a bare Enter no longer means send, and Lexical's newline is let through - the expected behavior after a "Ctrl+Enter fan" rebinds.
 */
export function shouldBareEnterFallThroughToNewline(effective: ComposerEffectiveBindings): boolean {
  return !effective.composerSend.includes("Enter");
}
