// ============================================================
// submit_result Tool - actor terminal structured-result submission
// ============================================================
// A workflow actor (a sub AgentRuntime) uses it to submit the structured result of this ask. The declared input is generic
// arbitrary JSON (a single `result` property) - each ask concrete schema does not enter the tool declaration; it goes down with the ask
// instruction message epilogue, keeping the frozen-per-actor tool-cache invariant.

import { z } from "zod";
import { TOOL_JSON_SCHEMA_VERSION, toToolJsonSchema } from "./json-schema.js";

export const SUBMIT_RESULT_TOOL_NAME = "submit_result";

export const SubmitResultInputSchema = z
  .object({
    // Deliberately generic: the shape of result is not constrained. The concrete per-ask schema lives in the ask instruction epilogue,
    // validated by the engine on the WorkflowSubmitPort side; this way the tool declaration freezes across asks and hits the prompt cache.
    result: z
      .unknown()
      .describe(
        "The structured result for this ask, matching the JSON schema given in the ask instructions.",
      ),
  })
  .strict();

export type SubmitResultInput = z.infer<typeof SubmitResultInputSchema>;

export const SubmitResultInputJsonSchema = toToolJsonSchema(SubmitResultInputSchema);

/**
 * The typed tool declaration of a mono subagent: the `result` sub-schema is exactly that actor sole ask-result schema. Runtime zod validation is still the generic
 * `SubmitResultInputSchema` above - the per-ask shape is validated by the engine on the WorkflowSubmitPort side; the tool declaration only lets the
 * provider see it (and natively constrain it where supported). The outer object matches the generic declaration: a single required `result`, no extra keys.
 */
export function typedSubmitResultInputSchema(
  resultSchema: Record<string, unknown>,
): Record<string, unknown> {
  return {
    type: "object",
    properties: {
      result: {
        description: "The structured result for this ask.",
        ...resultSchema,
      },
    },
    required: ["result"],
    additionalProperties: false,
    $schema: TOOL_JSON_SCHEMA_VERSION,
  };
}

export const SubmitResultOutputSchema = z
  .object({
    status: z.literal("accepted"),
  })
  .strict();

export type SubmitResultOutput = z.infer<typeof SubmitResultOutputSchema>;

export const SubmitResultOutputJsonSchema = toToolJsonSchema(SubmitResultOutputSchema);
