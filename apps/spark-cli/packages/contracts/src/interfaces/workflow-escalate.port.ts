// ============================================================
// Workflow Escalate Port - the boundary where an actor escalates a blocking question to the main agent
// ============================================================
// Fully isomorphic to {@link WorkflowSubmitPort} and deliberately separate:
// submit settles **the result of this ask** (engine verdict), escalate settles **one Q&A** (main agent answer);
// the two differ in counterpart, lifecycle and failure shapes, and merging them into one port would tangle both timelines.

import type { TraceContext } from "../tracing/tracer.js";
import type { ToolCallId } from "./shared.js";

export interface EscalateQuestionRequest {
  /** The tool call id inside the actor child session that issued the `escalate` call. */
  toolCallId: ToolCallId | string;
  /** The blocking point itself: a focused question answerable in one sentence. */
  question: string;
  /** Optional supplementary context (what the actor has tried, which line it is stuck on). */
  context?: string;
  trace: TraceContext;
}

/**
 * The outcome of one escalation. **Both branches are ordinary tool results**, not errors: when the budget runs out it returns
 * a normal "proceed on your own" result instead of throwing (an error makes the model treat it as a retryable fault and ram the same wall).
 *
 * A discriminant rather than plain text, because the caller (the core tool handler) uses it to decide what kind of
 * tool_result to render (house rule: flow judged by error code, not error text).
 */
export type WorkflowEscalateOutcome =
  | {
      kind: "answered";
      /** The answer text the main agent gave via `ResolveWorkflowQuestion`, passed through as the tool result. */
      answer: string;
      /** The globally unique id of this Q&A (for logs and human tracing; the model does not need to read it). */
      qid: string;
    }
  | {
      kind: "refused";
      /**
       * `budget_exhausted`: this ask has used up its escalations (a per-ask cap, same family as the nudge budget).
       * `no_active_ask`: this session has no ask in flight right now, so the question has nowhere to park (should not happen, but never hangs).
       */
      reason: "budget_exhausted" | "no_active_ask";
      /** Model-facing copy, stating the situation and the next step. */
      message: string;
    };

export interface WorkflowEscalatePort {
  /**
   * Escalates a blocking question and **blocks** waiting for the main agent answer.
   *
   * The same discipline as {@link WorkflowSubmitPort.respond}: resolve may take arbitrarily long (no timeout by
   * design - "decide on your own after a timeout" reintroduces exactly the speculative bypass this feature exists to kill). The escape hatch is the existing cancel:
   * the driver `cancelAsk` rejects the parked escalation deferred along with the rest, so run cancel and process death
   * behave exactly as today.
   *
   * Routing identity (run/actor/session/instance) is bound by the port closure; the model cannot override it.
   */
  escalate(request: EscalateQuestionRequest): Promise<WorkflowEscalateOutcome>;
}
