// ============================================================
// The two run settings adjustable in the confirmation window (shared by CreateWorkflow / AmendWorkflow)
// ============================================================
// docs/dynamic-workflow/launch.md「Adjusting the settings in the window」。
//
// Two schemas, one out one back:
//   - `WorkflowAdjustableSettingsSchema`: the fact `resolveInput` backfills into the input, telling the confirmation window "this agent will apply
//     the values you change in the window" plus this machine ceiling.
//   - `WorkflowSettingsAdjustmentSchema`: the changes carried back in the reply `content` when the user presses Allow.
//
// The backfill block takes the **input channel** rather than the `create_workflow` display: the display field set is frozen (see
// the warning on tool-result-metadata.ts), and one extra key would make a client strictly parsing it drop the whole block, graph included; the input channel has
// no schema on any client version. An old client not recognizing the block keeps drawing the plain-text condition line, and an old agent not writing it means a new client
// never offers a change that client would drop.

import { z } from "zod";

/** The length cap of the canonical `providerId/modelId[$level]` (a team-plan providerId is a UUID). */
const WORKFLOW_SETTINGS_MAX_MODEL_CHARS = 512;

/**
 * The "adjustable in the confirmation window" fact `resolveInput` backfills. Same posture as `script_line_offset` and `AmendWorkflow.predecessor`:
 * a parse result, not a fillable parameter; the model JSON schema does not list it, and a model insisting on filling it is overwritten unconditionally.
 */
export const WorkflowAdjustableSettingsSchema = z
  .object({
    /** The host has a model catalog and can resolve the model picked in the confirmation window. When false the window only tunes the bound, and the model row is a sentence. */
    subagent_model: z.boolean(),
    /**
     * The default concurrency D (the key name predates the concept "default concurrency", kept for old clients); absent when the port cannot say. It is not a cap:
     * the stepper is unbounded and uses it only for the "default N" hint and the "equal to default = no bound of its own" judgment.
     */
    concurrency_ceiling: z.number().int().positive().optional(),
  })
  .strict();

export type WorkflowAdjustableSettings = z.infer<typeof WorkflowAdjustableSettingsSchema>;

/** How many distinct model names one script may name at most (the entry cap of the binding table). Far beyond any real script; just to keep the table bounded. */
export const WORKFLOW_MODEL_BINDINGS_MAX_ENTRIES = 64;
/** The length cap of one model name in a script (a name is a model id or `providerId/modelId[$level]`). */
const WORKFLOW_MODEL_NAME_MAX_CHARS = 512;

/**
 * The models a script names -> canonical form (docs/dynamic-workflow/launch.md "Models the script names"): the key is the name the script
 * wrote **verbatim** (no trim: the runtime persona carries exactly this string), the value is `providerId/modelId[$level]`.
 *
 * Same posture and same channel as {@link WorkflowAdjustableSettingsSchema}: `resolveInput` backfills into the input,
 * the model JSON schema does not list it, and a model insisting on filling it is overwritten unconditionally. The confirmation window does not draw it name by name (the script choice is the author model decision),
 * and only rephrases the model sentence to "subagents run on by default" from its presence; the reply carries no field to change it.
 */
export const WorkflowModelBindingsSchema = z
  .record(
    z.string().min(1).max(WORKFLOW_MODEL_NAME_MAX_CHARS),
    z.string().trim().min(1).max(WORKFLOW_SETTINGS_MAX_MODEL_CHARS),
  )
  .refine((bindings) => Object.keys(bindings).length <= WORKFLOW_MODEL_BINDINGS_MAX_ENTRIES, {
    message: `at most ${WORKFLOW_MODEL_BINDINGS_MAX_ENTRIES} model names`,
  });

export type WorkflowModelBindings = z.infer<typeof WorkflowModelBindingsSchema>;

/**
 * The settings the user changed in the confirmation window, i.e. the `content` of the Allow reply. Uses the tool own field names and three states: omitted = unchanged,
 * `null` = back to default (session model / default concurrency), a value = set - verbatim the same three-state rule as the `AmendWorkflow` model face,
 * so the agent side has only one parse.
 *
 * Deliberately **not** strict: the reply comes from a client, and the broker takes only the two keys it recognizes and drops the rest, rather than voiding
 * both of the user changes over one key it does not know.
 */
export const WorkflowSettingsAdjustmentSchema = z.object({
  subagent_model: z
    .string()
    .trim()
    .min(1)
    .max(WORKFLOW_SETTINGS_MAX_MODEL_CHARS)
    .nullable()
    .optional(),
  max_concurrency: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional(),
});

export type WorkflowSettingsAdjustment = z.infer<typeof WorkflowSettingsAdjustmentSchema>;

/** Parses one reply `content`: the changes made of recognized keys; `undefined` when the shape is off or no key is recognized. */
export function parseWorkflowSettingsAdjustment(
  content: unknown,
): WorkflowSettingsAdjustment | undefined {
  const parsed = WorkflowSettingsAdjustmentSchema.safeParse(content);
  if (!parsed.success) return undefined;
  const adjustment: WorkflowSettingsAdjustment = {};
  if (parsed.data.subagent_model !== undefined) {
    adjustment.subagent_model = parsed.data.subagent_model;
  }
  if (parsed.data.max_concurrency !== undefined) {
    adjustment.max_concurrency = parsed.data.max_concurrency;
  }
  return Object.keys(adjustment).length === 0 ? undefined : adjustment;
}
