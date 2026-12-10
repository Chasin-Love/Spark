// ============================================================
// Trimming of workflowRuns for consumers **without** the `workflowRunDeltas` capability
// ============================================================
// This is not a display budget, it is wire compatibility: the validation bound for actors / nodes in an old consumer binary is 256
// ({@link WORKFLOW_RUNS_LEGACY_LIMITS}), and a parse error on a known key **does not strip one key**: it makes the whole
// `state.updated` patch fail and the whole frame be dropped, and that subscription goes silent from then on. So after we raised the bound to 1024, every frame sent to old
// consumers (the whole-key patch folded from increments, and the snapshot) must first pass through here.
//
// Which 256 are left follows the same reasoning as the room-making on the reducer side (workflow-runs-eviction.ts): **those still moving are kept first**.
// An old phone draws the same thing as a new client: who is running at this moment, and a blunt cut of "the first 256" would make a wide run on
// that generation of clients stay forever on the earliest batch that has already ended. When there are spare slots, the earliest entries are filled in table order, and the output is still in the original table order.

import { canonicalWorkflowRun } from "./workflow-runs-delta.js";
import {
  WORKFLOW_RUNS_LEGACY_LIMITS,
  type WorkflowRunActor,
  type WorkflowRunNode,
  type WorkflowRunsState,
} from "./workflow-runs.js";

/**
 * Trim by the old bound; a trimmed run is set `truncated: true` (the read surface shows "details of only N/M steps" by it).
 *
 * **Trim nothing else**: new optional keys that old consumers do not recognize are harmless (the container is not strict, and extra keys are just stripped),
 * and stripping them for "cleanliness" would require maintaining a second field table: that is exactly the shape of the 2026-09-04 incident.
 *
 * When no trimming is needed, return the **same object**: this function runs on every flush, and pointlessly building a new state would invalidate
 * every downstream place that memoizes by reference.
 */
export function clampWorkflowRunsForLegacy(state: WorkflowRunsState): WorkflowRunsState {
  let clamped = false;
  const runs = state.runs.map((run) => {
    const actors = clampKeepingLive(
      run.actors,
      WORKFLOW_RUNS_LEGACY_LIMITS.maxActors,
      (actor: WorkflowRunActor) => actor.status !== "completed",
    );
    const nodes = clampKeepingLive(
      run.nodes,
      WORKFLOW_RUNS_LEGACY_LIMITS.maxNodes,
      (node: WorkflowRunNode) => node.phase !== "settled",
    );
    if (actors === run.actors && nodes === run.nodes) return run;
    clamped = true;
    // Go through the canonical key order: `truncated` may be a new key on this run, and spreading directly would tack it onto the tail of the object,
    // while the same state elsewhere (the reducer exit, incremental apply) is in schema order.
    return canonicalWorkflowRun({ ...run, actors, nodes, truncated: true });
  });
  return clamped ? { revision: state.revision, runs } : state;
}

/**
 * Trim to `limit` entries: first take in table order those **still moving**, when there are spare slots fill in the earliest entries in table order, and finally
 * output in the **original table order** (two passes to take indices, one filter, so the order is the table order and not "live first").
 *
 * When live entries themselves exceed the slots, take the first `limit` in table order: this still has to be bounded, and the old consumer's validation bound accepts
 * no interpretation. Within the bound, return the same array.
 */
function clampKeepingLive<T>(
  list: readonly T[],
  limit: number,
  isLive: (entry: T) => boolean,
): T[] {
  if (list.length <= limit) return list as T[];
  const kept = new Set<number>();
  for (let index = 0; index < list.length && kept.size < limit; index += 1) {
    if (isLive(list[index]!)) kept.add(index);
  }
  for (let index = 0; index < list.length && kept.size < limit; index += 1) {
    kept.add(index);
  }
  return list.filter((_, index) => kept.has(index));
}
