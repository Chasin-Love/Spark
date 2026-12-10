// ============================================================
// AmendWorkflow Tool - revise a run: stop it if it is still going, import its finished work, start the revision
// ============================================================
//
// Why it and CreateWorkflow are two tools: a revision is **another action, another card** - the model is not launching something,
// it is changing something the user is watching, and the predecessor may still be running. The two share one output shape, so the executor
// background tracking, the `backgrounded` contract and the display payload exist only once.

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import {
  WorkflowAdjustableSettingsSchema,
  WorkflowModelBindingsSchema,
} from "./workflow-settings.js";
import {
  WORKFLOW_RUN_LIFECYCLE_STATUSES,
  WORKFLOW_RUN_STOP_REASONS,
} from "./list-workflow-runs.js";

export const AMEND_WORKFLOW_TOOL_NAME = "AmendWorkflow";

/**
 * The violation note for "give at most one revision script". Same place and same tone as `CREATE_WORKFLOW_SOURCE_CONFLICT_ERROR`;
 * unlike it, giving neither here is **legal** - that is "inherit the predecessor script".
 */
export const AMEND_WORKFLOW_SOURCE_ERROR =
  "Provide at most one revised script: `path` for the script file you edited (the usual form), or `script` for the whole revised script inline. Passing both is ambiguous; omit both to keep the predecessor's script unchanged.";

/**
 * The model-facing input. Only `run_id` is required; every other field obeys one rule: **omitted means inherit the predecessor**. `predecessor` is not here - that is
 * a fact resolveInput backfills (below), and the model JSON schema does not list it.
 */
const AmendWorkflowModelInputSchema = z.object({
  run_id: z
    .string()
    .min(1)
    .describe("ID of the run to amend (from a result, a notification, GetWorkflowRun or ListWorkflowRuns)."),
  /**
   * Both `script` and `path` omitted = inherit the predecessor archived script:
   * a settings-only revision need not re-copy a script of several thousand tokens. It shares the settings lifecycle - `resolveInput` reads the predecessor
   * script, backfills it and stamps `predecessor.script_inherited`; from then on hooks, the confirmation window and the handler all face one
   * script. The runtime schema must still accept absence: after a hook rewrites, call-runner re-validates the model original shape.
   */
  script: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The whole revised script, inline. This OR `path`, never both; omit both to keep the predecessor's script.",
    ),
  /**
   * The routine source of a revision: edit one line in place in the predecessor script file,
   * then hand the same path back. Inline is still accepted, but it streams the whole script again - exactly what this path exists to save.
   */
  path: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The revised script's file, usually the predecessor's own script file edited in place. This OR `script`, never both.",
    ),
  name: z
    .string()
    .min(1)
    .optional()
    .describe("Display label for the new run; defaults to the predecessor's."),
  /**
   * Three states (docs/dynamic-workflow/concurrency.md "Two bounds on a run"): omitted = inherit the predecessor bound,
   * `null` = lift (back to default concurrency), a number = set (floored to at least 1, no ceiling). The three states live only until `resolveInput`: it normalizes
   * them into a number or absence, and the confirmation window and the handler read the value about to take effect. The runtime schema keeps `nullable`
   * because after a hook rewrites, call-runner re-validates the model original shape.
   */
  max_concurrency: z
    .number()
    .int()
    .positive()
    .nullable()
    .optional()
    .describe(
      "Omit to keep the predecessor's limit, null to return to the default, a number to set one above or below it (only when the user asks).",
    ),
  /**
   * Three states, verbatim the same rule as `max_concurrency`:
   * omitted = inherit the predecessor selection (after backfilling from the predecessor snapshot, `resolveInput` **resolves it once more**, so a model
   * already deleted fails now, rather than when the subagent first speaks), `null` = clear (back to the session model),
   * a string = set. The three states live only until `resolveInput`: normalized there into a canonical string or absence.
   */
  subagent_model: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe(
      "Omit to keep the predecessor's choice, null for the session model, a model id to set one (only when the user asks, never a model under another provider the user did not name — ask them first if one would help).",
    ),
});

/**
 * The predecessor fact resolveInput backfills (step 2).
 *
 * Both the permission judgment (this-session runs are confirmation-free) and the confirmation window ("still running, will be stopped") read it, and both sit
 * before the handler and must be synchronous - so resolveInput (async, the one port read in the whole flow) computes it into the input.
 * Normalization **overwrites unconditionally**: a model forging it is void (the same precedent as saved.path).
 */
export const AmendWorkflowPredecessorSchema = z
  .object({
    name: z.string().min(1).optional(),
    status: z.enum(WORKFLOW_RUN_LIFECYCLE_STATUSES),
    stop_reason: z.enum(WORKFLOW_RUN_STOP_REASONS).optional(),
    owned_by_this_session: z.boolean(),
    /**
     * This call gave neither `script` nor `path`; the `script` in the input is what resolveInput read from the predecessor archive. Only one value: "present means true":
     * the confirmation window says "script unchanged" on the lineage row from it, and the handler switches to the "inherited" wording and diagnostic first sentence from it. Overwritten unconditionally
     * with the whole block; a model forging it is void.
     */
    script_inherited: z.literal(true).optional(),
    /**
     * The providers this revision would put subagents on that neither the predecessor nor the session ever used (deduped, alphabetical), present only when there are new ones.
     * Computed by resolveInput from the session model, the models on the predecessor `run-launched`, and this normalized model; overwritten unconditionally
     * with the whole block: the model can neither forge it nor erase it. Its presence exits the this-session-run confirmation-free
     * rule ({@link isAmendWorkflowOwnedPredecessor}): a fully spelled model name proves the writing is explicit, not that the user ever named it.
     */
    introduces_providers: z.array(z.string().min(1)).nonempty().optional(),
    /**
     * Spark decision 43: world.run commands in the new script that the earlier script did not have
     * (at most 20). Present means the amendment is not window-free. Set only by resolveInput.
     */
    introduces_commands: z.array(z.string().min(1)).nonempty().max(20).optional(),
  })
  .strict();

export type AmendWorkflowPredecessor = z.infer<typeof AmendWorkflowPredecessorSchema>;

/**
 * "This predecessor belongs to this session and was not stopped by the user own hand" - the confirmation-free owner rule
 * （docs/dynamic-workflow/launch.md「Amending this session's runs」）。
 *
 * It lives in the contract rather than the permission service because it now has **two** readers, and the two must agree to the character:
 * the permission service lets through the always-ask branch from it, and the handler judges from it whether a revision falling back on `not_live`
 * during an in-place concurrency change should have opened a window in the first place ("When the port says `not_live`"). Written once in each place, one day a
 * a call where "nothing was approved" quietly starting a new run.
 *
 * Takes `unknown`: the permission service gets the not-yet-parsed tool input, the handler gets the parsed fact block.
 */
export function isAmendWorkflowOwnedPredecessor(predecessor: unknown): boolean {
  if (!predecessor || typeof predecessor !== "object") return false;
  const facts = predecessor as Record<string, unknown>;
  // A revision introducing a new provider is outside the confirmation-free rule: the key being present asks as usual (docs/dynamic-workflow/launch.md
  // "Amending this session's runs"). Bugfix: it used to check ownership only, so the main agent writing another provider's fully spelled
  // model name could move subagents onto a different bill without the user.
  return (
    facts.owned_by_this_session === true &&
    facts.stop_reason !== "user" &&
    facts.introduces_providers === undefined &&
    facts.introduces_commands === undefined
  );
}

/**
 * Runtime input: the model-facing keys + the backfilled `predecessor` and `script_line_offset`. `.strict()`:
 * an old spelling like `resume_from` is a visible error here too.
 */
export const AmendWorkflowInputSchema = AmendWorkflowModelInputSchema.extend({
  predecessor: AmendWorkflowPredecessorSchema.optional(),
  /**
   * The body-line to file-line offset, nonzero only when a `path` file carries a `/* forge-workflow` block. Same posture as `predecessor`:
   * a parse result, not a fillable parameter; the model JSON schema does not list it.
   */
  script_line_offset: z.number().int().nonnegative().optional(),
  /** The two settings adjustable in the confirmation window, the same block and same backfill rule as CreateWorkflow (workflow-settings.ts). */
  adjustable_settings: WorkflowAdjustableSettingsSchema.optional(),
  /** The binding table the new script-named models resolve into, the same block as CreateWorkflow (same names inherit the predecessor bindings; see launch.md). */
  model_bindings: WorkflowModelBindingsSchema.optional(),
}).strict();

export type AmendWorkflowInput = z.infer<typeof AmendWorkflowInputSchema>;

/** The JSON schema handed to the model: no `predecessor`, `script_line_offset`, `adjustable_settings` or `model_bindings`. */
export const AmendWorkflowInputJsonSchema = toToolJsonSchema(
  AmendWorkflowModelInputSchema.strict(),
);
