import type { SparkProvider, SparkTaskRuntimeStatus } from "@spark/shared";

function isBusyTaskRuntimeStatus(status: SparkTaskRuntimeStatus): boolean {
  return status === "creating" || status === "restoring" || status === "streaming";
}

function buildTaskProviderByTaskId(
  optimisticTaskMetaByTaskId: Record<string, { provider?: SparkProvider }>,
  taskListCache?: Array<{ taskId: string; provider?: SparkProvider }> | null,
): Record<string, SparkProvider | undefined> {
  const providerByTaskId: Record<string, SparkProvider | undefined> = {};

  for (const task of taskListCache ?? []) {
    if (!task.provider) {
      continue;
    }
    providerByTaskId[task.taskId] = task.provider;
  }

  for (const [taskId, meta] of Object.entries(optimisticTaskMetaByTaskId)) {
    if (!meta.provider) {
      continue;
    }
    providerByTaskId[taskId] = meta.provider;
  }

  return providerByTaskId;
}

export function hasBusyTaskInWorkspaceProvider(
  selectedProvider: SparkProvider,
  taskRuntimeByTaskId: Record<string, { status: SparkTaskRuntimeStatus; provider?: SparkProvider }>,
  optimisticTaskMetaByTaskId: Record<string, { provider?: SparkProvider }>,
  taskListCache?: Array<{ taskId: string; provider?: SparkProvider }> | null,
  activeTaskId?: string | null,
): boolean {
  const providerByTaskId = buildTaskProviderByTaskId(optimisticTaskMetaByTaskId, taskListCache);
  const normalizedActiveTaskId = activeTaskId?.trim() ?? "";

  for (const [taskId, runtimeState] of Object.entries(taskRuntimeByTaskId)) {
    if (!isBusyTaskRuntimeStatus(runtimeState.status)) {
      continue;
    }

    // The runtime map also contains non-optimistic tasks, and a missing provider cannot be put straight into a fixed provider,
    // otherwise an unrelated task may be misjudged as busy, disabling the reload/sync menu for a long time.
    // The busy lock protects provider processes inside the workspace, preferring the runtime
    // provider closer to the current run state, then falling back to taskList/cache; if it still cannot be judged, only the current activeTask is locked as a fallback.
    const taskProvider = runtimeState.provider ?? providerByTaskId[taskId];
    if (!taskProvider) {
      // During the first message send / runtime switch phase, the task provider may not yet be synced into taskList.
      // Directly judging "not busy" would let the model be switched across suppliers during loading.
      // Lock the busy state of the current activeTask as a fallback, to prevent switching suppliers by mistake while loading.
      if (normalizedActiveTaskId.length > 0 && normalizedActiveTaskId === taskId) {
        return true;
      }
      continue;
    }

    if (taskProvider === selectedProvider) {
      return true;
    }
  }

  return false;
}
