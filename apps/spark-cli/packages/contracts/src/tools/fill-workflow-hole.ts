// ============================================================
// FillWorkflowHole Tool - fill in the function body of a hole waiting for code
// ============================================================
// docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"; engine side see
// apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Holes", port method
// `DynamicWorkflowRunPort.fillHole`（interfaces/dynamic-workflow-run.port.ts）。
//
// Why it and AmendWorkflow are two tools: a fill **starts nothing** - the run keeps its id, journal and subagents,
// and only grows the passage the model wrote at the hole site. The output shares one shape with CreateWorkflow / AmendWorkflow, so a valid
// script display payload rides the tool line the way a launch does, and the run card takes the latest one under its run id.

import { z } from "zod";
import { CreateWorkflowOutputJsonSchema, CreateWorkflowOutputSchema } from "./create-workflow.js";
import { toToolJsonSchema } from "./json-schema.js";

export const FILL_WORKFLOW_HOLE_TOOL_NAME = "FillWorkflowHole";

/**
 * The violation note for "give exactly one function-body source". Same place and same tone as `CREATE_WORKFLOW_SOURCE_CONFLICT_ERROR`;
 * unlike AmendWorkflow, giving neither here is **also** a violation - there is no function body to inherit.
 */
export const FILL_WORKFLOW_HOLE_SOURCE_ERROR =
  "Provide exactly one body source: `script` for the hole's statements written inline, or `path` for a file holding them (usually the fill file a rejected attempt was saved to). Passing both, or neither, is ambiguous.";

/**
 * The model-facing input. `hole` is not here - that is a fact resolveInput backfills (below), and the model JSON schema does not list it.
 */
const FillWorkflowHoleModelInputSchema = z.object({
  run_id: z
    .string()
    .min(1)
    .describe("ID of the run that is waiting at the hole (from the hole notification)."),
  hole_id: z
    .string()
    .min(1)
    .describe(
      "The hole's site id from the notification or from GetWorkflowRun's holes, e.g. `hole#21b40fca`.",
    ),
  /**
   * The function body is **statements only**: no `hole(...)` call, no arrow, none of the script around it. The tool splices it into the run archived
   * script as the hole function body and compiles the whole again (docs/dynamic-workflow/launch.md "Input and output").
   */
  script: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The body: only the statements of the hole's function, inline. This OR `path`, never both. It is compiled where the hole stands and sees every binding declared before it; it must return the hole's type.",
    ),
  /**
   * The return trip of a rejected attempt ("The fill file"): an inline submission is written to the fill file, diagnostics carry that file line numbers,
   * and next time the model edits one line and hands the same path back.
   */
  path: z
    .string()
    .min(1)
    .optional()
    .describe(
      "A file holding those statements — usually the fill file named by a rejected attempt, edited in place. This OR `script`, never both.",
    ),
});

/**
 * The hole fact resolveInput backfills (docs/dynamic-workflow/launch.md "Approval").
 *
 * Both the permission judgment (this-session runs are confirmation-free) and the confirmation window (the hole name and type, the draft path) read it, and both sit
 * before the handler and must be synchronous - so resolveInput (async, the one port read in the whole flow) computes it into the input.
 * Normalization **overwrites unconditionally**: a model forging it is void (the same precedent as AmendWorkflow `predecessor`).
 *
 * `owned_by_this_session` is folded into the second condition of the amend rule: the run belongs to this session **and** was not stopped by the user own hand.
 * A user-stopped run cannot still be waiting at a hole, so in practice this bit is false only on ownership.
 */
export const FillWorkflowHoleHoleSchema = z
  .object({
    /** The hole literal name (the "how to group" of `hole<T>("how to group", …)`). */
    name: z.string().min(1),
    /** The hole type argument verbatim (`Verdict`, `string[]`), as the script wrote it. */
    type: z.string().min(1),
    /** The run draft file (absolute path); absent when the run never recorded one. */
    draft_path: z.string().min(1).optional(),
    /** The line number of the hole call in the draft (1-based); absent when unreadable. */
    line: z.number().int().positive().optional(),
    owned_by_this_session: z.boolean(),
  })
  .strict();

export type FillWorkflowHoleHole = z.infer<typeof FillWorkflowHoleHoleSchema>;

/**
 * "This run belongs to this session and was not stopped by the user own hand" - the confirmation-free owner rule
 * (docs/dynamic-workflow/launch.md "Approval", reading the entry on amending runs of this session).
 *
 * The same argument as `isAmendWorkflowOwnedPredecessor`: living in the contract, the permission service and the handler read one predicate.
 * Takes `unknown`: the permission service gets the not-yet-parsed tool input, the handler gets the parsed fact block.
 */
export function isFillWorkflowHoleOwnedRun(hole: unknown): boolean {
  if (!hole || typeof hole !== "object") return false;
  return (hole as Record<string, unknown>).owned_by_this_session === true;
}

/**
 * Runtime input: the model-facing keys + the backfilled `hole`. `.strict()`: any old spelling is a visible error here.
 * After normalization `script` (the function-body bytes) and `path` may both be present - a `path` submission is read into `script`, the path kept as
 * provenance, the same "read once, read only once" discipline as AmendWorkflow.
 */
export const FillWorkflowHoleInputSchema = FillWorkflowHoleModelInputSchema.extend({
  hole: FillWorkflowHoleHoleSchema.optional(),
}).strict();

export type FillWorkflowHoleInput = z.infer<typeof FillWorkflowHoleInputSchema>;

/** The JSON schema handed to the model: no `hole`. */
export const FillWorkflowHoleInputJsonSchema = toToolJsonSchema(
  FillWorkflowHoleModelInputSchema.strict(),
);

/**
 * The output **is** `CreateWorkflowOutput` (the same schema object, not a copy): the display payload is therefore protocol-identical
 * to a launch line, and the UI CreateWorkflow row renderer picks this tool rows by tool name. A fill starts nothing, so
 * `status: "backgrounded"` and `backgroundTaskId` are forever absent here.
 */
export const FillWorkflowHoleOutputSchema = CreateWorkflowOutputSchema;
export type FillWorkflowHoleOutput = z.infer<typeof FillWorkflowHoleOutputSchema>;
export const FillWorkflowHoleOutputJsonSchema = CreateWorkflowOutputJsonSchema;
