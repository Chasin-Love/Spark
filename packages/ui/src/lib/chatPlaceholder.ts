import type { SparkTaskRuntimeStatus } from "@spark/shared";

type ChatPlaceholderMessageKey =
  | "chat.placeholder.newTask"
  | "chat.placeholder.newTaskMobile"
  | "chat.placeholder.followUpAsk"
  | "chat.placeholder.followUpQueue";

export function resolveChatPlaceholderKey(options: {
  hasHistoryMessages: boolean;
  isTaskProcessing: boolean;
  compactNewTask?: boolean;
}): ChatPlaceholderMessageKey {
  const { compactNewTask = false, hasHistoryMessages, isTaskProcessing } = options;

  // When the first message has been submitted but its projection has not arrived, it is still the processing state, and an empty history must not flash back to the new-task hint.
  if (isTaskProcessing) return "chat.placeholder.followUpQueue";
  if (!hasHistoryMessages) {
    return compactNewTask ? "chat.placeholder.newTaskMobile" : "chat.placeholder.newTask";
  }

  return "chat.placeholder.followUpAsk";
}

export function shouldDeferChatPlaceholder(options: {
  hasBoundTask: boolean;
  taskStatus: SparkTaskRuntimeStatus;
}): boolean {
  const { hasBoundTask, taskStatus } = options;

  // Bugfix: switching to a history task goes through creating/restoring first, then fills in messages and the running state.
  // If the placeholder kept rendering through this transition, a "follow-up -> new task -> follow-up" flicker would appear.
  // Here the placeholder is hidden before the task enters the interactive state and shown once the runtime is ready.
  return hasBoundTask && (taskStatus === "creating" || taskStatus === "restoring");
}
