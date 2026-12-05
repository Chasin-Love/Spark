import { useEffect, useRef } from "react";
import { SHORTCUT_COMMANDS, type ShortcutCommandId } from "@spark/shared";
import {
  isEditableShortcutEventTarget,
  isShiftOnlyPrintableBinding,
  isShortcutRecordingActive,
  matchesShortcutBinding,
} from "@/shortcuts/bindings.js";
import { useEffectiveShortcutBindings } from "@/shortcuts/useShortcutBindings.js";

/** Handler table for window-channel shortcuts: command ID → callback; null/missing means the command is currently unavailable. */
export type AppKeyboardHandlers = Partial<Record<ShortcutCommandId, (() => void) | null>>;

/**
 * Thin shell for global keyboard dispatch: window keydown capture → generic kernel matching → command handler.
 *
 * - All key binding knowledge is in the shortcuts kernel (effective table + matcher); this hook knows no specific key;
 * - When a handler is null/missing, preventDefault is not called (when a feature is unavailable the browser default is let through, such as history navigation);
 * - Interaction note: intercepted in the capture phase, so that when focus is in an ordinary page area it is not taken by browser or desktop shell defaults;
 * - The listener is attached only once, and handlers/the effective table are passed through refs, so after a key change in the settings page the next key press dispatches by the new binding.
 */
export function useAppKeyboard(handlers: AppKeyboardHandlers) {
  const effective = useEffectiveShortcutBindings();
  const stateRef = useRef({ handlers, effective });
  stateRef.current = { handlers, effective };

  useEffect(() => {
    function handleWindowKeydown(event: KeyboardEvent) {
      if (event.repeat || event.isComposing) {
        return;
      }
      // Recording state short-circuit: the recording listener is registered later than this one (same phase, first registered runs first); without the short-circuit,
      // the combination being recorded would first trigger the original command, and rebinding would never succeed (see the setShortcutRecordingActive comment).
      if (isShortcutRecordingActive()) {
        return;
      }

      const { handlers: currentHandlers, effective: currentEffective } = stateRef.current;
      // A pure Shift+printable-key binding (such as Shift+f) and "typing an uppercase letter" are the same physical event,
      // so such bindings are skipped when focus is in an editable element (chat input/search box/terminal), otherwise the user cannot type the matching uppercase letter.
      const editableTarget = isEditableShortcutEventTarget(event.target);
      for (const entry of SHORTCUT_COMMANDS) {
        if (entry.channel !== "window") {
          continue;
        }
        // composer-scoped commands are consumed by the composer's Lexical plugin, and global dispatch knows nothing about them
        if (entry.scope === "composer") {
          continue;
        }
        const handler = currentHandlers[entry.id];
        if (!handler) {
          continue;
        }
        const bindings = currentEffective[entry.id];
        if (!bindings || bindings.length === 0) {
          continue;
        }
        for (const binding of bindings) {
          if (editableTarget && isShiftOnlyPrintableBinding(binding)) {
            continue;
          }
          if (matchesShortcutBinding(event, binding)) {
            event.preventDefault();
            handler();
            return;
          }
        }
      }
    }

    window.addEventListener("keydown", handleWindowKeydown, true);
    return () => {
      window.removeEventListener("keydown", handleWindowKeydown, true);
    };
  }, []);
}
