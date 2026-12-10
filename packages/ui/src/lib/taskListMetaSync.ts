import type { SparkTaskMeta } from "@spark/shared";
import { getTaskMeta, useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { mergeTaskMetaCandidates } from "@/lib/sparkTaskMetaMerge.js";
import {
  applyTaskQueryCacheMutation,
  updateTaskQueryCacheTaskMetaPreservingMembership,
  upsertTaskQueryCacheTaskMeta,
  useTaskQueryCacheStore,
  type TaskListMembershipState,
} from "@/store/taskQueryCacheStore.js";
import { buildTaskEntityKey } from "@/lib/taskQueryCache.js";

const ABSENT_MEMBERSHIP: TaskListMembershipState = {
  pinned: true,
  archived: true,
};

function sortTasksByUpdatedAt(tasks: readonly SparkTaskMeta[]): SparkTaskMeta[] {
  return [...tasks].sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) {
      return right.updatedAt - left.updatedAt;
    }
    if (right.createdAt !== left.createdAt) {
      return right.createdAt - left.createdAt;
    }
    return right.taskId.localeCompare(left.taskId);
  });
}

export function syncTaskMetaToTaskCaches(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  task: SparkTaskMeta;
  membership?: TaskListMembershipState;
  forceInsertMembership?: boolean;
  ensureInWorkspaceTaskCache?: boolean;
  preserveListMembership?: boolean;
  applyQueryCacheMutation?: boolean;
}): void {
  const store = useSparkSessionStore.getState();
  const workspaceState = store.getWorkspaceState(params.workspacePath, params.workspaceIdentity);
  const previousTask = getTaskMeta(workspaceState, params.task.taskId);
  const queryTask =
    useTaskQueryCacheStore.getState().taskMetaByEntityKey[
      buildTaskEntityKey({
        taskId: params.task.taskId,
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity ?? params.task.workspaceIdentity,
      })
    ];
  // Bugfix: the updatedAt of the session/readSession snapshot may lag behind the frontend optimistic time written by the first prompt.
  // When syncing the snapshot, it must first be merged monotonically with the existing local task meta, otherwise a newly created task would jump back down after the first-screen sqlite refresh.
  // Bugfix: on restart recovery, the workspace store may not have the current task yet, while the query cache already has the sqlite indexed meta.
  // The raw session snapshot does not carry titleOverridden, so it must be merged together, to avoid a manually renamed title being reverted in the renderer.
  const task = mergeTaskMetaCandidates(params.task, previousTask, queryTask) ?? params.task;
  const cachedTasks = workspaceState.taskListCache ?? [];
  const hasCachedTask = cachedTasks.some((cachedTask) => cachedTask.taskId === task.taskId);
  const shouldExistInWorkspaceTaskCache =
    params.membership?.pinned === false && params.membership.archived === false;
  const nextCachedTasks = params.preserveListMembership
    ? cachedTasks.map((cachedTask) => (cachedTask.taskId === task.taskId ? task : cachedTask))
    : shouldExistInWorkspaceTaskCache
      ? sortTasksByUpdatedAt([
          task,
          ...cachedTasks.filter((cachedTask) => cachedTask.taskId !== task.taskId),
        ])
      : cachedTasks.filter((cachedTask) => cachedTask.taskId !== task.taskId);

  // Bugfix: terminal-state/rollback operations used to uniformly bump the whole taskListVersion, only to fetch the latest snapshot.meta
  // back into the list. This now writes back to taskListCache incrementally per task, avoiding a full re-query of all task lists.
  if (
    workspaceState.taskListCache !== null &&
    ((params.preserveListMembership && hasCachedTask) ||
      params.ensureInWorkspaceTaskCache ||
      hasCachedTask ||
      !shouldExistInWorkspaceTaskCache)
  ) {
    store.setTaskListCache(params.workspacePath, nextCachedTasks, params.workspaceIdentity);
  }

  // Bugfix: Header / current session info prefers the optimistic meta over the old cache.
  // If only the query cache is changed here and the optimistic pool is not filled in, the currently active task may still keep showing the old title/old summary.
  store.upsertOptimisticTaskListItem(params.workspacePath, task, params.workspaceIdentity);
  upsertTaskQueryCacheTaskMeta(task);

  if (params.preserveListMembership) {
    updateTaskQueryCacheTaskMetaPreservingMembership(task);
  } else if (params.membership && params.applyQueryCacheMutation !== false) {
    // Bugfix: when a mobile shared-host creates a task, the desktop renderer receives only the workspace event,
    // and has no local first-send path of insertTaskIntoTaskCaches. When previousTask is missing, it must still insert into the query cache by active
    // membership, otherwise the remote-control home would keep syncing the old list order.
    // Bugfix: a local first send writes the optimistic meta first and then inserts the list member; at that point previousTask exists,
    // but it only means "metadata already exists", not "already counted in the list total". A newly created task must be explicitly handled as absent -> active,
    // otherwise the total for the 6th workspace task would stay at 5 and Show more would not appear.
    applyTaskQueryCacheMutation({
      previousTask: previousTask ?? task,
      nextTask: task,
      previousState:
        previousTask && !params.forceInsertMembership ? params.membership : ABSENT_MEMBERSHIP,
      nextState: params.membership,
    });
  }
}

export function insertTaskIntoTaskCaches(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  task: SparkTaskMeta;
  membership: TaskListMembershipState;
}): void {
  // Bugfix: creating a new task, fork, and remote-control shared-host creation should all go through the same "none -> some" membership change.
  // syncTaskMetaToTaskCaches inserts into the query cache by ABSENT_MEMBERSHIP when previousTask is missing,
  // so the mutation must not be applied a second time here, otherwise the total would be incremented twice.
  syncTaskMetaToTaskCaches({
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
    task: params.task,
    membership: params.membership,
    forceInsertMembership: true,
    ensureInWorkspaceTaskCache:
      params.membership.pinned === false && params.membership.archived === false,
  });
}
