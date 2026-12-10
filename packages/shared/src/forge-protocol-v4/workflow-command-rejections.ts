// The rejection vocabulary and fault prefix of dynamic workflow commands: split out of command.ts (that file is at the max-lines limit),
// re-exported by command.ts, and the existing import paths are unchanged.
import { z } from "zod";

// startSavedWorkflow rejection vocabulary (docs/dynamic-workflow/launch.md "On the agent"):
// the bootstrap handler mints the fault code and the ui launcher looks up the i18n copy by it, and both sides share this enum to avoid drift.
// invalid_name / not_found: the parse phase; invalid_args: argument validation; compile_failed: analyzeScript diagnostics;
// session_busy: the session has an active turn; start_failed: other launch failures before port.submit.
export const savedWorkflowStartRejectionReasonSchema = z.enum([
  "invalid_name",
  "not_found",
  "invalid_args",
  "compile_failed",
  "session_busy",
  "start_failed",
]);
export type SavedWorkflowStartRejectionReason = z.infer<
  typeof savedWorkflowStartRejectionReasonSchema
>;

// The full fault code = prefix + reason (such as fault.command.savedWorkflowStartRejected.not_found).
// Of the same family as the workflowRunResumeRejected namespace; the constant is exported for bootstrap to concatenate and the ui to prefix-match.
export const SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX =
  "fault.command.savedWorkflowStartRejected." as const;

// Rejection of resumeWorkflowRun: prefix + port reason (not_found / not_resumable / superseded /
// already_running / script_missing / script_mismatch / compile_failed); `ack.message` carries
// the bounded diagnostics of compile_failed (docs/dynamic-workflow/presentation.md "The run pane").
export const WORKFLOW_RUN_RESUME_REJECTED_FAULT_PREFIX =
  "fault.command.workflowRunResumeRejected." as const;
