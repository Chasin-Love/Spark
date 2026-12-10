// Coalesce pure function: the merge rules used by the CLI flush buffer.
// Semantic requirement: coalesce(deltas) is equivalent to delivering one by one: after the two delivery profiles process the same event sequence, the terminal states must be byte for byte identical. No merge may change the final state after apply.
//
// Rules (closed set):
//   1. Adjacent row.delta of the same (rowId, path) -> append concatenation;
//   2. Adjacent state.updated -> patch keys shallow merged (whole replacement within a key, safe);
//   3. A row.delta followed by a row.upserted of the same rowId -> the former is discarded (whole row replacement implies all appends);
//   4. row.removed is a barrier, which no rule may cross;
//   5. Splitting of over-limit frames is not in this function (it belongs to channel-layer framing, Sec. 3.2);
//   6. A workflowRun.updated of the same runId is merged into the **earliest** one (see mergeWorkflowRunUpdate below for details).
import type { ConversationDelta, WorkflowRunUpdatedDelta } from "./delta.js";
import {
  mergeWorkflowRunUpdates,
  workflowRunUpdateWithinWireBounds,
  type WorkflowRunWireBounds,
} from "./workflow-runs-delta.js";

function isBarrier(delta: ConversationDelta): boolean {
  return delta.op === "row.removed";
}

/**
 * The barriers of rule 6: where `workflowRuns` is replaced as a whole key (a `state.updated` carrying that key), and the `workflowRun.removed` of **the same run**.
 * Other ops and this run's increments act on disjoint states and commute:
 * row operations do not touch the state key, other runs' increments do not touch this run, and a state.updated without workflowRuns does not touch this key.
 */
function isWorkflowRunBarrier(delta: ConversationDelta, runId: string): boolean {
  if (delta.op === "state.updated") return delta.patch.workflowRuns !== undefined;
  return delta.op === "workflowRun.removed" && delta.runId === runId;
}

/**
 * Rule 6: merge a `workflowRun.updated` into the **last** same-runId increment in the window.
 *
 * Why look back rather than only look at the adjacent: a wide fan-out run produces one increment per engine event, and in the window they are separated by
 * other runs and row operations, so merging only the adjacent would merge not one.
 *
 * Why the target is the **last** one rather than an earlier one: when merging succeeds all along, after a barrier at most one increment of the same run remains
 * (each new arrival merged in), and then "earliest" and "last" are the same op, and the merged result still sits at the earliest position,
 * so the birth order of `runs[]` is kept as before. When a merge is refused, two remain in the window, and if one still merged into the **earlier** one,
 * it would make the later upsert jump to **before** the deletion of the middle one: a key deleted first then added would thereby vanish.
 *
 * The merged op sits at an earlier position yet carries a later revision, so apply takes the max for the container revision (see
 * applyWorkflowRunUpdated). Merging **cannot assemble** a complete header, and therefore does not turn two no-ops on an unknown run
 * into a birth out of thin air (see the comment of isCompleteWorkflowRunHeader).
 *
 * When the merged payload **exceeds the on-wire bound**, do not merge (the two ops are left as they were, and the terminal state of delivering one by one is unchanged): room-making makes
 * "the distinct keys deleted within one window <= the table bound" no longer hold, and an over-bound frame is dropped whole. For the reason see
 * workflowRunUpdateWithinWireBounds。
 *
 * Returns true to indicate it has been merged (the caller no longer pushes).
 */
function mergeWorkflowRunUpdate(
  result: ConversationDelta[],
  delta: WorkflowRunUpdatedDelta,
  bounds: WorkflowRunWireBounds | undefined,
): boolean {
  let target = -1;
  for (let i = result.length - 1; i >= 0; i--) {
    const prev = result[i];
    if (prev === undefined || isWorkflowRunBarrier(prev, delta.runId)) break;
    if (prev.op === "workflowRun.updated" && prev.runId === delta.runId) {
      target = i;
      break;
    }
  }
  if (target < 0) return false;
  const merged = mergeWorkflowRunUpdates(result[target] as WorkflowRunUpdatedDelta, delta);
  // When refused, **do not try the earlier one**: that is exactly the way of crossing the middle deletion described above.
  if (!workflowRunUpdateWithinWireBounds(merged, bounds)) return false;
  result[target] = merged;
  return true;
}

/**
 * Perform a semantics-preserving merge on the delta sequence within a flush window.
 * Input and output are both in authoritative log order; a pure function, does not modify its arguments.
 *
 * `bounds` is an injection point left only for tests (the default is the real bound): the branch where rule 6 refuses to merge needs thousands of events to be reached under a bound of 1024,
 * and it is exactly where the law **merge equals sequential application** is easiest to break.
 */
export function coalesceConversationDeltas(
  deltas: readonly ConversationDelta[],
  bounds?: WorkflowRunWireBounds,
): ConversationDelta[] {
  const result: ConversationDelta[] = [];

  for (const delta of deltas) {
    // Rule 3: a row.upserted swallows earlier row.delta of the same rowId.
    // Look back only to the nearest barrier (rule 4), and not past a previous upserted/appended of the same rowId:
    // going past would swallow the appends of "the previous generation of the row" and change the terminal state.
    if (delta.op === "row.upserted") {
      for (let i = result.length - 1; i >= 0; i--) {
        const prev = result[i];
        if (prev === undefined || isBarrier(prev)) break;
        if (prev.op === "row.delta" && prev.rowId === delta.row.rowId) {
          result.splice(i, 1);
          continue;
        }
        if (
          (prev.op === "row.upserted" || prev.op === "row.appended") &&
          prev.row.rowId === delta.row.rowId
        ) {
          break;
        }
      }
    }

    // Rule 6: eviction swallows all earlier increments of that run (birth + eviction in the same window = the client never saw this run,
    // equivalent in terminal state to delivering one by one). Looking back likewise goes only to the nearest barrier.
    if (delta.op === "workflowRun.removed") {
      for (let i = result.length - 1; i >= 0; i--) {
        const prev = result[i];
        if (prev === undefined || isWorkflowRunBarrier(prev, delta.runId)) break;
        if (prev.op === "workflowRun.updated" && prev.runId === delta.runId) result.splice(i, 1);
      }
    }

    if (delta.op === "workflowRun.updated" && mergeWorkflowRunUpdate(result, delta, bounds))
      continue;

    const last = result[result.length - 1];

    // Rule 1: concatenation of adjacent row.delta of the same (rowId, path).
    if (
      delta.op === "row.delta" &&
      last?.op === "row.delta" &&
      last.rowId === delta.rowId &&
      last.path === delta.path
    ) {
      result[result.length - 1] = {
        op: "row.delta",
        rowId: delta.rowId,
        path: delta.path,
        append: last.append + delta.append,
      };
      continue;
    }

    // Rule 2: shallow merge of adjacent state.updated (the later one's keys override the earlier; whole replacement within a key, so safe).
    if (delta.op === "state.updated" && last?.op === "state.updated") {
      result[result.length - 1] = {
        op: "state.updated",
        patch: { ...last.patch, ...delta.patch },
      };
      continue;
    }

    // Adjacent row.upserted of the same rowId: keep the last one (the transitivity of whole row replacement).
    if (
      delta.op === "row.upserted" &&
      last?.op === "row.upserted" &&
      last.row.rowId === delta.row.rowId
    ) {
      result[result.length - 1] = delta;
      continue;
    }

    result.push(delta);
  }

  return result;
}

/**
 * conflation helper (generic to latest-state topics such as sessions-index): keep only the last update of each object by key.
 * Order-preserving: retained items are output in the relative order of their "last appearance".
 */
export function conflateByKey<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const lastIndexByKey = new Map<string, number>();
  items.forEach((item, index) => {
    lastIndexByKey.set(keyOf(item), index);
  });
  return items.filter((item, index) => lastIndexByKey.get(keyOf(item)) === index);
}
