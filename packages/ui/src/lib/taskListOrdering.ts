import type { SparkTaskMeta } from "@spark/shared";
import { isTaskListRowActive } from "@/v4/taskListRowActivity.js";

export type TaskListTimeSortBy = "created" | "updated";

interface TaskListSortableItem {
  taskId: string;
  createdAt: number;
  updatedAt: number;
}

export function compareTaskListItemsByTime(
  left: TaskListSortableItem,
  right: TaskListSortableItem,
  sortBy: TaskListTimeSortBy,
): number {
  if (sortBy === "created") {
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    return right.taskId.localeCompare(left.taskId);
  }

  if (right.updatedAt !== left.updatedAt) {
    return right.updatedAt - left.updatedAt;
  }
  if (right.createdAt !== left.createdAt) {
    return right.createdAt - left.createdAt;
  }
  return right.taskId.localeCompare(left.taskId);
}

/**
 * Two-tier task ordering: running tasks are pinned to the top as a whole and sorted stably by creation time; non-running tasks then follow the user's time preference.
 *
 * A concurrently running original task and its fork child alternately refresh updatedAt. If the running tier still reads updatedAt (including secondary sorting),
 * every streaming/tool event would make the two rows swap places. Members of the running tier include both tasks whose turn is running and tasks with background work
 * attached (such as a dynamic workflow run): for the latter the turn has closed but the activity time is still advanced by background events, and without putting them
 * in the running tier the same kind of swapping would recur.
 */
export function compareTaskListItemsWithRunningFirst<T extends TaskListSortableItem>(
  left: T,
  right: T,
  sortBy: TaskListTimeSortBy,
  isRunning: (task: T) => boolean,
): number {
  const leftRunning = isRunning(left);
  const rightRunning = isRunning(right);
  if (leftRunning !== rightRunning) {
    return leftRunning ? -1 : 1;
  }
  if (leftRunning) {
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    // The running tier must not break ties by updatedAt; taskId is a stable tie-break that does not change with events.
    return right.taskId.localeCompare(left.taskId);
  }
  return compareTaskListItemsByTime(left, right, sortBy);
}

export function compareSparkTaskListItems(
  left: SparkTaskMeta,
  right: SparkTaskMeta,
  sortBy: TaskListTimeSortBy,
): number {
  return compareTaskListItemsWithRunningFirst(left, right, sortBy, isTaskListRowActive);
}
