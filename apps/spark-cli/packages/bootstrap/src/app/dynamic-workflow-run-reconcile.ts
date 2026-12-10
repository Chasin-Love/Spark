// ============================================================
// Dynamic Workflow Run Service: construct-time convergence of orphan runs
// ============================================================
// dynamic-workflow-run-service.ts hit the oxlint max-lines cap (400 lines), so the orphan convergence
// (interruptedRunFailure / reconcileOrphanRuns) was split into this file; the public surface is still exported from
// dynamic-workflow-run-service.ts. For the semantics see invariant 4 in that file header.

import type { Logger } from "@spark/contracts";
import type { JournalStorePort, RunRecord, WorkflowErrorJson } from "@spark/dynamic-workflow";
import { supportsNonTerminalRunQuery } from "./dynamic-workflow-run-journal.js";
import {
  INTERRUPTED_FAILURE_CODE,
  TERMINAL_RUN_STATUSES,
} from "./dynamic-workflow-run-observation.js";

/**
 * The deps subset the convergence needs (a structural subset of DynamicWorkflowRunServiceDeps, passed in by the service as-is).
 * Only these three, not the whole deps type: the convergence reads the journal only and recognizes this session only; extra dependencies would just make "what did it actually
 * touch" invisible.
 */
interface DynamicWorkflowOrphanReconcileDeps {
  journal: JournalStorePort;
  parentSessionId: string;
  logger?: Logger;
}

/**
 * The failure encoding for interrupted. It reuses the engine {@link WorkflowErrorJson} shape (persisted to dwf_run.failure_json,
 * the same read face as the engine own failures), but the code is **exclusive**:
 *
 *   - It cannot be `DriverError` - a script throwing by itself is also encoded as that (dynamic-workflow-runtime/src/harness.ts),
 *     and with the same code "the process was killed" and "the script truly failed" could only be told apart by message text;
 *   - The status cannot be `cancelled` - that is the "user canceled" semantics. Both are resumable (the resume gate recognizes
 *     {@link INTERRUPTED_FAILURE_CODE}), but the semantics must stay distinguishable.
 */
function interruptedRunFailure(runId: string): WorkflowErrorJson {
  return {
    code: INTERRUPTED_FAILURE_CODE,
    message: `dynamic workflow run ${runId} was interrupted: the owning process exited before the run settled`,
  };
}

/**
 * Construct-time convergence of the orphan runs of this parent session (the former problem:
 * the process was killed after run-started, the dwf_run row **stayed running forever**, and getTask/waitForTask answer with the journal snapshot for any run not in
 * this-process registry - so after the session resumed, every journal read face was told "still running",
 * never self-healing).
 *
 * Why the timing is **construction**: at this moment this service instance owns zero in-flight runs, so any
 * non-terminal row of this session in the journal can only be the relic of a dead process. A second construction is thus naturally idempotent (no non-terminal rows left).
 *
 * Three boundaries:
 *   - **Converge this session only** (`deps.parentSessionId`). A global sweep would mark dead the runs sibling sessions in the same process have in flight;
 *     two processes on the same session are excluded by the session single-owner rule.
 *   - **Never synthesize a dwf_event**. The event log contract is "what the engine emitted"; the status authority is the run row;
 *     `run-settled` is the engine settlement, not the sweeper own.
 *   - **Never let a convergence failure sink construction**. Convergence is a self-healing act, not a precondition for runs: on a query or write failure, log a warn and
 *     continue (the consequence is only that the lying row stays); never turn one app construction into a startup failure.
 */
export function reconcileOrphanRuns(deps: DynamicWorkflowOrphanReconcileDeps): void {
  const { journal, logger, parentSessionId } = deps;
  if (!supportsNonTerminalRunQuery(journal)) {
    logger?.warn?.("Dynamic workflow orphan run reconciliation skipped", {
      event: "dynamic_workflow.run.reconcile_skipped",
      module: "bootstrap.app",
      reason: "journal_missing_list_non_terminal_runs",
    });
    return;
  }

  let orphans: RunRecord[];
  try {
    orphans = journal.listNonTerminalRuns(parentSessionId);
  } catch (error) {
    logger?.warn?.("Dynamic workflow orphan run query failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.run.reconcile_failed",
      module: "bootstrap.app",
    });
    return;
  }

  for (const record of orphans) {
    // The authority for the terminal verdict lives in this file (TERMINAL_RUN_STATUSES): the journal status filter is only a pre-screen.
    if (TERMINAL_RUN_STATUSES.has(record.status)) continue;
    try {
      // stopped(interrupted): resumable, and distinguishable from a user
      // cancel / a model-side stop - the reason says "the process died", and the code is a second witness of the same fact.
      journal.updateRunStatus(record.runId, "stopped", {
        stopReason: "interrupted",
        failure: interruptedRunFailure(record.runId),
      });
      logger?.warn?.("Dynamic workflow run reconciled as interrupted", {
        event: "dynamic_workflow.run.reconciled_interrupted",
        module: "bootstrap.app",
        previousStatus: record.status,
        runId: record.runId,
      });
    } catch (error) {
      logger?.warn?.("Dynamic workflow orphan run reconciliation failed", {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "dynamic_workflow.run.reconcile_failed",
        module: "bootstrap.app",
        runId: record.runId,
      });
    }
  }
}
