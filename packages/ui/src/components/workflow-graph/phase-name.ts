import { IMPLICIT_PHASE_ID, UNPHASED_PHASE_ID } from "./types.js";
import type { LaneNameFormatter } from "./lane-name.js";

/**
 * The single policy point for phase display names, item-for-item isomorphic with lane-name.ts (one thing, one set of rules):
 * author's own words > localized fallback.
 *
 * The fallback must happen at render time: the projection is a memoized pure function, language-agnostic, and baking copy into it
 * makes that text stale the moment the user switches language mid-session. `unphased` is the only phase that can never have a `name` -
 * it is not a word the author wrote but "the steps before the first marker", so its name is always localized.
 */

/** Every input needed to build a phase display name - no identity beyond the id. */
export interface PhaseNaming {
  id: string;
  /** The name given by `phase("preflight")` in the script; `unphased` has none. */
  name?: string;
}

export function phaseDisplayName(phase: PhaseNaming, formatMessage: LaneNameFormatter): string {
  if (phase.name !== undefined) return phase.name;
  if (phase.id === UNPHASED_PHASE_ID) {
    return formatMessage({ id: "chat.toolCall.workflow.graph.phase.unphased" });
  }
  // The implicit single module of an unmarked script (participant-model.ts): the whole script is one phase.
  if (phase.id === IMPLICIT_PHASE_ID) {
    return formatMessage({ id: "chat.toolCall.workflow.graph.phase.workflow" });
  }
  // Unreachable: every phase other than `unphased` carries the author's own words. If it ever happens, report the id (identity) rather than "ungrouped" -
  // calling a named phase a fallback phase is a lie; exposing the id is at least debuggable.
  return phase.id;
}

/**
 * display phase names are truncated to this many characters by `boundGraphText` (contracts'
 * `CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS`), while runtime names (entry records, instances' birth stamps) carry the full
 * name (the reducer truncates them to the same bound itself).
 */
export const DISPLAY_PHASE_NAME_BOUND = 128;

/**
 * The sole association rule between display phase names and runtime phase names is exact matching,
 * with a prefix fallback only when the display name **sits exactly at the bound** - the prefix opens only when truncation really
 * happened, otherwise "plan" would mismatched "plan-fix". Shared by the timeline's entry records, `currentPhase` and instance binding.
 *
 * Either side absent -> false: association needs two names, and "nameless" is not a matchable name. Pairing a nameless display phase
 * (`unphased` / implicit `workflow`) with stamp-less instances is a separate rule, handled explicitly by `phasesOf`.
 */
export function phaseNameMatches(
  displayName: string | undefined,
  runtimeName: string | undefined,
): boolean {
  if (displayName === undefined || runtimeName === undefined) return false;
  if (displayName === runtimeName) return true;
  return displayName.length >= DISPLAY_PHASE_NAME_BOUND && runtimeName.startsWith(displayName);
}
