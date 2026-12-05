import type { SparkTimelineMeta } from "@spark/shared";
import type { TaskChatMessage } from "@/lib/taskChatMessageTypes.js";

const RUNNING_CONTEXT_COMPACTION_STATUSES = new Set(["started", "retrying"]);
const RUNNING_GOAL_VERIFICATION_STATUSES = new Set(["started"]);

export function isRunningGoalVerificationTimeline(
  timeline: SparkTimelineMeta | undefined,
): boolean {
  return (
    timeline?.type === "goal_verification" &&
    RUNNING_GOAL_VERIFICATION_STATUSES.has(timeline.status) &&
    // Reason for fix: in CI/snapshot restore, an inconsistent banner may appear where status is still started, but verification already carries
    // passed/reason. The verification result is the authoritative signal that the verifier has finished,
    // and the session must not keep being judged as running, otherwise a new `/goal` under a completed goal would be queued by mistake.
    timeline.verification === undefined
  );
}

export function isRunningSparkTimeline(timeline: SparkTimelineMeta | undefined): boolean {
  if (!timeline) {
    return false;
  }
  if (timeline.type === "context_compaction") {
    return RUNNING_CONTEXT_COMPACTION_STATUSES.has(timeline.status);
  }
  if (timeline.type === "goal_verification") {
    return isRunningGoalVerificationTimeline(timeline);
  }
  return false;
}

export function hasRunningSparkTimeline(messages: readonly TaskChatMessage[]): boolean {
  return messages.some((message) => isRunningSparkTimeline(message.syntheticTimeline));
}

export function hasRunningContextCompactionTimeline(
  messages: readonly TaskChatMessage[],
): boolean {
  return messages.some((message) => {
    const timeline = message.syntheticTimeline;
    return (
      timeline?.type === "context_compaction" &&
      RUNNING_CONTEXT_COMPACTION_STATUSES.has(timeline.status)
    );
  });
}

export function hasRunningGoalVerificationTimeline(
  messages: readonly TaskChatMessage[],
): boolean {
  return messages.some((message) =>
    isRunningGoalVerificationTimeline(message.syntheticTimeline),
  );
}

export function hasRunningGoalContinuationMessage(messages: readonly TaskChatMessage[]): boolean {
  // Bugfix: a model-only input for a normal goal continuation does not generate a visible user bubble and does not advance goalIteration;
  // the UI leaves only a streaming assistant with streamGroupId. The queue's "send now" interception must recognize this run state,
  // otherwise, when the target meta is briefly missing, preempting the active goal would be allowed by mistake.
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      message.streaming === true &&
      !message.syntheticTimeline &&
      !message.uiTimeline &&
      typeof message.streamGroupId === "string" &&
      message.streamGroupId.length > 0,
  );
}

export function hasRunningGoalRuntimeSignal(messages: readonly TaskChatMessage[]): boolean {
  return (
    hasRunningGoalVerificationTimeline(messages) ||
    hasRunningGoalContinuationMessage(messages)
  );
}
