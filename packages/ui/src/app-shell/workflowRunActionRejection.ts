// ============================================================
// The structured explanation shown when the details page's Cancel / Resume is rejected
// ============================================================
// When an old run is mistakenly left in running, Cancel finds no such task in the CLI,
// and Resume hits an old script that no longer compiles - both commands used to log only one warn line to the console, leaving the user with "clicked and nothing happened".
// Now the reasonCode on the ACK is looked up in two word lists and turned into a sentence hung below the status header; anything outside the lists gets generic copy with the code.

import {
  BACKGROUND_WORK_CANCEL_REJECTED_FAULT_PREFIX,
  WORKFLOW_RUN_RESUME_REJECTED_FAULT_PREFIX,
  type CommandAck,
} from "@spark/shared/forge-protocol-v4";

export type WorkflowRunAction = "cancel" | "resume";

/** The same capability-absent fault as useSavedWorkflowLauncher (the gateway's reasonCode for V4CapabilityUnsupportedError). */
const CAPABILITY_UNSUPPORTED_FAULT = "fault.command.capabilityUnsupported";

/** The closed set of core stopBackgroundTask reasons with the `background_task_` prefix stripped (minted by the bootstrap handler). */
const CANCEL_REASONS: ReadonlySet<string> = new Set([
  "not_found",
  "not_running",
  "cancel_not_supported",
]);
/** The closed set of the port's DynamicWorkflowRunResumeErrorReason. */
const RESUME_REASONS: ReadonlySet<string> = new Set([
  "not_found",
  "not_resumable",
  "superseded",
  "already_running",
  "script_missing",
  "script_mismatch",
  "compile_failed",
]);

export interface WorkflowRunActionRejection {
  action: WorkflowRunAction;
  /** A reason inside the word lists, or `unsupported` (capability absent) / `generic` (outside the lists, copy carries the code). */
  reason: string;
  /** The raw reasonCode (ack.status when absent), shown in the generic copy and used in logs too. */
  code: string;
  /** The human-readable detail the ACK carries (compile_failed's bounded diagnostics). */
  message?: string;
}

/** accepted / noop are not rejections -> undefined; the rest are normalized by the word lists. */
export function describeWorkflowRunActionRejection(
  action: WorkflowRunAction,
  ack: Pick<CommandAck, "status" | "reasonCode" | "message">,
): WorkflowRunActionRejection | undefined {
  if (ack.status === "accepted" || ack.status === "noop") return undefined;
  const code = ack.reasonCode ?? ack.status;
  const prefix =
    action === "cancel"
      ? BACKGROUND_WORK_CANCEL_REJECTED_FAULT_PREFIX
      : WORKFLOW_RUN_RESUME_REJECTED_FAULT_PREFIX;
  const known = action === "cancel" ? CANCEL_REASONS : RESUME_REASONS;
  let reason = "generic";
  if (ack.reasonCode === CAPABILITY_UNSUPPORTED_FAULT) reason = "unsupported";
  else if (ack.reasonCode?.startsWith(prefix)) {
    const suffix = ack.reasonCode.slice(prefix.length);
    if (known.has(suffix)) reason = suffix;
  }
  return { action, reason, code, ...(ack.message ? { message: ack.message } : {}) };
}

/** The copy key: `chat.toolCall.workflow.run.rejection.<action>.<reason>`; both word lists + unsupported + generic all live in the locale. */
export function workflowRunActionRejectionMessageId(rejection: WorkflowRunActionRejection): string {
  return `chat.toolCall.workflow.run.rejection.${rejection.action}.${rejection.reason}`;
}
