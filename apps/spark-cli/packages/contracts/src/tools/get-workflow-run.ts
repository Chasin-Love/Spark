// ============================================================
// GetWorkflowRun Tool - adaptive detail of one workflow run (progress summary / artifacts / failure)
// ============================================================

import { z } from "zod";
import { toToolJsonSchema } from "./json-schema.js";
import {
  GET_WORKFLOW_RUN_ROSTER_LIMITS,
  GetWorkflowRunHealthSchema,
  GetWorkflowRunPhaseSchema,
  GetWorkflowRunSubagentSchema,
} from "./get-workflow-run-roster.js";
import { WorkflowRunSummarySchema } from "./list-workflow-runs.js";

// The situation-section schema (phases / subagents / health) lives in get-workflow-run-roster.ts, re-exported here as-is
// to keep the `@spark/contracts` import path unchanged.
export * from "./get-workflow-run-roster.js";

export const GET_WORKFLOW_RUN_TOOL_NAME = "GetWorkflowRun";

export const GetWorkflowRunInputSchema = z
  .object({
    // snake_case follows TaskOutput `task_id`: in the model eyes these two keys are the same family of run/task identifiers,
    // and a naming-style fork would only make it guess between the two tools.
    run_id: z
      .string()
      .min(1)
      .describe("The workflow run ID to inspect (as returned by CreateWorkflow or ListWorkflowRuns)"),
  })
  .strict();

export type GetWorkflowRunInput = z.infer<typeof GetWorkflowRunInputSchema>;

export const GetWorkflowRunInputJsonSchema = toToolJsonSchema(GetWorkflowRunInputSchema);

/**
 * The run progress and usage (the observation surface, no caps anywhere). `nodesObserved` is **the row count of persisted nodes** (the sum of three states),
 * never posing as "total steps": a dynamic workflow has no static total, and `queued` exists only in the event phase, never persisted.
 */
export const GetWorkflowRunUsageSchema = z
  .object({
    spentTokens: z.number(),
    nodesObserved: z.number(),
    nodesRunning: z.number(),
    nodesCompleted: z.number(),
    nodesFailed: z.number(),
  })
  .strict();

/** One actor site instance. `persona` deliberately absent: a whole system prompt is a naturally unbounded field. */
export const GetWorkflowRunActorSchema = z
  .object({
    siteId: z.string(),
    ordinal: z.number(),
    name: z.string().optional(),
  })
  .strict();

/**
 * One `log()` narrative. `at` is the moment this event landed in the journal (`dwf_event.time_created`); the model side renders
 * "how long ago" from it. On an old journal without this column it is absent, and such a row carries no age prefix - **never** fall back to the read-time
 * `Date.now()`, which would label a week-old narrative "just now".
 */
export const GetWorkflowRunLogEntrySchema = z
  .object({
    sequence: z.number(),
    message: z.string(),
    at: z.number().optional(),
  })
  .strict();

/**
 * An escalation question currently parked, waiting for the main agent answer.
 *
 * This is the **query fallback** after an escalation notification is dropped, and the model-side only discovery surface: `ResolveWorkflowQuestion` accepts only
 * `qid`, and a notification has two known drop paths (stale branch generation / shutdown). `askedAt` lets the model
 * see "how long this question has been waiting" - no timeout covers for it.
 */
export const GetWorkflowRunPendingQuestionSchema = z
  .object({
    qid: z.string(),
    /** The asking actor, in `site@ordinal` form. */
    actor: z.string(),
    /** The actor human-readable name; absent for an anonymous actor (the read side decides how to render "unnamed"). */
    actorName: z.string().optional(),
    question: z.string(),
    context: z.string().optional(),
    /** The asking moment (epoch ms, the same ruler as createdAt / updatedAt). */
    askedAt: z.number(),
  })
  .strict();

/** The upper bound of `holes`, same value as the display contract hole bound (docs/dynamic-workflow/presentation.md). */
export const GET_WORKFLOW_RUN_MAX_HOLES = 32;

/**
 * One hole (docs/dynamic-workflow/authoring.md "Holes"). A `waiting` one waits for the main agent to fill its function body with
 * `FillWorkflowHole`; a `filled` one is already filled; `since` / `filledAt` share the createdAt ruler.
 * Like escalation questions, this is the model-side only discovery surface after a notification is lost.
 */
export const GetWorkflowRunHoleSchema = z
  .object({
    /** The hole site id (`hole#21b40fca`, the name key); `FillWorkflowHole` `hole_id` is exactly it. */
    siteId: z.string(),
    ordinal: z.number(),
    /** The hole literal name. */
    name: z.string(),
    /** The type argument verbatim (`Verdict`). */
    type: z.string(),
    state: z.enum(["waiting", "filled"]),
    /** The arrival moment (epoch ms); present on `waiting`. */
    since: z.number().optional(),
    /** The fill moment (epoch ms); present on `filled`. */
    filledAt: z.number().optional(),
    /** The session that filled it. */
    filledBy: z.string().optional(),
  })
  .strict();

export type GetWorkflowRunHole = z.infer<typeof GetWorkflowRunHoleSchema>;

/**
 * A **user-facing artifact**: output the script publishes for the user to see
 * via `artifact.*`, already sitting in front of the user as a card.
 *
 * Note on terminology: it and the `result` on this tool output (the script top-level return value, also called artifact inside the engine) are **two different
 * things**. The model-side usage differs too: `result` is content to paraphrase; an artifact is something to **cite**
 * by title.
 *
 * Deliberately **without `uri`**: the model cannot read the tool-artifact store. Fields take the **latest version** values (`version` is the version
 * number; historical-version metadata lives on the UI side panel).
 */
export const GetWorkflowRunArtifactSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["file", "markdown", "chart", "table", "metrics", "board"]),
    /** The card title; absent when the script gave none (the facade default title is the id). */
    title: z.string().optional(),
    /** The latest version number. */
    version: z.number(),
    /** The content-artifact MIME; absent for a predeclared board. */
    contentType: z.string().optional(),
    /** The byte size of the content-artifact latest version; absent for a predeclared board. */
    bytes: z.number().optional(),
    /** The content-artifact workspace origin (the bytes are already copied into the store; this is only "where it came from"). */
    sourcePath: z.string().optional(),
    /** The number of `report` labels a predeclared board received; always 0 for a content artifact. */
    itemCount: z.number(),
    /** The run deliverable (at most one), listed first. */
    primary: z.literal(true).optional(),
  })
  .strict();

/** A structured failure. `code` is the stable discriminator - the model must be able to tell "the process died" from "the script truly failed". */
export const GetWorkflowRunErrorSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    /** Present only on `code === "ProviderStop"`. */
    providerStop: z
      .object({
        kind: z.enum([
          "auth",
          "not_configured",
          "model_unavailable",
          "invalid_request",
          "quota",
          "other",
        ]),
        reason: z.string(),
        providerId: z.string().optional(),
        providerLabel: z.string().optional(),
        modelId: z.string().optional(),
        providerCode: z.string().optional(),
        subagent: z.string().optional(),
        subagentName: z.string().optional(),
        phase: z.string().optional(),
        rawMessage: z.string().optional(),
        resetAt: z.number().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The character bound of `summary`. A one-sentence budget: what exceeds it is not a summary but another report. */
export const GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS = 400;

export const GetWorkflowRunOutputSchema = WorkflowRunSummarySchema.extend({
  /**
   * The one-sentence situation: status + how long it has run / been over + phase position + step count with in-flight breakdown + pending questions + last progress.
   * Assembled **deterministically** by the handler from the structured fields below (no model involved), so the same snapshot always yields
   * the same sentence; bounded by {@link GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS}, dropping tail clauses whole when over.
   */
  summary: z.string().max(GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS),
  /**
   * The moment this snapshot was read out (epoch ms). Every "how long ago" on the model face is computed against it -
   * one ruler per output is what makes two ages comparable. `formatModelContent` takes a single argument (the core ToolEntry
   * contract), so reading the clock can only happen inside the handler, the result carried along with the output; the formatter is therefore
   * a pure `(output) => text` function that can be pinned verbatim.
   */
  generatedAt: z.number(),
  usage: GetWorkflowRunUsageSchema,
  /**
   * This run own concurrency cap (subagents in flight at once), **present only when below the current ceiling**: a run on the ceiling
   * has nothing to say (same rule as pendingQuestions "absent when none"). This is the value AmendWorkflow inherits when it omits `max_concurrency` -
   * the model learns from it what a revision would inherit.
   */
  maxConcurrency: z.number().int().positive().optional(),
  /**
   * Which model this run subagents run on, canonical `providerId/modelId[$reasoningLevel]`, **present only when set**:
   * a run following the session model has nothing to say (same "absent when none" rule as `maxConcurrency`).
   * This is the value AmendWorkflow inherits when it omits `subagent_model`.
   */
  subagentModel: z.string().optional(),
  /**
   * The models this run script names: the verbatim script-written names -> canonical form, **present only when the script names models**.
   * Same-named models in AmendWorkflow inherit these bindings.
   */
  modelBindings: z.record(z.string(), z.string()).optional(),
  /**
   * This run script file, **already written the way the model face should see it** (workspace-relative under the session working directory,
   * absolute otherwise). **Present only when this run recorded a file**
   * (same "absent when none" rule as `subagentModel`): a project whose draft would not write, or a run launched before this feature,
   * has nothing to say. When present it is the `path` the next `AmendWorkflow` should pass.
   */
  scriptPath: z.string().optional(),
  actors: z.array(GetWorkflowRunActorSchema),
  /** The tail of `log()` events, in time order (ascending sequence). An empty array when there are no log events. */
  logTail: z.array(GetWorkflowRunLogEntrySchema),
  /**
   * The phase table: declared phases in declaration order, followed by the "entered but undeclared" ones. **Absent entirely when the script declares no phase
   * and none was ever entered** - such a run has no such thing as phases, and an empty array would read as "the phase table is empty".
   */
  phases: z.array(GetWorkflowRunPhaseSchema).max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhases).optional(),
  /**
   * The subagent roster, in minting order. **Always present**; a run with no actor is an empty array: unlike `phases`,
   * "how many subagents does this run have" is always an answerable question, and 0 is that answer.
   *
   * Deliberately not merged with the parallel `actors`: that is a constant identity table, while every item here is a read-time snapshot.
   */
  subagents: z.array(GetWorkflowRunSubagentSchema).max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxSubagents),
  /** The roster was cut at this bound. Absent when not (same `truncated` family: no `false` written). */
  subagentsTruncated: z.literal(true).optional(),
  /** Whether the run as a whole is still moving. Always present. */
  health: GetWorkflowRunHealthSchema,
  /**
   * The script top-level return value, **already serialized to text** (a string as-is, everything else pretty JSON). Present only on a completed
   * run; an `undefined` artifact means the field absent entirely.
   *
   * Why a string and not the raw value: model-facing serialization has exactly one implementation in core
   * (`serializeWorkflowArtifact`, shared by the completion notification and TaskOutput). Letting the raw value through would allow "the same
   * run artifact looking different in the notification and in this tool".
   */
  result: z.string().optional(),
  /** Always present on errored; on stopped only for provider / interrupted. The code passes through verbatim, never folded. */
  error: GetWorkflowRunErrorSchema.optional(),
  /**
   * Escalation questions still owed an answer, in asking order. **Absent entirely when zero** (same rule as the port projection: no empty array):
   * the read side makes the whole pending section vanish rather than rendering an empty section.
   */
  pendingQuestions: z.array(GetWorkflowRunPendingQuestionSchema).optional(),
  /**
   * This run holes (docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool"; engine doc
   * "The run snapshot"): every one ever reached, `waiting` ones waiting for the main agent function body, `filled` ones already filled.
   * Same rule as pendingQuestions: **absent entirely when zero**, bounded at 32; it is the query fallback after a hole notification is lost.
   */
  holes: z.array(GetWorkflowRunHoleSchema).max(GET_WORKFLOW_RUN_MAX_HOLES).optional(),
  /**
   * The user-facing artifacts this run has published, in first-publish order, **attached in any state** (a still-running run may
   * already have delivered its first picture). **Absent entirely when zero**, same rule as pendingQuestions. Bounded at 32
   * (= `ARTIFACT_CAPS.maxArtifactsPerRun`, the most ids one run can hold).
   */
  artifacts: z.array(GetWorkflowRunArtifactSchema).optional(),
}).strict();

export type GetWorkflowRunOutput = z.infer<typeof GetWorkflowRunOutputSchema>;

export const GetWorkflowRunOutputJsonSchema = toToolJsonSchema(GetWorkflowRunOutputSchema);
