/**
 * Standard usage of shortcuts: consumers only recognize the command ID, key matching is left to the kernel, and the effective table comes from useEffectiveShortcutBindings.
 */
import type { ShortcutCommandId } from "@spark/shared";
import { isShortcutEventNoise, matchesShortcutBinding } from "./bindings.js";
import type { EffectiveShortcutBindings } from "./contract.js";

export function exampleMatchesCommand(
  event: KeyboardEvent,
  effective: EffectiveShortcutBindings,
  commandId: ShortcutCommandId,
): boolean {
  // Do not respond when the effective table is empty (the user cleared it, or the default key yielded to the user's explicit binding).
  if (isShortcutEventNoise(event)) return false;
  return (effective[commandId] ?? []).some((binding) => matchesShortcutBinding(event, binding));
}
