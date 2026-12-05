/**
 * The per-ask WebSearch budget port (packages/dynamic-workflow/docs/execution-engine.md "Search budget").
 *
 * The cause: one sub-agent degenerated inside a long turn and fired about 2000 WebSearches over 77 minutes (queries degenerating to void / halt /
 * schema field names) until the user stopped it by hand; the loop by design does not bound tool calls, the stall clock only watches whether requests succeed,
 * and nothing could stop it. The budget caps the search volume of one ask; calls over budget no longer fire an internal model request.
 *
 * Same family as the escalation budget: the count lives in the driver session state (the single source of truth), zeroed at startAsk, shared across nudge / repair
 * rounds; the port binds by session closure, so the model cannot change the routing.
 */

import { DEFAULT_WEB_SEARCH_BUDGET_PER_ASK, type PersonaSpec } from "@spark/dynamic-workflow";
import type {
  SessionId,
  WebSearchBudgetCharge,
  WorkflowWebSearchBudgetPort,
} from "@spark/contracts";
import type { SessionState } from "./workflow-driver-types.js";

/** The error text handed back to the model on budget exhaustion. Requiring it in the result is the only channel by which the main agent and the user learn the budget was hit. */
export function webSearchBudgetExhaustedMessage(limit: number): string {
  return (
    `Search budget exhausted: at most ${limit} WebSearch calls per task. ` +
    "Do not call WebSearch again in this task. Finish from the information you already have, " +
    "and state in your result that your search was cut short by the search budget."
  );
}

/** This sub-agents per-ask ceiling: the persona value when written (the engine has validated it as a legal integer), else the default. */
export function webSearchLimitOf(persona: PersonaSpec): number {
  return persona.budget?.webSearch ?? DEFAULT_WEB_SEARCH_BUDGET_PER_ASK;
}

/**
 * Mint the session-level budget port. `sessions` is the driver session table: session state is built after the port, so look it up late by id.
 * With no ask in flight (should not happen), neither charge nor block - no ask means no attributable budget.
 */
export function makeWebSearchBudgetPort(
  sessions: ReadonlyMap<string, SessionState>,
  sessionId: SessionId,
): WorkflowWebSearchBudgetPort {
  return {
    charge: (): WebSearchBudgetCharge => {
      const state = sessions.get(sessionId);
      if (state === undefined || state.currentInstance === undefined) return { kind: "charged" };
      if (state.webSearchesUsed >= state.webSearchLimit) {
        return {
          kind: "exhausted",
          limit: state.webSearchLimit,
          message: webSearchBudgetExhaustedMessage(state.webSearchLimit),
        };
      }
      state.webSearchesUsed++;
      return { kind: "charged" };
    },
  };
}
