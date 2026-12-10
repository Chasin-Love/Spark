/**
 * The public contract of shortcuts: the public types of the shortcut kernel (matching, recording, effective table, conflict policy, display labels).
 * The command table and the binding string format are in @spark/shared's shortcutCommands.ts; implementation functions are imported from each public entry file.
 */
export type {
  EffectiveShortcutBindings,
  ShortcutBindingEvent,
  ShortcutRecordResult,
} from "./bindings.js";
export type { ShortcutBindingConflict } from "./conflicts.js";
