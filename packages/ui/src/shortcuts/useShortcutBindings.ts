/**
 * The React bridge of the shortcut kernel: the only hook exit for the effective table and display labels.
 *
 * The data source is the shared snapshot of useSettings (setting.json), so after a settings page write -> update -> refresh
 * all consumers recompute automatically; no separate store/broadcast channel is introduced.
 */
import { useMemo } from "react";
import { type ShortcutCommandId } from "@spark/shared";
import { useSettings } from "@/hooks/useSettingService.js";
import { resolveEffectiveShortcutBindings, type EffectiveShortcutBindings } from "./bindings.js";
import { formatShortcutBindingLabel } from "./label.js";

/** The currently effective shortcut table (a read-only view of defaults + user overrides merged). */
export function useEffectiveShortcutBindings(): EffectiveShortcutBindings {
  const { settings } = useSettings();
  const overrides = settings?.shortcutBindings;
  return useMemo(() => resolveEffectiveShortcutBindings(overrides), [overrides]);
}

/**
 * Command display label: the first binding of the effective table, formatted.
 * Unassigned (overridden to an explicit empty array) returns an empty string, with no fallback to default display - the key shown in a tooltip must match what is actually
 * in effect, otherwise a cleared command would still hint the default key while the key does not respond (the display-side extension of empty-array semantics).
 * The effective table is built from the full command table, and only an invalid commandId would lack a key, which is likewise treated as no key.
 */
export function useShortcutCommandLabel(commandId: ShortcutCommandId): string {
  const effective = useEffectiveShortcutBindings();
  const first = effective[commandId]?.[0] ?? "";
  return first === "" ? "" : formatShortcutBindingLabel(first);
}
