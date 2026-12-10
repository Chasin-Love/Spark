import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import { phaseNameMatches } from "./phase-name.js";
import type { WorkflowCausalityGraphData } from "./types.js";

/**
 * The phase a runtime instance belongs to.
 *
 * The static may-set copy is indexed by phase (`ask#1~phase#3`), and a runtime instance carries the same coordinate - the current
 * phase name the engine recorded the moment it minted the ordinal (`phaseName`). This folds "which display phases does a stamp land
 * on" into one rule, shared by card binding (participant-model.ts) and station observation (timeline-model.ts):
 * one **partition**, not a broadcast.
 */

/** Did this run say anything about phases: any actor / node carrying a stamp. Old CLIs, old runs and unmarked scripts have none. */
export function runHasPhaseVocabulary(run: WorkflowRunState | undefined): boolean {
  if (run === undefined) return false;
  return (
    run.actors.some((actor) => actor.phaseName !== undefined) ||
    run.nodes.some((node) => node.phaseName !== undefined)
  );
}

/**
 * The set of phases a stamp belongs to:
 *   - stamped -> display phases whose names match (`phaseNameMatches`; the truncation fallback lives there);
 *   - unstamped with run vocabulary -> the **unnamed** display phase (`unphased` / implicit `workflow`): the step analyzer before
 *     the first marker sits exactly in the unnamed `unphased` - "unstamped" and "unnamed" are two sides of one fact;
 *   - unstamped with no run vocabulary -> all phases (today's behavior).
 * Any branch coming out empty -> all phases: rather show a duplicate than hide a running subagent.
 */
export function phasesOf(
  phaseName: string | undefined,
  graph: WorkflowCausalityGraphData,
  runHasVocabulary: boolean,
): Set<string> {
  const phases = graph.phases ?? [];
  const all = () => new Set(phases.map((phase) => phase.id));
  if (phaseName === undefined && !runHasVocabulary) return all();
  const matched = phases.filter((phase) =>
    phaseName === undefined ? phase.name === undefined : phaseNameMatches(phase.name, phaseName),
  );
  return matched.length === 0 ? all() : new Set(matched.map((phase) => phase.id));
}

/** A parse-once-per-view resolver: vocabulary checks and each stamp's result are computed only once (every node asks). */
export interface PhaseBinder {
  phasesOf(phaseName: string | undefined): ReadonlySet<string>;
  /** Does this stamp belong to this station / this card. */
  has(phaseId: string, phaseName: string | undefined): boolean;
}

export function phaseBinder(
  graph: WorkflowCausalityGraphData,
  run: WorkflowRunState | undefined,
): PhaseBinder {
  const vocabulary = runHasPhaseVocabulary(run);
  // The graph itself has no phase vocabulary yet (the raw graph of an unmarked script, before the UI synthesizes implicit phases): with no coordinates to partition by,
  // everything counts as belonging - otherwise an always-empty belonging set would erase every card's instances.
  const ungrouped = (graph.phases ?? []).length === 0;
  const cache = new Map<string | undefined, ReadonlySet<string>>();
  const resolve = (phaseName: string | undefined): ReadonlySet<string> => {
    const hit = cache.get(phaseName);
    if (hit !== undefined) return hit;
    const phases = phasesOf(phaseName, graph, vocabulary);
    cache.set(phaseName, phases);
    return phases;
  };
  return {
    has: (phaseId, phaseName) => ungrouped || resolve(phaseName).has(phaseId),
    phasesOf: resolve,
  };
}
