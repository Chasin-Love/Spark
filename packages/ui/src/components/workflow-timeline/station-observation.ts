import type { WorkflowRunState } from "@spark/shared/zcode-protocol-v4";
import type { PhaseBinder } from "@/components/workflow-graph/instance-phases.js";
import { phaseNameMatches } from "@/components/workflow-graph/phase-name.js";
import type { WorkflowCausalityGraphData } from "@/components/workflow-graph/types.js";

/**
 * What a station observed (docs/dynamic-workflow/presentation.md "The timeline model" and "Past six
 * participants"): the instances landing on this station's site, plus the **outside-table** entries the cap spent at this station.
 *
 * Lives outside the timeline model, for the same reason as timeline-bands.ts (the main file's max-lines gate), and under the same discipline:
 * pure functions, no React, no DOM, no time.
 */

export interface ObservedPhase {
  visited: boolean;
  rounds: number;
  settled: number;
  observed: number;
  /** The control flow has entered this station (`run.phases` has its entry record). */
  entered: boolean;
}

/**
 * Those the reduction cannot list (`run.unlistedByPhase`, presentation.md "Reduction"). `actors` are the sub-agents born at this station
 * and now not in the table - those rejected at birth, evicted while queued, and evicted after finishing all count; they have no pill,
 * no face, no transcript; `settled` is those among them known to have finished, `failed ⊆ settled`; `nodesSettled` is the number of outside-table settled **nodes** recorded
 * on this cell. Absent = not one is missing from this station.
 */
export interface StationUnlisted {
  actors: number;
  settled: number;
  failed: number;
  nodesSettled: number;
}

/**
 * The outside-table cell is seated by the **birth phase's stamp**: the same `phaseBinder` that pill binding and station observation use - one partition, not
 * one broadcast. A cell with no `phaseName` therefore lands on the unnamed station (same rule as unstamped instances), rather than picking
 * some station out of thin air. Two stations entered again with the same name each get a share, consistent with the node algorithm.
 */
export function stationUnlisted(
  run: WorkflowRunState | undefined,
  binder: PhaseBinder,
  phaseId: string,
): StationUnlisted | undefined {
  const buckets = run?.unlistedByPhase;
  if (buckets === undefined) return undefined;
  const total: StationUnlisted = { actors: 0, failed: 0, nodesSettled: 0, settled: 0 };
  for (const bucket of buckets) {
    if (!binder.has(phaseId, bucket.phaseName)) continue;
    total.actors += bucket.actors;
    // A sub-key that went to zero is absent on the wire: absent says "zero", not "unknown" - those not yet finished therefore stay in pending.
    total.settled += bucket.actorsSettled ?? 0;
    total.failed += bucket.actorsFailed ?? 0;
    total.nodesSettled += bucket.settled;
  }
  return total.actors === 0 && total.settled === 0 && total.nodesSettled === 0 ? undefined : total;
}

type WorkflowRunPhaseEntry = NonNullable<WorkflowRunState["phases"]>[number];

/**
 * A station's entry record: associated by name (`phaseNameMatches`, docs/dynamic-workflow/presentation.md
 * appended note 2026-09-05; the rule was extracted to phase-name.ts on 2026-09-09, shared with instance binding). There may be two records under the same 128-character
 * prefix, and the exact one takes priority.
 */
export function phaseEntryFor(
  run: WorkflowRunState | undefined,
  name: string | undefined,
): WorkflowRunPhaseEntry | undefined {
  const entries = run?.phases;
  if (entries === undefined || name === undefined) return undefined;
  return (
    entries.find((entry) => entry.name === name) ??
    entries.find((entry) => phaseNameMatches(name, entry.name))
  );
}

/**
 * Site set: member steps' `source ?? id` - a may-set copy reports the site id, the same origin as run-status.ts's
 * association key; dropping `source` would leave a copy station forever "not arrived".
 */
export function siteIdsOf(
  steps: readonly WorkflowCausalityGraphData["steps"][number][],
): Set<string> {
  return new Set(steps.map((step) => step.source ?? step.id));
}

/**
 * Nodes observed at a station: the same site is not enough - when one site is re-entered by k phases, k cards share the site id, and nodes must also
 * land on this station by the instance's birth stamp (`belongs`, appended note 2026-09-09 "Station observation"), otherwise visited / rounds /
 * fraction are all inflated k times.
 */
export function observePhase(
  run: WorkflowRunState | undefined,
  siteIds: ReadonlySet<string>,
  entry: WorkflowRunPhaseEntry | undefined,
  belongs: (node: WorkflowRunState["nodes"][number]) => boolean,
  unlisted: StationUnlisted | undefined,
): ObservedPhase {
  const result: ObservedPhase = {
    entered: false,
    observed: 0,
    rounds: 0,
    settled: 0,
    visited: false,
  };
  if (run === undefined) return result;
  for (const node of run.nodes) {
    if (!siteIds.has(node.siteId) || !belongs(node)) continue;
    result.visited = true;
    result.observed += 1;
    if (node.ordinal > result.rounds) result.rounds = node.ordinal;
    if (node.phase === "settled") result.settled += 1;
  }
  // Outside-table settled **nodes**: numerator and denominator lifted together. They really ran, only their details stopped at the cap - undercounting the denominator would turn
  // "300/300" into "1/1", which is a false sentence; visited / rounds stay untouched, since those two speak of the control flow.
  result.observed += unlisted?.nodesSettled ?? 0;
  result.settled += unlisted?.nodesSettled ?? 0;
  // Entry record: arrived = a node landed on this station ∨ the control flow entered it; rounds take the larger of the two (a single-phase loop body's second round
  // is counted from nodes, while a zero-member station's second round is known only to the entry record).
  if (entry !== undefined) {
    result.entered = true;
    result.visited = true;
    if (entry.rounds > result.rounds) result.rounds = entry.rounds;
  }
  return result;
}
