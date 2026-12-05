import type { SparkContextCompactionTimelineMeta } from "@spark/shared";

const RUNNING_CONTEXT_COMPACTION_STATUSES = new Set(["started", "retrying"]);

export function isRunningContextCompactionTimeline(
  timeline: SparkContextCompactionTimelineMeta,
): boolean {
  return RUNNING_CONTEXT_COMPACTION_STATUSES.has(timeline.status);
}

export function shouldContextCompactionTimelineCompleteTask(
  timeline: SparkContextCompactionTimelineMeta,
): boolean {
  if (isRunningContextCompactionTimeline(timeline)) {
    return false;
  }

  if (timeline.phase === "standalone_turn") {
    return true;
  }

  // Reason for the fix: the local `/compact` failure fallback event may arrive before the agent backfills the phase.
  // Such a manual command is itself an independent turn, and its terminal state should still close out the task.
  return timeline.trigger === "manual" && timeline.phase === undefined;
}
