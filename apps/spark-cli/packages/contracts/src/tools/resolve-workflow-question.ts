// ============================================================
// ResolveWorkflowQuestion Tool - the main agent answers a blocking question an actor escalated
// ============================================================
// See the port `DynamicWorkflowRunPort.resolveQuestion`
// （interfaces/dynamic-workflow-run.port.ts）。
//
// Takes qid, not a `(run_id, question_id)` pair: qid is globally unique (across runs), and making the model
// pair them itself under concurrent runs breeds mismatches. Failures go through ToolHandlerFailure (core side), so this output has only the success shape.

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const RESOLVE_WORKFLOW_QUESTION_TOOL_NAME = "ResolveWorkflowQuestion";

export const ResolveWorkflowQuestionInputSchema = z
  .object({
    // snake_case follows GetWorkflowRun run_id / ResumeWorkflowRun run_id: in the model eyes these are
    // the same family of opaque identifier keys.
    question_id: z
      .string()
      .min(1)
      .describe(
        "The question ID from the escalation notification, or from GetWorkflowRun's pending questions (looks like `dwfq-...`)",
      ),
    answer: z
      .string()
      .min(1)
      .describe("The answer text, delivered verbatim to the subagent that asked"),
  })
  .strict();

export type ResolveWorkflowQuestionInput = z.infer<typeof ResolveWorkflowQuestionInputSchema>;

export const ResolveWorkflowQuestionInputJsonSchema = toToolJsonSchema(
  ResolveWorkflowQuestionInputSchema,
);

export const ResolveWorkflowQuestionOutputSchema = z
  .object({
    ok: z.literal(true),
    qid: z.string().min(1),
    /** The confirmation copy for the model (prose, not a contract field; the schema guarantees presence only). */
    response: z.string(),
  })
  .strict();

export type ResolveWorkflowQuestionOutput = z.infer<typeof ResolveWorkflowQuestionOutputSchema>;

export const ResolveWorkflowQuestionOutputJsonSchema = toToolJsonSchema(
  ResolveWorkflowQuestionOutputSchema,
);
