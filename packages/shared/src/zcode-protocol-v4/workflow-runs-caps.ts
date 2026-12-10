// ============================================================
// The traces left by the bound: the counter of rejected instances, the entry budget of the whole key, and the only reading of step counts on the read surface
// ============================================================
// live outside the main reducer file, for the same reason as workflow-runs-concurrency.ts / -phases.ts / -started.ts
// (the max-lines gate of the main file), and under the same discipline: pure functions, no clock, no I/O.
//
// These three things are three sides of one thing. The semantics on hitting the bound is **reject new** (existing entries update as usual), so in a run wide enough to hit the bound
// some instances are always absent from the table:
//   - the counter makes them **countable**: `truncated` can only say "something did not get in", not how many;
//   - the entry budget makes the whole state key **bounded**: a single run's bound times maxRuns is too close to the snapshot limit;
//   - workflowRunStepCounts is the only allowed reading of step counts: in-table + out-of-table; the three places on the read surface (run card, timeline summary,
//     TUI mirror) once each counted on their own, so the same run showed three different step counts in three places.

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunState,
  type WorkflowRunUsage,
} from "./workflow-runs.js";

/** The effect on the two counters of an event for a rejected instance. */
export interface UnlistedInstanceEvent {
  /** This instance failed to enter the table (upsert rejected it on hitting the bound), rather than "already in the table, updated in place". */
  rejected: boolean;
  /** This event raised the run's watermark. false = retransmit/late, and no counter moves at all. */
  advancesWaterMark: boolean;
  eventType: string;
  /** The `cached` marker of `node-settled`: a settlement with a cache hit has no queued, and is itself the birth event. */
  cached: boolean;
}

/**
 * Records the event of a **rejected** instance into the two counters of usage.
 *
 * There are two birth events (word for word the same decision as phaseName / node-progress in the main reducer file): `node-queued`,
 * and the `node-settled { cached: true }` emitted directly on a replay hit. Intermediate phases count none: they describe
 * the same instance moving, not one more instance.
 *
 * Why `nodesUnlistedSettled` need not be clamped below `nodesUnlisted`: within **one lifetime** the engine emits for the same instance
 * at most one `node-queued` (repair / nudge do not re-enqueue, and there is no backoff retry), and at most one
 * `node-settled` (the scheduler's settled latch), while a settlement with a cache hit brings its own birth. So "settled count <= birth count"
 * is structural. If it ever fails to hold, something is wrong with the engine or the `run-started` reset: clamping would only hide it.
 */
export function countUnlistedInstance(
  usage: WorkflowRunUsage,
  event: UnlistedInstanceEvent,
): WorkflowRunUsage {
  if (!event.rejected || !event.advancesWaterMark) return usage;
  const settled = event.eventType === "node-settled";
  const born = event.eventType === "node-queued" || (settled && event.cached);
  if (!born && !settled) return usage;
  const nodesUnlisted = (usage.nodesUnlisted ?? 0) + (born ? 1 : 0);
  const nodesUnlistedSettled = (usage.nodesUnlistedSettled ?? 0) + (settled ? 1 : 0);
  return {
    ...usage,
    // At zero the whole key is absent (the same rule as reports / pendingQuestions): a run that never hit the bound adds not a single new key.
    ...(nodesUnlisted > 0 ? { nodesUnlisted } : {}),
    ...(nodesUnlistedSettled > 0 ? { nodesUnlistedSettled } : {}),
  };
}

/**
 * An **out-of-table** instance returned to the node table (activation in workflow-runs-eviction.ts: it was assigned work, so
 * it and its work are seated again): `nodesUnlisted` decreases by one.
 *
 * Clamp at zero rather than let it go negative: this counter is **accumulated**, with no identity to dedupe, and an instance returning to the table should in theory always
 * have been counted once first (a rejected birth, or the moment of eviction). Clamping only undercounts by one, while not clamping would emit
 * a negative number on the protocol wire, and the read surface adds it straight into the step total. Reaching zero means the whole key is absent (the same rule as {@link countUnlistedInstance}),
 * so here the key must be removed explicitly rather than writing a 0.
 */
export function discountUnlistedInstance(usage: WorkflowRunUsage): WorkflowRunUsage {
  const current = usage.nodesUnlisted ?? 0;
  if (current === 0) return usage;
  const { nodesUnlisted: _returned, nodesUnlistedSettled: settled, ...head } = usage;
  return {
    ...head,
    ...(current > 1 ? { nodesUnlisted: current - 1 } : {}),
    ...(settled === undefined ? {} : { nodesUnlistedSettled: settled }),
  };
}

/**
 * The entry budget of the whole key ({@link WORKFLOW_RUNS_LIMITS.maxTotalEntries}): when exceeded, the **oldest terminal run** is evicted,
 * until back within budget or nothing is left to evict.
 *
 * Three things are left alone: a running run (`pending` / `running`): it is producing facts, and pulling its table would blind the panel on the spot;
 * the run the event belongs to: the fact that just arrived must be kept; and any **partial** entry of a run: this protocol
 * has no entry deletion syntax, and cutting half would make downstream deltas mismatch (a diff can only resend the whole key).
 *
 * Pure and deterministic: it looks only at the order of `runs` (oldest first) and their statuses, so a cold replay replaying one by one evicts the same set.
 * Within budget it returns **the same array**, so the references of unchanged runs and the delta fast path are both kept.
 */
export function evictForEntryBudget(
  runs: WorkflowRunState[],
  eventRunId: string,
): WorkflowRunState[] {
  let total = 0;
  for (const run of runs) total += run.nodes.length + run.actors.length;
  if (total <= WORKFLOW_RUNS_LIMITS.maxTotalEntries) return runs;
  let remaining = runs;
  while (total > WORKFLOW_RUNS_LIMITS.maxTotalEntries) {
    const index = remaining.findIndex(
      (run) => run.runId !== eventRunId && run.status !== "pending" && run.status !== "running",
    );
    // Nothing can be evicted (all are running, or only the event's own run is left): it is kept even over budget. Honestly going a little over
    // is better than erasing a live run from the panel just to hold a number.
    if (index < 0) break;
    total -= remaining[index]!.nodes.length + remaining[index]!.actors.length;
    remaining = [...remaining.slice(0, index), ...remaining.slice(index + 1)];
  }
  return remaining;
}

/**
 * How many steps a run has taken and settled: **in-table + out-of-table**.
 *
 * The read surface (run card, timeline summary, TUI mirror) must all go through this one function: they previously each counted `nodes`, so the same
 * run that hit the bound showed three numbers in three places, and all three were smaller than the real step count.
 */
export function workflowRunStepCounts(run: WorkflowRunState): { total: number; settled: number } {
  let settledInList = 0;
  for (const node of run.nodes) if (node.phase === "settled") settledInList += 1;
  return {
    total: run.nodes.length + (run.usage.nodesUnlisted ?? 0),
    settled: settledInList + (run.usage.nodesUnlistedSettled ?? 0),
  };
}
