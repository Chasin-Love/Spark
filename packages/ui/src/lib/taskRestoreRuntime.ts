import type { SparkTaskPersistStatus, SparkTaskRuntimeStatus } from "@spark/shared";

interface TaskRestoreTimestampedMessageLike {
  role: "user" | "assistant";
  timestamp: number;
}

interface ResolveTaskRuntimeStatusAfterRestoreOptions {
  persistedStatus?: SparkTaskPersistStatus;
  persistedUpdatedAt?: number;
  latestUserMessageTimestamp?: number | null;
  runtimeMainActive?: boolean;
}

interface ShouldShowTaskConfigLoadingOnSwitchParams {
  previousTaskId: string | null;
  nextTaskId: string | null;
}

export function shouldKeepTaskStreamingDuringRestore(
  taskStatus: SparkTaskRuntimeStatus,
): boolean {
  // Bugfix: when a task is switched to the background and then back, if that task is actually still producing output,
  // the restore chain must not first knock it back to restoring/ready.
  // Otherwise ChatView would think generation has already ended, and the "thinking" animation would disappear right after switching back.
  return taskStatus === "streaming";
}

export function shouldShowTaskConfigLoadingOnSwitch(
  params: ShouldShowTaskConfigLoadingOnSwitchParams,
): boolean {
  const nextTaskId = params.nextTaskId?.trim() ?? "";
  if (!nextTaskId) {
    return false;
  }

  const previousTaskId = params.previousTaskId?.trim() ?? "";
  // Bugfix: if, during a task switch, the configOptions of the previous task in the workspace are still used,
  // the toolbar would briefly show the old model until the resume/config_option_update reply corrects it.
  // Here the taskId switch judgment enters loading first, and during the placeholder period the previous task's model echo is no longer exposed.
  return previousTaskId !== nextTaskId;
}

export function getLatestTaskUserMessageTimestamp(
  messages: readonly TaskRestoreTimestampedMessageLike[],
): number | null {
  let latestTimestamp: number | null = null;
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    latestTimestamp =
      latestTimestamp === null ? message.timestamp : Math.max(latestTimestamp, message.timestamp);
  }
  return latestTimestamp;
}

function toTerminalRuntimeStatus(status: SparkTaskPersistStatus): SparkTaskRuntimeStatus {
  if (status === "running") {
    return "streaming";
  }
  return status === "error" ? "failed" : "completed";
}

export function resolveTaskRuntimeStatusAfterRestore(
  taskStatus: SparkTaskRuntimeStatus,
  hasRestoredSession: boolean,
  options?: ResolveTaskRuntimeStatusAfterRestoreOptions,
): SparkTaskRuntimeStatus {
  if (!hasRestoredSession) {
    return "notReady";
  }

  const persistedStatus = options?.persistedStatus;
  const persistedUpdatedAt = options?.persistedUpdatedAt;
  const latestUserMessageTimestamp = options?.latestUserMessageTimestamp ?? null;

  if (
    persistedStatus &&
    persistedStatus !== "running" &&
    typeof persistedUpdatedAt === "number" &&
    (
      latestUserMessageTimestamp === null ||
      persistedUpdatedAt >= latestUserMessageTimestamp
    )
  ) {
    // Bugfix: when a historical task is restored, the store may still hold the streaming run state of the previous frame.
    // If the host has already truly wrapped up this turn (completed/error) and persisted it to meta.status,
    // continuing to use the old streaming would make the UI show "generating" forever.
    // This requires the persisted terminal state to cover at least the latest user message, and only then closes the run state with it,
    // to avoid wrongly applying "the previous turn's completed snapshot" to a new turn's prompt that is still running.
    return toTerminalRuntimeStatus(persistedStatus);
  }

  if (options?.runtimeMainActive === true) {
    // Reason for fix: the mainActive snapshot is the runtime fact that the agent/session is still in the main turn.
    // But it may only be used first to restore runtime.status; the real UI mainActive marker is written after status=streaming.
    return "streaming";
  }

  return shouldKeepTaskStreamingDuringRestore(taskStatus) ? "streaming" : "ready";
}
