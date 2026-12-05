// ============================================================
// The upsert semantics of a few **bounded tables** in workflowRuns
// ============================================================
// Split out of workflow-runs-reducer.ts (max-lines gate), with the same precedent as -started.ts / -phases.ts / -eviction.ts,
// and the same discipline: pure functions, no clock, no I/O.
//
// These two functions say the two halves of one sentence: how a table recognizes "this is the same record", and what to do when it cannot fit.
// The semantics on hitting the bound is **reject the new, still update the existing**: freezing the phase of a running instance at "queued" is more
// misleading to readers than listing one instance fewer (that cell on the graph would show not started forever). Who may give way for a newcomer is another matter, in
// workflow-runs-eviction.ts。

import type { WorkflowRunPendingQuestion } from "./workflow-runs.js";

/** The result of one bounded upsert. `truncated` = this record **could not get into the table** (rather than "already in the table, updated in place"). */
export interface BoundedUpsert<T> {
  list: T[];
  truncated: boolean;
}

/**
 * Upsert into a bounded list by (siteId, ordinal) (the dedup key of all three tables actors / nodes / reports).
 *
 * `admitNew: false` extends "do not take new entries" from the bound to other reasons (a replayed event, an intermediate
 * phase of an out-of-table instance; see `born` in the node branch of the reducer), and its output is **word for word the same** as being rejected on hitting the bound: because it says the same thing:
 * this instance is not in the table. The caller counts as usual on that basis.
 */
export function upsertBoundedByInstance<T extends { siteId: string; ordinal: number }>(
  list: readonly T[],
  entry: T,
  limit: number,
  options: { admitNew?: boolean } = {},
): BoundedUpsert<T> {
  const index = list.findIndex(
    (item) => item.siteId === entry.siteId && item.ordinal === entry.ordinal,
  );
  if (index >= 0) {
    const next = [...list];
    next[index] = entry;
    return { list: next, truncated: false };
  }
  if (options.admitNew === false || list.length >= limit) {
    return { list: [...list], truncated: true };
  }
  return { list: [...list, entry], truncated: false };
}

/**
 * Upsert into the bounded parked-question table by `qid`.
 *
 * The same bound semantics as {@link upsertBoundedByInstance} (reject the new, still update the existing), only the key differs: an escalation has no
 * site instance identity, and qid is its key. The two were not merged into one generic function because how the key is **taken** is exactly the
 * only thing to say here: after merging, the call site would have to pass a key-extractor function, and readers would see less clearly "by what this table dedups".
 */
export function upsertBoundedByQid(
  list: readonly WorkflowRunPendingQuestion[],
  entry: WorkflowRunPendingQuestion,
  limit: number,
): BoundedUpsert<WorkflowRunPendingQuestion> {
  const index = list.findIndex((item) => item.qid === entry.qid);
  if (index >= 0) {
    const next = [...list];
    next[index] = entry;
    return { list: next, truncated: false };
  }
  if (list.length >= limit) return { list: [...list], truncated: true };
  return { list: [...list, entry], truncated: false };
}
