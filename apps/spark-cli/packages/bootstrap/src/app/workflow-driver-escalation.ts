// ============================================================
// AgentRuntime-backed WorkflowDriver: the escalation Q&A bridge (escalate)
// ============================================================
// workflow-driver.ts hit the oxlint max-lines cap (400 lines), so the four methods of the fourth sequence (escalation Q&A) - the session-level escalate port, qid minting, answer settlement,
// whole-session pull-down - were split into this file as free functions; the driver class keeps only thin delegations. The public surface is unchanged, still exported from
// workflow-driver.ts.
//
// Everything the four functions touch of driver state comes in explicitly through {@link EscalationHost} (the session table, the qid reverse-lookup table,
// deps, the per-run sequence, the dual-track record); this file holds no state of its own - the original method bodies are kept verbatim, only
// `this.` swapped for `host.`.

import type {
  EscalateQuestionRequest,
  SessionId,
  WorkflowEscalateOutcome,
  WorkflowEscalatePort,
} from "@spark/contracts";
import {
  refToString,
  WorkflowError,
  type ActorRef,
  type PersonaSpec,
  type RunEvent,
} from "@spark/dynamic-workflow";
import {
  ESCALATION_BUDGET_EXHAUSTED,
  MAX_ESCALATIONS_PER_ASK,
  defer,
  effectiveActorName,
  normalizeEscalationContext,
  questionIdFragments,
} from "./workflow-driver-helpers.js";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/**
 * The host face the driver hands to the escalation bridge. All **references** (not copies) of driver private state: `sessions` /
 * `qidToSession` are exactly the two tables in the class, `nextEscalationSeq` increments the class per-run sequence, `record` is
 * the class dual-track landing (journal + emit, order fixed - see the driver record comment).
 */
export interface EscalationHost {
  readonly deps: AgentRuntimeWorkflowDriverDeps;
  readonly sessions: ReadonlyMap<string, SessionState>;
  readonly qidToSession: Map<string, SessionState>;
  /** Take the next per-run monotonic escalation sequence (the second segment of a qid). */
  nextEscalationSeq(): number;
  record(event: RunEvent): void;
}

/**
 * Settle a parked escalation Q&A (the run service calls in through the registry). Same family as {@link AgentRuntimeWorkflowDriver.respondToSubmit}:
 * release the deferred, make the `escalate` tool result become this answer, and the actor turn continues in place.
 *
 * Returning false means this driver does not have the qid (wrong run, or it was just pulled down by cancelAsk). The registry is calling
 * The method itself already retired the qid, so the registry is not touched here again - removing once on each side would let the two
 * retirement reasons "answered" and "pulled down" overwrite each other.
 */
export function respondToParkedEscalation(
  host: EscalationHost,
  qid: string,
  answer: string,
): boolean {
  const state = host.qidToSession.get(qid);
  if (state === undefined) return false;
  const deferred = state.pendingEscalations.get(qid);
  host.qidToSession.delete(qid);
  state.pendingEscalations.delete(qid);
  if (deferred === undefined) return false;
  try {
    host.record({ type: "escalation-resolved", qid, answer });
  } catch (error) {
    // The opposite tradeoff from the raise path, for the opposite reason: there, failing to write means nobody ever sees the question,
    // and parking only blocks the actor forever, so retract and rethrow; here the actor is already waiting on this answer, and keeping it
    // hanging over one observation event is the worse outcome. Log warn, the answer goes through all the same.
    host.deps.logger?.warn?.("Dynamic workflow escalation resolved event not journaled", {
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "dynamic_workflow.escalation.resolved_journal_failed",
      module: "bootstrap.app",
      qid,
      runId: host.deps.runId ?? "run",
    });
  }
  deferred.resolve(answer);
  return true;
}

/**
 * Pull down every escalation Q&A parked on a session: deferred rejected (the handler no longer hangs), the registry entries retired
 * (answering those qids afterwards yields `run_not_in_flight`).
 *
 * Three call sites cover every abnormal path by which an ask ends: `cancelAsk` (the engine cancels), `onTurnRejected`
 * (the turn itself threw - nobody reads the tool result anymore), `startAsk` (the same session moved on to the next ask).
 * The normal path does not need it: a parked escalate blocks the turn, so an ask cannot settle while it still owes an answer.
 */
export function withdrawSessionEscalations(host: EscalationHost, state: SessionState): void {
  if (state.pendingEscalations.size === 0) return;
  const entries = [...state.pendingEscalations];
  state.pendingEscalations.clear();
  for (const [qid, deferred] of entries) {
    host.qidToSession.delete(qid);
    host.deps.escalationRegistry.withdraw(qid);
    deferred.reject(
      new WorkflowError("Cancelled", `Escalation ${qid} was cancelled along with its ask.`),
    );
  }
}

/**
 * Mint a session-level escalation port: the `escalate` handler calls it mid-turn and blocks until the main agent answers.
 *
 * Symmetric line by line with {@link AgentRuntimeWorkflowDriver.makeSubmitPort}; the only two differences both come from the far end being the main agent, not the engine:
 *   1. **No sink reporting**. Zero change to the engine core - the escalation lives entirely inside the boundary of the driver executing the ask (same layer as
 *      repair / nudge rounds), and the zero-I/O state machine does not perceive it. Events walk the journal + emit dual track.
 *   2. **There can be several parked items** (keyed by qid), because the model can fire several escalate calls in parallel within one round.
 *
 * Both early returns yield **ordinary tool results** instead of throwing: throwing on budget exhaustion only makes the model
 * treat it as a retryable failure and keep hitting the same wall - and the reason this feature exists is exactly to kill that spin.
 */
export function makeSessionEscalatePort(
  host: EscalationHost,
  sessionId: SessionId,
  actor: ActorRef,
  persona: PersonaSpec,
): WorkflowEscalatePort {
  const actorName = effectiveActorName(persona);
  return {
    escalate: (request: EscalateQuestionRequest): Promise<WorkflowEscalateOutcome> => {
      const state = host.sessions.get(sessionId);
      if (state === undefined || state.currentInstance === undefined) {
        // No in-flight ask: the question has nowhere to park. Do not park, do not hang (same argument as the same-named guard on submit).
        return Promise.resolve({
          kind: "refused",
          reason: "no_active_ask",
          message:
            "No ask is in flight, so there is nowhere to park this question and nobody " +
            "would answer it. Escalate only while working on an ask.",
        });
      }
      if (state.escalationsUsed >= MAX_ESCALATIONS_PER_ASK) {
        // The per-ask ceiling (same family as the nudge budget): short-circuit from the 4th call, never parked.
        return Promise.resolve({
          kind: "refused",
          reason: "budget_exhausted",
          message: ESCALATION_BUDGET_EXHAUSTED,
        });
      }
      state.escalationsUsed++;

      const qid = mintEscalationQuestionId(host);
      const deferred = defer<string>();
      state.pendingEscalations.set(qid, deferred);
      host.qidToSession.set(qid, state);
      const context = normalizeEscalationContext(request.context);
      // The clock **is read once**, shared by the event and the parked record: calling Date.now() in each place would leave the same question
      // with two asking moments a few milliseconds apart on the event track and the snapshot, and downstream uses it to compute "waited how long".
      const askedAt = Date.now();
      host.deps.escalationRegistry.park(
        {
          qid,
          runId: host.deps.runId ?? "run",
          actor: refToString(actor),
          ...(actorName === undefined ? {} : { actorName }),
          question: request.question,
          ...(context === undefined ? {} : { context }),
          askedAt,
        },
        (answer) => {
          respondToParkedEscalation(host, qid, answer);
        },
      );
      try {
        host.record({
          type: "escalation-raised",
          qid,
          actor,
          ...(actorName === undefined ? {} : { actorName }),
          question: request.question,
          ...(context === undefined ? {} : { context }),
          askedAt,
        });
      } catch (error) {
        // Failing to write the journal leaves no durable Q&A record, and parking would block the actor indefinitely on a
        // question nobody can see. Retracting the registration and handing the error to the handler is more honest than quietly parking.
        state.pendingEscalations.delete(qid);
        host.qidToSession.delete(qid);
        host.deps.escalationRegistry.withdraw(qid);
        throw error;
      }
      return deferred.promise.then((answer) => ({ kind: "answered", answer, qid }) as const);
    },
  };
}

/**
 * Mint a globally unique question id: `dwfq-<runId fragment>-<seq>`.
 *
 * The fragment is for human debugging (semantically opaque - the model only passes it back as a token); seq is per-run monotonic.
 * A short fragment (8 chars) can collide with another run in extreme cases, so candidates escalate in length and the first one
 * not taken in the registry wins: **the last candidate is the full runId**, and "runId unique x per-run monotonic seq" is collision-free
 * by construction, so this loop must terminate on an untaken id. All taken can only mean two drivers share
 * the same runId (an assembly error) - fail loudly then, instead of handing out an id that would deliver the wrong answer.
 */
function mintEscalationQuestionId(host: EscalationHost): string {
  const seq = host.nextEscalationSeq();
  for (const fragment of questionIdFragments(host.deps.runId ?? "run")) {
    const candidate = `dwfq-${fragment}-${seq}`;
    if (!host.deps.escalationRegistry.isTaken(candidate)) return candidate;
  }
  throw new WorkflowError(
    "DriverError",
    `Cannot mint a free escalation question id for run ${host.deps.runId ?? "run"} ` +
      `(seq=${seq}): every candidate is already taken in the registry. Two drivers may be ` +
      `sharing one runId.`,
  );
}
