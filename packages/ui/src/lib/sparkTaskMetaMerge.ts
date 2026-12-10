import type { SparkTaskMeta } from "@spark/shared";

function hasOwnTaskMetaField<T extends keyof SparkTaskMeta>(task: SparkTaskMeta, key: T) {
  return Object.prototype.hasOwnProperty.call(task, key);
}

function isPlaceholderTaskTitle(title: string): boolean {
  const normalizedTitle = title.trim().toLocaleLowerCase();
  return normalizedTitle.length === 0 || normalizedTitle === "new session";
}

function resolveMergedTaskTitle(preferredTask: SparkTaskMeta, fallbackTask: SparkTaskMeta): string {
  if (fallbackTask.titleOverridden && !preferredTask.titleOverridden) {
    return fallbackTask.title;
  }
  // session/send is an immediate ACK, and the readSession after the first ACK may run earlier than the background first_input title projection.
  // The snapshot then brings back the agent's default placeholder "New session"; if its updatedAt is newer, the old merge logic would
  // briefly cover the user query's optimistic title. Here only an empty title/default placeholder is treated as unable to overwrite a real title; a generated title still overwrites as usual.
  if (isPlaceholderTaskTitle(preferredTask.title) && !isPlaceholderTaskTitle(fallbackTask.title)) {
    return fallbackTask.title;
  }
  return preferredTask.title;
}

export function mergeTaskWithOptimisticMeta(
  task: SparkTaskMeta,
  optimisticTask: SparkTaskMeta,
): SparkTaskMeta {
  const shouldKeepOptimisticTask =
    optimisticTask.updatedAt > task.updatedAt ||
    (optimisticTask.updatedAt === task.updatedAt &&
      optimisticTask.title.length > task.title.length);
  const preferredTask = shouldKeepOptimisticTask ? optimisticTask : task;
  const fallbackTask = shouldKeepOptimisticTask ? task : optimisticTask;

  const unreadAt = hasOwnTaskMetaField(optimisticTask, "unreadAt")
    ? optimisticTask.unreadAt
    : (preferredTask.unreadAt ?? fallbackTask.unreadAt);

  return {
    ...preferredTask,
    changeSummary: preferredTask.changeSummary ?? fallbackTask.changeSummary,
    model: preferredTask.model ?? fallbackTask.model,
    provider: preferredTask.provider ?? fallbackTask.provider,
    title: resolveMergedTaskTitle(preferredTask, fallbackTask),
    titleOverridden:
      preferredTask.titleOverridden === true || fallbackTask.titleOverridden === true
        ? true
        : (preferredTask.titleOverridden ?? fallbackTask.titleOverridden),
    // The "running" state on the remote-control home depends on task.meta.status as a fallback when the runtime is not subscribed.
    // Previously, when the optimistic metadata's updatedAt was newer and it carried no status itself, the persisted status was overwritten with undefined,
    // and the final list wrongly showed idle. A status fallback is added here, so running/completed/error is not swallowed by the optimistic layer.
    status: preferredTask.status ?? fallbackTask.status,
    unreadAt,
  };
}

export function mergeTaskMetaCandidates(
  ...candidates: Array<SparkTaskMeta | null | undefined>
): SparkTaskMeta | undefined {
  let merged: SparkTaskMeta | undefined;
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    merged = merged ? mergeTaskWithOptimisticMeta(candidate, merged) : candidate;
  }
  return merged;
}
