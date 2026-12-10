import { useCallback, useEffect, useState } from "react";
import { recordShortcutBinding } from "@/shortcuts/bindings.js";

export interface ShortcutKeySearch {
  /** Armed state: waiting for the user to press a key combination. */
  armed: boolean;
  /** The captured combination (null = key filter not enabled). Keyboard exclusivity suppression is managed by the settings page aggregated by armed. */
  binding: string | null;
  /** Toggle the armed state. Before activating, the caller must first cancel inline recording (mutually exclusive, see ShortcutSettingsSection). */
  toggle: () => void;
  /** Exit the armed state (keeping the filter of the captured combination). */
  disarm: () => void;
  /** Clear the captured combination (the filter returns to plain text). */
  clear: () => void;
}

/**
 * Settings page "search by key combination" state machine (same as VSCode keyboard shortcuts):
 * Escape exits the armed state; Backspace clears the captured combination; other events are captured through the kernel recorder
 * (including platform normalization), and on success the armed state is exited and the filter stays until cleared manually.
 * Keys that cannot appear in the command table, such as a bare letter (recorder invalid), are silently ignored, waiting for the next valid combination.
 * The comparison rule for filter hits is conflicts.isSamePhysicalBinding (physical equivalence, win's
 * Ctrl+m ≡ CmdOrCtrl+m), seeing the same table as conflict detection.
 */
export function useShortcutKeySearch(): ShortcutKeySearch {
  const [armed, setArmed] = useState(false);
  const [binding, setBinding] = useState<string | null>(null);

  useEffect(() => {
    if (!armed) {
      return;
    }
    function handleKeySearchKeydown(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setArmed(false);
        return;
      }
      if (event.key === "Backspace") {
        setBinding(null);
        return;
      }
      const result = recordShortcutBinding(event);
      if (result.kind !== "binding") {
        return;
      }
      setBinding(result.binding);
      setArmed(false);
    }

    window.addEventListener("keydown", handleKeySearchKeydown, true);
    return () => {
      window.removeEventListener("keydown", handleKeySearchKeydown, true);
    };
  }, [armed]);

  const toggle = useCallback(() => setArmed((current) => !current), []);
  const disarm = useCallback(() => setArmed(false), []);
  const clear = useCallback(() => setBinding(null), []);

  return { armed, binding, toggle, disarm, clear };
}
