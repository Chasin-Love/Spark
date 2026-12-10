/**
 * The voice input shortcut toggleVoiceInput (docs/chat/composer-voice-input.md "Shortcut").
 *
 * - One press is equivalent to clicking the microphone button: first move focus to the input box, then call the hook's toggle; state is still driven only by toggle.
 * - The key binding reads the effective table (default CmdOrCtrl+Shift+D, rebindable; when the user has explicitly bound it to another command the effective table is empty and it does not respond).
 * - A window may hold several Composers: whether this Composer handles it is decided by the caller's ownsEvent
 *   (SessionPane routes by the conversation area where the event target is), and this hook does not know panes.
 * - "Recognizing" does not respond at all, consistent with the button: the key is not intercepted and focus is not moved.
 * - A pure Shift+printable character binding does not match inside an editable target, consistent with the exemption rule of useAppKeyboard.
 * - Only one lifecycle log per key press, not growing with the message stream.
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import type { LexicalChatInputHandle } from "@/LexicalChatInput.js";
import { logger } from "@/logger.js";
import {
  isEditableShortcutEventTarget,
  isShiftOnlyPrintableBinding,
  isShortcutEventNoise,
  isShortcutRecordingActive,
  matchesShortcutBinding,
} from "@/shortcuts/bindings.js";
import { formatShortcutBindingLabel } from "@/shortcuts/label.js";
import { useEffectiveShortcutBindings } from "@/shortcuts/useShortcutBindings.js";
import type { VoiceInputState } from "@/voice-input/contract.js";

export function useVoiceInputShortcut(options: {
  /** Effective only when the microphone button is shown */
  enabled: boolean;
  /** Whether this key press is handled by this Composer; the default means this Composer does not receive the shortcut */
  ownsEvent: ((event: KeyboardEvent) => boolean) | undefined;
  inputApiRef: MutableRefObject<LexicalChatInputHandle | null>;
  state: VoiceInputState;
  toggle: () => void;
}): string {
  const { enabled, ownsEvent, inputApiRef, state, toggle } = options;
  const effective = useEffectiveShortcutBindings();
  const bindings = effective.toggleVoiceInput;
  const latestRef = useRef({ bindings, ownsEvent, state, toggle });
  latestRef.current = { bindings, ownsEvent, state, toggle };
  const active = enabled && ownsEvent !== undefined && bindings.length > 0;

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      // While recording a shortcut the keyboard belongs exclusively to the recorder; long press and IME composition do not trigger.
      if (event.defaultPrevented || isShortcutEventNoise(event) || isShortcutRecordingActive()) {
        return;
      }
      const current = latestRef.current;
      // Reason for the fix: the user can rebind voice input to a pure Shift+character (such as Shift+D), which is the same physical event as "typing an uppercase letter".
      // This listener once missed the editable-target exemption of useAppKeyboard, so typing an uppercase D in the input box would be swallowed and start the microphone.
      // The same rule is reused here: such bindings are skipped inside editable targets, and non-editable areas match as usual.
      const editableTarget = isEditableShortcutEventTarget(event.target);
      const matched = current.bindings.some(
        (binding) =>
          !(editableTarget && isShiftOnlyPrintableBinding(binding)) &&
          matchesShortcutBinding(event, binding),
      );
      if (!matched) return;
      if (!current.ownsEvent?.(event)) return;
      // Reason for the fix: the "recognizing" toggle is itself a no-op, but here preventDefault and focus were once done first,
      // which would snatch focus back to the Composer from another input box. In that state the button does not run the callback, and the shortcut likewise does not respond at all.
      if (current.state === "finishing") return;
      event.preventDefault();
      logger.lifecycle.info("[voice-input] shortcut");
      // Focus first, then toggle: Lexical's focus synchronously restores the last selection (falling to the end when there is no selection),
      // so what beginVoiceText reads is the cursor position the user sees. Focusing changes only the selection, and does not count as user input.
      inputApiRef.current?.focus();
      current.toggle();
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [active, inputApiRef]);

  // The tooltip shows the first currently effective binding; when unassigned it is an empty string and the key binding is not shown.
  return enabled && bindings[0] ? formatShortcutBindingLabel(bindings[0]) : "";
}
