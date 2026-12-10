// ============================================================
// The ownership ledger of out-of-table entries: how each cell of `unlistedByPhase` is added to, subtracted from, and when the whole cell disappears
// ============================================================
// split out of workflow-runs-eviction.ts (the max-lines gate of the main file), and under the same discipline: pure functions, no clock,
// no I/O. Eviction says "who leaves the table", and this says "how it can still be counted after leaving".
//
// The read surface draws **by station** (docs/dynamic-workflow/presentation.md "Past six participants"): a site's
// roster, count ring and "N more" must all add back the out-of-table entries of its own cell. The two run-level counters
// (workflow-runs-caps.ts) can say how many a run listed fewer in total, but cannot say at which station: this cell table is
// that gap.
//
// The four numbers in a cell each answer one question, and all four describe only **this moment** (not a historical accumulation):
//   - `actors`: how many subagents of this birth phase are **not on the table at this moment**, whether rejected, evicted, or
//     orphans settled at birth. It can be added to and subtracted from: an evicted subagent returns to the table when next assigned work
//     (activation in workflow-runs-eviction.ts), and at that moment this cell must be reduced back;
//   - `actorsSettled` / `actorsFailed`: among them, those already **ended**, and those that failed when they ended;
//   - `settled`: the number of out-of-table **settled nodes** recorded on this cell.
// A cell whose four numbers are all zero is dropped entirely, and when the last cell is also dropped the whole key disappears: the same rule as the rest of this family, "absent when none".
//
// After every change the whole cell is clamped to `actorsFailed <= actorsSettled <= actors`, which is the **law** of this cell and not
// a patch: it is exactly the rule that lets `actorsSettled` both rise and fall. It must be able to fall: a subagent between its two
// asks looks "completed", so eviction stamps it as ended, and its next dispatch connects it back to the table
// (this once said actorsSettled "only increases, because an ended subagent is never assigned work back onto the table", and that sentence is wrong for
// a subagent with multiple asks). But this cell cannot remember **who** came back, so subtracting
// `actorsSettled` at the moment of activation can only be a guess, and in a wide fan-out it would guess wildly: that phase has hundreds of subagents that were rejected
// **at birth** and never settled at all, and every return to the table would deduct an amount that does not belong to it. Clamping is wrong only when a cell is crowded, and
// only temporarily: the completed subagent that returned to the table leaves its ended marker to another unlisted subagent of the same phase, until this cell
// drains; as subagents get onto the table one after another, each phase's numbers correct themselves. The two run-level counters are exact throughout.

import type { WorkflowRunState, WorkflowRunUnlistedPhase } from "./workflow-runs.js";

/** The increment added to a cell. `actors` can be negative (a subagent returning to the table), and the rest can only be positive. */
export interface WorkflowRunUnlistedDelta {
  actors?: number;
  actorsSettled?: number;
  actorsFailed?: number;
  settled?: number;
}

/**
 * Adds numbers to the cell of a birth phase.
 *
 * **When the cell table is full, the ownership is dropped** (returns the original table): a site can lack a number it never had, but the run-level count must not
 * lie; the latter is added regardless by the caller. The table length is one cell more than `maxPhases`: the extra cell is "no phase", and it shares the same table with
 * named phases.
 *
 * Returning `undefined` is identically "not a single cell" (key absent), so reducing to the last all-zero cell collapses the whole table.
 */
export function addToUnlistedBucket(
  buckets: readonly WorkflowRunUnlistedPhase[] | undefined,
  phaseName: string | undefined,
  delta: WorkflowRunUnlistedDelta,
  maxPhases: number,
): WorkflowRunUnlistedPhase[] | undefined {
  const current = buckets ?? [];
  const index = current.findIndex((bucket) => bucket.phaseName === phaseName);
  if (index < 0 && current.length >= maxPhases + 1) {
    return buckets === undefined ? undefined : [...buckets];
  }
  const base = index < 0 ? undefined : current[index]!;
  // Clamp at zero: the subtraction of `actors` has two premises it cannot reach (ownership was dropped when the cell table was full, and the actual birth phase does not match the one
  // the dispatch resend carries); clamping only undercounts by one cell, while not clamping would emit a negative number on the protocol wire.
  const actors = atLeastZero((base?.actors ?? 0) + (delta.actors ?? 0));
  // Clamp to `actorsFailed <= actorsSettled <= actors` (the law at the file head): this cell cannot recognize who came back to the table,
  // so the number of "ended" can only fall together with the number of "not on the table".
  const actorsSettled = Math.min(
    atLeastZero((base?.actorsSettled ?? 0) + (delta.actorsSettled ?? 0)),
    actors,
  );
  const actorsFailed = Math.min(
    atLeastZero((base?.actorsFailed ?? 0) + (delta.actorsFailed ?? 0)),
    actorsSettled,
  );
  const settled = atLeastZero((base?.settled ?? 0) + (delta.settled ?? 0));
  if (actors === 0 && actorsSettled === 0 && actorsFailed === 0 && settled === 0) {
    if (index < 0) return buckets === undefined ? undefined : [...buckets];
    const remaining = current.filter((_, position) => position !== index);
    return remaining.length > 0 ? remaining : undefined;
  }
  // Key order = schema declaration order: this object is carried onto the wire as is by deltas, and the bytes on both sides must match.
  const merged: WorkflowRunUnlistedPhase = {
    ...(phaseName === undefined ? {} : { phaseName }),
    actors,
    ...(actorsSettled > 0 ? { actorsSettled } : {}),
    ...(actorsFailed > 0 ? { actorsFailed } : {}),
    settled,
  };
  if (index < 0) return [...current, merged];
  const next = [...current];
  next[index] = merged;
  return next;
}

/**
 * Lands a cell table back on the run: an **empty table removes the key** (rather than leaving an empty array).
 *
 * "Zero entries => key absent" is this field's protocol convention (see the schema comment), and also the pivot of idempotence: a reduction that changed nothing
 * must get a byte-for-byte identical run object for the top-level structural comparison to return null.
 */
export function withUnlistedBuckets(
  run: WorkflowRunState,
  buckets: readonly WorkflowRunUnlistedPhase[] | undefined,
): WorkflowRunState {
  if (buckets === run.unlistedByPhase) return run;
  if (buckets === undefined || buckets.length === 0) {
    if (run.unlistedByPhase === undefined) return run;
    const { unlistedByPhase: _emptied, ...withoutKey } = run;
    return withoutKey;
  }
  return { ...run, unlistedByPhase: [...buckets] };
}

function atLeastZero(value: number): number {
  return value > 0 ? value : 0;
}
