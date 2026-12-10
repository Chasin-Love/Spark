// ============================================================
// The adaptive concurrency part of the workflowRuns reducer
// ============================================================
// Split out of workflow-runs-reducer.ts (max-lines gate): the main reducer keeps only the switch dispatch,
// and the rules of `concurrency-changed` live here. Same discipline as the main reducer: pure functions, no clock: the event's
// `cooldownMs` is a relative amount, and the deadline is computed by the UI from the moment it received the state.

import {
  WORKFLOW_RUNS_LIMITS,
  type WorkflowRunConcurrency,
  type WorkflowRunState,
} from "./workflow-runs.js";

/** The `reason` value in the event: the bucket went idle and reset to the default concurrency. It is not a cooldown, and on receipt the old cooldown is cleared. */
const CONCURRENCY_IDLE_RESET_REASON = "idle_reset";

/**
 * `concurrency-changed` → `run.concurrency`。
 *
 * `ceiling` is the default concurrency D (docs/dynamic-workflow/concurrency.md "Protocol state"): when `run-started` has already
 * recorded it on `run.concurrencyCeiling`, always take that one. The auto growth of a shared bucket can reach 2D, and a raised run can go higher still,
 * so "the largest previous / next seen" is long no longer D: it is only the fallback for an **old CLI** (which does not send `concurrencyCeiling`): then
 * the bucket starts from the ceiling and only goes down, never up, so the maximum happens to be the ceiling. `cooldownMs` is present only on
 * a rate limit carrying Retry-After; `idle_reset` clears it. When `next` cannot be read (absent / not a positive integer) the whole event only raises the water mark: without a cap there is
 * nothing to display.
 *
 * `limit` is copied as is: it is this run's own bound (brought by `run-started`), unrelated to the rise and fall of the shared bucket: the governor pressing down
 * or releasing a provider key does not change the cap the user set for this run.
 */
export function reduceConcurrencyChanged(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const next = positiveInteger(payload.next);
  if (next === undefined) return run;
  const previous = positiveInteger(payload.previous) ?? next;
  const ceiling = run.concurrencyCeiling ?? Math.max(run.concurrency?.ceiling ?? 0, previous, next);
  const key = nonEmptyString(payload.key);
  const limit = run.concurrency?.limit;
  const cooldownMs =
    payload.reason === CONCURRENCY_IDLE_RESET_REASON
      ? undefined
      : nonNegativeInteger(payload.cooldownMs);
  const concurrency: WorkflowRunConcurrency = {
    ...(key === undefined || key.length > WORKFLOW_RUNS_LIMITS.maxConcurrencyKeyLength
      ? {}
      : { key }),
    cap: next,
    ceiling,
    ...(limit === undefined ? {} : { limit }),
    ...(cooldownMs === undefined ? {} : { cooldownMs }),
  };
  return { ...run, concurrency };
}

/**
 * `run-started` -> `run.concurrency.limit`: this run's **own** bound
 * (docs/dynamic-workflow/concurrency.md "Two bounds on a run"). The payload carries the engine's
 * `caps.maxConcurrency` and the `concurrencyCeiling` the CLI computes at the moment of minting the payload: the default concurrency D (the on-wire key name
 * predates the concept of "default concurrency" and is kept for compatibility with old ends). D is a process fact, not an engine fact, so it is spliced by the CLI into the
 * payload, the same precedent as `resumedFrom`.
 *
 * Recorded only when `maxConcurrency != D`: recorded whether **above or below**: D is a starting point, not a ceiling, and the user can tune a run to be
 * more parallel than the default. A run on the default is byte for byte the same as before, with not one extra key. An old CLI does not send `concurrencyCeiling`,
 * and without reading D there is no way to judge whether this run has a bound of its own: change nothing.
 *
 * The shared bucket side (`cap` / `key` / `cooldownMs`) is left as is: resume sends another
 * `run-started` for the same runId, and by then the process has probably learned a cap pressed down by rate limiting, and overwriting it with D would lift the reading
 * back to a false value.
 */
export function reduceRunStartedConcurrency(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const limit = positiveInteger(plainRecord(payload.caps)?.maxConcurrency);
  const readCeiling = positiveInteger(payload.concurrencyCeiling);
  const ceiling =
    readCeiling !== undefined && readCeiling <= WORKFLOW_RUNS_LIMITS.maxConcurrencyCeiling
      ? readCeiling
      : undefined;
  // D itself is recorded separately (`run.concurrencyCeiling`): the "config" popup has to write "default N" and judge "equals default = not setting
  // a bound of its own", while a run on the default has no `concurrency` to hang it on. When it cannot be read, keep the known value: the same degradation
  // rule as subagentModel.
  const withCeiling =
    ceiling === undefined || run.concurrencyCeiling === ceiling
      ? run
      : { ...run, concurrencyCeiling: ceiling };
  if (limit === undefined || ceiling === undefined || limit === ceiling) return withCeiling;
  const existing = withCeiling.concurrency;
  const concurrency: WorkflowRunConcurrency = {
    // When there is no shared bucket reading, cap starts from D: that is where the bucket started in the first place.
    ...(existing ?? { cap: ceiling }),
    ceiling,
    limit,
  };
  return { ...withCeiling, concurrency };
}

/**
 * `run-caps-changed` -> `run.concurrency.limit`: the run's own bound was changed **while in flight**
 * (docs/dynamic-workflow/concurrency.md). A revision that changes only `max_concurrency` takes effect in place: without stopping this run,
 * and without starting another; after the engine changes caps it sends this event, whose payload has the same shape as `run-started` (the engine's `caps.maxConcurrency`
 * plus the `concurrencyCeiling` spliced in by the CLI, i.e. the default concurrency D). So here it reads the same two fields as `reduceRunStartedConcurrency`
 * and keeps the same "record only when != D": the same number entering by two roads must not yield two readings.
 *
 * D is taken as "payload -> the value already known for this run". It is a process fact, constant over the whole run, and `run-started` has already recorded it on
 * `run.concurrencyCeiling`, so this event has one more fallback than `run-started`; with neither, there is no way to judge whether
 * this number is the default, and nothing is changed. The same goes for when `caps` cannot be read.
 *
 * Tuning back to D means **removing** `limit` rather than writing D: a run on the default has no bound of its own by protocol. If after removal the shared bucket
 * side also has nothing to say (cap not below D, not in cooldown: a cap grown above D likewise has nothing to say for a default run,
 * and the reading is `min(cap, D)`), the whole `concurrency` key is then absent: byte for byte the same as a run never tuned.
 * When there was no `limit` to begin with, not a word is touched (the pivot of idempotence).
 */
export function reduceRunCapsChanged(
  run: WorkflowRunState,
  payload: Record<string, unknown>,
): WorkflowRunState {
  const maxConcurrency = positiveInteger(plainRecord(payload.caps)?.maxConcurrency);
  const readCeiling = positiveInteger(payload.concurrencyCeiling);
  const payloadCeiling =
    readCeiling !== undefined && readCeiling <= WORKFLOW_RUNS_LIMITS.maxConcurrencyCeiling
      ? readCeiling
      : undefined;
  const withCeiling =
    payloadCeiling === undefined || run.concurrencyCeiling === payloadCeiling
      ? run
      : { ...run, concurrencyCeiling: payloadCeiling };
  const ceiling = payloadCeiling ?? withCeiling.concurrencyCeiling;
  if (maxConcurrency === undefined || ceiling === undefined) return withCeiling;
  const existing = withCeiling.concurrency;
  if (maxConcurrency !== ceiling) {
    const concurrency: WorkflowRunConcurrency = {
      // When there is no shared bucket reading, cap starts from D: the same basis as reduceRunStartedConcurrency.
      ...(existing ?? { cap: ceiling }),
      ceiling,
      limit: maxConcurrency,
    };
    return { ...withCeiling, concurrency };
  }
  if (existing?.limit === undefined) return withCeiling;
  const { limit: _lifted, ...rest } = existing;
  const shared: WorkflowRunConcurrency = { ...rest, ceiling };
  return shared.cooldownMs === undefined && shared.cap >= shared.ceiling
    ? withoutConcurrency(withCeiling)
    : { ...withCeiling, concurrency: shared };
}

/** Remove the whole `concurrency` key (not leave an empty object): by protocol, "on the default, nothing to say" is this key being absent. */
function withoutConcurrency(run: WorkflowRunState): WorkflowRunState {
  const { concurrency: _cleared, ...rest } = run;
  return rest;
}

/**
 * Remove `concurrency.cooldownMs` (run terminal state: nothing is dispatched any more, and the cooldown has no object). When there is nothing to remove,
 * return as is: the pivot of idempotent replay, for the same reason as withoutPendingQuestions in the main reducer. cap / ceiling are left:
 * they are historical facts about the concurrency this run ran under.
 */
export function withoutCooldown(run: WorkflowRunState): WorkflowRunState {
  if (run.concurrency?.cooldownMs === undefined) return run;
  const { cooldownMs: _expired, ...rest } = run.concurrency;
  return { ...run, concurrency: rest };
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function plainRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
