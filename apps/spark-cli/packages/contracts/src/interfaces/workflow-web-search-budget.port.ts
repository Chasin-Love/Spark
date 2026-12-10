// ============================================================
// Workflow WebSearch Budget Port - the per-ask WebSearch call budget of dynamic workflow subagents
// ============================================================
// Counting, cap and reset all belong to the driver (zeroed per ask, shared across nudge / repair rounds); the WebSearch handler only asks,
// before issuing the internal request, "can this one still search". Port absent = no budget (main session, Agent subagent).
// Spec: packages/dynamic-workflow/docs/execution-engine.md "Search budget".

/** The error code of the WebSearch failure result when the budget is exhausted (flow judged by code, not copy). */
export const WEB_SEARCH_BUDGET_EXHAUSTED_ERROR_CODE = 2;

/**
 * The outcome of one charge. `charged`: counted against this ask, search proceeds as usual. `exhausted`: this ask budget is spent,
 * no request is sent, and `message` becomes the error text the model sees verbatim.
 */
export type WebSearchBudgetCharge =
  | { kind: "charged" }
  | {
      kind: "exhausted";
      /** The cap of this ask (the persona `budget.webSearch` or the default). */
      limit: number;
      /** Model-facing copy: the budget is spent, do not call again, finish with what you have and say so in the result. */
      message: string;
    };

export interface WorkflowWebSearchBudgetPort {
  /**
   * Charges once for one WebSearch call. **Synchronous**: a batch of parallel calls charges one by one on a single thread, the count exact,
   * never two calls both seeing "one left".
   */
  charge(): WebSearchBudgetCharge;
}
