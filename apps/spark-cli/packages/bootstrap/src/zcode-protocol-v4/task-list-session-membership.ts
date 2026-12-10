import type { SessionTaskType } from "@spark/contracts";

/**
 * The session-type projection of the left task list.
 *
 * List visibility cannot be replaced by a `parent_id is null` hierarchy query: an explicit fork,
 * a main task with a parent, would be filtered by the cold-start seed after a CLI restart. Visibility must be decided by taskType,
 * while side conversations, subagents and workflow children keep being carried by their own dedicated projections.
 */
export const TASK_LIST_SESSION_TYPES = [
  "interactive",
  "fork",
  "workflow_parent",
] as const satisfies readonly SessionTaskType[];

const TASK_LIST_SESSION_TYPE_SET = new Set<SessionTaskType>(
  TASK_LIST_SESSION_TYPES,
);

export function isTaskListSessionType(
  taskType: SessionTaskType | undefined,
): boolean {
  return TASK_LIST_SESSION_TYPE_SET.has(taskType ?? "interactive");
}
