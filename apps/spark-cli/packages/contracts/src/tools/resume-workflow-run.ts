// ============================================================
// ResumeWorkflowRun Tool - resume a cancelled / Interrupted workflow run
// ============================================================
// See the port
// `DynamicWorkflowRunPort.resume` contract (interfaces/dynamic-workflow-run.port.ts).
//
// This is the third entry of workflow-run resume (after the UI detail-page button and CLI /dwf resume), with zero
// execution-base changes: the same `port.resume(runId)`, resuming in place under the same runId (the script pinned by scriptHash, arguments and
// caps inherited from the journal record, finished nodes pure-replayed, unfinished nodes redispatched).
//
// The output has only the success shape: failures go through ToolHandlerFailure (core side) and never enter this schema - so every field is required,
// none optional. `status: "backgrounded"` lets the executor automatic tracking claim it by output shape, taking
// the same trackBackgroundTask as CreateWorkflow.

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const RESUME_WORKFLOW_RUN_TOOL_NAME = "ResumeWorkflowRun";

export const ResumeWorkflowRunInputSchema = z
  .object({
    // snake_case follows GetWorkflowRun run_id (which itself follows TaskOutput task_id): in the model eyes these
    // three keys are the same family of run/task identifiers. The resumable set (cancelled + failed+Interrupted) is written in
    // describe; the judging authority is port.resume server-side - this is only routing guidance.
    run_id: z
      .string()
      .min(1)
      .describe(
        "The workflow run ID to resume — a cancelled run or one that failed with code `Interrupted`, as seen with GetWorkflowRun or ListWorkflowRuns",
      ),
  })
  .strict();

export type ResumeWorkflowRunInput = z.infer<typeof ResumeWorkflowRunInputSchema>;

export const ResumeWorkflowRunInputJsonSchema = toToolJsonSchema(ResumeWorkflowRunInputSchema);

/**
 * The success output: the run has resumed and is flying in the background.
 *
 * - `backgroundTaskId = runId` (the same identity as the CreateWorkflow backgrounded output); cancel,
 *   TaskOutput query and terminal notification all key on this one.
 * - `status` takes only the `"backgrounded"` literal: the executor background tracking triggers on this shape, and one more value
 *   is one more lifecycle branch to explain.
 * - `response` is the guidance copy for the model (do not poll, wait for the notification), constructed by the core handler - it is prose, not
 *   a contract field, and the schema guarantees presence only.
 */
export const ResumeWorkflowRunOutputSchema = z
  .object({
    ok: z.literal(true),
    runId: z.string().min(1),
    response: z.string(),
    status: z.literal("backgrounded"),
    backgroundTaskId: z.string().min(1),
  })
  .strict();

export type ResumeWorkflowRunOutput = z.infer<typeof ResumeWorkflowRunOutputSchema>;

export const ResumeWorkflowRunOutputJsonSchema = toToolJsonSchema(ResumeWorkflowRunOutputSchema);
