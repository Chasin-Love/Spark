// ============================================================
// The GetWorkflowRun **situation section** schema: phases / subagents / health
// ============================================================
// Split out of get-workflow-run.ts for the same reason as the port-side dynamic-workflow-run-roster.port.ts:
// that file was nearing the oxlint max-lines cap, and these three schema groups stand on their own. The public face is unchanged -
// get-workflow-run.ts re-exports every name here in place, and the `@spark/contracts` import paths do not move a character.
//
// Here is the **field-for-field mirror** of the port types (DynamicWorkflowRunPhaseView / ...SubagentView / ...Health),
// plus only the zod bounds. The two sides must stay in sync: the port is the read-side fact, this is the model-side contract, and one missing field means
// one already-retrieved fact never reaches the model.

import { z } from "zod";

/**
 * The bounds of the situation section. Each equals an existing bound; no new set is invented:
 * phase count and phase name follow the reducer `WORKFLOW_RUNS_LIMITS.maxPhases` / `maxPhaseNameLength`;
 * instruction head and tool name/target follow the engine-side `INSTRUCTIONS_HEAD_MAX_CHARS` / `LAST_TOOL_TARGET_MAX_CHARS`.
 */
export const GET_WORKFLOW_RUN_ROSTER_LIMITS = {
  /** The row-count bound of the phase table (same value as the reducer maxPhases). */
  maxPhases: 32,
  maxPhaseNameLength: 128,
  /**
   * The row-count bound of the roster. Deliberately higher than the phase table: a 50-way fan-out is ordinary, and what the reader asks is exactly
   * "who is doing what". Over this bound the whole block is cut, with `subagentsTruncated` saying it was cut -
   * a roster silently missing 18 rows would read as "only 64 subagents".
   */
  maxSubagents: 64,
  maxActorNameLength: 128,
  /** The task summary of one ask (the `instructionsHead` of `node-queued`). */
  maxInstructionsHeadLength: 240,
  maxLastToolNameLength: 64,
  maxLastToolTargetLength: 120,
  /** The free-text reason of `node-waiting` (a one-line provider error in backoff). */
  maxWaitReasonLength: 240,
} as const;

/** The situation of one phase in the situation section (mirror of the port `DynamicWorkflowRunPhaseView`). */
export const GetWorkflowRunPhaseSchema = z
  .object({
    name: z.string().min(1).max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhaseNameLength),
    /** `ahead` = the script declared it but control flow has not arrived; also the only state with `rounds: 0`. */
    state: z.enum(["done", "current", "ahead", "unfinished"]),
    rounds: z.number().int().nonnegative(),
    nodesSettled: z.number().int().nonnegative(),
    nodesRunning: z.number().int().nonnegative(),
    /** The latest enter / leave moment (epoch ms). Absent when the events carry no timestamps; never 0. */
    enteredAt: z.number().optional(),
    exitedAt: z.number().optional(),
  })
  .strict();

/** The most recently observed tool call within one ask. `target` is a clue (path / command head), not the full input. */
export const GetWorkflowRunSubagentLastToolSchema = z
  .object({
    name: z.string().min(1).max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxLastToolNameLength),
    target: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxLastToolTargetLength).optional(),
    at: z.number().optional(),
  })
  .strict();

/**
 * The ask the subagent is running right now. `turn` / `toolCalls` **absent reads "unknown"**, `0` reads
 * "not one tool called yet" - an old journal has no `node-progress`, and the two must be distinguishable.
 */
export const GetWorkflowRunSubagentAskSchema = z
  .object({
    siteId: z.string().min(1),
    ordinal: z.number().int().nonnegative(),
    actorSeq: z.number().int().nonnegative().optional(),
    instructionsHead: z
      .string()
      .max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxInstructionsHeadLength)
      .optional(),
    startedAt: z.number().optional(),
    turn: z.number().int().nonnegative().optional(),
    toolCalls: z.number().int().nonnegative().optional(),
    lastTool: GetWorkflowRunSubagentLastToolSchema.optional(),
  })
  .strict();

/** What the current ask is waiting on. `slot` = waiting on the process-level admission gate; `backoff` = the runner is backing off and retrying. */
export const GetWorkflowRunSubagentWaitSchema = z
  .object({
    cause: z.enum(["slot", "backoff"]),
    reason: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxWaitReasonLength).optional(),
    retryAfterMs: z.number().nonnegative().optional(),
    since: z.number().optional(),
  })
  .strict();

/**
 * One subagent in the roster (mirror of the port `DynamicWorkflowRunSubagentView`).
 *
 * The seven words of `state` are a closed set, read in the order they are written (the port comment has the full decision chain): while the run is alive
 * `parked` -> `waiting` -> `executing` -> `failed` -> `idle`; on a terminal run only
 * `unfinished` → `failed` → `done`。
 */
export const GetWorkflowRunSubagentSchema = z
  .object({
    siteId: z.string().min(1),
    ordinal: z.number().int().nonnegative(),
    name: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxActorNameLength).optional(),
    state: z.enum(["idle", "executing", "waiting", "parked", "done", "failed", "unfinished"]),
    phaseName: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxPhaseNameLength).optional(),
    currentAsk: GetWorkflowRunSubagentAskSchema.optional(),
    wait: GetWorkflowRunSubagentWaitSchema.optional(),
    /** Which question it is parked on; never present on a read where `health.pendingQuestionsKnown` is false. */
    parkedOn: z.string().optional(),
    stepsSettled: z.number().int().nonnegative(),
    stepsFailed: z.number().int().nonnegative(),
    tokens: z.number().int().nonnegative(),
    lastProgressAt: z.number().optional(),
  })
  .strict();

/**
 * The run-level concurrency situation. **The whole object is present only when pressed below its own bound**: a run at its bound has
 * nothing to say, and its presence alone says "currently throttled".
 */
export const GetWorkflowRunConcurrencyHealthSchema = z
  .object({
    effective: z.number().int().nonnegative(),
    cap: z.number().int().positive(),
    reason: z.string().max(GET_WORKFLOW_RUN_ROSTER_LIMITS.maxWaitReasonLength).optional(),
    since: z.number().optional(),
  })
  .strict();

/** Whether the run as a whole is still moving (mirror of the port `DynamicWorkflowRunHealth`). */
export const GetWorkflowRunHealthSchema = z
  .object({
    lastProgressAt: z.number().optional(),
    stalledSince: z.number().optional(),
    concurrency: GetWorkflowRunConcurrencyHealthSchema.optional(),
    consecutiveFailures: z.number().int().nonnegative(),
    cachedSteps: z.number().int().nonnegative(),
    /** Terminal runs only: the count of node rows still marked `running` (the process died beneath them). Absent when 0. */
    leftoverRunning: z.number().int().positive().optional(),
    /**
     * Whether this read can answer "is any question waiting for an answer". When false, `pendingQuestions` is absent entirely,
     * and no subagent is reported `parked` - "nobody is waiting" and "unknown" are two different facts.
     */
    pendingQuestionsKnown: z.boolean(),
  })
  .strict();

export type GetWorkflowRunPhase = z.infer<typeof GetWorkflowRunPhaseSchema>;
export type GetWorkflowRunSubagent = z.infer<typeof GetWorkflowRunSubagentSchema>;
export type GetWorkflowRunSubagentAsk = z.infer<typeof GetWorkflowRunSubagentAskSchema>;
export type GetWorkflowRunHealth = z.infer<typeof GetWorkflowRunHealthSchema>;
