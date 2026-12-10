/**
 * The settlement result of a Workflow run (docs/monitoring/business-monitoring.md "Workflow run result").
 * Derived from the `workflow.lifecycle(run-settled)` fact and reported on every settlement: ResumeWorkflowRun / side-panel restore reuse the same
 * runId, and the restored incarnation settles once more; the data side takes the last one by runId as the final result.
 * It outputs only enums, counts and IDs, without the errorMessage raw text.
 */
import { redactTelemetryText } from "../telemetryRedaction.js";

export const WORKFLOW_RUN_RESULT_EVENT = "workflow_run_result";

/** The run terminal state, the same set as the three terminal states of `workflowLifecycleFactSchema.status` and the dwf engine RunStatus. */
export const WORKFLOW_RUN_RESULT_STATUSES = ["completed", "stopped", "errored"] as const;
/** The stop reason, the same set as `workflowLifecycleFactSchema.stopReason` and the dwf engine RunStopReason (unit tests verify against the source). */
export const WORKFLOW_RUN_STOP_REASONS = [
  "user",
  "model",
  "provider",
  "interrupted",
  "superseded",
] as const;

const STATUS_SET: ReadonlySet<string> = new Set(WORKFLOW_RUN_RESULT_STATUSES);
const STOP_REASON_SET: ReadonlySet<string> = new Set(WORKFLOW_RUN_STOP_REASONS);
const MAX_RUN_ID_LENGTH = 128;
const RUN_ID_PATTERN = /^[A-Za-z0-9_.:@-]+$/u;

function safeRunId(value: string): string {
  return value.length <= MAX_RUN_ID_LENGTH &&
    RUN_ID_PATTERN.test(value) &&
    redactTelemetryText(value) === value
    ? value
    : "";
}

export function buildWorkflowRunResultTelemetryEvent(input: {
  /** The parent session that started the run. */
  sessionId: string;
  /** The sourceCommandId of the fact, i.e. the inputId of the turn that started the run (the same as the message_id of that turn's send_btn / agent_step). */
  sourceCommandId?: string;
  runId: string;
  status?: string;
  stopReason?: string;
  /** The number of deduped sub-agents this window saw for this run. */
  actorCount: number;
}): {
  elementName: typeof WORKFLOW_RUN_RESULT_EVENT;
  eventRegion: "app";
  eventType: "result";
  eventExtraDetail: Record<string, string>;
  talkId: string;
  messageId?: string;
} {
  const status = STATUS_SET.has(input.status ?? "") ? input.status! : "other";
  // A reason exists only on stopped; a stopped missing its reason (the CLI drops engine reasons it does not recognize) or not on the allowlist is recorded as other.
  const stopReason =
    status === "stopped"
      ? STOP_REASON_SET.has(input.stopReason ?? "")
        ? input.stopReason!
        : "other"
      : "";
  const actorCount =
    Number.isFinite(input.actorCount) && input.actorCount > 0 ? Math.floor(input.actorCount) : 0;
  return {
    elementName: WORKFLOW_RUN_RESULT_EVENT,
    eventRegion: "app",
    eventType: "result",
    talkId: input.sessionId,
    ...(input.sourceCommandId ? { messageId: input.sourceCommandId } : {}),
    eventExtraDetail: {
      workflow_run_id: safeRunId(input.runId),
      status,
      stop_reason: stopReason,
      actor_count: String(actorCount),
    },
  };
}
