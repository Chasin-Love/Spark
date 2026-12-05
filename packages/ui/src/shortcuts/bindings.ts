/**
 * Shortcut execution kernel - the only implementation of matching, recording, the effective table and conflict detection.
 *
 * - Key knowledge (format parsing, platform modifier semantics, reserved keys) may exist only in this module and shared/shortcutCommands.ts;
 * - Everything is pure functions, with DOM events passed in as structured parameters, making combo-key edge cases easy to cover in unit tests;
 * - During IME composition (isComposing / Process / Dead / keyCode 229) and held-key repeat, never match and never record.
 */
import {
  type ParsedShortcutBinding,
  type ShortcutCommandEntry,
  type ShortcutCommandId,
  parseShortcutBinding,
  serializeShortcutBinding,
  SHORTCUT_COMMANDS,
} from "@spark/shared";
import {
  isAppleKeyboardPlatform,
  type KeyboardShortcutPlatformInfo,
} from "@/lib/keyboardShortcuts.js";
import { logger } from "@/logger.js";

/** The keyboard event shape needed for matching/recording (a subset of KeyboardEvent, constructible in tests). */
export interface ShortcutBindingEvent {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  isComposing?: boolean;
  /** Compatible with the old event model; during IME composition such as Chinese, Chromium reports keyCode 229. */
  keyCode?: number;
}

// ============================================================================
// Noise filtering (IME / held key)
// ============================================================================

/** Decide whether the event is an IME composition event (isComposing / Process / Dead / keyCode 229). */
function isImeEvent(event: ShortcutBindingEvent): boolean {
  return (
    event.isComposing === true ||
    event.key === "Process" ||
    event.key === "Dead" ||
    event.keyCode === 229
  );
}

/** Decide whether the event is noise that should not trigger a shortcut: held-key repeat, IME composing, dead key. */
export function isShortcutEventNoise(event: ShortcutBindingEvent): boolean {
  return event.repeat === true || isImeEvent(event);
}

// ============================================================================
// event.code -> canonical key name mapping (a reliable source across keyboard layout differences)
// ============================================================================

const CODE_TO_KEY: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Array.from({ length: 26 }, (_, index) => [
      `Key${String.fromCharCode(65 + index)}`,
      String.fromCharCode(97 + index),
    ]),
  ),
  ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`Digit${index}`, String(index)])),
  ...Object.fromEntries(
    Array.from({ length: 12 }, (_, index) => [`F${index + 1}`, `F${index + 1}`]),
  ),
  BracketLeft: "[",
  BracketRight: "]",
  Equal: "=",
  Minus: "-",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Backslash: "\\",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  // Enter is for composer-scope command recording/matching; NumpadEnter is not mapped (keeping undefined behavior)
  Enter: "Enter",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Delete: "Delete",
  Insert: "Insert",
};

/** Canonical key name -> expected event.code (an extended version of the existing keyboardShortcuts.getExpectedShortcutCode). */
const KEY_TO_CODE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(CODE_TO_KEY).map(([code, key]) => [key, code]),
);

// ============================================================================
// Generic matcher
// ============================================================================

/**
 * Generic match: whether the binding (canonical serialized string) and the keyboard event hit.
 *
 * Modifier keys are matched exactly: the modifiers actually pressed by the event must be exactly what the binding declares,
 * and an extra modifier (such as Cmd+Ctrl+K hitting CmdOrCtrl+K) does not count as a hit.
 * - CmdOrCtrl: macOS = meta and no ctrl; Windows/Linux = ctrl and no meta (platform isolation follows keyboardShortcuts.ts);
 * - Ctrl: explicit Ctrl; on Windows/Linux synonymous with CmdOrCtrl (recording on these platforms only produces CmdOrCtrl);
 * - AltGr: on Windows/Linux the physical AltGr is reported by Chromium as ctrl+alt pressed together.
 */
export function matchesShortcutBinding(
  event: ShortcutBindingEvent,
  binding: string,
  platformInfo?: KeyboardShortcutPlatformInfo,
): boolean {
  if (isShortcutEventNoise(event)) {
    return false;
  }
  const parsed = parseShortcutBinding(binding);
  if (parsed === null) {
    return false;
  }

  const isApple = isAppleKeyboardPlatform(platformInfo);
  if (!modifiersMatch(event, parsed, isApple)) {
    return false;
  }
  return eventMatchesKey(event, parsed.key);
}

function modifiersMatch(
  event: ShortcutBindingEvent,
  parsed: ParsedShortcutBinding,
  isApple: boolean,
): boolean {
  const { metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift } = event;

  // AltGr and Ctrl+Alt are physically indistinguishable (existing bindings such as Ctrl+Alt+B on Windows/Linux are pressed together),
  // so an AltGr binding and a cmdOrCtrl/ctrl + Alt binding match the same physical combination, with no exclusivity decision.
  const wantPrimaryOrCtrl = parsed.altGr || parsed.cmdOrCtrl || (!isApple && parsed.ctrl);
  const wantCtrl = !parsed.altGr && !parsed.cmdOrCtrl && parsed.ctrl && isApple;
  const wantAlt = parsed.altGr || parsed.alt;

  // A bare-key binding (Enter/F5/arrow keys etc. with no primary modifier) must require the primary modifier to be up,
  // otherwise Cmd+Enter would wrongly hit the bare Enter binding - this gap lies dormant while the command table all carries a primary modifier, and becomes fatal once Enter enters the table.
  if (!wantPrimaryOrCtrl && !wantCtrl && (meta || ctrl)) {
    return false;
  }

  if (wantPrimaryOrCtrl) {
    const ok = isApple ? meta && !ctrl : ctrl && !meta;
    if (!ok) {
      return false;
    }
  }
  if (wantCtrl) {
    // macOS explicit Ctrl (the system Emacs editing reserved zone, effective only when the user binds it explicitly).
    if (!ctrl || meta) {
      return false;
    }
  }
  if (wantAlt !== alt) {
    return false;
  }
  return parsed.shift === shift;
}

/**
 * Decide a pure Shift + printable single-character binding (such as Shift+f).
 * Such a binding is the same physical event as "typing an uppercase letter"; when the event target is an editable element,
 * a hit on it must be let through, otherwise the user cannot type that uppercase letter in an input (the key is swallowed by preventDefault and triggers the command).
 */
export function isShiftOnlyPrintableBinding(binding: string): boolean {
  const parsed = parseShortcutBinding(binding);
  if (parsed === null) {
    return false;
  }
  return (
    !parsed.cmdOrCtrl &&
    !parsed.ctrl &&
    !parsed.alt &&
    !parsed.altGr &&
    parsed.shift &&
    parsed.key.length === 1
  );
}

/**
 * Whether the target of the shortcut event is an editable element (input/textarea/select or contenteditable).
 * Paired with isShiftOnlyPrintableBinding: inside an editable target, skip the pure Shift printable key binding.
 * Always false in a DOM-less environment (node unit tests).
 */
export function isEditableShortcutEventTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  if (target.isContentEditable) {
    return true;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Key match: event.key lowercase comparison first, event.code as fallback (macOS Option rewriting, non-US layouts). */
function eventMatchesKey(event: Pick<ShortcutBindingEvent, "key" | "code">, key: string): boolean {
  if (event.key === key) {
    return true;
  }
  if (event.key.length === 1 && event.key.toLowerCase() === key) {
    return true;
  }
  if (event.code !== undefined) {
    return KEY_TO_CODE[key] === event.code;
  }
  return false;
}

// ============================================================================
// Recorder
// ============================================================================

export type ShortcutRecordResult =
  | { kind: "pending" }
  | { kind: "binding"; binding: string }
  | { kind: "invalid"; reason: "no-modifier" | "unsupported-key" };

function isModifierOnlyKey(key: string): boolean {
  return (
    key === "Shift" ||
    key === "Control" ||
    key === "Meta" ||
    key === "Alt" ||
    key === "AltGraph" ||
    key === "OS"
  );
}

/**
 * Record a keyboard event as a canonical binding string.
 *
 * - pending: a pure modifier press / IME noise with no reverse-lookup code - keep waiting for the user to press a complete combination;
 * - binding: a valid combination (primary modifier platform-normalized: mac's Cmd, win/linux's Ctrl -> CmdOrCtrl; mac's explicit Ctrl kept as Ctrl);
 * - invalid: a plain key without a modifier (except F keys and arrow keys) or an unsupported key.
 *
 * Key name extraction reverse-looks-up the physical base key by event.code first (Shift+7 records "7" in any layout, not "&"),
 * and event.key is only a fallback. The key of an IME composition event (isComposing/Process/229) is untrustworthy, but
 * event.code is still the physical key - recording is explicit intent after clicking the record button; with a Chinese input method on, if focus is in
 * an editable element, Shift+letter gets swallowed by the IME as composition input, and it is still recorded by code (the matching side filters as before,
 * see isShortcutEventNoise). The recording-state semantics of Escape / Backspace (cancel/clear) are handled by the settings page UI.
 */
export function recordShortcutBinding(
  event: ShortcutBindingEvent,
  platformInfo?: KeyboardShortcutPlatformInfo,
): ShortcutRecordResult {
  if (event.repeat === true || isModifierOnlyKey(event.key)) {
    return { kind: "pending" };
  }

  if (isImeEvent(event)) {
    const codeKey = event.code !== undefined ? CODE_TO_KEY[event.code] : undefined;
    if (codeKey === undefined) {
      return { kind: "pending" };
    }
    return buildRecordedBinding(event, codeKey, platformInfo);
  }

  const key =
    event.code !== undefined
      ? (CODE_TO_KEY[event.code] ?? normalizeEventKey(event.key))
      : normalizeEventKey(event.key);
  if (key === null) {
    return { kind: "invalid", reason: "unsupported-key" };
  }
  return buildRecordedBinding(event, key, platformInfo);
}

/** Recording tail: modifier validation + platform normalization + serialization (the key name has already been extracted by the caller). */
function buildRecordedBinding(
  event: ShortcutBindingEvent,
  key: string,
  platformInfo?: KeyboardShortcutPlatformInfo,
): ShortcutRecordResult {
  const isApple = isAppleKeyboardPlatform(platformInfo);
  const hasModifier = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey;
  // Named keys such as F keys / arrow keys (multi-character) allow a single key without modifier; an ordinary character key must have at least one modifier.
  const namedKey = key.length > 1;
  if (!hasModifier && !namedKey) {
    return { kind: "invalid", reason: "no-modifier" };
  }

  const parsed: ParsedShortcutBinding = {
    // AltGr and Ctrl+Alt are physically indistinguishable, and recording uniformly produces CmdOrCtrl+Alt (what the user has in mind is pressing Ctrl+Alt).
    cmdOrCtrl: isApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey,
    ctrl: isApple ? event.ctrlKey && !event.metaKey : false,
    alt: event.altKey,
    shift: event.shiftKey,
    altGr: false,
    key,
  };

  // After platform normalization, mac's Cmd+Ctrl+combo and win/linux's pure Meta (Win key) combo
  // both have cmdOrCtrl/ctrl as false, while hasModifier above validates with the raw event and has let it pass, so the serialized product would become
  // a bare single key (such as "k") - not on the reserved blacklist, not triggering conflict detection, and after persisting, every bare press of that key in the whole app would hit
  // the command and swallow the input. Before serializing, validate that the primary modifier was not lost in normalization.
  if ((event.metaKey || event.ctrlKey) && !parsed.cmdOrCtrl && !parsed.ctrl) {
    return { kind: "invalid", reason: "unsupported-key" };
  }

  const binding = serializeShortcutBinding(parsed);
  if (binding === null) {
    return { kind: "invalid", reason: "unsupported-key" };
  }
  return { kind: "binding", binding };
}

/** event.key -> canonical key name (fallback path only): single characters lowercased, named keys as they are. */
function normalizeEventKey(rawKey: string): string | null {
  if (rawKey.length === 1) {
    return /^[a-zA-Z0-9[\]=\-,./;'\\`]$/.test(rawKey) ? rawKey.toLowerCase() : null;
  }
  return rawKey in KEY_TO_CODE ? rawKey : null;
}

// ============================================================================
// Recording-state suppression
// ============================================================================

let shortcutRecordingActive = false;

/**
 * Set to true when the settings page enters shortcut recording state.
 * The recording listener and useAppKeyboard are both window capture listeners, but it is registered later (mounted only on clicking the record button),
 * and in the same phase the first registered runs first - the combination pressed for recording would trigger the original command first and then enter recording handling, so rebinding never succeeds.
 * useAppKeyboard checks this flag before dispatch to short-circuit; the menu channel uses platform.setShortcutRecordingActive
 * to notify main to temporarily remove the menu accelerator (the macOS system menu eats the key before the renderer).
 */
export function setShortcutRecordingActive(active: boolean): void {
  shortcutRecordingActive = active;
}

export function isShortcutRecordingActive(): boolean {
  return shortcutRecordingActive;
}

// ============================================================================
// Effective table
// ============================================================================

export type EffectiveShortcutBindings = Readonly<Record<ShortcutCommandId, readonly string[]>>;

/**
 * Physical-equivalence normalization: the matching side treats platform-equivalent combinations as the same physical key
 * (win/linux CmdOrCtrl == explicit Ctrl, AltGr plus the Alt bit). If conflict detection and default-key yielding only did an
 * exact string comparison, the recorder's platform-normalized product (such as recording Ctrl+M on win produces "CmdOrCtrl+m")
 * would miss the comparison against explicit Ctrl bindings (the toolbar triple key "Ctrl+m" etc.), causing silent shadowing with no hint.
 * Normalization folds into a stable comparison key by the semantics of modifiersMatch:
 * - non-apple: primary = cmdOrCtrl | ctrl | altGr (the same physical primary modifier), alt = alt | altGr
 * - apple: primary = cmdOrCtrl (meta), secondaryCtrl = ctrl (an independent physical key), alt = alt | altGr
 * The effective-table yielding (this file) and conflict detection (conflicts.ts) share this one definition.
 */
export function canonicalShortcutBindingKey(binding: string, isApple: boolean): string | null {
  const parsed = parseShortcutBinding(binding);
  if (parsed === null) {
    return null;
  }
  if (isApple) {
    // On apple, modifiersMatch's wantPrimaryOrCtrl likewise counts altGr as a primary modifier
    // (AltGr+m == Cmd+Alt+M == CmdOrCtrl+Alt+m), and the canonical primary modifier bit must be folded in too.
    return `${parsed.cmdOrCtrl || parsed.altGr ? 1 : 0}${parsed.ctrl ? 1 : 0}${
      parsed.alt || parsed.altGr ? 1 : 0
    }${parsed.shift ? 1 : 0}:${parsed.key}`;
  }
  return `${parsed.cmdOrCtrl || parsed.ctrl || parsed.altGr ? 1 : 0}${
    parsed.alt || parsed.altGr ? 1 : 0
  }${parsed.shift ? 1 : 0}:${parsed.key}`;
}

/**
 * Compute the effective table: the command table default bindings + user overrides (whole-group replacement).
 * An explicit empty array = the user cleared it to "unset" (the effective table is empty, with no fallback to default - a takeover clears the taken command to this state);
 * when all entries are invalid, fall back to default (an invalid entry written by hand-editing setting.json must not break shortcuts entirely).
 *
 * Default-key yielding is an explicit override (docs/desktop/shortcut-settings-spec.md §5): a command added after the shortcut customization release,
 * its default key may already be explicitly bound by the user to another command. A window-channel command without an override drops the default key that is physically equivalent to
 * "an explicit override of another command in the same scope", so the user's existing binding is not silently taken, and the settings page shows "Unassigned" accordingly.
 * The result is derived only from overrides and not written to disk: after the user removes that override the default key comes back automatically.
 * Menu-channel default keys are resolved by main's resolveMenuAccelerator, with no yielding, to avoid inconsistency between the two sides.
 */
export function resolveEffectiveShortcutBindings(
  overrides?: Record<string, readonly string[]>,
  platformInfo?: KeyboardShortcutPlatformInfo,
): EffectiveShortcutBindings {
  // Valid entries the user explicitly overrides; a command whose entries are all invalid is treated as not overridden (fall back to default).
  const explicit = new Map<ShortcutCommandId, readonly string[]>();
  for (const entry of SHORTCUT_COMMANDS) {
    const override = overrides?.[entry.id];
    if (override === undefined) {
      continue;
    }
    const valid = override.filter((binding) => parseShortcutBinding(binding) !== null);
    if (override.length > 0 && valid.length === 0) {
      logger.warn("[shortcuts] All override bindings are invalid, falling back to the defaults", { commandId: entry.id, override });
      continue;
    }
    if (valid.length !== override.length) {
      logger.warn("[shortcuts] Ignored an invalid override entry", { commandId: entry.id, override });
    }
    explicit.set(entry.id, valid);
  }

  const isApple = isAppleKeyboardPlatform(platformInfo);
  const effective = {} as Record<ShortcutCommandId, readonly string[]>;
  for (const entry of SHORTCUT_COMMANDS) {
    const own = explicit.get(entry.id);
    if (own !== undefined) {
      effective[entry.id] = own;
      continue;
    }
    if (entry.channel === "menu" || explicit.size === 0) {
      effective[entry.id] = entry.defaultBindings;
      continue;
    }
    const kept = entry.defaultBindings.filter(
      (binding) => !isTakenByOtherExplicitOverride(entry, binding, explicit, isApple),
    );
    effective[entry.id] =
      kept.length === entry.defaultBindings.length ? entry.defaultBindings : kept;
  }
  return effective;
}

/** Whether the default key is already taken by an explicit override of another command in the same scope (physical-equivalence comparison). */
function isTakenByOtherExplicitOverride(
  entry: ShortcutCommandEntry,
  binding: string,
  explicit: ReadonlyMap<ShortcutCommandId, readonly string[]>,
  isApple: boolean,
): boolean {
  const key = canonicalShortcutBindingKey(binding, isApple);
  if (key === null) {
    return false;
  }
  const scope = entry.scope ?? "global";
  for (const other of SHORTCUT_COMMANDS) {
    if (other.id === entry.id || (other.scope ?? "global") !== scope) {
      continue;
    }
    const otherBindings = explicit.get(other.id);
    if (
      otherBindings?.some((candidate) => canonicalShortcutBindingKey(candidate, isApple) === key)
    ) {
      return true;
    }
  }
  return false;
}
