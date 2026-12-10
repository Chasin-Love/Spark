import { TOTAL_TOKENS_BUDGET } from "../../context/total-tokens.js";

/**
 * One budget counter per runtime (the main session and each child agent get one each). In memory only; restarts on resume.
 * Context = the latest usage-carrying assistant's input + output.
 */
export interface TotalTokensBudgetState {
  /** This runtime's accumulated context before auto / reactive compaction.*/
  rolledOver: number;
  /** rolledOver + context at the latest restart of the count.*/
  anchor: number;
  /** Usage only grows; zeroed when the count restarts.*/
  maxUsed: number;
}

/** The input attachments' collection reason, recorded where the request collects, never reverse-inferred from the history tail.*/
export type InputAttachmentCollectionReason = "turn_input" | "tool_batch" | "text_guide";

export function createTotalTokensBudgetState(): TotalTokensBudgetState {
  return { rolledOver: 0, anchor: 0, maxUsed: 0 };
}

export function reanchorTotalTokensBudget(
  state: TotalTokensBudgetState,
  context: number,
): TotalTokensBudgetState {
  return { ...state, anchor: state.rolledOver + context, maxUsed: 0 };
}

export function rollOverTotalTokensBudget(
  state: TotalTokensBudgetState,
  context: number,
): TotalTokensBudgetState {
  return { ...state, rolledOver: state.rolledOver + context };
}

export function consumeTotalTokensBudget(
  state: TotalTokensBudgetState,
  context: number,
): { remaining: number; state: TotalTokensBudgetState } {
  const used = Math.max(state.maxUsed, state.rolledOver + context - state.anchor);
  return {
    remaining: Math.max(0, TOTAL_TOKENS_BUDGET - used),
    state: { ...state, maxUsed: used },
  };
}

/**
 * Only input from the user himself in the main session restarts the count: the turn start is a real user prompt, or the guide taken out after a plain-text reply
 * carries the user's own steer. Guides like inbox and tool follow-ups remind as usual but do not rewind the countdown to full.
 * Always remind after a tool batch; turn starts that are not real input, like goal continuation or child-agent tasks, do not remind.
 */
export function decideTotalTokensReminder(input: {
  reason: InputAttachmentCollectionReason;
  mainSession: boolean;
  /** The input that triggered this collection came from the user himself; `tool_batch` does not look at it.*/
  fromUser: boolean;
}): { emit: boolean; reanchor: boolean } {
  const userInMainSession = input.mainSession && input.fromUser;
  switch (input.reason) {
    case "turn_input":
      return { emit: userInMainSession, reanchor: userInMainSession };
    case "tool_batch":
      return { emit: true, reanchor: false };
    case "text_guide":
      return { emit: true, reanchor: userInMainSession };
  }
}
