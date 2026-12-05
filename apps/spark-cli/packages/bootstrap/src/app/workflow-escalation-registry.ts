// ============================================================
// The parking registry of workflow escalation Q&A (the only wire between the driver and the run service)
// ============================================================
// An actor `escalate` parks inside the driver (which holds the ask-round
// context), while the answering entry `resolveQuestion` sits on the run service (the port holder) - between the two a
// qid-indexed table is needed. This file is that table, and only that table: no I/O, no persistence, no engine knowledge.
//
// Why not hand the driver instance to the service: the driver is constructed **inside** `runWorkflowScript`
// by `makeDriver(sink)`, and the service never sees it. Passing a table in beats adding a capture hook in launch just to reach the instance
// by one timeline less (the table exists before launch, so registration and querying naturally share a lifecycle).
//
// **Pure memory, living and dying with the parked deferreds**. Deliberately not persisted: after process death the deferreds are dead, and a persisted
// pending table would only lie (it would send the main agent answering a question nobody is waiting on anymore). Self-healing comes from resume - that
// ask reruns live, the actor asks again and gets a new qid, and a stale id gets a structured refusal.
//
// The scope is **one table per run service instance** (~ per app session), not a module-level singleton: sharing one table across sessions
// opens a cross-session answering hole, the same discipline as this repos "enumeration faces only see this session". One table spans
// **all in-flight runs under this service** - exactly why the qid must be globally unique.

import type {
  DynamicWorkflowResolveQuestionResult,
  DynamicWorkflowRunPendingQuestion,
} from "@spark/contracts";

/**
 * The number of retired-qid memories. **Bounded**: a long-running session can answer arbitrarily many questions, and an unbounded history table is a
 * silently growing memory. After eviction, `resolveQuestion` only files it under `unknown_question` - an honest
 * degradation ("I do not know this id"), not a wrong answer.
 */
const RETIRED_HISTORY_LIMIT = 256;

/** The facts one parking registration needs (driver-provided; the qid is already minted by the driver). */
export interface ParkedQuestionInput {
  qid: string;
  runId: string;
  /** The asking actor, in `refToString` shape (such as `actor#1@1`). */
  actor: string;
  /** The actors effective name (the `"poet"` of `agent("poet")`); absent for anonymous actors, no fallback label synthesized. */
  actorName?: string;
  question: string;
  context?: string;
  askedAt: number;
}

/** Why a qid retired: decides which structured refusal a later resolve receives. */
type RetiredReason = "resolved" | "withdrawn";

export interface WorkflowEscalationRegistry {
  /**
   * Register a parked question. `settle` is driver-provided and releases that deferred when the answer arrives.
   *
   * The caller must first guarantee with {@link isTaken} that the qid is untaken (the driver minting loop does this) -
   * a duplicate registration would silently overwrite the previous parked item, which is exactly how answers get misdelivered.
   */
  park(entry: ParkedQuestionInput, settle: (answer: string) => void): void;
  /** Whether a qid is already taken (parked or retired). The driver minting loop guarantees global uniqueness by it. */
  isTaken(qid: string): boolean;
  /**
   * Withdraw a parked item **without answering**: called by the driver when the ask is cancelled / the turn failed (the deferred side
   * is rejected by the driver itself). A later resolve of that qid gets `run_not_in_flight`.
   */
  withdraw(qid: string): void;
  /** Settle a parked item. The three structured refusals each state the current situation and the next step. */
  resolve(qid: string, answer: string): DynamicWorkflowResolveQuestionResult;
  /** The questions parked on a run right now, in asking order. The projection source of the snapshot `pendingQuestions`. */
  pendingFor(runId: string): DynamicWorkflowRunPendingQuestion[];
}

interface ParkedQuestion extends ParkedQuestionInput {
  settle: (answer: string) => void;
}

export function createWorkflowEscalationRegistry(): WorkflowEscalationRegistry {
  // The Map insertion order is the asking order (pendingFor relies on it directly; no separate sequence is stored).
  const parked = new Map<string, ParkedQuestion>();
  const retired = new Map<string, RetiredReason>();

  const retire = (qid: string, reason: RetiredReason): void => {
    parked.delete(qid);
    retired.set(qid, reason);
    while (retired.size > RETIRED_HISTORY_LIMIT) {
      // The Map iteration order is insertion order, so the first key is the oldest entry.
      const oldest = retired.keys().next();
      if (oldest.done === true) break;
      retired.delete(oldest.value);
    }
  };

  return {
    park(entry, settle) {
      parked.set(entry.qid, { ...entry, settle });
    },

    isTaken(qid) {
      return parked.has(qid) || retired.has(qid);
    },

    withdraw(qid) {
      // Meaningful only for parked items: an already resolved qid must not be downgraded into `run_not_in_flight`
      // (that would rewrite "the answer was delivered" into "nobody is waiting", two different facts to the main agent).
      if (!parked.has(qid)) return;
      retire(qid, "withdrawn");
    },

    resolve(qid, answer) {
      const entry = parked.get(qid);
      if (entry === undefined) {
        const reason = retired.get(qid);
        if (reason === "resolved") {
          return {
            ok: false,
            reason: "already_resolved",
            message:
              `Question ${qid} was already answered and the subagent has moved on with that ` +
              `answer. No need to answer again; if you have more to add, wait for its next ` +
              `escalation.`,
          };
        }
        if (reason === "withdrawn") {
          return {
            ok: false,
            reason: "run_not_in_flight",
            message:
              `The ask that raised question ${qid} is no longer in flight (the run was ` +
              `cancelled, or that ask already failed), so nobody is waiting for this answer. ` +
              `Use GetWorkflowRun to see the run's current state before deciding what to do next.`,
          };
        }
        return {
          ok: false,
          reason: "unknown_question",
          message:
            `Unknown question id ${qid}. It may be misspelled, or it may come from a process ` +
            `that is gone: parked questions are not persisted, so they vanish on restart (a ` +
            `resume makes the subagent ask again under a new id). Use GetWorkflowRun to read ` +
            `the run's pendingQuestions for the ids that are actually awaiting an answer.`,
        };
      }
      retire(qid, "resolved");
      // settle is called after retirement: it synchronously releases the actor-side deferred, and any re-entry on that chain
      // (such as another escalate immediately in the same round) must see a table already without this qid.
      entry.settle(answer);
      return { ok: true, qid };
    },

    pendingFor(runId) {
      const out: DynamicWorkflowRunPendingQuestion[] = [];
      for (const entry of parked.values()) {
        if (entry.runId !== runId) continue;
        out.push({
          qid: entry.qid,
          actor: entry.actor,
          ...(entry.actorName === undefined ? {} : { actorName: entry.actorName }),
          question: entry.question,
          ...(entry.context === undefined ? {} : { context: entry.context }),
          askedAt: entry.askedAt,
        });
      }
      return out;
    },
  };
}
