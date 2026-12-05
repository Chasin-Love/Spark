/**
 * Shortcut conflict policy - the reserved-key blacklist, physical-equivalence normalization, occupancy detection and second-confirmation takeover.
 *
 * Split out of bindings.ts (kernel vs conflict policy layering, and bindings.ts has a max-lines gate):
 * key matching/recording/the effective table remain in bindings.ts, and this module only answers "can this binding land".
 */
import { SHORTCUT_COMMANDS, type ShortcutCommandId } from "@spark/shared";

import {
  isAppleKeyboardPlatform,
  type KeyboardShortcutPlatformInfo,
} from "../lib/keyboardShortcuts.js";
import { canonicalShortcutBindingKey, resolveEffectiveShortcutBindings } from "./bindings.js";

/**
 * Reserved-key blacklist: native browser/editing behavior, refresh and dev tools, the whole function-key range,
 * single keys with fixed component interaction. Comparison happens after normalization (canonical keys, see checkShortcutBindingConflict);
 * command table default bindings must not intersect it (asserted by unit tests, global scope only).
 * Note: among Escape/Enter/Tab/Space/Backspace, Enter has entered the key-name whitelist (the composer scope needs it),
 * and is explicitly listed in the blacklist to block the global scope; Escape/Tab/Space/Backspace are still not in the key-name whitelist.
 */
export const RESERVED_BINDINGS: ReadonlySet<string> = new Set([
  // Native editing behavior (primary modifier combos)
  ...["c", "v", "x", "z", "a", "y", "s", "p", "l"].map((key) => `CmdOrCtrl+${key}`),
  "CmdOrCtrl+Shift+z",
  // Refresh and dev tools
  "CmdOrCtrl+r",
  "CmdOrCtrl+Shift+r",
  "CmdOrCtrl+Shift+i",
  "CmdOrCtrl+Shift+j",
  "CmdOrCtrl+Shift+c",
  // The whole function-key range (any combo with modifiers of F1-F12)
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  ...Array.from({ length: 12 }, (_, index) => `CmdOrCtrl+F${index + 1}`),
  ...Array.from({ length: 12 }, (_, index) => `CmdOrCtrl+Shift+F${index + 1}`),
  // Single arrow keys (fixed component interaction)
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  // Enter: after the key-name whitelist was opened up, the global scope must block it explicitly
  // (making the dialog confirm key global would ruin all confirm interactions); the composer scope is not subject to this limit.
  "Enter",
]);

/**
 * The fixed accelerator Cmd+M of the macOS system menu role:"minimize" (new scenario B):
 * the system menu eats the key before the renderer, so binding it is a dead binding, and no scope command may occupy/take it.
 * Effective on mac only - on win/linux CmdOrCtrl+m is physically equivalent to Ctrl+M (the openModelMenu default key),
 * and goes through occupancy detection rather than reserved blocking. After the toolbar triple keys were promoted, this entry is the only mac defense for CmdOrCtrl+m.
 */
const MACOS_MENU_RESERVED_BINDINGS: ReadonlySet<string> = new Set(["CmdOrCtrl+m"]);

/**
 * Whether two binding strings are the same physical combination (canonical keys equal): conflict detection's normalization is reused for search,
 * and the settings page "search by key combination" uses it to match CmdOrCtrl+m recorded on win and explicit Ctrl+m as the same entry.
 * If either string fails to parse, they are not equal (consistent with the null short-circuit semantics of conflict detection).
 */
export function isSamePhysicalBinding(
  a: string,
  b: string,
  options?: { platformInfo?: KeyboardShortcutPlatformInfo },
): boolean {
  const isApple = isAppleKeyboardPlatform(options?.platformInfo);
  const keyA = canonicalShortcutBindingKey(a, isApple);
  const keyB = canonicalShortcutBindingKey(b, isApple);
  return keyA !== null && keyA === keyB;
}

/** The canonical comparison keys of the reserved-key blacklist (built lazily per platform; canonicalization lets equivalent variants hand-edited into setting.json be blocked too). */
let reservedCanonicalKeysCache: {
  apple: ReadonlySet<string>;
  nonApple: ReadonlySet<string>;
} | null = null;
function getReservedCanonicalKeys(): {
  apple: ReadonlySet<string>;
  nonApple: ReadonlySet<string>;
} {
  if (reservedCanonicalKeysCache === null) {
    const apple = new Set<string>();
    const nonApple = new Set<string>();
    for (const binding of RESERVED_BINDINGS) {
      const appleKey = canonicalShortcutBindingKey(binding, true);
      if (appleKey !== null) {
        apple.add(appleKey);
      }
      const nonAppleKey = canonicalShortcutBindingKey(binding, false);
      if (nonAppleKey !== null) {
        nonApple.add(nonAppleKey);
      }
    }
    reservedCanonicalKeysCache = { apple, nonApple };
  }
  return reservedCanonicalKeysCache;
}

export interface ShortcutBindingConflict {
  kind: "reserved" | "occupied";
  /** The occupying command when occupied. */
  ownerCommandId?: ShortcutCommandId;
  binding: string;
}

/**
 * Conflict detection (reject + mark red policy): whether binding newBinding to commandId would be rejected.
 * Returning null means it can be bound. The existing bindings of commandId itself do not count as conflicts (override semantics is whole-group replacement).
 * Scope isolation: occupancy is compared only with commands in the **same scope** (the composer's CmdOrCtrl+Enter
 * coexisting with a global command does not count as a conflict); the reserved blacklist only blocks rebinding in the global scope.
 * Physical-equivalence normalization (new): the blacklist and occupancy comparisons both run on canonical keys, so platform-equivalent
 * combinations (win/linux CmdOrCtrl == Ctrl) are not missed.
 */
export function checkShortcutBindingConflict(
  commandId: ShortcutCommandId,
  newBinding: string,
  overrides?: Record<string, readonly string[]>,
  options?: {
    menuChannelReserved?: boolean;
    /** Defaults to reading the runtime navigator (unit tests pass it explicitly to pin the platform semantics). */
    platformInfo?: KeyboardShortcutPlatformInfo;
  },
): ShortcutBindingConflict | null {
  const commandEntry = SHORTCUT_COMMANDS.find((entry) => entry.id === commandId);
  const commandScope = commandEntry?.scope ?? "global";
  const isApple = isAppleKeyboardPlatform(options?.platformInfo);
  const newKey = canonicalShortcutBindingKey(newBinding, isApple);
  // The macOS Cmd+M minimize defense is scope-independent: the system menu eats the key before any renderer dispatch,
  // so binding it to a composer command is likewise a dead binding.
  if (isApple && MACOS_MENU_RESERVED_BINDINGS.has(newBinding)) {
    return { kind: "reserved", binding: newBinding };
  }
  if (commandScope === "global") {
    if (newKey !== null && getReservedCanonicalKeys()[isApple ? "apple" : "nonApple"].has(newKey)) {
      return { kind: "reserved", binding: newBinding };
    }
  }
  const effective = resolveEffectiveShortcutBindings(overrides, options?.platformInfo);
  for (const entry of SHORTCUT_COMMANDS) {
    if (entry.id === commandId) {
      continue;
    }
    // Scope isolation: the same key across scopes does not count as a conflict
    if ((entry.scope ?? "global") !== commandScope) {
      continue;
    }
    for (const binding of effective[entry.id] ?? []) {
      const candidateKey = canonicalShortcutBindingKey(binding, isApple);
      if (newKey !== null && candidateKey === newKey) {
        // Web menu-channel commands are not configurable, but their default keys are still consumed by the root-level fallback listener
        // (useRootPlatformEffects always responds to Cmd/Ctrl+N, O) - reject as a reserved key,
        // and provide no takeover entry, otherwise after a takeover the same key would do two actions.
        if (options?.menuChannelReserved && entry.channel === "menu") {
          return { kind: "reserved", binding: newBinding };
        }
        return { kind: "occupied", ownerCommandId: entry.id, binding: newBinding };
      }
    }
  }
  return null;
}

/**
 * "Takeover" after second confirmation (an in-app command occupies, and rebinding is allowed after confirmation):
 * bind newBinding to commandId with row-level semantics, and remove it from the effective table of the other command currently occupying that binding -
 * the taken command is written into overrides = its effective bindings minus newBinding, which may be an explicit empty array (= unset, no fallback to default).
 * Physical-equivalence normalization (new): platform-equivalent entries (such as win's Ctrl+m and CmdOrCtrl+m) are cleared together.
 * Row-level semantics: a takeover only changes the "conflict handling", not the row-level operation the user originally chose -
 * options.mode/bindingIndex are consistent with the recording state: replace + index -> replace that entry (other bindings kept);
 * add, or bindingIndex null (recording the first for an unassigned row) -> append; default (old callers) -> whole-group replacement with a single key.
 */
export function buildShortcutOverridesAfterSteal(
  overrides: Record<string, readonly string[]> | undefined,
  commandId: ShortcutCommandId,
  newBinding: string,
  options?: {
    platformInfo?: KeyboardShortcutPlatformInfo;
    /** Recording mode (from the settings page RecordingState): replace = row-level replacement, add = append; default = whole-group replacement. */
    mode?: "replace" | "add";
    /** The target index of replace mode. */
    bindingIndex?: number | null;
  },
): Record<string, string[]> {
  const isApple = isAppleKeyboardPlatform(options?.platformInfo);
  const newKey = canonicalShortcutBindingKey(newBinding, isApple);
  const effective = resolveEffectiveShortcutBindings(overrides, options?.platformInfo);
  const commandEntry = SHORTCUT_COMMANDS.find((entry) => entry.id === commandId);
  const commandScope = commandEntry?.scope ?? "global";
  const next: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    next[key] = [...value];
  }
  const currentBindings = effective[commandId] ?? [];
  if (options?.mode === "replace" && options.bindingIndex != null) {
    const target = options.bindingIndex;
    next[commandId] = currentBindings.map((binding, index) =>
      index === target ? newBinding : binding,
    );
  } else if (options?.mode === "add" || options?.bindingIndex === null) {
    next[commandId] = [...currentBindings, newBinding];
  } else {
    next[commandId] = [newBinding];
  }
  for (const entry of SHORTCUT_COMMANDS) {
    if (entry.id === commandId) {
      continue;
    }
    // Scope isolation: a takeover only clears the occupancy of commands in the same scope
    if ((entry.scope ?? "global") !== commandScope) {
      continue;
    }
    const remaining = (effective[entry.id] ?? []).filter((binding) => {
      const candidateKey = canonicalShortcutBindingKey(binding, isApple);
      return newKey === null || candidateKey !== newKey;
    });
    if (remaining.length !== (effective[entry.id] ?? []).length) {
      next[entry.id] = remaining;
    }
  }
  return next;
}

/**
 * "Add binding" (one command can hold multiple key sets, shown as A / B): append newBinding after the command's existing effective bindings
 * (including the default key). Override semantics is whole-group replacement, so appending must write the complete list of
 * default + existing overrides into overrides, otherwise the unoverridden default key would be lost.
 * A physically equivalent duplicate within the same command is rejected first by the caller (the settings page recording entry), and is not validated again here.
 */
export function buildShortcutOverridesAfterAppend(
  overrides: Record<string, readonly string[]> | undefined,
  commandId: ShortcutCommandId,
  newBinding: string,
): Record<string, string[]> {
  const effective = resolveEffectiveShortcutBindings(overrides);
  const next: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    next[key] = [...value];
  }
  next[commandId] = [...(effective[commandId] ?? []), newBinding];
  return next;
}

/**
 * The row-level operations of the split-row model are all based on "writing the whole effective list back to overrides", and the three builders are used together:
 * AfterAppend (append one), WithoutBindingAt (delete entry index, deleting to empty is an explicit [] unassigned),
 * WithBindingAt (replace entry index). A physically equivalent duplicate within the same command is rejected first by the settings page recording entry.
 */

/** Split-row delete: remove entry bindingIndex of the effective list and write the whole group back to overrides (spec §8). */
export function buildShortcutOverridesWithoutBindingAt(
  overrides: Record<string, readonly string[]> | undefined,
  commandId: ShortcutCommandId,
  bindingIndex: number,
): Record<string, string[]> {
  const effective = resolveEffectiveShortcutBindings(overrides);
  const next: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    next[key] = [...value];
  }
  next[commandId] = (effective[commandId] ?? []).filter((_, index) => index !== bindingIndex);
  return next;
}

/** Split-row replace: replace entry bindingIndex of the effective list with newBinding and write the whole group back to overrides (spec §8). */
export function buildShortcutOverridesWithBindingAt(
  overrides: Record<string, readonly string[]> | undefined,
  commandId: ShortcutCommandId,
  bindingIndex: number,
  newBinding: string,
): Record<string, string[]> {
  const effective = resolveEffectiveShortcutBindings(overrides);
  const next: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    next[key] = [...value];
  }
  next[commandId] = (effective[commandId] ?? []).map((binding, index) =>
    index === bindingIndex ? newBinding : binding,
  );
  return next;
}
