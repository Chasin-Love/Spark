import { z } from "zod";

import {
  CREATE_WORKFLOW_DISPLAY_MAX_DIAGNOSTICS,
  createWorkflowToolResultDisplayDiagnosticSchema,
} from "./create-workflow.js";
import {
  GET_WORKFLOW_RUN_ROSTER_LIMITS,
  GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS,
  GetWorkflowRunActorSchema,
  GetWorkflowRunHealthSchema,
  GetWorkflowRunPhaseSchema,
  GetWorkflowRunSubagentLastToolSchema,
  GetWorkflowRunUsageSchema,
} from "./get-workflow-run.js";
import {
  ListWorkflowRunsRunSchema,
  WORKFLOW_RUN_LIFECYCLE_STATUSES,
  WORKFLOW_RUN_STOP_REASONS,
} from "./list-workflow-runs.js";

/**
 * The result-card display payloads of the observation-class workflow tools (GetWorkflowRun / ListWorkflowRuns / EvalWorkflowSnippet /
 * ListSavedWorkflows / ListModels).
 *
 * The length-cap constants correspond one-to-one with the construction side (core workflow-observation-display.ts): display does not pass through the
 * result budget, so text fields and array lengths must be capped independently before entering live events and persisted metadata,
 * and the construction side marks the overflow truncated.
 */
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_ENTRIES = 40;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_CHARS = 1_024;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_ACTORS = 32;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_RESULT_CHARS = 4_000;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_META_CHARS = 2_048;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_RUNS = 50;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_ARGS = 32;
/** How many model rows a catalog card draws at most (the overflow is sliced and marked truncated by the construction side). */
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_MODELS = 100;
/** The bound of a situation section on a card, same value as the tool side ({@link GET_WORKFLOW_RUN_ROSTER_LIMITS}). */
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_PHASES = GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhases;
export const WORKFLOW_OBSERVATION_DISPLAY_MAX_SUBAGENTS =
  GET_WORKFLOW_RUN_ROSTER_LIMITS.maxSubagents;

/**
 * One subagent on a card. Deliberately a **flat row** rather than the nested shape of the tool output: the card draws one line,
 * and the few things in `currentAsk` (sent to do what, which round, which tool touched last) are the back half of that line,
 * One more nesting layer would only make the renderer destructure and reassemble.
 *
 * The enumeration set is **verbatim-identical and closed** with the tool side: a consuming bundle rejects an unknown enum value (it once took a whole
 * subscription down), so these two places always change together.
 */
export const getWorkflowRunToolResultDisplaySubagentSchema = z
  .object({
    siteId: z.string().min(1),
    ordinal: z.number().int().nonnegative(),
    name: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxActorNameLength).optional(),
    state: z.enum(["idle", "executing", "waiting", "parked", "done", "failed", "unfinished"]),
    phaseName: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhaseNameLength).optional(),
    /** The current ask task summary and progress reading (absent = unknown, never 0). */
    instructionsHead: z
      .string()
      .max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxInstructionsHeadLength)
      .optional(),
    startedAt: z.number().optional(),
    turn: z.number().int().nonnegative().optional(),
    toolCalls: z.number().int().nonnegative().optional(),
    lastTool: GetWorkflowRunSubagentLastToolSchema.optional(),
    /** What it is waiting for (the reason text does not go on the card: the card only needs "waiting for a slot" vs "backing off", and for how long). */
    waitCause: z.enum(["slot", "backoff"]).optional(),
    retryAfterMs: z.number().nonnegative().optional(),
    waitSince: z.number().optional(),
    parkedOn: z.string().optional(),
    stepsSettled: z.number().int().nonnegative(),
    stepsFailed: z.number().int().nonnegative(),
    tokens: z.number().int().nonnegative(),
    lastProgressAt: z.number().optional(),
  })
  .strict();

export const getWorkflowRunToolResultDisplayLogEntrySchema = z
  .object({
    sequence: z.number(),
    message: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_CHARS),
    // The moment the event landed in the journal (epoch ms), same source as the tool output `logTail[].at`; the card age is computed
    // against `generatedAt`. Optional: payloads predating the situation section did not have it; kept optional in sync with the shared side.
    at: z.number().optional(),
  })
  .strict();

/**
 * A structured failure on a tool card: **only code and message**, deliberately not reusing the tool output
 * `GetWorkflowRunErrorSchema`。
 *
 * shape. The two channels have different readers: the output is read by the model, which needs `providerStop` to know what to fix; display is
 * read by the renderer, which strictly validates every frame against the mirror schema in packages/shared. Reuse would let
 * display grow fields with the output, and the moment the mirror lags, the whole row is rejected and session restore goes fail-closed.
 * This definition is the other side of that mirror; the two stay field-for-field in sync.
 */
export const getWorkflowRunToolResultDisplayErrorSchema = z
  .object({
    code: z.string(),
    message: z.string(),
  })
  .strict();

/**
 * The GetWorkflowRun result-card payload. Budget / actor reuse the tool output schema directly (plain small values or already-bounded
 * small structures); errors take the display-only schema above; logTail and result are capped independently on the display side -
 * the output side 2048 chars/entry and the artifact serialization cap belong to the model channel, and the two bounds never substitute for each other.
 */
export const getWorkflowRunToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("get_workflow_run"),
    runId: z.string().min(1),
    label: z.string(),
    status: z.enum(WORKFLOW_RUN_LIFECYCLE_STATUSES),
    /** Present only on `status === "stopped"`. */
    stopReason: z.enum(WORKFLOW_RUN_STOP_REASONS).optional(),
    possiblyInterrupted: z.boolean().optional(),
    /**
     * The situation section: the one-line summary, the snapshot moment, the phase table, the roster, the health.
     *
     * All five fields **fully optional**, although the construction side fills them every time. The reason is **transcripts already in the store**:
     * `get_workflow_run` payloads persisted before the situation section shipped have none of these keys, and the display schema is
     * strict - making them required would fail-validate this whole card on every historical session opened after the upgrade,
     * degrading it to plain text. The text fallback targets only old rows with **no payload at all**, not ones with a payload.
     *
     * `generatedAt` is the baseline of every "how long ago" on the card: it must be computed against the snapshot moment, not the render-time
     * `Date.now()` - when a three-day-old transcript is reopened, the card ages are still the ages of that moment.
     */
    summary: z.string().max(GET_WORKFLOW_RUN_SUMMARY_MAX_CHARS).optional(),
    generatedAt: z.number().optional(),
    usage: GetWorkflowRunUsageSchema,
    phases: z
      .array(GetWorkflowRunPhaseSchema)
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_PHASES)
      .optional(),
    subagents: z
      .array(getWorkflowRunToolResultDisplaySubagentSchema)
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_SUBAGENTS)
      .optional(),
    health: GetWorkflowRunHealthSchema.optional(),
    actors: z.array(GetWorkflowRunActorSchema).max(WORKFLOW_OBSERVATION_DISPLAY_MAX_ACTORS),
    logTail: z
      .array(getWorkflowRunToolResultDisplayLogEntrySchema)
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_ENTRIES),
    result: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_RESULT_CHARS).optional(),
    error: getWorkflowRunToolResultDisplayErrorSchema.optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

/** The ListWorkflowRuns result-card payload: run rows reuse the output schema directly (limit already capped at 50). */
export const listWorkflowRunsToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("list_workflow_runs"),
    runs: z.array(ListWorkflowRunsRunSchema).max(WORKFLOW_OBSERVATION_DISPLAY_MAX_RUNS),
    truncated: z.boolean().optional(),
  })
  .strict();

/**
 * The EvalWorkflowSnippet result-card payload. Diagnostics reuse the create_workflow display diagnostic schema
 * (same TS diagnostic shape, same length cap); logs take the tail, response is capped independently.
 */
export const evalWorkflowSnippetToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("eval_workflow_snippet"),
    ok: z.boolean(),
    diagnostics: z
      .array(createWorkflowToolResultDisplayDiagnosticSchema)
      .max(CREATE_WORKFLOW_DISPLAY_MAX_DIAGNOSTICS),
    logs: z
      .array(z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_CHARS))
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_ENTRIES),
    response: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_RESULT_CHARS),
    durationMs: z.number().int().nonnegative(),
    truncated: z.boolean().optional(),
  })
  .strict();

/**
 * The ListSavedWorkflows result-card payload. Root cause: on the v4 wire output.text is a formatModelContent
 * XML-style projection, and the UI-side JSON probe never hits (it falls into the raw JSON fallback card) - a structured list must take
 * this display channel. description / whenToUse are capped independently; args keep only names (declaration details belong to the confirmation window).
 */
export const savedWorkflowListToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("saved_workflow_list"),
    workflows: z
      .array(
        z
          .object({
            name: z.string().min(1),
            description: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_META_CHARS).optional(),
            whenToUse: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_META_CHARS).optional(),
            scope: z.string(),
            path: z.string().min(1),
            argNames: z.array(z.string()).max(WORKFLOW_OBSERVATION_DISPLAY_MAX_ARGS),
          })
          .strict(),
      )
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_RUNS),
    invalid: z
      .array(
        z
          .object({
            path: z.string().min(1),
            reason: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_LOG_CHARS).optional(),
          })
          .strict(),
      )
      .optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

/**
 * The ListModels result-card payload. Same root cause as saved_workflow_list: on the v4 wire output.text is the
 * formatModelContent `<models>` projection, and the UI-side JSON probe never hits - a structured catalog can only take this channel.
 *
 * The fields are the tool output itself (the three things the read side draws - "which exist, where from, which is current" - are all in it),
 * plus one truncated. providerLabel / disabledReason are free text from the registry, and display does not pass the result
 * budget, so they must be capped here independently; the rest are short ids and small values, passed through as-is.
 */
export const listModelsToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("list_models"),
    /** The session current model (canonical form); absent when no catalog entry matches. */
    current: z.string().optional(),
    models: z
      .array(
        z
          .object({
            id: z.string().min(1),
            providerId: z.string().min(1),
            modelId: z.string().min(1),
            providerLabel: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_META_CHARS).optional(),
            reasoningLevels: z.array(z.string()),
            defaultReasoningLevel: z.string().optional(),
            contextWindow: z.number().optional(),
            disabledReason: z.string().max(WORKFLOW_OBSERVATION_DISPLAY_MAX_META_CHARS).optional(),
          })
          .strict(),
      )
      .max(WORKFLOW_OBSERVATION_DISPLAY_MAX_MODELS),
    truncated: z.boolean().optional(),
  })
  .strict();

export type GetWorkflowRunToolResultDisplayPayload = z.infer<
  typeof getWorkflowRunToolResultDisplayPayloadSchema
>;
export type ListWorkflowRunsToolResultDisplayPayload = z.infer<
  typeof listWorkflowRunsToolResultDisplayPayloadSchema
>;
export type EvalWorkflowSnippetToolResultDisplayPayload = z.infer<
  typeof evalWorkflowSnippetToolResultDisplayPayloadSchema
>;
export type SavedWorkflowListToolResultDisplayPayload = z.infer<
  typeof savedWorkflowListToolResultDisplayPayloadSchema
>;
export type ListModelsToolResultDisplayPayload = z.infer<
  typeof listModelsToolResultDisplayPayloadSchema
>;

/**
 * The ResumeWorkflowRun result-card payload.
 *
 * Deliberately minimal `{runId}`: all a resume card needs to say is "which run continues in the background" - the response guidance copy is
 * model-channel wording, the UI has its own localized vocabulary, and extra fields only add wire bytes with no consumer. The construction side
 * safeParse of the output schema returns undefined on failure (the text fallback), same skeleton as the four constructors above.
 */
export const resumeWorkflowRunToolResultDisplayPayloadSchema = z
  .object({
    kind: z.literal("resume_workflow_run"),
    runId: z.string().min(1),
  })
  .strict();
export type ResumeWorkflowRunToolResultDisplayPayload = z.infer<
  typeof resumeWorkflowRunToolResultDisplayPayloadSchema
>;
