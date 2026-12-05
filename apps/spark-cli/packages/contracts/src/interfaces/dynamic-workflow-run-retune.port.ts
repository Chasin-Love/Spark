// ============================================================
// Dynamic Workflow Run Port: retuning the concurrency ceiling of a live run in place
// ============================================================
// docs/dynamic-workflow/concurrency.md "Retuning a live run". The same split reason as the situation section
// (dynamic-workflow-run-roster.port.ts): dynamic-workflow-run.port.ts had hit the oxlint max-lines cap (400 lines),
// and these three types form their own group. The public face is unchanged - the main file re-exports them in place,
// and the `@spark/contracts` import paths do not move a character.

/**
 * {@link import("./dynamic-workflow-run.port.js").DynamicWorkflowRunPort.retuneConcurrency}
 * request.
 */
export interface DynamicWorkflowRunRetuneRequest {
  runId: string;
  /**
   * The new concurrency ceiling. `null` = the machine ceiling = lifting this run own limit (synonymous with `AmendWorkflow`
   * `max_concurrency: null`). A number is clamped to `[1, ceiling]` - the clamp uses the port own implementation,
   * and the tool layer neither needs to nor should clamp again into a second answer.
   */
  maxConcurrency: number | null;
}

/**
 * The structured reasons a retune is refused. The two are **two different next steps** for the caller, so they must be distinguishable:
 *
 *   - `not_live`: this service holds no such live run (never this process, already settled), or it happened
 *     to settle between the liveness check and this call. The caller falls back to a real revision (the existing `AmendWorkflow` path).
 *   - `unchanged`: the value equals the ceiling in effect right now. Nothing written, nothing stopped - `current` is that value,
 *     and the caller uses it to answer "it is already n".
 */
export type DynamicWorkflowRunRetuneRefusalReason = "not_live" | "unchanged";

/**
 * The structured result of a retune. Failure travels by reason instead of throw, by the same argument as
 * {@link import("./dynamic-workflow-run.port.js").DynamicWorkflowRunAmendResult}:
 * both reasons are business branches the caller can expect.
 *
 * `defaultConcurrency` and `previous` are not nice-to-haves: the model-facing reply must say "at most n subagents run at once", and
 * when n equals the default concurrency it must note "(default)" (the same criterion as the `CreateWorkflow` reply); the event log must say "8 -> 2",
 * which cannot be derived from the new value alone. Only the port side knows both; leaving the caller to recompute is a second default-concurrency implementation.
 */
export type DynamicWorkflowRunRetuneResult =
  | { ok: true; maxConcurrency: number; previous: number; defaultConcurrency: number }
  | {
      ok: false;
      reason: DynamicWorkflowRunRetuneRefusalReason;
      /** The ceiling in effect right now; always present on `unchanged`, present on `not_live` only while still readable. */
      current?: number;
    };
