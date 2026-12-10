import type { WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import type { StepRunStatus } from "@/components/workflow-graph/types.js";

/**
 * All shapes and colors of the status light. Consumers bring their own size and
 * `rounded-full`; this layer gives only the shape differences (pulse / solid dot / halo / empty ring) and colors. Shared by the
 * timeline's station lights, the sidebar list, the run directory and the task list - one feature has exactly one way to draw "running".
 *
 * running uses warning (the activity color), not primary: primary inverts across themes (near-black in light), reading as "emphasis"
 * rather than "in motion"; the activity color is reserved for things truly in motion (lights, marching dashes, spinners).
 */
export const STATUS_DOT: Record<StepRunStatus, string> = {
  done: "bg-success",
  failed: "bg-destructive ring-2 ring-destructive/30",
  pending: "border-[1.5px] border-foreground-subtlest bg-transparent",
  running: "animate-pulse bg-warning motion-reduce:animate-none",
};

/**
 * The empty-ring light for compile-feedback rows. Same shape as "compiled" and not-yet-started stations: nothing has run. The color says only whether attention is still
 * pending - `open` is the newest draft of its line (the loop is still going, or the model stopped here), `settled` has a newer draft after it. Never destructive: in this
 * feature, red belongs only to errored runs.
 */
export const DRAFT_FEEDBACK_DOT = {
  open: "border-[1.5px] border-warning bg-transparent",
  settled: STATUS_DOT.pending,
} as const;

/**
 * The visual vocabulary for a run's **overall** status (five values), derived from the four-value `STATUS_DOT`
 * (terminal = completed / errored / stopped).
 * `stopped` uses a neutral color, not destructive: stopping (user cancel, process death, model-side error) is a recoverable
 * state, not a script fault; only `errored` is destructive.
 */
export const RUN_STATUS_DOT: Record<WorkflowRunState["status"], string> = {
  pending: STATUS_DOT.pending,
  running: STATUS_DOT.running,
  completed: STATUS_DOT.done,
  errored: STATUS_DOT.failed,
  stopped: STATUS_DOT.pending,
};

/** Semantic colors for status words. Same judgment as the status dots, moved to the text channel (a status always has a word, not only a color). */
export const RUN_STATUS_TEXT: Record<WorkflowRunState["status"], string> = {
  pending: "text-foreground-subtle",
  running: "text-warning",
  completed: "text-success",
  errored: "text-destructive",
  stopped: "text-foreground-subtle",
};

/**
 * The reason word for `stopped` (reuses the cancelled presentation + one reason line). The object read here can be a projection run, a discovery-query summary or a tool-
 * card display - three schemas evolved by different protocol layers, so an optional key is read structurally here instead of binding to one type.
 */
export const WORKFLOW_RUN_STOP_REASONS = [
  "user",
  "model",
  "provider",
  "interrupted",
  // Stopped and replaced by an AmendWorkflow:
  // the light stays stopped's neutral empty ring; the difference is in the word and the link to the successor.
  "superseded",
] as const;
export type WorkflowRunStopReason = (typeof WORKFLOW_RUN_STOP_REASONS)[number];

export function readWorkflowRunStopReason(run: {
  status?: string;
  stopReason?: unknown;
}): WorkflowRunStopReason | undefined {
  if (run.status !== "stopped") return undefined;
  const reason = run.stopReason;
  return typeof reason === "string" &&
    (WORKFLOW_RUN_STOP_REASONS as readonly string[]).includes(reason)
    ? (reason as WorkflowRunStopReason)
    : undefined;
}

/** i18n key for the reason word (`chat.toolCall.workflow.run.stopReason.*`). */
export function workflowRunStopReasonMessageId(reason: WorkflowRunStopReason): string {
  return `chat.toolCall.workflow.run.stopReason.${reason}`;
}

/** Whether the run was stopped and replaced by an amendment: cards and the detail page use it to swap the kind word, hide the Resume slot and draw the link to the successor. */
export function isWorkflowRunSuperseded(run: { status?: string; stopReason?: unknown }): boolean {
  return readWorkflowRunStopReason(run) === "superseded";
}
