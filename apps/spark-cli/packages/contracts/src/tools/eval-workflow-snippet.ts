// ============================================================
// EvalWorkflowSnippet Tool - compile and run a dynamic-workflow snippet synchronously (scratch facade)
// ============================================================
// The experimental channel of workflow authoring:
// the same compile / lowering / sandbox / world-read execution surface, an in-memory journal, fully transient.

import { z } from "zod";
import { CreateWorkflowDiagnosticSchema, WORKFLOW_SOURCE_MISSING_HINT } from "./create-workflow.js";
import { toToolJsonSchema } from "./json-schema.js";

export const EVAL_WORKFLOW_SNIPPET_TOOL_NAME = "EvalWorkflowSnippet";

/** The snippet wall clock defaults to 60s; capped at 600s (real build-class checks need the headroom). */
export const EVAL_WORKFLOW_SNIPPET_DEFAULT_TIMEOUT_MS = 60_000;
export const EVAL_WORKFLOW_SNIPPET_MAX_TIMEOUT_MS = 600_000;
export const EVAL_WORKFLOW_SNIPPET_MIN_TIMEOUT_MS = 1_000;

/** Both sources given (same tone as the other three tools). */
export const EVAL_WORKFLOW_SNIPPET_SOURCE_CONFLICT_ERROR =
  "Provide exactly one snippet source: `code` for the snippet inline, or `path` for a file holding it. Passing both is ambiguous.";

/** Neither given: most likely the arguments did not parse; see {@link WORKFLOW_SOURCE_MISSING_HINT}. */
export const EVAL_WORKFLOW_SNIPPET_SOURCE_MISSING_ERROR = `No snippet source arrived. Pass \`code\` for the snippet inline, or \`path\` for a file holding it. ${WORKFLOW_SOURCE_MISSING_HINT}`;

const EvalWorkflowSnippetModelInputSchema = z
  .object({
    code: z
      .string()
      .min(1)
      .optional()
      .describe("The snippet, inline. This OR `path`, never both."),
    /**
     * The snippet's second source. **The whole file is the code**:
     * a snippet has no saved-definition semantics, and a file that happens to start with `/* zcode-workflow` must not be stripped as a declaration block.
     */
    path: z
      .string()
      .min(1)
      .optional()
      .describe("A file holding the snippet, read whole. This OR `code`, never both."),
    timeoutMs: z
      .number()
      .int()
      .min(EVAL_WORKFLOW_SNIPPET_MIN_TIMEOUT_MS)
      .max(EVAL_WORKFLOW_SNIPPET_MAX_TIMEOUT_MS)
      .optional()
      .describe("Wall clock for the whole snippet, in ms. Default 60000, at most 600000."),
  })
  .strict();

/**
 * Runtime input: the model-facing fields + the `script` backfilled by `resolveInput`.
 *
 * `script` always equals the normalized `code`. The other three script-submitting tools (CreateWorkflow / AmendWorkflow /
 * FillWorkflowHole) all name the field `script`; a PreToolUse hook reading only `tool_input.script` used to read nothing on
 * a snippet and pass silently (user regression, tested live 2026-10). `code` is kept: the UI renders it and existing hooks read it.
 * Same posture as `CreateWorkflow.script_line_offset` - a parse result the model JSON schema does not list;
 * if the model insists on filling it, normalization overwrites it unconditionally.
 */
export const EvalWorkflowSnippetInputSchema = EvalWorkflowSnippetModelInputSchema.extend({
  script: z.string().min(1).optional(),
}).strict();

export type EvalWorkflowSnippetInput = z.infer<typeof EvalWorkflowSnippetInputSchema>;

/** The JSON schema handed to the model: no `script`. */
export const EvalWorkflowSnippetInputJsonSchema = toToolJsonSchema(
  EvalWorkflowSnippetModelInputSchema,
);

// The bounds on logs (every payload bounded at the protocol boundary): count x per-entry length; the service side truncates the overflow and marks it.
export const EVAL_WORKFLOW_SNIPPET_MAX_LOGS = 100;
export const EVAL_WORKFLOW_SNIPPET_MAX_LOG_CHARS = 2_048;
/** The serialization cap on the top-level return value (the harness does not measure artifact volume - this bound belongs to the service/tool layer). */
export const EVAL_WORKFLOW_SNIPPET_MAX_ARTIFACT_BYTES = 256 * 1024;

export const EvalWorkflowSnippetOutputSchema = z
  .object({
    /** True when the compile is clean and the script returns normally; false when diagnostics are present or the run fails (timeout / throw / cap). */
    ok: z.boolean(),
    diagnostics: z.array(CreateWorkflowDiagnosticSchema),
    /** Engine `log()` events captured in arrival order (bounded; when truncated the last entry is the marker). */
    logs: z.array(z.string().max(EVAL_WORKFLOW_SNIPPET_MAX_LOG_CHARS)),
    /** The model-facing text: artifact serialization / diagnostic list / structured failure (error code + message). */
    response: z.string(),
    durationMs: z.number().int().nonnegative(),
  })
  .strict();

export type EvalWorkflowSnippetOutput = z.infer<typeof EvalWorkflowSnippetOutputSchema>;

export const EvalWorkflowSnippetOutputJsonSchema = toToolJsonSchema(
  EvalWorkflowSnippetOutputSchema,
);
