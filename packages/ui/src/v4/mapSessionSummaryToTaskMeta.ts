// The mapping of sessions-index SessionSummary -> sidebar live detail SparkTaskMeta.
// These objects do not independently decide whether a list row exists; later tasks-index.sqlite persistent rows are joined as the left table.
// Note: summary.sessionEnded has the semantics of "successful turn closed" (true on completedSuccess), and is not a deletion;
// session.removed only removes the live detail, and persistent row deletion is still decided by the tasks-index row/tombstone.
import type { TraceId, SparkProvider, SparkTaskMeta } from "@spark/shared";
import type { SessionSummary } from "@spark/shared/forge-protocol-v4";
import {
  attachTaskListRowActivity,
  type TaskListMetaWithActivity,
} from "@/v4/taskListRowActivity.js";

/** phase -> sidebar persisted status (running/completed/error); draft has no result status. */
function phaseToStatus(phase: SessionSummary["phase"]): SparkTaskMeta["status"] {
  switch (phase) {
    case "running":
    case "prewarming":
      return "running";
    case "completedSuccess":
    case "completedInterrupted":
      return "completed";
    case "error":
      return "error";
    default:
      return undefined; // draft
  }
}

export interface MapSessionSummaryOptions {
  workspacePath: string;
  workspaceIdentity?: string;
  /** The local existing meta (keeps old values such as the manual title/provider, so they are not washed out by a list refresh). */
  previous?: SparkTaskMeta;
}

/**
 * SessionSummary -> live detail SparkTaskMeta. For fields sessions-index does not carry
 * (traceId/mode/provider) take reasonable defaults or reuse previous; the real persisted fields follow the task row at join time.
 */
export function mapSessionSummaryToTaskMeta(
  summary: SessionSummary,
  options: MapSessionSummaryOptions,
): TaskListMetaWithActivity {
  const previous = options.previous;
  const status = phaseToStatus(summary.phase);
  const summaryTitleIsCustom = summary.titleSource === "custom";
  // When the old task-index already has a manual title with titleOverridden=true,
  // the sessions-index cold-start summary may still be a first_input/generated title. Only when the v4 session
  // store explicitly marks custom is summary.title treated as the new manual-title authority.
  const title =
    previous?.titleOverridden === true && !summaryTitleIsCustom
      ? previous.title
      : summary.title || previous?.title || "";
  const titleOverridden =
    summaryTitleIsCustom || previous?.titleOverridden === true
      ? true
      : undefined;
  return attachTaskListRowActivity(
    {
      taskId: summary.sessionId,
      traceId: (previous?.traceId ?? `session-${summary.sessionId}`) as TraceId,
      title,
      ...(titleOverridden ? { titleOverridden } : {}),
      workspacePath: options.workspacePath,
      ...(options.workspaceIdentity
        ? { workspaceIdentity: options.workspaceIdentity }
        : {}),
      createdAt: summary.createdAt || previous?.createdAt || 0,
      updatedAt: summary.lastActivityAt || previous?.updatedAt || 0,
      mode: previous?.mode ?? "default",
      ...(previous?.model ? { model: previous.model } : {}),
      ...(summary.parentSessionId
        ? { forkedFromTaskId: summary.parentSessionId }
        : {}),
      ...(previous?.provider
        ? { provider: previous.provider as SparkProvider }
        : {}),
      ...(status ? { status } : {}),
      ...(summary.pendingInteraction
        ? {
            pendingInteraction: {
              interactionId: summary.pendingInteraction.interactionId,
              kind: summary.pendingInteraction.kind,
              ...(summary.pendingInteraction.toolName
                ? { toolName: summary.pendingInteraction.toolName }
                : {}),
              ...(summary.pendingInteraction.autoResolution
                ? { autoResolution: summary.pendingInteraction.autoResolution }
                : {}),
            },
          }
        : {}),
      ...(previous?.unreadAt ? { unreadAt: previous.unreadAt } : {}),
    },
    {
      phase: summary.phase,
      lastActivityAt: summary.lastActivityAt,
      hasBackgroundWork: summary.hasBackgroundWork,
      ...(summary.pendingInteractionSummary
        ? { pendingInteractions: summary.pendingInteractionSummary }
        : {}),
      ...(summary.workflowActivity ? { workflowActivity: summary.workflowActivity } : {}),
    },
  );
}
