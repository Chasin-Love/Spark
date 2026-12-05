// ============================================================
// amendWorkflowRunSettings: change two settings of a run from the GUI
// ============================================================
// Split out of command.ts (max-lines gate): the payload, the accepted result and the rejection vocabulary belong to one command,
// bootstrap mints the fault code and the UI looks up copy by it, and both sides share this one vocabulary to avoid drift.

import { z } from "zod";
import { WORKFLOW_RUNS_LIMITS } from "./workflow-runs.js";

/**
 * The command payload. The two settings follow the same three-state rule as the tool: omitted = keep, `null` = back to default (session model / default concurrency),
 * value = set. The GUI sends only the items the user changed. Deliberately carries no baseRevision: of the same kind as cancelBackgroundWork /
 * resumeWorkflowRun (the workflowRuns surface is exempt from revision).
 */
export const amendWorkflowRunSettingsPayloadSchema = z.object({
  /** = runId, the same identity equation as cancel and resume. */
  workId: z.string(),
  /** The canonical string `providerId/modelId[$level]`; `null` = the subagent goes back to the session model. */
  subagentModel: z
    .string()
    .min(1)
    .max(WORKFLOW_RUNS_LIMITS.maxSubagentModelLength)
    .nullable()
    .optional(),
  /** The cap on concurrently running subagents; `null` = lift this run's own bound (back to the default concurrency). There is no ceiling: above the default is fine. */
  maxConcurrency: z.number().int().min(1).nullable().optional(),
});
export type AmendWorkflowRunSettingsPayload = z.infer<typeof amendWorkflowRunSettingsPayloadSchema>;

/**
 * The result of the accepted ACK. `runId` / `toolCallId` point to the **new** run (toolCallId = `settings-<uuid>`,
 * joining the settings turn's run card and the detail page); `supersededRunId` is present only when the old run was still in flight and was stopped by this adjustment.
 */
export const amendWorkflowRunSettingsResultSchema = z.object({
  type: z.literal("amendWorkflowRunSettings"),
  runId: z.string().min(1),
  toolCallId: z.string().min(1),
  supersededRunId: z.string().min(1).optional(),
});

/**
 * The rejection vocabulary. All rejections happen before anything is stopped or created:
 * not_found / not_configurable / unchanged / script_missing / model_unavailable / compile_failed
 * the command's own checks, missing_boundaries is the port pre-check, and start_failed is the port being absent or throwing.
 */
export const workflowRunSettingsRejectionReasonSchema = z.enum([
  "not_found",
  "not_configurable",
  "unchanged",
  "script_missing",
  "model_unavailable",
  "compile_failed",
  "missing_boundaries",
  "start_failed",
]);
export type WorkflowRunSettingsRejectionReason = z.infer<
  typeof workflowRunSettingsRejectionReasonSchema
>;

/** The full fault code = prefix + reason; of the same family as workflowRunResumeRejected. */
export const WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX =
  "fault.command.workflowRunSettingsRejected." as const;
