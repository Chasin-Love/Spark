/**
 * Standard call example of task-row-hover: the agent writes code by imitation, and what is put here is the copy to imitate.
 */
import type { SparkTaskMeta } from "@spark/shared";
import type { TaskRowIdentityHoverCardProps } from "./contract.js";

export function exampleTaskRowHoverProps(
  task: SparkTaskMeta,
  rowElement: TaskRowIdentityHoverCardProps["children"],
): TaskRowIdentityHoverCardProps {
  return {
    task,
    workspaceLabel:
      task.workspacePath
        .split(/[\\/]+/)
        .filter(Boolean)
        .at(-1) ?? task.workspacePath,
    children: rowElement,
  };
}
