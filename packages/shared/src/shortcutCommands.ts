/**
 * The shortcut command table and the binding serialization format: the single data source of all shortcuts in the repo.
 *
 * Design constraints:
 * - This file holds only pure data + pure functions, does not depend on DOM / Electron, and is shared by renderer / main / services;
 * - The same binding string form is used for setting.json persistence, renderer matching and Electron menu accelerator pass-through;
 * - Key-binding knowledge may converge only here; consumers (useAppKeyboard, the settings page, the menu) must not parse key bindings themselves.
 */

/** The dispatch channel of a shortcut command: window = renderer keyboard dispatch (same on all three ends); menu = desktop app menu accelerator. */
export type ShortcutChannel = "window" | "menu";

/** The ID of a configurable shortcut command, one-to-one with SHORTCUT_COMMANDS. */
export type ShortcutCommandId =
  | "toggleInterfaceMode"
  | "openOnboarding"
  | "openCommandCenter"
  | "openSettings"
  | "findInTask"
  | "toggleSidebar"
  | "switchTheme"
  | "toggleTerminal"
  | "toggleSidePane"
  | "toggleSidePaneFullView"
  | "previousConversation"
  | "nextConversation"
  | "navigateBack"
  | "navigateForward"
  | "openModelMenu"
  | "cycleSessionMode"
  | "cycleThoughtLevel"
  | "newTask"
  | "openWorkspace"
  | "closeActiveContext"
  | "zoomIn"
  | "zoomOut"
  | "resetZoom"
  | "composerSend"
  | "composerInsertNewline"
  | "toggleVoiceInput";

/**
 * Command scope: global = global dispatch (useAppKeyboard / menu accelerator);
 * composer = consumed by the Lexical keyboard behavior plugin when the chat input is focused, and the other dispatchers know nothing of it.
 * Enter-family keys can therefore be safely put in the table, since the blast radius is limited to the input box.
 */
export type ShortcutScope = "global" | "composer";

export interface ShortcutCommandEntry {
  readonly id: ShortcutCommandId;
  readonly channel: ShortcutChannel;
  /** Scope; defaults to global. */
  readonly scope?: ShortcutScope;
  /** The default binding, as a canonical serialized string; several entries mean a dual default (replaced as a whole group when overridden). */
  readonly defaultBindings: readonly string[];
}

/**
 * The command table: the single source of truth for shortcut commands.
 * Note: navigateBack/navigateForward are history forward/back; previousConversation/nextConversation
 * are "previous/next task" (an early prototype mixed the two up; this table is authoritative).
 */
export const SHORTCUT_COMMANDS: readonly ShortcutCommandEntry[] = [
  {
    id: "openCommandCenter",
    channel: "window",
    defaultBindings: ["CmdOrCtrl+k", "CmdOrCtrl+Shift+p"],
  },
  // Open the settings page: mac ⌘, / win·linux Ctrl+, (system convention, as in macOS Settings…, VSCode)
  { id: "openSettings", channel: "window", defaultBindings: ["CmdOrCtrl+,"] },
  { id: "findInTask", channel: "window", defaultBindings: ["CmdOrCtrl+f"] },
  { id: "toggleSidebar", channel: "window", defaultBindings: ["CmdOrCtrl+b"] },
  { id: "switchTheme", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+l"] },
  { id: "toggleTerminal", channel: "window", defaultBindings: ["CmdOrCtrl+j"] },
  { id: "toggleSidePane", channel: "window", defaultBindings: ["CmdOrCtrl+Alt+b"] },
  // The full Side Pane view (handler registered on desktop only): mac ⇧⌘F / win·linux Ctrl+Shift+F
  { id: "toggleSidePaneFullView", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+f"] },
  { id: "previousConversation", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+["] },
  { id: "nextConversation", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+]"] },
  { id: "navigateBack", channel: "window", defaultBindings: ["CmdOrCtrl+["] },
  { id: "navigateForward", channel: "window", defaultBindings: ["CmdOrCtrl+]"] },
  // Composer toolbar actions (formerly fixed hotkeys, now promoted): an explicit Ctrl modifier (also Ctrl on mac,
  // consistent with the old matchesCtrlShortcut semantics), consumed by the toolbar's window capture listener according to the effective table.
  { id: "openModelMenu", channel: "window", defaultBindings: ["Ctrl+m"] },
  { id: "cycleSessionMode", channel: "window", defaultBindings: ["Ctrl+Shift+m"] },
  { id: "cycleThoughtLevel", channel: "window", defaultBindings: ["Ctrl+t"] },
  { id: "newTask", channel: "menu", defaultBindings: ["CmdOrCtrl+n"] },
  { id: "openWorkspace", channel: "menu", defaultBindings: ["CmdOrCtrl+o"] },
  { id: "closeActiveContext", channel: "menu", defaultBindings: ["CmdOrCtrl+w"] },
  { id: "zoomIn", channel: "menu", defaultBindings: ["CmdOrCtrl+="] },
  { id: "zoomOut", channel: "menu", defaultBindings: ["CmdOrCtrl+-"] },
  { id: "resetZoom", channel: "menu", defaultBindings: ["CmdOrCtrl+0"] },
  // Composer scope: consumed by the input box's Lexical plugin, and does not go into useAppKeyboard / the menu.
  // channel is only a type placeholder (renderer-process behavior); dispatchers identify by scope.
  { id: "composerSend", channel: "window", scope: "composer", defaultBindings: ["Enter"] },
  {
    id: "composerInsertNewline",
    channel: "window",
    scope: "composer",
    defaultBindings: ["Shift+Enter"],
  },
  { id: "toggleInterfaceMode", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+u"] },
  { id: "openOnboarding", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+o"] },
  // Voice input (desktop only): consumed by the window capture listener of the voice-input module, and useAppKeyboard registers no handler.
  // Added after shortcut customization shipped; the default keys follow "yield to explicit overrides" (docs/desktop/shortcut-settings-spec.md §5, §12.7).
  { id: "toggleVoiceInput", channel: "window", defaultBindings: ["CmdOrCtrl+Shift+d"] },
];

/** Get the default binding by command ID; an unknown command returns an empty array (the effective-table resolve ignores an unknown command as a whole). */
export function getDefaultShortcutBindings(id: string): readonly string[] {
  return SHORTCUT_COMMANDS.find((entry) => entry.id === id)?.defaultBindings ?? [];
}

// ============================================================================
// Binding serialization format (Electron accelerator compatible subset)
// ============================================================================

/** A parsed binding: four modifier-key switches + a normalized key name. */
export interface ParsedShortcutBinding {
  cmdOrCtrl: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  altGr: boolean;
  /** Normalized key name: lowercase letter / digit / symbol character (= - [ ] , . / ; ' ` \) / named key (F1..F12, ArrowUp…). */
  key: string;
}

/** The fixed order of modifier keys when serializing. */
const MODIFIER_ORDER = [
  ["CmdOrCtrl", "cmdOrCtrl"],
  ["Ctrl", "ctrl"],
  ["Alt", "alt"],
  ["Shift", "shift"],
  ["AltGr", "altGr"],
] as const satisfies ReadonlyArray<readonly [string, keyof ParsedShortcutBinding]>;

/** Menu-compatible alias normalization: Plus/Equal → "=", Minus → "-". */
const KEY_ALIASES: Readonly<Record<string, string>> = {
  Plus: "=",
  Equal: "=",
  Minus: "-",
};

/** A single-character key: lowercase letters, digits and symbols. Uppercase letters are invalid (recording/serialization lowercases uniformly). */
const SINGLE_CHAR_KEY = /^[a-z0-9[\]=\-,./;'\\`]$/;

/** The whitelist of named keys (case-sensitive). Enter is for composer-scope commands. */
const NAMED_KEYS: ReadonlySet<string> = new Set([
  ...Array.from({ length: 12 }, (_, index) => `F${index + 1}`),
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Delete",
  "Insert",
  "Enter",
]);

/** Key-name normalization: a valid name returns the normalized key name, an invalid one returns null. */
export function normalizeShortcutKey(rawKey: string): string | null {
  const aliased = KEY_ALIASES[rawKey] ?? rawKey;
  if (SINGLE_CHAR_KEY.test(aliased)) {
    return aliased;
  }
  return NAMED_KEYS.has(aliased) ? aliased : null;
}

/**
 * Parse a binding string. Lenient point: modifier order is not significant ("Shift+CmdOrCtrl+p" parses);
 * strict point: the key name must be in canonical form (uppercase letters, a bare "+" and unknown named keys are all invalid), and a repeated modifier is invalid.
 */
export function parseShortcutBinding(binding: string): ParsedShortcutBinding | null {
  const tokens = binding.split("+");
  // The last part must be a key; "+" itself is not a valid key (use "=" or the alias Plus), and an empty token produced by split is invalid.
  const keyToken = tokens[tokens.length - 1];
  if (keyToken === undefined || keyToken === "") {
    return null;
  }

  const parsed: ParsedShortcutBinding = {
    cmdOrCtrl: false,
    ctrl: false,
    alt: false,
    shift: false,
    altGr: false,
    key: "",
  };

  for (const token of tokens.slice(0, -1)) {
    const modifier = MODIFIER_ORDER.find(([name]) => name === token);
    if (!modifier || parsed[modifier[1]]) {
      // An unknown modifier (including Electron modifier names such as Meta/Command) or a repeated modifier is invalid.
      return null;
    }
    parsed[modifier[1]] = true;
  }

  const key = normalizeShortcutKey(keyToken);
  if (key === null) {
    return null;
  }
  parsed.key = key;
  return parsed;
}

/** Serialize to canonical form (modifiers in fixed order + canonical key name); any invalid part returns null. */
export function serializeShortcutBinding(parsed: ParsedShortcutBinding): string | null {
  const key = normalizeShortcutKey(parsed.key);
  if (key === null) {
    return null;
  }

  const parts: string[] = [];
  for (const [name, field] of MODIFIER_ORDER) {
    if (parsed[field]) {
      parts.push(name);
    }
  }
  parts.push(key);
  return parts.join("+");
}

/** Whether a binding string is a valid canonical form (serializing again after parse matches the original string). */
export function isValidShortcutBinding(binding: string): boolean {
  const parsed = parseShortcutBinding(binding);
  return parsed !== null && serializeShortcutBinding(parsed) === binding;
}
