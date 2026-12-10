/**
 * engine.ts hit the oxlint max-lines limit (400 lines); the three terminal paths of a run
 * (completed / stopped / errored) and their shared finishRun
 * are split into this file; the public surface is still exported from engine.ts.
 *
 * The free functions read and write engine state through the {@link EngineState} seam; the WorkflowEngine complete / stop /
 * failRun are only thin delegates. first-wins is guarded by `isRunSettled()` on the first line of every path.
 */

import type { EngineState } from "./engine-state.js";
import type { RunSettlementRecord, RunStatus, RunStopReason } from "./types.js";
import { WorkflowError } from "./types.js";

/**
 * The sandbox script returned the top-level artifact successfully; settle as completed.
 *
 * When the script returns there may still be in-flight asks (the loser of a `Promise.race`, an ask never `await`ed). They are aborted
 * the same way as the cancel path: driver-side cancelAsk, deferred rejected with Cancelled, node-settled(cancelled) additionally emitted.
 * Not aborting them is triply harmful: the scheduler liveNodes holds the nodes forever, the driver-side turn keeps burning tokens,
 * and a node-dispatched in the event log never meets its node-settled.
 */
export function settleCompleted(state: EngineState, artifact: unknown): void {
  if (state.isRunSettled()) return;
  state.markSettled();
  state.abortInFlight(
    new WorkflowError("Cancelled", "Run completed; in-flight subagent tasks were abandoned."),
    true,
  );
  // The artifact persists in the same stroke as the terminal state. Two strokes would open a "completed but artifact lost" crash window, and the journal
  // row is the artifact only persistent home (the `run-settled` event is deliberately not widened).
  finishRun(state, "completed", { result: artifact });
  state.resolveSettled({ status: "completed", artifact });
}

/**
 * An external stop: aborts in-flight asks (deferred rejected with Cancelled, node-settled(cancelled) additionally emitted), the run
 * settles `stopped(reason)`; completed journal entries are kept (resumable). The four reasons walk the same path:
 * `user` / `model` (the initiator passed into the cancel entry), `interrupted` (a harness sandbox failure),
 * `provider` (a deterministic model-side error the driver reports via `stopRun`). `error` is present only for the latter two.
 */
export function settleStopped(
  state: EngineState,
  reason: RunStopReason,
  error?: WorkflowError,
  supersededBy?: string,
): void {
  if (state.isRunSettled()) return;
  state.markSettled();
  state.abortInFlight(new WorkflowError("Cancelled", "Run stopped."), true);
  // The successor id of `superseded` and the reason persist in the **same stroke**:
  // the stopped envelope is rewritten wholesale, and two strokes would open a window of "already superseded without knowing by whom".
  finishRun(state, "stopped", {
    stopReason: reason,
    ...(supersededBy === undefined ? {} : { supersededBy }),
    ...(error === undefined ? {} : { failure: error.toJSON() }),
  });
  state.resolveSettled({
    status: "stopped",
    reason,
    ...(supersededBy === undefined ? {} : { supersededBy }),
    ...(error === undefined ? {} : { error }),
  });
}

/** A run-level failure (the script fault): aborts in-flight asks (rejected with the run error), the run settles errored. */
export function settleFailed(state: EngineState, error: WorkflowError): void {
  if (state.isRunSettled()) return;
  state.markSettled(error);
  state.abortInFlight(error, false);
  finishRun(state, "errored", { failure: error.toJSON() });
  state.resolveSettled({ status: "errored", error });
}

/**
 * The `run-settled` event carries only {status, stopReason?, error?}: the artifact does not ride the high-frequency progress pipeline, it only lands in the journal.
 *
 * All three terminal paths pass through here, so the driver dispose happens exactly once and first-wins holds naturally. Placed
 * **after** `run-settled`: dispose is the resource release after settlement (the close chain of actor runtimes), not part of the settlement,
 * and the event log gains no row for it.
 */
function finishRun(state: EngineState, status: RunStatus, settlement?: RunSettlementRecord): void {
  state.journal.updateRunStatus(state.runId, status, settlement);
  state.record({
    type: "run-settled",
    status,
    ...(settlement?.stopReason === undefined ? {} : { stopReason: settlement.stopReason }),
    ...(settlement?.supersededBy === undefined ? {} : { supersededBy: settlement.supersededBy }),
    ...(settlement?.failure === undefined ? {} : { error: settlement.failure }),
  });
  state.driver.dispose?.();
}
