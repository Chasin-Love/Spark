// ============================================================
// ListWorkflowRuns Tool - enumerate workflow runs by project (cwd), including cross-session history
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";

export const LIST_WORKFLOW_RUNS_TOOL_NAME = "ListWorkflowRuns";

/**
 * The run lifecycle vocabulary. Literally the same set as `DynamicWorkflowRunLifecycleStatus` (port side), but re-declared
 * here as a zod enum: a schema is a **runtime** validation surface, and a type-only union is of no use here.
 * Once the two fork, the symptom is the tool rejecting a legal status the model passed down - which is why the port-side comment points back here.
 */
export const WORKFLOW_RUN_LIFECYCLE_STATUSES = [
  "completed",
  "errored",
  "pending",
  "running",
  "stopped",
] as const;

/** The `stopped` reason (the zod face of the port `DynamicWorkflowRunStopReason`). */
export const WORKFLOW_RUN_STOP_REASONS = [
  "user",
  "model",
  "provider",
  "interrupted",
  "superseded",
] as const;

/** The bounds and default of limit. 50 is the cap at which "runs are a low-cardinality entity" needs no cursor pagination. */
export const LIST_WORKFLOW_RUNS_MIN_LIMIT = 1;
export const LIST_WORKFLOW_RUNS_MAX_LIMIT = 50;
export const LIST_WORKFLOW_RUNS_DEFAULT_LIMIT = 20;

export const ListWorkflowRunsInputSchema = z
  .object({
    limit: clampedLimit().describe(
      `Maximum number of runs to return (${LIST_WORKFLOW_RUNS_MIN_LIMIT}-${LIST_WORKFLOW_RUNS_MAX_LIMIT}, default ${LIST_WORKFLOW_RUNS_DEFAULT_LIMIT}). Most recently updated runs come first.`,
    ),
    statuses: z
      .array(z.enum(WORKFLOW_RUN_LIFECYCLE_STATUSES))
      .optional()
      .describe(
        "Optional status filter. Omit to see every run in this project. Pass [\"running\", \"pending\"] to see only what is still in flight.",
      ),
  })
  // Deliberately no cwd input: the tool always queries the current session working directory (the model has no right to scan across projects, which is also
  // the precondition for `sideEffectScope: "none"` to hold). .strict() makes "passing one extra cwd" a visible error.
  .strict();

export type ListWorkflowRunsInput = z.infer<typeof ListWorkflowRunsInputSchema>;

export const ListWorkflowRunsInputJsonSchema = toToolJsonSchema(ListWorkflowRunsInputSchema);

/**
 * The **shared section** of list and detail (the schema face of the port-side `DynamicWorkflowRunSummary`).
 *
 * Why one shared field bag rather than two independently evolving field tables: the same run showing a different
 * name or ownership in the list and in the detail is the class of inconsistency hardest for a test to catch and most directly damaging to trust. The bag sits on the **list** side,
 * because the list is the shallowest projection of this section; the detail extends from it.
 */
export const WorkflowRunSummarySchema = z.object({
  runId: z.string().min(1),
  /** The cooked display label (name -> script first line -> runId, derived service-side). */
  label: z.string(),
  /** `"name"` = a user-given name; `"script"` = derived from the script at read time (with a runId fallback). */
  labelSource: z.enum(["name", "script"]),
  status: z.enum(WORKFLOW_RUN_LIFECYCLE_STATUSES),
  /** Present only on `status === "stopped"`. */
  stopReason: z.enum(WORKFLOW_RUN_STOP_REASONS).optional(),
  /** Which run this run was revised from (`dwf_run.resumed_from`); absent when not a revision. */
  resumedFrom: z.string().min(1).optional(),
  /** Which revision stopped and replaced this run (the settlement bag of `stopped(superseded)`); absent when not replaced. */
  supersededBy: z.string().min(1).optional(),
  ownedByThisSession: z.boolean(),
  /** The "this session cannot confirm it is still alive" mark, present only when true. Never a state rewrite. */
  possiblyInterrupted: z.boolean().optional(),
  /** epoch ms (the journal time_created / time_updated). */
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const ListWorkflowRunsRunSchema = WorkflowRunSummarySchema.extend({
  spentTokens: z.number(),
}).strict();

export type ListWorkflowRunsRun = z.infer<typeof ListWorkflowRunsRunSchema>;

export const ListWorkflowRunsOutputSchema = z
  .object({
    runs: z.array(ListWorkflowRunsRunSchema),
    /** More runs did not fit this page (probed by limit+1). Present only when true. */
    truncated: z.boolean().optional(),
  })
  .strict();

export type ListWorkflowRunsOutput = z.infer<typeof ListWorkflowRunsOutputSchema>;

export const ListWorkflowRunsOutputJsonSchema = toToolJsonSchema(ListWorkflowRunsOutputSchema);

/**
 * limit is **clamped**, not rejected: a read-only enumeration has no reason to turn an out-of-range number into a tool error the model must recover from;
 * `limit` defaults to 20 and clamps to [1, 50].
 *
 * The clamp lives in preprocess rather than the handler, so two things hold at once: the JSON schema still projects from the inner
 * schema (`type: integer` + minimum/maximum/default, the bounds visible to the model), while a runtime out-of-range value is
 * folded inside. A `Math.min/max` written in the handler would be pre-rejected by this schema own min/max - dead code that never runs.
 * Semantic coercion through preprocess is the standing convention (task-output semanticBoolean, bash
 * timeout）。
 */
function clampedLimit() {
  // default and optional wrap the outside of preprocess: the field may be omitted (kept out of required), and the default applies when omitted.
  return z
    .preprocess((value) => {
      if (typeof value !== "number" || !Number.isFinite(value)) return value;
      return Math.min(
        LIST_WORKFLOW_RUNS_MAX_LIMIT,
        Math.max(LIST_WORKFLOW_RUNS_MIN_LIMIT, Math.trunc(value)),
      );
    }, z.number().int().min(LIST_WORKFLOW_RUNS_MIN_LIMIT).max(LIST_WORKFLOW_RUNS_MAX_LIMIT))
    .default(LIST_WORKFLOW_RUNS_DEFAULT_LIMIT)
    .optional();
}
