import type { TurnHeaderRow, WorkflowNotificationMeta } from "@spark/shared/forge-protocol-v4";
import type { WorkflowRunCardSummary } from "@/ToolCallBlocks/fileSummaryTypes.js";

/**
 * Resolution of the completion card: whether this turn is the turn in which "the main agent digested one
 * **completed** workflow notification". A pure function, following the same seam as `resolveWorkflowTurnDigests`.
 *
 * Only when three things are all present: a background result turn, the source is workflow, and the payload is terminal with `status === "completed"`.
 * failed / cancelled draw no card (the notification row already states the error, and chips with partial artifacts are already attached); escalation notifications, batch turns (the payload
 * wholly absent), and bash / subagent notifications are not it either.
 *
 * The artifact list is **based on the notification payload**: it is persisted with the notification and is also there on cold recovery; the projection / journal merely
 * supplement byte counts, provenance and the board spec on top of it.
 */
export type WorkflowTerminalNotification = Extract<WorkflowNotificationMeta, { kind: "terminal" }>;

export interface WorkflowTurnCompletion {
  runId: string;
  /** The notification title (the CLI's workflowTaskSubject, not localized), from the same source as the notification row's primaryText. */
  name: string;
  /** The wall-clock time in the notification; when absent the "time" cell is written as `—`. */
  durationMs?: number;
  artifacts: NonNullable<WorkflowTerminalNotification["artifacts"]>;
  /** Trimmed on the emitting side (over 8 or filtered) - the overflow count may therefore under-report. */
  artifactsTruncated: boolean;
  /** The run the projection joined to; when absent (evicted by the 8-entry cap) the three cells are `—` and there is no ⤢. A restart no longer makes it absent: the CLI cold-materializes the projection by replaying the journal. */
  summary: WorkflowRunCardSummary | undefined;
}

export function resolveWorkflowTurnCompletion(
  header: TurnHeaderRow | undefined,
  join: { byRunId?: ReadonlyMap<string, WorkflowRunCardSummary> },
): WorkflowTurnCompletion | undefined {
  if (header?.origin !== "backgroundResult") return undefined;
  const originMeta = header.originMeta;
  if (originMeta?.backgroundSource !== "workflow") return undefined;
  const notification = originMeta.workflowNotification;
  if (notification?.kind !== "terminal" || notification.status !== "completed") return undefined;
  const name = originMeta.title.trim();
  if (name.length === 0) return undefined;
  return {
    runId: originMeta.workId,
    name,
    ...(notification.durationMs === undefined ? {} : { durationMs: notification.durationMs }),
    artifacts: notification.artifacts ?? [],
    artifactsTruncated: notification.artifactsTruncated === true,
    summary: join.byRunId?.get(originMeta.workId),
  };
}
