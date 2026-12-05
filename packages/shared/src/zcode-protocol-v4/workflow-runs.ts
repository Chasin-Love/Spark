// ============================================================
// workflowRuns: the live runtime state schema of dwf engine runs (the workflowRuns key of snapshot.ts)
// ============================================================
// Split out of snapshot.ts: this vocabulary is self-contained (run / actor / node / usage / limits),
// and splitting it out brings snapshot.ts back within the max-lines limit (the same precedent as workspace-hook-review.ts).

import { z } from "zod";

import { workflowRunArtifactSummarySchema } from "./workflow-artifacts.js";

// -- workflowRuns: the live runtime state of dwf engine runs --
// The same pattern as subagents: runtime state belongs to the conversation's authoritative projection, not to the renderer's query cache.
// One engine RunEvent -> one session event -> key-level whole replacement here, so there is no double clock of "event + a separate RPC query".
export const WORKFLOW_RUNS_LIMITS = {
  /** The most recent several runs; the excess is evicted oldest first. */
  maxRuns: 8,
  /**
   * actors and nodes have the **same bound**. Every node belongs to some actor, so the nodes bound already implies the order of magnitude of the
   * actor count; pressing actors lower (it was once 32) would only make an ordinary 50-way fan-out
   * silently lose 18 subagents in the inspector, while the node table, the engine and the graph all have room for them.
   *
   * Raised from 256 to 1024 on 2026-09-20: the reason for the old bound was "the state key is re-sent whole per event, and unbounded means O(N^2)
   * bytes", and after key-level increments (workflow-runs-delta.ts) landed every event sends only the amount changed, so that reason is gone.
   * The two remaining reasons are both still there, and neither needs a bound as tight as 256: stopping "a crazy script calling `agent()` in a loop",
   * and giving the byte count of a single run an upper bound. The **cross-run** total is governed separately by {@link maxTotalEntries}.
   * It is still not a subagent cap in the product sense.
   */
  maxActors: 1_024,
  maxNodes: 1_024,
  /**
   * The entry budget of the whole state key: the sum of `nodes.length + actors.length` over all runs.
   *
   * A single run's bound times {@link maxRuns} is 16384 entries, which at about 150 bytes each is ~2.5 MB:
   * not far from the 16 MiB snapshot limit, and a snapshot is serialized whole. The budget presses the worst case back to ~1 MB,
   * at the cost that the **oldest terminal run** leaves early (its complete facts are still in the journal, and the detail page can still fetch them).
   * When over budget the reduction evicts only terminal runs, never touches a running run, and never touches the one the event belongs to.
   */
  maxTotalEntries: 6_144,
  /**
   * The **display** budget of the detail page's Results area, deliberately far smaller than the engine's run-level report cap (`REPORT_CAPS.maxItemsPerRun`):
   * the bound on the protocol wire is a display budget, and the engine's bound is the contract, so the two need not be equal. Entries over this bound are still in the
   * journal (`dwf_node.kind = "report"`), they just do not enter this high-frequency state key.
   */
  maxReports: 64,
  maxReportPreviewLength: 2_048,
  maxResultPreviewLength: 2_048,
  maxErrorLength: 2_048,
  /**
   * The number of escalation questions parked at the same time. The real upper bound on the engine side is
   * 3 per ask x the number of in-flight asks (maxConcurrency), so 32 is enough under any realistic caps;
   * it is also a line of defense: a crazy script should not be able to blow up a high-frequency state key.
   */
  maxPendingQuestions: 32,
  /** The display upper bound for questions and supplementary notes. The same value as the event payload's string bound (2048), so the normal path never truncates. */
  maxQuestionLength: 2_048,
  /** The upper bound of the concurrency bucket's provider key (`${providerId}/${modelId}`). */
  maxConcurrencyKeyLength: 256,
  /**
   * The on-wire upper bound of the subagent model string (`providerId/modelId`, which may carry a `$reasoningLevel` suffix). The same value as the concurrency bucket's
   * provider key: the two are identifier strings of the same family, except this one may have one more reasoning-level suffix.
   */
  maxSubagentModelLength: 256,
  /**
   * The on-wire upper bound of actor `sessionId`. A session id is an identifier minted or read, not display text: an over-bound value
   * is dropped whole rather than truncated: a shortened session id points to another (or nonexistent) session.
   */
  maxSessionIdLength: 256,
  /**
   * The upper bound of `run.concurrencyCeiling` (the default concurrency D). D is derived as `max(4, min(16, cores - 2))`, and this bound only blocks bad payloads
   * (the reducer treats a value out of bounds as unreadable, and keeps the known value).
   */
  maxConcurrencyCeiling: 1_024,
  /**
   * The on-wire upper bound of a subagent display name (actor.name and pendingQuestion.actorName have the same value). The name is an arbitrary string
   * written by the script author (`agent("reader-" + paths.join("+"))`), and the reducer must trim by this bound before it goes on the wire:
   * a 131-character name once caused every frame of the parent session afterwards to be rejected by the renderer, and the subscription failed permanently.
   */
  maxActorNameLength: 128,
  /**
   * The number of user-facing artifacts. The **same value** as the engine side's
   * `ARTIFACT_CAPS.maxArtifactsPerRun`, with a reason opposite to maxReports' "display budget <
   * engine contract": the artifact's engine cap is 32 to begin with, and pressing the display bound lower would only make a script running at the cap
   * silently lose a few cards in the side panel, and those cards are the whole reason this feature exists.
   */
  maxArtifacts: 32,
  /**
   * The number of phases that have been entered. The same value as the display
   * payload's `CREATE_WORKFLOW_GRAPH_MAX_PHASES`: phases that cannot be drawn on the timeline need not be recorded in the projection either.
   */
  maxPhases: 32,
  /** The on-wire upper bound of a phase name, the same value as the display's `CREATE_WORKFLOW_GRAPH_MAX_NAME_CHARS` (the UI associates the two sides by name). */
  maxPhaseNameLength: 128,
  /**
   * The number of blanks a run remembers (docs/dynamic-workflow/presentation.md "Holes on the timeline"). The same bound as the display
   * payload's `holes`: blanks that cannot be drawn on the timeline need not be recorded in the projection either. A blank is a phase, so it naturally
   * cannot exceed `maxPhases`.
   */
  maxHoles: 32,
  /** The on-wire upper bound of the blank's type text (`Plan`), the same value as the same-named field of display. */
  maxHoleTypeLength: 128,
  /** The cap on a blank's prompt in run state (the side panel waiting body draws it); when too long it is cut to 499 characters plus `...`. */
  maxHolePromptLength: 500,
  /**
   * The upper bound of the **task summary** of one ask (the `instructionsHead` of `node-queued`). The same value as the engine side's
   * `INSTRUCTIONS_HEAD_MAX_CHARS`: that end has already cut by this bound, and here is the second gate on the wire.
   * 240 is the length needed to "see at a glance what this subagent was sent to do": longer would be carrying the full instruction text on the protocol wire,
   * while the full instruction text can go to two places, the journal and the subagent transcript.
   */
  maxInstructionsHeadLength: 240,
  /** The upper bound of the tool name of the most recent tool call (of the same order as the siteId of actor/node; a tool name is an identifier, not text). */
  maxLastToolNameLength: 64,
  /**
   * The upper bound of the **target** of the most recent tool call (a file path, a command head). The same value as the engine side's
   * `LAST_TOOL_TARGET_MAX_CHARS`. This bound is also a safety bound: it fits only a path or a command head,
   * and cannot fit the full arguments or file contents: the latter two should never appear on this high-frequency state key.
   */
  maxLastToolTargetLength: 120,
} as const;

/**
 * The actors / nodes bounds compiled into **old consumers** (the generation without the `workflowRunDeltas` capability).
 *
 * Note: these two numbers **can never be changed**: they are not our bounds, they are validation bounds inside other people's binaries. An over-bound payload does not get
 * one key stripped: it makes the whole `state.updated` patch fail to parse and the whole frame be dropped, and that subscription goes silent from then on
 * (the `fault.subscription.recoveryFailed` of 2026-09-04 was this shape). So before sending frames to this kind of subscriber
 * they must first go through `clampWorkflowRunsForLegacy`.
 *
 * "The first 256" was not picked casually: when the old reduction hit the bound it was **reject the new**, and what it produced was exactly the earliest 256.
 */
export const WORKFLOW_RUNS_LEGACY_LIMITS = {
  maxActors: 256,
  maxNodes: 256,
} as const;

/**
 * A phase that control flow has entered (a `phase("...")` marker; docs/dynamic-workflow/presentation.md
 * 2026-09-05). `name` is the author's original word (the timeline associates display's `phases[].name` by it); `rounds` is the number of entries,
 * monotonic (the reducer takes max), so the prefix replayed by a resume does not double it.
 */
export const workflowRunPhaseSchema = z.object({
  name: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength),
  rounds: z.number().int().positive(),
});
export type WorkflowRunPhase = z.infer<typeof workflowRunPhaseSchema>;

/**
 * How much the bound has spent on one **birth phase** (docs/dynamic-workflow/presentation.md "Reduction").
 *
 * The two counters (`nodesUnlisted` / `nodesUnlistedSettled` of {@link workflowRunUsageSchema}) can say
 * how many a run listed fewer in total, but cannot say at **which station**: and the read surface draws by station: a station's roster, count ring and
 * "N more" must all add back the out-of-table entries of its own cell, otherwise a wide fan-out station would show as a small number.
 *
 * `phaseName` absent = the no-phase cell (born before any `phase()` marker, or an old CLI did not stamp). `actors` is
 * the number of this phase's subagents **not on the actor table at this moment** (rejected, evicted and orphan-removed ones all count),
 * `actorsSettled` is those among them known to have ended, `actorsFailed` is those among them that failed, and `settled` is the number of out-of-table
 * settled nodes recorded on this cell. `actors` can be added to and subtracted from: an evicted subagent returns to the table when next given work.
 * Optional sub-keys at zero are absent, and a cell whose four numbers are all zero is wholly absent (the same rule as the rest of this file, "absent when none").
 */
export const workflowRunUnlistedPhaseSchema = z.object({
  phaseName: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
  actors: z.number().int().nonnegative(),
  actorsSettled: z.number().int().nonnegative().optional(),
  actorsFailed: z.number().int().nonnegative().optional(),
  settled: z.number().int().nonnegative(),
});
export type WorkflowRunUnlistedPhase = z.infer<typeof workflowRunUnlistedPhaseSchema>;

/**
 * Run-level usage: an observation surface, not a control surface (docs/dynamic-workflow/authoring.md). `spentTokens` directly takes
 * the total spent carried by the engine's `usage-updated` event (written in the same synchronous step as `dwf_run.spent_tokens`,
 * so the two are always equal); `nodesUsed` is the number of nodes this run has dispatched (dispatched), counted by node events:
 * there is no upper bound to back-calculate from, nor is one needed.
 */
export const workflowRunUsageSchema = z.object({
  spentTokens: z.number().int().nonnegative(),
  nodesUsed: z.number().int().nonnegative(),
  /**
   * The number of instances **rejected out of the table** on hitting {@link WORKFLOW_RUNS_LIMITS.maxNodes}, and how many of them are settled
   * (docs/dynamic-workflow/presentation.md). `truncated` can only say "something did not get in", and cannot say
   * how many: so a run with a 3000-way fan-out would show on the read surface as "1024 steps", which is a false statement.
   *
   * Both are **summed-up** counts (a rejected instance is not in the table at all, and has no identity to dedup by), so the reduction counts only when an event
   * **raised the water mark**, and retransmitted tail events do not push them higher and higher. `run-started` zeroes them together with the whole usage:
   * a resume re-sends the script prefix, and not zeroing would add together the step counts of two generations. When zero the whole key is absent.
   */
  nodesUnlisted: z.number().int().nonnegative().optional(),
  nodesUnlistedSettled: z.number().int().nonnegative().optional(),
});
export type WorkflowRunUsage = z.infer<typeof workflowRunUsageSchema>;

/**
 * One actor instance. `status` is a **derived** three-state:
 * the engine's Boundary C sends no actor lifecycle events other than `actor-created`, so the state is deduced from that actor's
 * nodes and the run's terminal state:
 *   - `running`: some node is in executing / repairing / nudged (the model request has been sent and is running);
 *   - `waiting`: some live node (queued / dispatched / waiting: not yet dispatched, waiting for a slot or in backoff),
 *     **or** no node yet while the run is not terminal (created but not yet asked);
 *   - `completed`: the rest (all nodes settled, or the run is terminal).
 * There is no observable actor-level failed: an ask failing is still "its work is done", and the result is on the node.
 *
 * `sessionId` is **the session that holds this subagent's transcript** (the transcript drill-down reads it directly,
 * docs/dynamic-workflow/presentation.md "Subagent transcripts"). Usually it is this run's session minted deterministically by the run service by
 * `(runId, actorRef)`; in a revised run a subagent whose answers so far have all come from import
 * hits has no session of its own (a hit builds no session), and then it is the session read from the predecessor, brought by the cached settlement's
 * `sourceSessionId`, and after the first live dispatch it switches back to this run's session (the seed has been copied into the prefix).
 */
export const workflowRunActorSchema = z.object({
  siteId: z.string().min(1).max(64),
  ordinal: z.number().int().nonnegative(),
  name: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxActorNameLength).optional(),
  sessionId: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxSessionIdLength).optional(),
  status: z.enum(["waiting", "running", "completed"]),
  /**
   * Which phase this instance was **born** in: the name of the `phase("...")` marker where control flow was at the moment its ordinal was minted. The UI associates by **name** with `phases[].name`
   * the two: the name is the only vocabulary shared by the engine and the analyzer, so the bound has the same value as `maxPhaseNameLength`.
   *
   * Absent has two readings, and consumers must recognize both: born before any marker (the script did not write `phase()`, or wrote it later),
   * or the event was sent by an old CLI that does not carry this key.
   */
  phaseName: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
  /**
   * This subagent's model: when the persona names a model, the canonical string resolved by the host from this run's binding table,
   * `providerId/modelId[$level]` (docs/dynamic-workflow/presentation.md "Reduction"). Absent means it runs on the
   * run's subagent model (or the event was sent by an old CLI that does not carry this key). The same bound as `subagentModel`.
   */
  model: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxSubagentModelLength).optional(),
});
export type WorkflowRunActor = z.infer<typeof workflowRunActorSchema>;

/**
 * The **most recent** tool call within one ask (carried by `node-progress`). `name` is the tool name; `target` is a
 * target short enough to serve as a label: the path of a file tool, the command head of Bash, absent when unreadable.
 *
 * **Deliberately only these two keys**: full arguments and file contents do not enter this high-frequency state key (one is sent per resolved turn),
 * and they are in the journal and the subagent transcript. The bound of `target` is thus both a display budget and the guard of that constraint.
 */
export const workflowRunNodeLastToolSchema = z.object({
  name: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxLastToolNameLength),
  target: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxLastToolTargetLength).optional(),
});
export type WorkflowRunNodeLastTool = z.infer<typeof workflowRunNodeLastToolSchema>;

/**
 * One node (ask / world-read) instance. `phase` is the node event the engine **actually emitted**:
 *   queued → dispatched → executing ⇄ waiting → (repairing | nudged) → settled。
 * `executing` / `waiting` come from the driver's observation:
 * `node-executing` = that ask's model request was really sent out; `node-waiting` = it is waiting for a process-level slot or in backoff.
 * `dispatched` is thus the brief phase of "session ready, first request not yet admitted", and the read surface groups it with queued / waiting as "waiting".
 *
 * `kind` is omittable: the completion-hit short circuit of resume sends `node-settled` directly (for asks, scheduler.ts's
 * releaseCachedAsk / tryImportedSettle; for world-read, the replay and import hits in engine-world.ts),
 * without going through `node-queued`, and kind is carried only on queued.
 */
export const workflowRunNodeSchema = z.object({
  siteId: z.string().min(1).max(64),
  ordinal: z.number().int().nonnegative(),
  kind: z.enum(["ask", "world-read"]).optional(),
  phase: z.enum(["queued", "dispatched", "executing", "waiting", "repairing", "nudged", "settled"]),
  outcome: z.enum(["ok", "failed", "cancelled"]).optional(),
  cached: z.boolean().optional(),
  /** The site id of the actor this node belongs to (world-read has no actor). */
  actorSiteId: z.string().min(1).max(64).optional(),
  actorOrdinal: z.number().int().nonnegative().optional(),
  /**
   * Which phase this instance was **born** in,
   * with semantics word for word the same as the same-named key of {@link workflowRunActorSchema}: the name of the
   * `phase("...")` marker at the moment the ordinal was minted, which the UI associates by name with `phases[].name`; absent = born before any marker, or an old CLI.
   *
   * Note: it is **not** the same thing as `phase` above: `phase` is the node's lifecycle phase (queued / executing /
   * settled...), while `phaseName` is a script phase coordinate. The field is deliberately not named `phase` so as not to blur the two concepts.
   *
   * The engine stamps only on **birth events** (`node-queued`, and the `node-settled { cached: true }`
   * sent directly on a replay hit); other `node-*` do not carry it, and the reducer carries it forward.
   */
  phaseName: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
  /**
   * The **task** of this ask: the first 240 characters of the author-written `instructions`, arriving with `node-queued`. The read surface answers by it "what was this subagent sent to do":
   * the phase can only say "running", and cannot say running what.
   *
   * It is the head of the **author's original text**, and does not include the trailing notes the engine appended later (those are runtime scaffolding, not the task).
   * Absent has two readings, and consumers must recognize both: a world-read node (which has no instructions), or an old CLI/old journal that does not carry this key.
   */
  instructionsHead: z
    .string()
    .min(1)
    .max(WORKFLOW_RUNS_LIMITS.maxInstructionsHeadLength)
    .optional(),
  /**
   * Which resolved turn this ask has reached (starting at 1, nudge turns counted), as well as the cumulative tool call count and the most recent
   * tool call: arriving with `node-progress`, one per resolved turn.
   *
   * The three together answer "is it moving": for an ask stuck on `executing` for ten minutes, only these readings can tell
   * "doing a long job" from "already dead". **On an old journal without `node-progress` all three keys are absent**,
   * and the read surface must show absence as "unknown" rather than as 0: 0 is the fact "not one tool called".
   *
   * The reduction is **later overrides** rather than taking the max (the opposite of `phases[].rounds`): when the same instance is
   * re-queued in a resume it is a brand-new ask, and the turn count restarts from 1; taking the max would freeze the previous generation's reading here.
   */
  turn: z.number().int().positive().optional(),
  toolCalls: z.number().int().nonnegative().optional(),
  lastTool: workflowRunNodeLastToolSchema.optional(),
});
export type WorkflowRunNode = z.infer<typeof workflowRunNodeSchema>;

/**
 * The current state of this run's concurrency. Two bounds,
 * and the actual concurrency is **the smaller of the two**:
 *
 * - `cap`: the current state of the **shared** gate of the provider key this run is on (the governor buckets by key and fans out by run,
 *   moving with `concurrency-changed`).
 * - `ceiling`: the default concurrency D (the on-wire key name predates "default concurrency", and old ends still read it, so it is kept). It is a reference line, not a cap:
 *   the shared cap can grow automatically to 2D, and the user can also tune this run above D. When `run.concurrencyCeiling` is known take
 *   it; only an old CLI (which does not send D) falls back to "the largest `previous` / `next` seen".
 * - `limit`: this run's **own** bound (the `max_concurrency` of `CreateWorkflow` / `AmendWorkflow`
 *   landing on `caps.maxConcurrency`), arriving with `run-started`, and on an in-place retune moving with `run-caps-changed`.
 *   **Present only when != D** (both above and below count): a run on the default is exactly as before, with not one extra key.
 * - `cooldownMs`: the duration for which a rate limit carrying Retry-After freezes new dispatches, a **relative amount** (same reason as `retryInMs`);
 *   `idle_reset` and the run's terminal state clear it.
 *
 * For the UI's reading rules see workflowRunConcurrencyView (docs/dynamic-workflow/concurrency.md "What the user sees").
 */
export const workflowRunConcurrencySchema = z.object({
  key: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxConcurrencyKeyLength).optional(),
  cap: z.number().int().positive(),
  ceiling: z.number().int().positive(),
  limit: z.number().int().positive().optional(),
  cooldownMs: z.number().int().nonnegative().optional(),
});
export type WorkflowRunConcurrency = z.infer<typeof workflowRunConcurrencySchema>;

/**
 * The **progressive product** handed out by a script's `report(item)` (one row of the detail page's Results area).
 *
 * `report` is not of the same kind as `log`: it has a site identity, goes into the journal, and has its own `RunEvent`, so it goes into
 * the event log, goes into the Results area, and also goes back to the model with the completion notification; but it **does not enter the causality graph** (pure progress emission,
 * with no ordering meaning), and **does not enter `nodes[]`**: a workflow that reports diligently should not look like it has an inflated step count.
 *
 * `siteId x ordinal` is the identity (the journal's key), and also the reduction's dedup key: on a script replay every
 * `report` call is rerun, and the same instance must land on the same row and not two.
 *
 * It stores **preview text** rather than the raw value: the serialization rule (string as is; others pretty JSON) is from the same source as the run artifact
 * return projection path, computed once on the CLI side, so the renderer does not need to copy a serialization contract; incidentally
 * it lets the invariant "all payloads on the protocol boundary are bounded" land on one string upper bound.
 */
export const workflowRunReportSchema = z.object({
  siteId: z.string().min(1).max(64),
  ordinal: z.number().int().nonnegative(),
  preview: z.string().max(WORKFLOW_RUNS_LIMITS.maxReportPreviewLength),
  /**
   * The second argument of `report(item, artifactId)`: which **preset dashboard** this entry feeds. Absent = not tagged, and it goes only into the Results area as before.
   *
   * A tagged entry **still goes into `reports`**: one channel has one set of bounds, and a tag is just one more destination, not a reroute.
   * The upper bound is the same as the artifact id (64), because it is an artifact id.
   */
  artifactId: z.string().min(1).max(64).optional(),
});
export type WorkflowRunReport = z.infer<typeof workflowRunReportSchema>;

/**
 * A **parked** escalation question: some actor hits a real blocker
 * (a bad gate, self-contradictory instructions, a missing key fact), escalates the question to the main agent, and stops inside its own ask waiting for the answer.
 *
 * The identity is `qid` (globally unique, across runs), not a site instance: an escalation has **no** site identity: it writes no dwf_node
 * row and does not occupy maxNodes, being a slow tool call **inside** one ask turn. So the dedup key is qid, and actor is only
 * an attribute. This is a different family from the three tables nodes/actors/reports that dedup by (siteId, ordinal).
 *
 * `actorSiteId` / `actorOrdinal` are thus omittable (the shape copies the same-named pair of `WorkflowRunNode`): a record
 * for which the asker cannot be determined must still be shown: the reason this feature exists is to make stuck questions **visible**, and hiding the whole question because of
 * an unreadable actor ref would destroy exactly its one fallback value. `actorName` is the persona
 * name, absent for an anonymous actor (the event side deliberately does not synthesize a fallback label, and consumers each decide how to render "nameless").
 *
 * **Pure memory, cleared when the run reaches a terminal state**: the truth is the parked deferred inside the CLI process. Once the process dies those deferreds are gone,
 * so "who is still owed an answer" is always false on a terminal run: a terminal run by definition has nobody listening.
 */
export const workflowRunPendingQuestionSchema = z.object({
  /** The globally unique question id (shaped like `dwfq-<runId fragment>-<seq>`). The main agent answers by it. */
  qid: z.string().min(1).max(128),
  actorSiteId: z.string().min(1).max(64).optional(),
  actorOrdinal: z.number().int().nonnegative().optional(),
  actorName: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxActorNameLength).optional(),
  question: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxQuestionLength),
  context: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxQuestionLength).optional(),
  /**
   * The asking time (epoch ms), carried by the event: this module is a pure reduction and has no clock to use.
   *
   * **Required** on the event side (the driver is the only producer, and takes the same `Date.now()` as the parking record), yet optional here:
   * a journal on an old dev machine may replay events from before askedAt. So the render side handles it as "show the wait duration if present",
   * and absence is not an error.
   */
  askedAt: z.number().int().nonnegative().optional(),
});
export type WorkflowRunPendingQuestion = z.infer<typeof workflowRunPendingQuestionSchema>;

/**
 * A blank (docs/dynamic-workflow/authoring.md "Holes"; for the projection side see docs/dynamic-workflow/presentation.md
 * "Holes on the timeline"): a `hole<T>("name")` in the script, where the run parks that branch on reaching it and waits for the main agent to fill in code with
 * `FillWorkflowHole`. The identity is the **site id** (name key `hole#<8 hex digits>`): the same site in a loop can park multiple ordinals,
 * and only the latest is kept in the table: filling is one-shot per site, and all the read surface needs to say is "this blank is waiting / was filled".
 *
 * `state`: `waiting` = the engine has a parked deferred (the truth is inside the CLI process, of the same family as pendingQuestions, so a new
 * generation and a terminal state both strip it); `filled` = the fill has been connected into the run (the fact is in the journal's `hole-filled` event, kept across generations).
 * `type` is the original type text the author wrote; absent when the payload does not carry it, and the read surface falls back to taking `holes[].type` of the display payload by site id.
 * `since` is the arrival time (epoch ms, carried by the event: this module has no clock), and `filledAt` / `filledBy` arrive with `hole-filled`.
 */
export const workflowRunHoleSchema = z.object({
  siteId: z.string().min(1).max(64),
  ordinal: z.number().int().nonnegative(),
  name: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength),
  type: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxHoleTypeLength).optional(),
  /** The prompt the main agent received (the `prompt` of the `hole-reached` payload), already truncated by {@link WORKFLOW_RUNS_LIMITS.maxHolePromptLength}. */
  prompt: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxHolePromptLength).optional(),
  state: z.enum(["waiting", "filled"]),
  since: z.number().int().nonnegative().optional(),
  filledAt: z.number().int().nonnegative().optional(),
  filledBy: z.string().min(1).max(128).optional(),
});
export type WorkflowRunHole = z.infer<typeof workflowRunHoleSchema>;

export const workflowRunSchema = z.object({
  runId: z.string().min(1).max(128),
  /** The CreateWorkflow tool call that launched the run (the association key tool card -> detail page). */
  toolCallId: z.string().min(1).max(128).optional(),
  status: z.enum(["pending", "running", "completed", "errored", "stopped"]),
  /** Present only when `status === "stopped"`. */
  stopReason: z.enum(["user", "model", "provider", "interrupted", "superseded"]).optional(),
  /**
   * The two ends of lineage: which run this run was revised from
   * (the `resumedFrom` of the `run-started` payload), and which revision stopped and replaced this run (the
   * `supersededBy` of the `run-settled` payload, appearing only with `stopReason: "superseded"`). Both optional, for the same reason as `reports`:
   * when a field is appended to an existing state key, one key fewer when an old CLI does not send them is a degradation, not the whole frame being dropped.
   */
  resumedFrom: z.string().min(1).max(128).optional(),
  supersededBy: z.string().min(1).max(128).optional(),
  usage: workflowRunUsageSchema,
  error: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxErrorLength).optional(),
  /**
   * Resumable. **Present only when true**.
   *
   * Given by the CLI on the `run-settled` payload by the same predicate as the resume gate (live is computed by toProgressPayload,
   * and cold replay by the backfill from journal rows), and the reducer only carries it: the UI never derives it itself from status + failureCode
   * (the two predicates would one day disagree: the button lit but the command rejected). The reason for optional is the same as `reports`: when appending a field to an existing
   * state key, one key fewer when an old CLI does not send it is a degradation, not the whole frame being dropped.
   */
  resumable: z.literal(true).optional(),
  resultPreview: z.string().max(WORKFLOW_RUNS_LIMITS.maxResultPreviewLength).optional(),
  actors: z.array(workflowRunActorSchema).max(WORKFLOW_RUNS_LIMITS.maxActors),
  nodes: z.array(workflowRunNodeSchema).max(WORKFLOW_RUNS_LIMITS.maxNodes),
  /**
   * The progressive products handed out by `report(item)`, in report order. **When zero the whole key is absent** (not an empty array):
   * the Results area accordingly does not render at all, rather than leaving an empty shell section for workflows that do not use `report`.
   *
   * Deliberately optional rather than required: this appends a field to an **existing state key**, and a parse error on a known key
   * is not stripped: it makes the whole `state.updated` patch fail and the whole frame be dropped.
   * Required means any old CLI that does not send reports would trigger that tier; optional degrades it to "one key fewer".
   */
  reports: z.array(workflowRunReportSchema).max(WORKFLOW_RUNS_LIMITS.maxReports).optional(),
  /**
   * Parked escalation questions, in asking order. **When zero the whole key is absent** (not an empty array), the same convention as `reports`:
   * the sidebar accordingly does not render the whole area, rather than leaving an empty shell section for a run nobody is asking questions in.
   *
   * "Zero" is the **normal state** of this key, and it comes and goes: a question disappears from the table once answered, and after the last one is answered
   * it goes back to absent. So consumers must not take "having seen this key once" to mean it will always be there.
   *
   * The second reason for optional is the same as `reports`: this appends a field to an **existing state key**, and a parse error on a known key
   * is not stripped: required would make any old CLI that does not send the field have the whole frame dropped.
   */
  pendingQuestions: z
    .array(workflowRunPendingQuestionSchema)
    .max(WORKFLOW_RUNS_LIMITS.maxPendingQuestions)
    .optional(),
  /**
   * The current concurrency state (see {@link workflowRunConcurrencySchema}). Present once `concurrency-changed` has been received (the shared bucket moved),
   * or when `run-started` / `run-caps-changed` brings a `limit` != the default concurrency (the user set a bound for this run).
   * A run with neither has always run on the default, and has nothing to say.
   * The reason for optional is the same as `reports` / `pendingQuestions`.
   */
  concurrency: workflowRunConcurrencySchema.optional(),
  /**
   * The default concurrency D (the `concurrencyCeiling` of the `run-started` payload, a process fact spliced in by the CLI when minting the payload; the key name predates
   * the concept "default concurrency", and is kept for compatibility with old ends). It is a starting point, not a cap. Unlike `concurrency`, it is present **whenever it can be
   * read**, whether or not this run has a bound of its own: the "config" popup uses it to write "default N" and judge "equals default = not setting a bound of its own"
   * (docs/dynamic-workflow/concurrency.md "Protocol state"). The reason for optional is the same as `concurrency`:
   * an old CLI does not send it, and one key fewer is a degradation.
   */
  concurrencyCeiling: z
    .number()
    .int()
    .positive()
    .max(WORKFLOW_RUNS_LIMITS.maxConcurrencyCeiling)
    .optional(),
  /**
   * Which model this run's **subagents** run on (the `subagent_model` of `CreateWorkflow` / `AmendWorkflow`
   * landing on the payload's `subagentModel`), canonical string `providerId/modelId`, which may carry a `$reasoningLevel` suffix.
   * Arriving with `run-started` and unchanged for the whole run: of the same family as `concurrency.limit`: a condition the user set for this run,
   * not rising and falling with runtime.
   *
   * **Present only when the user specified a model for this run**: in a run without one the subagents follow the session model, and there is nothing to say.
   * The main agent stays on the session model regardless, so this key speaks only of the subagent side.
   * The reason for optional is word for word the same as `reports` / `concurrency`: when a field is appended to an existing state key, one key fewer when an old CLI does not send it
   * is a degradation, not the whole frame being dropped.
   */
  subagentModel: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxSubagentModelLength).optional(),
  /**
   * The **user-facing artifacts** this run published, in order of first appearance, each carrying only the metadata of its **latest version**. **When there are none the whole key is absent** (not an empty array):
   * the side panel's Artifacts area accordingly does not render at all: "absent when none" is the same rule as `reports` / `pendingQuestions`.
   *
   * The second reason for optional is word for word the same as `reports`, and is also the one that really matters here: this appends a field to an **existing
   * state key**, and a parse error on a known key is not stripped: required would make any old CLI that does not send artifacts
   * have the whole frame dropped. One key fewer is a degradation, not an error.
   *
   * Note on terms: the artifact here is the output the script publishes for the user to see, not the one behind `resultPreview`,
   * the "script top-level return value" (which the engine also calls artifact). See the file head of workflow-artifacts.ts.
   */
  artifacts: z
    .array(workflowRunArtifactSummarySchema)
    .max(WORKFLOW_RUNS_LIMITS.maxArtifacts)
    .optional(),
  /**
   * The phases that have been entered, in order of first entry.
   * **When none, the whole key is absent**; the reason for optional is word for word the same as `reports` (an old CLI does not send it, and one key fewer is a degradation,
   * not an error). The timeline uses it to give the zero-member stations their lights, and to give every station the running of the segment "before the first ask is dispatched".
   */
  phases: z.array(workflowRunPhaseSchema).max(WORKFLOW_RUNS_LIMITS.maxPhases).optional(),
  /** The name of the phase control flow entered last (the last `phase-entered`); absent when no phase has ever been entered. */
  currentPhase: z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength).optional(),
  /**
   * The phase table **declared** by the script, in declaration order (`run-launched.phaseNames`). Complementary to `phases` (the entered ones): the sidebar mini track uses it to draw the stations ahead not yet reached.
   * Absent whole when zero / an old CLI / a script without markers.
   */
  phaseNames: z
    .array(z.string().min(1).max(WORKFLOW_RUNS_LIMITS.maxPhaseNameLength))
    .max(WORKFLOW_RUNS_LIMITS.maxPhases)
    .optional(),
  /**
   * The "running at the same time" table **aligned by position** with `phaseNames` (`run-launched.phaseAlongside`):
   * `phaseAlongside[i]` is the **indices** of other phases whose strand was still running when `phaseNames[i]` was entered, and the indices land on
   * this `phaseNames` table. The sidebar mini track uses it to draw a double segment between two parallel stations.
   *
   * Depends on `phaseNames`: when the latter is absent it is certainly absent; when no phases are parallel it is likewise absent: absence is
   * "this track is a straight line". The reduction guarantees every index lands in the accepted table (workflow-runs-phases.ts).
   */
  phaseAlongside: z
    .array(z.array(z.number().int().nonnegative()).max(WORKFLOW_RUNS_LIMITS.maxPhases))
    .max(WORKFLOW_RUNS_LIMITS.maxPhases)
    .optional(),
  /**
   * Which stations in `phaseNames` are **still-open blanks** (an index table, `run-launched.holes` / `hole-filled.holes`;
   * "The model" of docs/dynamic-workflow/presentation.md "Holes on the timeline"). The sidebar draws the mini track only from `phaseNames`,
   * with no display payload to look up, so this table is its only basis for drawing a blank as a dashed light. After the fill that station
   * is no longer a blank, and the whole table is replaced with `hole-filled`. Depends on `phaseNames`: when the latter is absent it is certainly absent; when there are none
   * it is likewise absent.
   */
  phaseHoles: z
    .array(z.number().int().nonnegative())
    .max(WORKFLOW_RUNS_LIMITS.maxPhases)
    .optional(),
  /**
   * This run's blanks (see {@link workflowRunHoleSchema}), in order of first arrival. **When none, the whole key is absent**, the same rule as
   * `pendingQuestions`. The reason for optional is word for word the same as `reports`: when a field is appended to an existing state key, one key fewer when an old CLI does not send it
   * is a degradation, not the whole frame being dropped.
   */
  holes: z.array(workflowRunHoleSchema).max(WORKFLOW_RUNS_LIMITS.maxHoles).optional(),
  /**
   * How much the bound has spent on each birth phase (see {@link workflowRunUnlistedPhaseSchema}). **When there is not one cell,
   * the whole key is absent**. The table length is one cell more than `maxPhases`: that cell is "no phase", and it shares the same table with named phases.
   *
   * After the table is full the attribution of a new phase is **dropped**, and the two run-level counters stay accurate: a station may lack a number it never had,
   * but the run's total must not lie.
   */
  unlistedByPhase: z
    .array(workflowRunUnlistedPhaseSchema)
    .max(WORKFLOW_RUNS_LIMITS.maxPhases + 1)
    .optional(),
  /**
   * Set when actors / nodes / reports / pendingQuestions / artifacts / phases hit their cap;
   * the original facts are still in the journal. Eviction (making room for a live newcomer) likewise sets it: this run's entry tables can no longer hold
   * its own facts, and `run-started` decides by this bit whether a new generation reopens from empty tables.
   */
  truncated: z.boolean().optional(),
  /** The journal sequence of the last reduced event; its rise is the trigger condition for refetching the event log. */
  lastEventSequence: z.number().int().nonnegative(),
});
export type WorkflowRunState = z.infer<typeof workflowRunSchema>;

export const workflowRunsStateSchema = z.object({
  revision: z.number().int().nonnegative(),
  runs: z.array(workflowRunSchema).max(WORKFLOW_RUNS_LIMITS.maxRuns),
});
export type WorkflowRunsState = z.infer<typeof workflowRunsStateSchema>;
