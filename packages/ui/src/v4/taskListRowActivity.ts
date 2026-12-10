import type { SparkTaskMeta } from "@spark/shared";
import type {
  PendingInteractionSummary,
  SessionSummary,
  SessionWorkflowActivity,
} from "@spark/shared/zcode-protocol-v4";

// UI-only sidecar: does not enter the shared task meta/schema, and is not written back to tasks-index.
// Field names use an explicit internal prefix, to prevent callers from mistaking it for a persisted task property.
export const TASK_LIST_ROW_ACTIVITY_FIELD = "__zcodeSessionActivity" as const;

export interface TaskListRowActivity {
  phase: SessionSummary["phase"];
  lastActivityAt: number;
  hasBackgroundWork: boolean;
  pendingInteractions?: PendingInteractionSummary;
  /** The data of the sidebar workflow run row; absent when there is no run. */
  workflowActivity?: SessionWorkflowActivity;
}

export type TaskListMetaWithActivity = SparkTaskMeta & {
  [TASK_LIST_ROW_ACTIVITY_FIELD]: TaskListRowActivity;
};

export function attachTaskListRowActivity<T extends SparkTaskMeta>(
  task: T,
  activity: TaskListRowActivity,
): T & TaskListMetaWithActivity {
  return {
    ...task,
    [TASK_LIST_ROW_ACTIVITY_FIELD]: activity,
  };
}

export function getTaskListRowActivity(task: SparkTaskMeta): TaskListRowActivity | null {
  const activity = (task as Partial<TaskListMetaWithActivity>)[TASK_LIST_ROW_ACTIVITY_FIELD];
  return activity ?? null;
}

/** Trust only the live phase from sessions-index; a leftover status=running in tasks-index must not pin a historical task to the top. */
export function isTaskListRowRunning(task: SparkTaskMeta): boolean {
  const phase = getTaskListRowActivity(task)?.phase;
  return phase === "prewarming" || phase === "running";
}

/**
 * Membership judgment of the list running layer: the turn is running (prewarming/running) **or** has background work attached (hasBackgroundWork).
 *
 * A dynamic workflow run is background work - after the launch turn closes, the parent session phase has returned to completedSuccess,
 * but every run progress event still advances lastActivityAt. If the running layer looked only at phase, two sessions each running one run
 * would both fall into the non-running layer sorted by updatedAt, swapping places with each other on progress events. Background bash / detached subagents are the same.
 * The spinner icon still recognizes only phase (isTaskListRowRunning), and this only decides the sorting layer.
 */
export function isTaskListRowActive(task: SparkTaskMeta): boolean {
  return isTaskListRowRunning(task) || getTaskListRowActivity(task)?.hasBackgroundWork === true;
}

export function getTaskListAttention(
  task: SparkTaskMeta,
): { kind: "permission" | "userInput"; count: number } | null {
  const summary = getTaskListRowActivity(task)?.pendingInteractions;
  if (!summary) {
    return null;
  }
  const count = summary.permissionCount + summary.userInputCount;
  if (count === 0) {
    return null;
  }
  return {
    kind: summary.userInputCount > 0 ? "userInput" : "permission",
    count,
  };
}

export function mergeTaskListMembershipFields(
  activityTask: SparkTaskMeta,
  membershipTask: SparkTaskMeta,
): SparkTaskMeta {
  const activity = getTaskListRowActivity(activityTask);
  if (!activity) {
    return membershipTask;
  }
  const membershipOwnsUnreadAt = Object.prototype.hasOwnProperty.call(membershipTask, "unreadAt");
  // The tasks-index responses of rename/pin/archive/unread carry their own updatedAt/status,
  // but the sidebar activity and Updated sorting belong only to sessions-index. A mutation may overwrite only the membership/meta
  // fields, and must not replace the whole row, which would make a task with no real activity jump order or lose its live phase.
  return attachTaskListRowActivity(
    {
      ...activityTask,
      ...membershipTask,
      createdAt: activityTask.createdAt,
      updatedAt: activity.lastActivityAt,
      status: activityTask.status,
      unreadAt: membershipOwnsUnreadAt ? membershipTask.unreadAt : activityTask.unreadAt,
    },
    activity,
  );
}
