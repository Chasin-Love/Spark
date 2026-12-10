/**
 * V4 composer toolbar keyboard hotkeys (composer parity).
 *
 * The judgment is pure logic (no store / protocol dependency, consuming only the config catalog options and callbacks).
 * The callbacks at the binding site only modify the Composer:
 * - Ctrl+M        -> open the model menu (openRequestKey increments, consumed by ModelConfigSelect)
 * - Ctrl+Shift+M  -> cycle the mode of the next Submission
 * - Ctrl+T        -> cycle the thinking depth of the next Submission
 *
 * The three hotkeys have been promoted to command-table commands (openModelMenu / cycleSessionMode /
 * cycleThoughtLevel, window channel global scope), key matching reads the effective table and can be rebound in the settings page;
 * the default keys keep the existing behavior, zero change.
 */
import { useEffect, useRef } from "react";
import type { ShortcutCommandId, SparkConfigOption } from "@spark/shared";
import {
  isShortcutRecordingActive,
  matchesShortcutBinding,
  type EffectiveShortcutBindings,
} from "@/shortcuts/bindings.js";
import { useEffectiveShortcutBindings } from "@/shortcuts/useShortcutBindings.js";
import { logger } from "@/logger.js";
import { useConfirmDialogStore } from "@/store/confirmDialogStore.js";

type ChatToolbarShortcutKey = "m" | "ctrlShiftM" | "t" | null;

/** The old chatInputControlShortcuts.getChatToolbarShortcutKey restored as is. */
export function getChatToolbarShortcutKey(
  category: SparkConfigOption["category"],
): ChatToolbarShortcutKey {
  switch (category) {
    case "model":
      return "m";
    case "mode":
      return "ctrlShiftM";
    case "thought_level":
      return "t";
    default:
      return null;
  }
}

/** Compute the next cycle value of a select option (used by mode cycling). */
export function getNextConfigSelectValue(
  option: Pick<SparkConfigOption, "type" | "currentValue" | "options">,
): string | null {
  if (option.type !== "select" || !option.options?.length) {
    return null;
  }

  const currentValue = String(option.currentValue);
  const currentIndex = option.options.findIndex((candidate) => candidate.value === currentValue);
  const nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % option.options.length;

  return option.options[nextIndex]?.value ?? null;
}

interface ToolbarShortcutKeyboardEvent {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  defaultPrevented: boolean;
  repeat: boolean;
  isComposing: boolean;
}

interface ToolbarShortcutState {
  hasAnyOption: boolean;
  toolbarDisabled: boolean;
  modelMenuDisabled: boolean;
  modelOption?: SparkConfigOption;
  modeOption?: SparkConfigOption;
  thoughtOption?: SparkConfigOption;
}

type ToolbarShortcutAction = "openModelMenu" | "cycleSessionMode" | "cycleThoughtLevel";

/**
 * Resolve the toolbar action by the effective table (toolbar hotkeys promoted to configurable commands).
 * Key matching goes through the kernel (command table + matcher, exact modifier matching, consistent with the semantics of the old matchesCtrlShortcut series
 * for "Ctrl+m" / "Ctrl+Shift+m" / "Ctrl+t"); the original option ownership and disabled
 * gating stay unchanged. The event and effective table are passed in by the caller, so the pure function can be unit tested on its own.
 */
export function resolveToolbarShortcutAction(
  event: ToolbarShortcutKeyboardEvent,
  effective: EffectiveShortcutBindings,
  {
    hasAnyOption,
    toolbarDisabled,
    modelMenuDisabled,
    modelOption,
    modeOption,
    thoughtOption,
  }: ToolbarShortcutState,
): ToolbarShortcutAction | null {
  if (
    !hasAnyOption ||
    toolbarDisabled ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing
  ) {
    return null;
  }

  const candidates: ReadonlyArray<{
    action: ToolbarShortcutAction;
    commandId: ShortcutCommandId;
    expectedKey: ChatToolbarShortcutKey;
    option?: SparkConfigOption;
    disabled?: boolean;
  }> = [
    {
      action: "openModelMenu",
      commandId: "openModelMenu",
      expectedKey: "m",
      option: modelOption,
      disabled: modelMenuDisabled,
    },
    {
      action: "cycleSessionMode",
      commandId: "cycleSessionMode",
      expectedKey: "ctrlShiftM",
      option: modeOption,
    },
    {
      action: "cycleThoughtLevel",
      commandId: "cycleThoughtLevel",
      expectedKey: "t",
      option: thoughtOption,
    },
  ];

  for (const candidate of candidates) {
    if (candidate.disabled) {
      continue;
    }
    if (
      !candidate.option ||
      getChatToolbarShortcutKey(candidate.option.category) !== candidate.expectedKey
    ) {
      continue;
    }
    for (const binding of effective[candidate.commandId] ?? []) {
      if (matchesShortcutBinding(event, binding)) {
        return candidate.action;
      }
    }
  }

  return null;
}

export function useToolbarShortcutBindings(params: {
  hasAnyOption: boolean;
  toolbarDisabled: boolean;
  modelMenuDisabled: boolean;
  modelOption?: SparkConfigOption;
  modeOption?: SparkConfigOption;
  thoughtOption?: SparkConfigOption;
  onOpenModelMenu: () => void;
  /** Ctrl+Shift+M: modeled on thought level, quickly switch the session mode in option order without opening the menu. */
  onCycleSessionMode: () => void;
  /** Ctrl+T: keep the thought level quick switch, unaffected by the default select menu interaction. */
  onCycleThoughtLevel: () => void;
}) {
  const {
    hasAnyOption,
    toolbarDisabled,
    modelMenuDisabled,
    modelOption,
    modeOption,
    thoughtOption,
    onOpenModelMenu,
    onCycleSessionMode,
    onCycleThoughtLevel,
  } = params;
  // The toolbar hotkeys have been promoted to command-table commands, and key matching reads the effective table - a rebind in the settings page takes effect immediately
  const effectiveBindings = useEffectiveShortcutBindings();
  const effectiveRef = useRef(effectiveBindings);
  effectiveRef.current = effectiveBindings;

  useEffect(() => {
    if (!hasAnyOption) {
      return;
    }

    function handleWindowKeydown(event: KeyboardEvent) {
      // In recording state the keyboard belongs exclusively to the recorder. This listener is registered before the recording listener (same capture phase),
      // and without short-circuiting, key previews during recording would really trigger toolbar actions.
      if (
        isShortcutRecordingActive() ||
        useConfirmDialogStore.getState().pendingRequest?.presentation === "yolo-confirmation"
      ) {
        return;
      }
      // On Windows/Linux Cmd/Ctrl+P is already used by useAppKeyboard for "Search
      // files", which conflicts with the same kind of key as the toolbar's old Ctrl+P. Mode switching was changed to Ctrl+Shift+M, and still respects
      // defaultPrevented, to avoid duplicate handling with other capture-phase shortcuts.
      const state = {
        hasAnyOption,
        toolbarDisabled,
        modelMenuDisabled,
        modelOption,
        modeOption,
        thoughtOption,
      };
      const action = resolveToolbarShortcutAction(event, effectiveRef.current, state);
      if (!action) {
        // Diagnostic logging is decoupled from the effective table - it logs
        // "model menu not opened" only when the pressed key is really bound to openModelMenu (after a rebind the old key should not log by mistake, and the new key's failure no longer goes without a log).
        const openModelMenuBound = (effectiveRef.current.openModelMenu ?? []).some((binding) =>
          matchesShortcutBinding(event, binding),
        );
        if (openModelMenuBound) {
          logger.debug("[V4ComposerToolbar] The model menu hotkey did not open the model menu", {
            hasModelOption: Boolean(modelOption),
            shortcutKey: getChatToolbarShortcutKey(modelOption?.category),
            modelMenuDisabled,
          });
        }
        return;
      }

      event.preventDefault();
      if (action === "openModelMenu") {
        logger.debug("[V4ComposerToolbar] Ctrl+M opens the model menu");
        onOpenModelMenu();
        return;
      }

      if (action === "cycleSessionMode") {
        onCycleSessionMode();
        return;
      }

      if (action === "cycleThoughtLevel") {
        onCycleThoughtLevel();
      }
    }

    window.addEventListener("keydown", handleWindowKeydown, true);
    return () => {
      window.removeEventListener("keydown", handleWindowKeydown, true);
    };
  }, [
    hasAnyOption,
    toolbarDisabled,
    modelMenuDisabled,
    modeOption,
    modelOption,
    onOpenModelMenu,
    onCycleSessionMode,
    onCycleThoughtLevel,
    thoughtOption,
  ]);
}
