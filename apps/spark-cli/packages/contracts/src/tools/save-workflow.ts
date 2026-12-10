// ============================================================
// SaveWorkflow Tool - save a dwf script with its metadata as a reusable definition in the project
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import { CreateWorkflowDiagnosticSchema } from "./create-workflow.js";
import {
  SAVED_WORKFLOW_MAX_NAME_CHARS,
  SavedWorkflowArgsDeclarationSchema,
  SavedWorkflowScopeSchema,
  SavedWorkflowShadowingSchema,
} from "./saved-workflow.js";

export const SAVE_WORKFLOW_TOOL_NAME = "SaveWorkflow";

/**
 * The violation note for "give exactly one body source". The field is not called `path` because `path` is already this tool **parse-backfilled
 * landing spot** (the confirmation window and the UI read it); two same-named fields, one input one output, would only make the model pass the save target in
 * as a source file.
 */
export const SAVE_WORKFLOW_SOURCE_ERROR =
  "Provide exactly one script source: `script` for the body inline, or `script_path` for the file holding it (a draft, usually). Passing both, or neither, is ambiguous.";

/** The business-failure note when the model passes in a script carrying its own frontmatter. */
export const SAVE_WORKFLOW_SENTINEL_IN_SCRIPT_ERROR =
  "The `script` must be the workflow body only — it already starts with a `/* forge-workflow` metadata block. Pass the metadata through the `description` / `whenToUse` / `args` fields instead; the block is written for you.";

export const SaveWorkflowInputSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(SAVED_WORKFLOW_MAX_NAME_CHARS)
      .describe("File-safe identifier: letters, digits, dot, dash and underscore."),
    description: z
      .string()
      .min(1)
      .describe("One line saying what the workflow does."),
    whenToUse: z
      .string()
      .min(1)
      .optional()
      .describe("When this workflow is the right answer."),
    args: SavedWorkflowArgsDeclarationSchema.optional().describe(
      "Argument declarations the script reads off `args`.",
    ),
    script: z
      .string()
      .optional()
      .describe(
        "The script body, inline, without a metadata block. This OR `script_path`, never both.",
      ),
    /**
     * The second body source: a file already on disk,
     * usually the draft just run. When the file carries a metadata block **the block is dropped** - the metadata is decided by this call fields,
     * because what the user approved is those fields, not the copy inside the file.
     */
    script_path: z
      .string()
      .min(1)
      .optional()
      .describe(
        "A file holding the script body, usually a draft a result named. This OR `script`, never both.",
      ),
    // The scope is stated by the **model**, not guessed by the system - no default, a judgment every time. Neutral criteria: does the script
    // reference things in this repository? Yes -> project, no -> global.
    scope: SavedWorkflowScopeSchema.describe(
      '"project" when the script depends on this repository; "global" when it depends on nothing in it. Required, no default.',
    ),
    /**
     * Provenance (docs/dynamic-workflow/launch.md "`SaveWorkflow`"): which run this definition was distilled from.
     * **Not a third body source** - the body still comes only from `script` / `script_path`, and the handler never reads it.
     * Its only job is to let that run completion card recognize it has been saved
     * （docs/dynamic-workflow/transcript-and-notifications.md「Which workflow a run is saved as」），
     * and it is the **only** persistent link between the definition the model saved and that run: the name is newly minted by the model, the script generalized and rewritten,
     * and neither links back.
     */
    run_id: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Provenance only: the id of the run this workflow was distilled from, when saving a workflow that just ran. Pass it whenever you know it; it does not change what is saved.",
      ),
    // ----- the three fields below are parse-backfilled by `resolveInput`; the model does not fill them -----
    // They are **the facts the confirmation window shows**: which file this save lands in, whether it is an overwrite, whether it shadows the other tier.
    // They take the input rather than display because the input channel is a schema-free pass-through on every client version, so old desktop and
    // legacy v3 see the full content too.
    /** Parse backfill: the file landing spot. */
    path: z.string().min(1).optional(),
    /** Parse backfill: the target already exists; what is approved this time is an **overwrite**. */
    overwrite: z.boolean().optional(),
    /** Parse backfill: the other tier already holds a same-name definition (the shadowing fact, for the confirmation window). Absent = no same name. */
    shadowing: SavedWorkflowShadowingSchema.optional(),
  })
  .strict();

export type SaveWorkflowInput = z.infer<typeof SaveWorkflowInputSchema>;

export const SaveWorkflowInputJsonSchema = toToolJsonSchema(SaveWorkflowInputSchema);

/**
 * The output shares one schema with the CreateWorkflow diagnostic shape: the two tools run the **same** type checker,
 * and showing the model two different diagnostic shapes would only teach it two parses.
 *
 * `overwritten` appears only when a file was really written - a diagnostics-only result has no "was it overwritten" to speak of, and a
 * `false` would make the model think the write succeeded.
 */
export const SaveWorkflowOutputSchema = z
  .object({
    diagnostics: z.array(CreateWorkflowDiagnosticSchema),
    ok: z.boolean(),
    response: z.string(),
    name: z.string().min(1),
    scope: SavedWorkflowScopeSchema,
    /** The file landing spot (when not written, where it **should have** been written, so the model can state the error clearly). */
    path: z.string().min(1),
    overwritten: z.boolean().optional(),
  })
  .strict();

export type SaveWorkflowOutput = z.infer<typeof SaveWorkflowOutputSchema>;

export const SaveWorkflowOutputJsonSchema = toToolJsonSchema(SaveWorkflowOutputSchema);
