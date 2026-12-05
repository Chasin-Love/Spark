import type {
  WorkflowRunActor,
  WorkflowRunNode,
  WorkflowRunState,
} from "@spark/shared/zcode-protocol-v4";
import { phaseBinder } from "./instance-phases.js";
import {
  isSyntheticLaneId,
  type StepRunStatus,
  type StepStatusTable,
  type WorkflowCausalityGraphData,
} from "./types.js";

/**
 * Pure selectors for the live overlay view (live view v1). This view deliberately does **not expand** into an instance
 * graph: it is the static causal graph as submitted, plus a layer of status decoration. Its strongest property follows:
 * **the graph's node and edge sets never change during a run** - rank is monotonic and no-reorder holds by construction,
 * because the overlay never places cards. There is exactly one cost: one static step maps to N runtime instances (loops /
 * fan-out), so statuses must collapse, and "round 3 failed, round 4 is running" is the one sentence a single card cannot
 * say.
 */
export interface WorkflowRunOverlay {
  /**
   * Statuses indexed by step id on the graph. A partial table: steps with no observed instance **have no entry**. "Every step has a
   * value" was once a promise to the React Flow board (every card needed decoration); after the board retired no consumer needs it, and
   * it made "never ran" and "queued" share one `pending`.
   */
  statuses: StepStatusTable;
  /** Whether ordering edges out of a running step animate. */
  animatedEdges: boolean;
}

/**
 * Engine phase -> four-value `StepRunStatus`. The vocabulary follows the events the
 * **engine actually emits**: queued / dispatched / executing / waiting / repairing /
 * nudged / settled. `executing` / `waiting` are the driver's observations: the model
 * request really went out / it is waiting on a process-level slot or backoff. Folding
 * queued / dispatched / waiting into pending is deliberate: all three are "no request is
 * running at the provider yet" - waiting on FIFO and per-run caps, session ready but the
 * first request not yet admitted, gate queuing or backoff. Truly in motion is said by
 * executing.
 */
export function statusOfRunNode(node: WorkflowRunNode): StepRunStatus {
  switch (node.phase) {
    case "executing":
    case "repairing":
    case "nudged":
      return "running";
    case "settled":
      // Failure and cancellation are both drawn as failed (their journal semantics differ, but the overlay uses only the four-value vocabulary).
      // A missing outcome is unreachable in the engine (settled always carries one); if it ever appears, treat it as "ended",
      // because falsely reporting pending (not started) is worse than one missing color, while falsely reporting failed would raise false alarms.
      return node.outcome === "failed" || node.outcome === "cancelled" ? "failed" : "done";
    default:
      return "pending";
  }
}

/**
 * The single fold: a multiset of instance statuses -> one status.
 *
 *   - empty set -> `undefined`. Absence is not a status, and the fold does not invent one; consumers resolve absence via control flow.
 *   - any running -> running. **Deliberately outranks failed**: what a reader most needs to know is "is it still moving".
 *   - both settled and queued -> running: started, not finished. The old rule read this as pending ("not started yet"),
 *     the same confusion in different clothes.
 *   - all queued -> pending.
 *   - all settled: any failed -> failed, otherwise done.
 *
 * All four rules are any-checks, so folding by station then by participant equals folding directly by instance - two-level folding
 * cannot drift. The input can be instance statuses (`statusOfRunNode`) or station statuses (this function's output); same vocabulary.
 */
export function aggregateRunStatuses(
  statuses: readonly StepRunStatus[],
): StepRunStatus | undefined {
  if (statuses.length === 0) return undefined;
  if (statuses.includes("running")) return "running";
  const queued = statuses.includes("pending");
  const settled = statuses.some((status) => status === "done" || status === "failed");
  if (queued) return settled ? "running" : "pending";
  return statuses.includes("failed") ? "failed" : "done";
}

/**
 * Where a card collects its statuses. `lane` exists only on may-set expanded copies - it is that card's **entire** claim
 * ("this ask may run on this lane"), so instances on other lanes are irrelevant to it. `phase` is the phase copy's
 * same kind of claim ("this ask was made in this phase"): instances born in other phases are irrelevant to it.
 */
interface OverlayTarget {
  instances: StepRunStatus[];
  lane?: string;
  phase?: string;
}

export function workflowRunOverlay(
  run: WorkflowRunState | undefined,
  graph: WorkflowCausalityGraphData,
): WorkflowRunOverlay {
  // No run means static render: return an empty table rather than an all-pending one, keeping the component in its "zero runtime data" look.
  if (!run) return { statuses: {}, animatedEdges: false };

  // The association key is the **station id**, not the card id: after may-set lane expansion one station maps to one card per candidate lane,
  // and after phase copying one station maps to one card per claiming phase (`ask#1~phase#3`); `source` records the station it expanded from,
  // both copies collect by it and then narrow by their own claim - lane copies by actor lane, phase copies by the instance's birth phase
  // (`phaseName`, the same `phaseBinder` as card binding and station observation). Missing that last rule, one shared helper
  // dispatching a batch of subagents from five phases lights all five stations' lamps the moment the first batch moves.
  const byStepId = new Map<string, StepRunStatus[]>();
  const targetsBySiteId = new Map<string, OverlayTarget[]>();
  for (const step of graph.steps) {
    const instances: StepRunStatus[] = [];
    byStepId.set(step.id, instances);
    // Steps without a source get **no** lane narrowing: the >4-candidate (or unknown-containing) fallback single card is drawn on lanes[0],
    // while its instances can land on any candidate lane - narrowing would permanently dark such cards.
    const target: OverlayTarget = {
      instances,
      ...(step.source === undefined ? {} : { lane: step.lane }),
      ...(step.phase === undefined ? {} : { phase: step.phase }),
    };
    const siteId = step.source ?? step.id;
    const targets = targetsBySiteId.get(siteId);
    if (targets === undefined) targetsBySiteId.set(siteId, [target]);
    else targets.push(target);
  }

  const binder = phaseBinder(graph, run);
  for (const node of run.nodes) {
    // Station ids absent from the graph are always ignored: the overlay never adds or removes nodes.
    const targets = targetsBySiteId.get(node.siteId);
    if (targets === undefined) continue;
    const status = statusOfRunNode(node);
    for (const target of targets) {
      // Instances without an actorSiteId go into **all** copies of that station: it degrades to the old single card's over-lighting rather than a dead graph -
      // liveness cues would rather light one extra cell than none at all.
      const belongsToOtherLane =
        target.lane !== undefined &&
        node.actorSiteId !== undefined &&
        node.actorSiteId !== target.lane;
      if (belongsToOtherLane) continue;
      // The birth phase works the same way: timestamp-less instances (old runs, born before marking) are seated by the binder under the existing rules - a run with no vocabulary
      // lands on every phase, degrading into today's over-lighting instead of lights-out.
      const belongsToOtherPhase =
        target.phase !== undefined && !binder.has(target.phase, node.phaseName);
      if (belongsToOtherPhase) continue;
      target.instances.push(status);
    }
  }

  const statuses: StepStatusTable = {};
  let anyRunning = false;
  for (const [stepId, instanceStatuses] of byStepId) {
    const status = aggregateRunStatuses(instanceStatuses);
    if (status === undefined) continue;
    statuses[stepId] = status;
    if (status === "running") anyRunning = true;
  }

  return { statuses, animatedEdges: anyRunning };
}

/**
 * Lane -> the actor instances on that lane (phase 5 transcript drill-down: a single instance opens directly, multiple instances pop a picker).
 *
 * The lane site id is the identity; the display name is presentation only (following the causality-graph naming contract).
 * `workspace` and `unknown` are synthetic lanes with no sessions on them, so they always return empty - a world-read step
 * therefore has only selection, no drill-down.
 */
export function workflowRunActorsForLane(
  run: WorkflowRunState | undefined,
  laneId: string,
): WorkflowRunActor[] {
  if (!run || isSyntheticLaneId(laneId)) return [];
  return run.actors
    .filter((actor) => actor.siteId === laneId)
    .sort((left, right) => left.ordinal - right.ordinal);
}
