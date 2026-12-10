// ============================================================
// AgentRuntime-backed WorkflowDriver: typed-result submit bridging (submit_result)
// ============================================================
// Reason for the split: workflow-driver.ts hit the oxlint max-lines cap (400 lines) again, so the session-level submit port was split
// into this file as free functions, symmetric line by line with the neighboring escalation bridge (`makeSessionEscalatePort` in workflow-driver-escalation.ts)
// - the two are one shape in two timelines (mid-turn blocking -> report -> engine adjudication back -> release the deferred).
// The public surface is unchanged; the driver class keeps only one call.
//
// Every touch of driver state comes in explicitly through {@link SubmitBridgeHost} (the session table + the upward reporting face);
// this file holds no state of its own - the original method body is kept verbatim, only `this.` swapped for `host.`.

import type {
  SessionId,
  SubmitResultRequest,
  SubmitVerdict as ContractsSubmitVerdict,
  WorkflowSubmitPort,
} from "@spark/contracts";
import { WorkflowError, type WorkflowReportSink } from "@spark/dynamic-workflow";
import { defer, rejectWith } from "./workflow-driver-helpers.js";
import type { SessionState } from "./workflow-driver-types.js";

/**
 * The host face the driver hands to the submit bridge. Both are **references** (not copies) of driver private state: `sessions` is
 * the session table in the class, and `sink` is Boundary B upward reporting face (`askSubmitAttempted` is adjudicated back by the engine
 * synchronously inside this call stack, so the two must be the same-incarnation pair).
 */
export interface SubmitBridgeHost {
  readonly sessions: ReadonlyMap<string, SessionState>;
  readonly sink: WorkflowReportSink;
}

/**
 * Mint a session-level submit port: the `submit_result` handler calls it mid-turn and blocks until adjudication.
 *
 * The closure binds this session, so the model cannot override the routing identity (the instance comes from `currentInstance`).
 */
export function makeSessionSubmitPort(
  host: SubmitBridgeHost,
  sessionId: SessionId,
): WorkflowSubmitPort {
  return {
    respond: (request: SubmitResultRequest): Promise<ContractsSubmitVerdict> => {
      const state = host.sessions.get(sessionId);
      const instance = state?.currentInstance;
      if (state === undefined || instance === undefined) {
        // A submit received with no ask in flight: do not route to the engine, reject directly (avoids hanging).
        return Promise.resolve(rejectWith("no active ask is awaiting a submitted result"));
      }
      // The untyped-ask guard (the phase 1.5 deviation note): the spec asks "an all-untyped actor does not register submit_result",
      // but at createActorSession the driver cannot get the aggregated typed info of the actor (needs the site graph, not passed through), so
      // it always registers. To avoid depending on the engine behavior "submitAttempted early-returns on untyped" (which would hang the deferred forever),
      // the driver intercepts internally: an untyped ask receiving a submit immediately gets a synthesized rejection telling the model to use plain text,
      // and never reports askSubmitAttempted. Phase 2 should pass per-actor typed info through from the actor-graph projection,
      // truly skipping registration on untyped-only actors (it bears on the frozen-tools invariant of prompt caching).
      if (!state.currentTyped) {
        return Promise.resolve(
          rejectWith(
            "this ask does not accept submit_result; provide your answer as your final message",
          ),
        );
      }
      // The single-previous-instance invariant: at most one hanging deferred. If one already exists (should not happen), reject the old one first to avoid a leak.
      state.pendingSubmit?.reject(
        new WorkflowError("DriverError", "This submit was superseded by a newer submit."),
      );
      const deferred = defer<ContractsSubmitVerdict>();
      state.pendingSubmit = deferred;
      // Synchronous reporting: the engine validates inside this call stack and adjudicates back through respondToSubmit (releasing the deferred synchronously).
      host.sink.askSubmitAttempted(instance, request.result);
      return deferred.promise;
    },
  };
}
