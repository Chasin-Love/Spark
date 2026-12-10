import { ModelRequestSessionType, ModelRetryBudget, type SessionTaskType } from "@spark/contracts";

/**
 * Model requests are coarsely classified by host session; a workflow child is not a subagent, and server-side statistics uniformly file it under other.
 */
export function resolveModelRequestSessionTypeFromTaskType(
  taskType: SessionTaskType | undefined,
): ModelRequestSessionType {
  if (taskType === "subagent_child") return ModelRequestSessionType.Subagent;
  if (taskType === "selection_side_chat") return ModelRequestSessionType.SideChat;
  if (taskType === "workflow_child" || taskType === "nested_workflow_child") {
    return ModelRequestSessionType.Other;
  }
  return ModelRequestSessionType.Main;
}

/**
 * A workflow actor's (including a nested workflow actor's) model requests get an **unbounded** retry budget: a model error is never a
 * workflow error, and the runner recovers on a best-effort basis.
 * Other sessions (main session, subagent, fork...) keep the adapter's default budget.
 */
export function resolveModelRetryBudgetFromTaskType(
  taskType: SessionTaskType | undefined,
): ModelRetryBudget {
  if (taskType === "workflow_child" || taskType === "nested_workflow_child") {
    return ModelRetryBudget.Unbounded;
  }
  return ModelRetryBudget.Default;
}
