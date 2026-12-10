import {
  isAutomationCreateLimitError,
  CoreErrorType,
  AMEND_WORKFLOW_TOOL_NAME,
  CREATE_WORKFLOW_TOOL_NAME,
  EXIT_PLAN_MODE_TOOL_NAME,
  type CollaborationMode,
} from "@spark/contracts";
import type { ToolEntry, ToolExecutionResult } from "../types.js";

const DEFAULT_EXIT_PLAN_DENIED_MESSAGE = `Permission denied for ${EXIT_PLAN_MODE_TOOL_NAME}`;
const EXIT_PLAN_DENIED_BY_USER_MESSAGE = "The plan was not approved by the user.";
const WORKFLOW_REFINE_DENIED_BY_USER_MESSAGE = "The workflow run was not approved by the user.";
const AUTOMATION_CREATE_LIMIT_MODEL_MESSAGE =
  "Automation creation was not performed because the global retained-task limit of 20 was reached. " +
  "This limit cannot be recovered automatically in the current turn. Do not list, delete, overwrite, " +
  "retry, or use another tool. Reply once in the user's language that they must manually delete an " +
  "existing task on the Automations page and then retry.";

export function withAutomationCreateLimitTurnStop(
  result: ToolExecutionResult,
  input: { error: unknown; toolName: string },
): ToolExecutionResult {
  if (
    result.success ||
    input.toolName !== "CronCreate" ||
    !isAutomationCreateLimitError(input.error)
  ) {
    return result;
  }

  // The creation limit is a product boundary that needs the user to free a slot manually, not an error the Agent can recover from.
  // Hide the original error with its tempting "Delete..." wording from the model, and ask the executor to cancel the later tools of the current step.
  return {
    ...result,
    modelContent: AUTOMATION_CREATE_LIMIT_MODEL_MESSAGE,
    turnControl: {
      reason: "automation_create_limit",
      stopTurnAfterResult: true,
    },
  };
}

export function withPlanExitDeniedTurnStop(
  result: ToolExecutionResult,
  input: {
    mode: CollaborationMode;
    planEnabled?: boolean;
    toolName: string;
  },
): ToolExecutionResult {
  if (
    !(input.planEnabled ?? input.mode === "plan") ||
    input.toolName !== EXIT_PLAN_MODE_TOOL_NAME ||
    result.success
  ) {
    return result;
  }

  const feedback = readPlanExitDeniedFeedback(result);
  if (feedback) {
    return {
      ...result,
      followUpUserInput: {
        input: feedback,
        reasonSource: "plan_approval_feedback",
      },
      // feedback becomes a real user message through steer; the tool_result can only say the plan was rejected,
      // and cannot promise that the feedback will follow, otherwise when steer is rejected the provider would see a follow-up user message that does not exist.
      modelContent: EXIT_PLAN_DENIED_BY_USER_MESSAGE,
    };
  }

  // Rejecting the exit from plan mode means the user wants to keep discussing; it must not be fed to the model as an ordinary tool error for it to rewrite the plan on its own.
  return {
    ...result,
    turnControl: {
      reason: "plan_exit_denied",
      stopTurnAfterResult: true,
    },
  };
}

function readPlanExitDeniedFeedback(result: ToolExecutionResult): string | undefined {
  if (result.error?.type !== CoreErrorType.PermissionDenied) {
    return undefined;
  }
  // A project rule / hook / broker may also return deny + reason;
  // only the dedicated source carried by ExitPlanMode's approval custom input can be interpreted as the user's revision comments.
  if (result.error.reasonSource !== "plan_approval_feedback") {
    return undefined;
  }
  const message = result.error.message.trim();
  if (!message || message === DEFAULT_EXIT_PLAN_DENIED_MESSAGE) {
    return undefined;
  }
  return message;
}

/**
 * The Refine answer of the workflow run confirmation window.
 * Isomorphic to withPlanExitDeniedTurnStop but narrower: only the feedback upgrade, with no turn-stop branch -
 * an ordinary Deny keeps the existing semantics (feed the standard permission error, the turn continues), and after the feedback becomes a real
 * user message through steer, the model revises the script and resubmits within the same turn, and the resubmission naturally triggers a new round of confirmation.
 * Not keyed by mode: CreateWorkflow's ask ignores the mode anyway (alwaysAsk).
 */
export function withWorkflowRefineDeniedFollowUp(
  result: ToolExecutionResult,
  input: { toolName: string },
): ToolExecutionResult {
  if (
    (input.toolName !== CREATE_WORKFLOW_TOOL_NAME && input.toolName !== AMEND_WORKFLOW_TOOL_NAME) ||
    result.success
  ) {
    return result;
  }
  const feedback = readWorkflowRefineDeniedFeedback(result);
  if (!feedback) {
    return result;
  }
  return {
    ...result,
    followUpUserInput: {
      input: feedback,
      reasonSource: "workflow_refine_feedback",
    },
    // The tool_result can only say the run was not approved and cannot promise that the feedback will follow,
    // otherwise when steer is rejected the provider would see a follow-up user message that does not exist.
    modelContent: WORKFLOW_REFINE_DENIED_BY_USER_MESSAGE,
  };
}

function readWorkflowRefineDeniedFeedback(result: ToolExecutionResult): string | undefined {
  if (result.error?.type !== CoreErrorType.PermissionDenied) {
    return undefined;
  }
  // Same as readPlanExitDeniedFeedback: a hook / project rule deny + reason does not carry this dedicated source
  // and must not be upgraded into a user message.
  if (result.error.reasonSource !== "workflow_refine_feedback") {
    return undefined;
  }
  const message = result.error.message.trim();
  return message || undefined;
}

// A terminal tool such as submit_result declares stopTurnOnSuccess=true on its ToolEntry.metadata: its
// success result means one terminal submission and must end the actor's turn. Here we read the declarative metadata rather than hard-coding by tool name
// - terminal is a general intrinsic capability (any future terminal tool can reuse it), unlike the failure side's
// withPlanExitDeniedTurnStop / withAutomationCreateLimitTurnStop, conditional stops keyed by tool-specific error/state.
// These tools' handlers guarantee that success ⟺ terminate (a gate throws, a reject goes down the failure path), so no
// handler-side signal channel is needed.
export function withTerminalToolTurnStop(
  result: ToolExecutionResult,
  input: { entry: ToolEntry },
): ToolExecutionResult {
  if (!result.success || input.entry.metadata.stopTurnOnSuccess !== true) {
    return result;
  }
  return {
    ...result,
    turnControl: {
      reason: "subagent_terminal",
      stopTurnAfterResult: true,
    },
  };
}
