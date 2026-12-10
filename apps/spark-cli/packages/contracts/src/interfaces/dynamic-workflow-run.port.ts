// ============================================================
// Dynamic Workflow Run Port - the submit / observe / cancel boundary of dwf engine runs
// ============================================================

import type {
  DynamicWorkflowRunHealth,
  DynamicWorkflowRunPhaseView,
  DynamicWorkflowRunSubagentView,
} from "./dynamic-workflow-run-roster.port.js";
import type {
  DynamicWorkflowRunRetuneRequest,
  DynamicWorkflowRunRetuneResult,
} from "./dynamic-workflow-run-retune.port.js";
import type {
  DynamicWorkflowRunFillHoleRequest,
  DynamicWorkflowRunHole,
  FillWorkflowHoleResult,
} from "./dynamic-workflow-run-hole.port.js";
import type {
  DynamicWorkflowRunWorkspaceNode,
  DynamicWorkflowRunWorkspaceNodeResult,
  DynamicWorkflowRunWorkspaceNodeResultQuery,
} from "./dynamic-workflow-run-workspace.port.js";
import type { DynamicWorkflowRunProgressPayload } from "../events/session.events.js";
import type { ModelSelection } from "../model/model.js";
import type { SessionId, ToolCallId } from "./shared.js";
import type { TraceContext } from "../tracing/tracer.js";
import type { WorkflowTaskSnapshot } from "./workflow.port.js";

/**
 * The submission request of one workflow run. The script text is the authoritative input (compile, the site table, schema synthesis, lowering
 * all derive from it), so only the script and the execution context are passed here, no compile artifact - "compile once" happens
 * port-implementation side (the run service); a caller should have no concept of compile artifacts.
 */
export interface DynamicWorkflowRunSubmitRequest {
  /** The workflow script source. Persisted byte for byte (dwf_run.script_text); resume is premised on its hash. */
  scriptText: string;
  /** The run working directory (the sandbox child-process cwd, the root of world-read). */
  cwd: string;
  /**
   * The run display name (`CreateWorkflow` optional `input.name`). Lands in `dwf_run.name`, serving the enumeration face as a label.
   * Pure display metadata: takes no part in execution or resume validation; absent means unnamed (the read side falls back to the script first line).
   */
  name?: string;
  /**
   * The arguments of this run (a saved workflow declared parameters, already validated against the declarations tool-side with defaults backfilled).
   *
   * Unlike `name`, this is **not** display metadata: it lands in `dwf_run.args_json` and is injected into the sandbox as the script-readable
   * `args` global, part of the run identity - resume replays the stored copy and never accepts a new one. An inline script
   * has no arguments; the field absent means `{}`.
   */
  args?: Record<string, unknown>;
  /** The session that launched this run; engine events project back into it. */
  parentSessionId?: SessionId | string;
  /** The CreateWorkflow tool call that launched this run (the correlation key of tool card -> detail page). */
  toolCallId?: ToolCallId | string;
  /**
   * The inputId of the round that launched the run: the subagent
   * `agent_step` files under this message. Only a hub-direct launch fills it (the
   * UUID v7 minted by `startSavedWorkflowRun`, shared with the controlOnly launch round); the chat path leaves it absent, resolved by the run service from the parent runtime active round.
   */
  launchInputId?: string;
  /**
   * The script-declared phase table (causality-graph named phases, declaration order, <= 32 x 128; `createWorkflowPhaseNames`). The engine records it
   * with the anchors into `run-launched`, and the sessions-index projection draws the stations ahead on the sidebar mini track from it. Pure display metadata: takes no part in execution,
   * no part in resume validation; absent when the script has no `phase()` marker.
   */
  phaseNames?: string[];
  /**
   * This run own concurrency cap (docs/dynamic-workflow/concurrency.md "Two bounds on a run"): the number of asks in flight at once,
   * landing in `dwf_run.caps_max_concurrency`, reused by resume. **Absent means default concurrency** (the machine-derived value,
   * `resolveWorkflowDefaultConcurrency`); when given it is floored to at least 1, **no ceiling** - above or below the default both work.
   * The tool layer already floored it once in `resolveInput` (the confirmation window shows the actually effective value); flooring again here is the port own contract.
   */
  maxConcurrency?: number;
  /**
   * Which model this run subagents run on. The source of the canonical form recorded in the journal event
   * `run-launched`, reused by resume; **absent means inherit the launching session model**.
   *
   * Takes a structured {@link ModelSelection} rather than a string: the tool layer has **already** resolved the user-given name through the model catalog
   * resolved once already (an unresolvable one was returned before the confirmation window), and the port should not do a second name match - that would give "where does
   * resolution happen" two answers. The main agent itself is unaffected: it always stays on the session model.
   */
  subagentModel?: ModelSelection;
  /**
   * The models the script names (docs/dynamic-workflow/launch.md "Models the script names"): the key is the name the script wrote
   * verbatim (the runtime persona carries exactly it), the value the selection the tool layer already resolved against the model catalog. Structured selections
   * taken for the same path and reason as {@link subagentModel}: recorded once with `run-launched` (the canonical string),
   * never read by the engine, looked up by persona name when the host builds subagent sessions. Absent when the script names no model.
   */
  modelBindings?: Record<string, ModelSelection>;
  /**
   * The absolute path of **which file** this run script came from. Same path as {@link subagentModel}: recorded once with `run-launched`, never read by the engine,
   * zero SQL (`dwf_run` has no such column); the two read faces read it back from the event.
   *
   * Note: unrelated to the artifact `sourcePath` elsewhere in this file: that is where an artifact landed; this is the **script** home.
   *
   * Absent means this run has no editable script file (a project whose draft would not write, a run launched before the upgrade), so the model face
   * falls back to the old line "edit the script and submit inline". Pure model-face metadata: neither desktop nor TUI shows it.
   */
  scriptPath?: string;
  /**
   * The "running at the same time" table **positionally aligned** with {@link DynamicWorkflowRunSubmitRequest.phaseNames}
   * (`createWorkflowPhaseAlongside`): `phaseAlongside[i]` is, when `phaseNames[i]` is entered, the **indices** of the other phases whose strands are still
   * running (indices into that same `phaseNames`). The sidebar mini track draws the two parallel stations as a
   * double line segment.
   *
   * Same posture as `phaseNames`: pure display metadata, landing in `run-launched` with the anchors, unread by the engine; the whole field is absent
   * when no phases run in parallel (absent means "this track is a straight line").
   */
  phaseAlongside?: number[][];
  trace: TraceContext;
}

export interface DynamicWorkflowRunSubmitOptions {
  signal?: AbortSignal;
}

/**
 * The result of submit. Success carries only runId: it doubles as backgroundTaskId and the cancelBackgroundWork
 * workId (runId = taskId = workId), so the three paths need no per-path identity map. A brand-new run has nothing to refuse:
 * wiring failures (a broken compile artifact, an unavailable journal) still throw.
 */
export type DynamicWorkflowRunSubmitResult = { ok: true; runId: string };

/**
 * The request of {@link DynamicWorkflowRunPort.amend}.
 *
 * A revision is a **supersede**: mint a **new run** from the new script, importing from the predecessor journal the "finished-ask
 * prefix of every named actor" and the world nodes as cache. The predecessor **may still be in flight** - that is exactly why this method exists: the service stops it first,
 * waits for it to settle, then imports, then starts - one call, and the model no longer needs the TaskStop + poll + resubmit three-step.
 * Fully orthogonal to `scriptText`: a revision run re-declares the script; arguments (saved-source only) do not carry across a revision.
 */
export interface DynamicWorkflowRunAmendRequest {
  scriptText: string;
  cwd: string;
  /** The predecessor run being revised. Any state. */
  predecessorRunId: string;
  /** The new run display name; the service inherits the predecessor name when absent. */
  name?: string;
  parentSessionId?: SessionId | string;
  /** The AmendWorkflow tool call that launched this revision (the correlation key of the new run tool card -> detail page). */
  toolCallId?: ToolCallId | string;
  /** The **new script** declared phase table; semantics as {@link DynamicWorkflowRunSubmitRequest.phaseNames}. */
  phaseNames?: string[];
  /**
   * The new run concurrency cap; semantics as {@link DynamicWorkflowRunSubmitRequest.maxConcurrency} (absent means the ceiling).
   * "Omitted inherits the predecessor, `null` lifts" is a **tool-face** three-state rule, normalized in `AmendWorkflow` `resolveInput`
   * into a number or absence here - the confirmation window must show the inherited value, so that rule can only live before the handler.
   */
  maxConcurrency?: number;
  /**
   * The new run subagent model; semantics as {@link DynamicWorkflowRunSubmitRequest.subagentModel} (absent means
   * inherit the session model). "Omitted inherits the predecessor, `null` clears" is a **tool-face** three-state rule, normalized in `AmendWorkflow`
   * `resolveInput`, with one re-resolution, into a selection or absence here.
   */
  subagentModel?: ModelSelection;
  /**
   * The models the **new script** names; semantics as {@link DynamicWorkflowRunSubmitRequest.modelBindings}. "Same names inherit
   * the predecessor bindings" is a **tool-face** rule, normalized in `AmendWorkflow` `resolveInput`, with re-resolution, into the table here;
   * the port inherits no binding from the predecessor.
   */
  modelBindings?: Record<string, ModelSelection>;
  /**
   * The absolute path of which file the **new script** came from; semantics as {@link DynamicWorkflowRunSubmitRequest.scriptPath}.
   *
   * Unlike the concurrency cap and the subagent model, it has **no three states**: a revision always records which file this revision script came from
   * (a `path` submission is that file, an inline submission is the draft just written), never inheriting the predecessor one - the predecessor path points
   * at the **old script**, and recording it on the new run would send the model to edit a file no longer running next time.
   */
  scriptPath?: string;
  /**
   * The **new script** "running at the same time" table; semantics as {@link DynamicWorkflowRunSubmitRequest.phaseAlongside}
   * (indices into this request `phaseNames`, not the predecessor table).
   */
  phaseAlongside?: number[][];
  /**
   * The new run inherits the predecessor persisted arguments (`dwf_run.args_json`). Absent means the revision carries no arguments (the tool-path contract unchanged).
   * Only the GUI "Configure" passes it: it re-runs the predecessor own script, which reads exactly the arguments from the predecessor launch; without inheriting, a saved workflow
   * launched from the hub with arguments would re-run on empty `args`.
   */
  inheritArgs?: true;
  trace: TraceContext;
}

/**
 * The structured reasons an amend is refused. To the model the two are **two different next steps** (switch to another run id / abandon the revision for a
 * brand-new run), so they must be distinguishable. Actionable copy lives in the tool layer; the port carries only the discriminator.
 *
 * There is no "predecessor still in flight" reason: an in-flight predecessor is stopped, not refused (the old `not_amendable` and its
 * "stop, poll to stopped, resubmit" race are gone with it).
 *
 * **Refusal means zero side effects**: the precheck finishes **before** the predecessor is stopped; on refusal there is no dwf_run row, no registry entry,
 * and the predecessor keeps running as before.
 */
export type DynamicWorkflowRunAmendRefusalReason =
  /** The journal holds no such predecessor run. */
  | "run_not_found"
  /** The predecessor has finished asks missing message-boundary bookkeeping, so the imported-transcript truncation is impossible (refused wholesale, no degraded fallback). */
  | "missing_boundaries";

export type DynamicWorkflowRunAmendResult =
  | {
      ok: true;
      runId: string;
      /** Present when the predecessor was in flight and stopped by this revision (= predecessorRunId); absent when the predecessor settled long ago. */
      supersededRunId?: string;
    }
  | { ok: false; reason: DynamicWorkflowRunAmendRefusalReason };

/**
 * The cancel initiator. `user` / `model` are the initiators of the two stop entries; `{ superseded }` is what the amend path
 * passes when stopping an in-flight predecessor: the new run id lands in the predecessor settlement bag with the reason (`supersededBy`).
 */
export type DynamicWorkflowRunCancelInitiator = "user" | "model" | { superseded: string };

/**
 * The cap on report items a terminal snapshot carries (the length bound of `reports`). 256 - the value from before the report-count cap rose from 256 to
 * 65,536: for a run whose reports fit, the snapshot and the notification are byte-identical; for a larger run `reportCount`
 * states the true total. The completion-notification section character budget (8000) could not fit more entries anyway.
 */
export const DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS = 256;

/**
 * The byte cap on report items a terminal snapshot carries (counted by the journal `result_json` bytes). 8 MiB -
 * the worst case of 256 entries at the 32 KiB per-entry cap, so snapshot memory does not grow now that the per-entry cap is 1 MiB. The snapshot feeds only the
 * completion notification, and a notification shows at most 2,000 chars per entry and 8,000 for the whole section - 8 MiB is far beyond what it can use.
 * The first entry always goes in, so one 1 MiB report never leaves the snapshot empty.
 */
export const DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORT_BYTES = 8 * 1024 * 1024;

/**
 * The run snapshot: follows the {@link WorkflowTaskSnapshot} shape (the background-task tracker and the notification pipeline read by it),
 * widening only `output` - a workflow run artifact is the script top-level return value, its shape decided by the script, not the legacy
 * `Workflow` tool output type. The legacy port itself is not widened (the two workflow mechanisms share no port).
 *
 * `reports` is the progressive artifact **raw values** the script `report(item)` handed over, in report order, from the journal
 * `kind = "report"` node rows - the persistent home of these items (`workflowRuns.reports` is only a bounded
 * memory-only display surface). The completion notification re-proposes them under all three terminal states, completed / failed / cancelled:
 * a run that died on ask 12 still did the work of 11 asks, and salvaging it is exactly why `report` exists.
 * It carries only the **first** {@link DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS} entries and at most
 * {@link DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORT_BYTES} bytes; the true total lives in `reportCount`
 * （docs/execution-engine.md「Reading the journal」）。
 */
export type DynamicWorkflowRunSnapshot = Omit<WorkflowTaskSnapshot, "output"> & {
  output?: unknown;
  /**
   * The run true terminal word. The base class `status` is the background-task
   * tracker general vocabulary (`stopped` folds into `cancelled`, `errored` into `failed`); notifications and tool copy
   * must read these two fields to tell the truth; `stopReason` is present only on `runStatus === "stopped"`.
   */
  runStatus?: DynamicWorkflowRunLifecycleStatus;
  stopReason?: DynamicWorkflowRunStopReason;
  /** The session that launched this run (the journal parent_session_id; the registry entry one when present). */
  parentSessionId?: string;
  /**
   * Whether the engine is in this process hands, present only for non-terminal runs. When false the journal says it is running but the engine is in another process
   * (or a dead one): its holes cannot be filled here and it cannot be revised; FillWorkflowHole and AmendWorkflow refuse before opening a window from it.
   */
  liveInThisProcess?: boolean;
  /** Which run this run was revised from; absent when not a revision. */
  resumedFrom?: string;
  /** Which revision stopped and replaced this run; absent when not replaced. */
  supersededBy?: string;
  /**
   * This run own concurrency cap (`dwf_run.caps_max_concurrency`), **present only when below the current ceiling**:
   * a run on the ceiling has nothing to say ("absent when none", same rule as `reports`). `AmendWorkflow`
   * `resolveInput` decides from it what an omitted `max_concurrency` inherits.
   */
  maxConcurrency?: number;
  /**
   * This run subagent model (the one on the journal event `run-launched`), canonical
   * `providerId/modelId[$reasoningLevel]`, **present only when set**: a run inheriting the session model has nothing to say
   * ("absent when none", same rule as `maxConcurrency`).
   * A string here, not a {@link ModelSelection}: the read face only displays it and backfills it verbatim; nobody takes it apart by field.
   */
  subagentModel?: string;
  /**
   * The models this run script names (the table on the journal event `run-launched`): the verbatim script-written names ->
   * canonical strings. **Present only when the script named models**. `AmendWorkflow` `resolveInput` and the GUI "Configure" let
   * same-named bindings inherit from it (docs/dynamic-workflow/launch.md "Models the script names").
   */
  modelBindings?: Record<string, string>;
  /**
   * This run script file (absolute path, the one on the journal event `run-launched`). **Present only when this run recorded a file**.
   *
   * The terminal notification swaps "edit the script and submit inline" for "edit that file in place and revise by `path`" from it, so it must
   * be readable from the snapshot; never shown on the user face (unlike `subagentModel`, which enters the desktop run panel).
   */
  scriptPath?: string;
  /** The structured failure (same source as {@link DynamicWorkflowRunDetail.error}); the base class `error` is its message. */
  failure?: DynamicWorkflowRunError;
  /**
   * The **active** duration of this run and its lineage (milliseconds): every lifetime of this run plus every lifetime of every predecessor,
   * the gaps between lifetimes not counted (the criterion and its reasons in docs/dynamic-workflow/transcript-and-notifications.md
   * "How long it took"). The "time" cell of the completion card reports exactly it.
   *
   * Same rule as `reports` / `artifacts`: **present only in a terminal state** (`getTask` is polled repeatedly, and consumers only
   * notification), and absent entirely when the journal cannot say - not 0. Absent means the read side falls back to `completedAt - startedAt`:
   * the one lifetime the settling process itself saw - a more conservative answer that never overstates.
   */
  activeDurationMs?: number;
  /** The first {@link DYNAMIC_WORKFLOW_SNAPSHOT_MAX_REPORTS} report items, in report order; absent when zero. */
  reports?: readonly unknown[];
  /**
   * The true total count of this run reports (`count(*)`), present and absent together with `reports`. The notification and manifest
   * `count` read it: when `reports` is cut at the cap, `count != shown` is the "there is more" signal.
   */
  reportCount?: number;
  /**
   * The escalation questions currently parked on this run, waiting for the main agent answer.
   *
   * **Projected from the in-memory registry, not replayed from the journal**: the journal holds `escalation-raised` and
   * `escalation-resolved` events, but "who is still owed an answer" is an in-process live fact - a replayed
   * unpaired raised would only lie after the process died (the parked deferred vanished with it, and resume makes the actor
   * ask again with a new qid).
   *
   * This is the **query fallback** after a notification is dropped (stale branch generation / shutdown drop): the main agent can
   * rediscover pending questions through the existing observation surface at any time. Absent entirely when zero (no empty array).
   */
  pendingQuestions?: readonly DynamicWorkflowRunPendingQuestion[];
  /**
   * This run holes ({@link DynamicWorkflowRunHole}): every one ever reached, waiting and filled. Same rule as
   * `pendingQuestions` - the field absent when zero, `waiting` projected from the engine parked table rather than event replay alone;
   * both the hole-notification emitter and `FillWorkflowHole` resolveInput read it.
   */
  holes?: readonly DynamicWorkflowRunHole[];
  /**
   * The **user-facing artifacts** this run published, in first-appearance order, from the journal
   * `kind = "artifact"` rows - the persistent home of version history (`workflowRuns.artifacts` carries only
   * latest-version metadata). Same rule as `reports`: read **only in a terminal state** (`getTask` is polled repeatedly, and the artifact-row
   * consumers are the terminal notification and GetWorkflowRun); absent entirely when zero.
   *
   * Note on terminology: the artifacts here are output the script publishes for the user via `artifact.*`, unrelated to this type `output`
   * (the script top-level return value, called `RunSettlement.artifact` inside the engine).
   */
  artifacts?: readonly DynamicWorkflowRunArtifact[];
};

/**
 * One version of a user-facing artifact (the JSON mirror of the `ArtifactVersionRecord` on the journal `dwf_node.result_json`).
 * **Deliberately re-declared here** rather than imported from @spark/dynamic-workflow: a port carries only
 * JSON shapes (the same argument as {@link DynamicWorkflowRunLifecycleStatus}).
 *
 * Content artifacts (`file` / `markdown`) fill `contentType` / `bytes` / `uri` / `sourcePath`; predeclared boards
 * (`chart` / `table` / `metrics` / `board`) fill `spec`. Bytes never live here - `uri` points
 * tool-artifact store。
 */
export interface DynamicWorkflowRunArtifactVersion {
  version: number;
  title?: string;
  description?: string;
  contentType?: string;
  bytes?: number;
  uri?: string;
  sourcePath?: string;
  spec?: unknown;
  /** The publish moment (epoch ms). The driver always writes it. */
  publishedAt: number;
  /** This version belongs to the run deliverable. */
  primary?: true;
}

/** The member kind of a user-facing artifact (the six members of the facade `artifact.*`). */
export type DynamicWorkflowRunArtifactKind =
  | "file"
  | "markdown"
  | "chart"
  | "table"
  | "metrics"
  | "board";

/**
 * One user-facing artifact: every version under the id (ascending by version number) + the count of label reports fed to it.
 * `title` / `description` / `contentType` / `sourcePath` / `spec` take the **latest version** values, so a reader
 * caring only about "what it is now" need not walk versions itself.
 */
export interface DynamicWorkflowRunArtifact {
  id: string;
  kind: DynamicWorkflowRunArtifactKind;
  title?: string;
  description?: string;
  contentType?: string;
  sourcePath?: string;
  spec?: unknown;
  /** The latest version number (= the version of the last versions entry). */
  version: number;
  versions: readonly DynamicWorkflowRunArtifactVersion[];
  /** The number of `report` items labeled with this id (the data volume of a predeclared board; always 0 for a content artifact). */
  itemCount: number;
  /** The run deliverable (at most one). The `artifacts` list leads with it, the rest in first-publish order. */
  primary?: true;
}

/** One `report` item fed to a predeclared artifact, located by journal sequence (the board data face). */
export interface DynamicWorkflowRunArtifactItem {
  sequence: number;
  siteId: string;
  ordinal: number;
  /** The whole item; absent when the request named `fields`. */
  item?: unknown;
  /** When the request named `fields`: path -> value; paths that do not resolve are not in the table. */
  fields?: Record<string, unknown>;
}

/**
 * The pagination bag of {@link DynamicWorkflowRunPort.listArtifactItems} (cursor = journal sequence, strictly greater).
 * The two bounds share the semantics of {@link DynamicWorkflowRunEventPage}: the page closes when the count reaches `limit`, or one more entry would exceed
 * `maxBytes`; the first entry always goes in. Both are given by the caller (the gateway); the implementation honors them exactly, clamping nothing.
 */
export interface DynamicWorkflowRunArtifactItemPage {
  afterSequence?: number;
  limit: number;
  maxBytes: number;
  /**
   * Take only these field paths (the `readWorkflowArtifactField` rules, served by SQLite): each result carries `fields`
   * and no `item`, and `maxBytes` counts the extracted field values. Default = the whole item.
   */
  fields?: readonly string[];
}

/** One page of board items. `hasMore` is judged by the storage layer: whether entries follow this page. */
export interface DynamicWorkflowRunArtifactItemsResult {
  items: readonly DynamicWorkflowRunArtifactItem[];
  hasMore: boolean;
}

/** The return of {@link DynamicWorkflowRunPort.readArtifact}: all bytes of one version. */
export interface DynamicWorkflowRunArtifactBytes {
  bytes: Uint8Array;
  contentType: string;
}

/** One parked escalation question. Fields share their source with the `escalation-raised` event, plus the asking moment. */
export interface DynamicWorkflowRunPendingQuestion {
  /** The globally unique question id (shaped `dwfq-<runId fragment>-<seq>`); `resolveQuestion` accepts only it. */
  qid: string;
  /** The asking actor, in `refToString` form (e.g. `actor#1@1`). Always present, and uniquely located within the run. */
  actor: string;
  /**
   * The human-readable name of this actor (the `"poet"` of `agent("poet")` in the script).
   *
   * **An anonymous actor is absent this field, and no fallback label is synthesized here**: fallback is a rendering decision, and the notification face and the sidebar each have
   * their own fitting phrasing (one reads as a sentence, one fits a column). Synthesizing an "actor#1@1" here as a name
   * would only keep both consumers from getting the fact "this actor actually has no name".
   */
  actorName?: string;
  question: string;
  /** The context the actor appended (the optional `context` of `escalate`). */
  context?: string;
  /** The asking moment (epoch ms). The main agent judges "how long this question has been waiting" from it. */
  askedAt: number;
}

/**
 * The structured refusal reasons of {@link DynamicWorkflowRunPort.resolveQuestion}. To the model the three are **three different
 * next steps**, so they must be distinguishable: fetch the correct id from the snapshot / nothing to do / this run no longer needs an answer.
 */
export type DynamicWorkflowResolveQuestionRefusalReason =
  /** The registry holds no such qid: misspelled, or a stale id from a dead process (parked items are not persisted). */
  | "unknown_question"
  /** This question was already answered; the actor continued with that answer long ago. */
  | "already_resolved"
  /** The run / ask the qid belongs to is no longer in flight (cancelled, failed or finished); nobody is waiting for this answer. */
  | "run_not_in_flight";

/**
 * The structured result of `resolveQuestion`. Failure goes through reason rather than throw, the same
 * argument as {@link DynamicWorkflowRunSubmitResult}: all three reasons are business branches the caller can expect.
 *
 * `message` is written by the implementation side (stating the situation and the next step) rather than left for the tool layer to assemble: discriminator and copy maintained apart
 * would sooner or later say different things, and the reader here is the model - what it reads is its next step.
 */
export type DynamicWorkflowResolveQuestionResult =
  | { ok: true; qid: string }
  | { ok: false; reason: DynamicWorkflowResolveQuestionRefusalReason; message: string };

export interface DynamicWorkflowRunWaitOptions {
  signal?: AbortSignal;
}

/**
 * The pagination parameters of the event log; cursor = journal sequence (monotonically assigned by appendEvent).
 *
 * Two bounds in effect together (docs/execution-engine.md "Reading the journal"): the page closes when the count reaches `limit`, or when
 * one more event would push the stored serialized bytes past `maxBytes`; the first event always goes in, so one event over
 * `maxBytes` forms a page of its own. With both defaulted, the implementation takes a bounded default for each - an event-log page is always bounded.
 */
export interface DynamicWorkflowRunEventPage {
  /** Take only events with sequence strictly greater than this; default from the start. */
  afterSequence?: number;
  limit?: number;
  maxBytes?: number;
}

/** One page of the event log. `hasMore` is judged by the storage layer: whether events follow this page. */
export interface DynamicWorkflowRunEventsResult {
  events: DynamicWorkflowRunEvent[];
  hasMore: boolean;
}

/**
 * The **protocol form** of one run event: sequence + event kind + JSON payload.
 *
 * Deliberately not reusing the engine `RunEvent`: that is the vocabulary of the domain package (@spark/dynamic-workflow), and importing it
 * into contracts would make every port-holding layer compile-time-depend on engine-internal types. A port carries only
 * JSON shapes; `type` is an opaque string and `payload` is interpreted by the reader as needed.
 */
export interface DynamicWorkflowRunEvent {
  sequence: number;
  type: string;
  payload: Record<string, unknown>;
  /** The payload was trimmed by {@link boundDynamicWorkflowRunEventPayload} (the original facts stay in the journal). */
  truncated?: boolean;
}

/**
 * The bounds of run event payloads. **Every payload on the protocol boundary is bounded**, and engine events
 * hold two naturally unbounded fields: `actor-created` `persona.system` (a whole system prompt) and
 * the node-level error `finalText` (a whole model turn). They must not pass on "probably not that long".
 *
 * The bounds are **structural** (string length / array count / key count / depth), not total bytes: structural bounds apply
 * field by field in place, with no serialize-then-roll-back, and one giant field does not take the rest down with it.
 */
export const DYNAMIC_WORKFLOW_RUN_EVENT_PAYLOAD_LIMITS = {
  maxStringLength: 2_048,
  maxArrayItems: 32,
  maxKeys: 32,
  maxDepth: 6,
} as const;

/**
 * Trims one run event payload within {@link DYNAMIC_WORKFLOW_RUN_EVENT_PAYLOAD_LIMITS},
 * and normalizes it along the way into a **JSON-serializable** shape.
 *
 * Two consumers share this one serialization:
 *   1. the event page `listEvents` returns (the detail-page event log);
 *   2. the `dynamic_workflow_run_progress` session event appended to the parent session (-> the `workflowRuns` projection).
 *
 * The normalization is not optional side work but required: any non-finite number (`Infinity` / `NaN`) becomes `null` through `JSON.stringify`
 * - meaning "the same payload, unequal before and after persisting". Rather than letting every reader face that inconsistency on its own,
 * it is folded into `null` once here, so the return value satisfies the structural equality `JSON.parse(JSON.stringify(x)) === x`.
 */
export function boundDynamicWorkflowRunEventPayload(payload: Record<string, unknown>): {
  payload: Record<string, unknown>;
  truncated: boolean;
} {
  let truncated = false;
  const markTruncated = (): void => {
    truncated = true;
  };
  const bounded = boundJsonValue(payload, 0, markTruncated);
  return {
    payload: isJsonRecord(bounded) ? bounded : {},
    truncated,
  };
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Recursive trimming. Returning `undefined` means the value is not carryable (the caller omits it from the object/array). */
function boundJsonValue(value: unknown, depth: number, markTruncated: () => void): unknown {
  const limits = DYNAMIC_WORKFLOW_RUN_EVENT_PAYLOAD_LIMITS;

  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    // Infinity / NaN are not legal JSON numbers; fold to null rather than letting JSON.stringify do it on the sly.
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    if (value.length <= limits.maxStringLength) return value;
    markTruncated();
    return truncateSurrogateSafe(value, limits.maxStringLength);
  }
  if (typeof value !== "object") {
    // undefined / function / symbol / bigint: omitted (bigint is not JSON-serializable either).
    return undefined;
  }

  if (depth >= limits.maxDepth) {
    markTruncated();
    return undefined;
  }

  if (Array.isArray(value)) {
    const items =
      value.length > limits.maxArrayItems ? value.slice(0, limits.maxArrayItems) : value;
    if (items.length < value.length) markTruncated();
    const out: unknown[] = [];
    for (const item of items) {
      const boundedItem = boundJsonValue(item, depth + 1, markTruncated);
      // A hole in an array changes index semantics, so an uncarryable element lands as null rather than being skipped.
      out.push(boundedItem === undefined ? null : boundedItem);
    }
    return out;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  const kept = entries.length > limits.maxKeys ? entries.slice(0, limits.maxKeys) : entries;
  if (kept.length < entries.length) markTruncated();
  const out: Record<string, unknown> = {};
  for (const [key, item] of kept) {
    const boundedItem = boundJsonValue(item, depth + 1, markTruncated);
    if (boundedItem !== undefined) out[key] = boundedItem;
  }
  return out;
}

/**
 * Truncates by UTF-16 code units, but never leaves a lone surrogate - that is neither legal text
 * nor something downstream JSON codecs survive on some runtimes. Landing mid surrogate pair, it rather gives up one code unit.
 */
function truncateSurrogateSafe(value: string, maxLength: number): string {
  const cut = value.slice(0, maxLength);
  const lastCode = cut.charCodeAt(cut.length - 1);
  const isHighSurrogate = lastCode >= 0xd800 && lastCode <= 0xdbff;
  return isHighSurrogate ? cut.slice(0, -1) : cut;
}

/**
 * Turns **any script value** in a workflow run (the top-level returned artifact, `report(item)` entries) into
 * text for the model or a reader. The implementation moved with the shared workflowRuns reducer into `@spark/shared/forge-protocol-v4`
 * (workflow-artifact.ts; the rules and their history in the comments there): the reduction of `reports[].preview` sinking into
 * shared became the fourth consumer, and with the dependency direction contracts -> shared the function had to move with it. The re-export stays here,
 * and the existing three consumers (the completion notification, TaskOutput resultText, the v4 projection) do not change a line.
 */
export { serializeWorkflowArtifact } from "@spark/shared/forge-protocol-v4";

/**
 * The narrow port of a workflow run. Beside, not merged with, the legacy {@link import("./workflow.port.js").WorkflowPort}:
 * the latter serves the `Workflow` tool and the `workflow_*` legacy tables, and sharing one port would, at the interface layer, put
 * the boundary "independent of the existing workflow mechanism" gets coupled back together.
 *
 * Cancellation has no dedicated RPC: the detail-page button and the background-panel stop share the existing v4 `cancelBackgroundWork`
 * command, which lands on the {@link cancel} here (runId = workId).
 */
export interface DynamicWorkflowRunPort {
  /** Compiles once and starts the engine; returns the runId (i.e. the backgroundTaskId). */
  submit(
    request: DynamicWorkflowRunSubmitRequest,
    options?: DynamicWorkflowRunSubmitOptions,
  ): Promise<DynamicWorkflowRunSubmitResult>;
  /**
   * Revises a run: precheck the predecessor -> mint a new id -> if the predecessor is in flight, cancel it with `{ superseded: newRunId }` and wait for it to settle
   * -> import the cache from the predecessor -> start the new run (see {@link DynamicWorkflowRunAmendRequest}). A refused precheck is a
   * structured failure with **nothing touched**. An old host may not have this method (optional member): the tool layer normalizes by capability probe into
   * "this session does not support revisions".
   */
  amend?(
    request: DynamicWorkflowRunAmendRequest,
    options?: DynamicWorkflowRunSubmitOptions,
  ): Promise<DynamicWorkflowRunAmendResult>;
  /**
   * The default concurrency D (docs/dynamic-workflow/concurrency.md "Two bounds on a run":
   * `max(4, min(16, availableParallelism() - 2))`, one value per process). Synchronous, side-effect free. It is the **starting point**,
   * not a ceiling: a run without `max_concurrency` runs on it; one with it may sit above or below.
   *
   * Tool-layer readers: the confirmation window and the reply ("(default)" / "default N"), `AmendWorkflow` same-value judgment (`null` must
   * be converted to a number to compare), and `GetWorkflowRun` deciding from it whether a run bound is worth mentioning (mentioned only when != default).
   * **Optional member** (consumers `typeof`-probe): a port stub need not keep pace for it; when absent the tool layer simply does not know the default.
   */
  defaultConcurrency?(): number;
  /**
   * Changes a **live** run own concurrency cap in place (docs/dynamic-workflow/concurrency.md "Retuning a live
   * run"): same runId, no successor minted, no supersede, no cache import, not one in-flight ask dropped.
   *
   * Beside, not merged with, {@link amend}: a revision swaps the **script** at the price of stopping the predecessor, minting a new run and replaying from cache;
   * "just slow this run down" should not pay that bill. Both callers (the `AmendWorkflow` handler and the GUI
   * `amendWorkflowRunSettings`) read the same answer, so "what counts as a retune" has exactly one definition.
   *
   * Three things happen in one synchronous slice or none do: swap the engine caps (the scheduler reads live), write
   * `dwf_run.caps_max_concurrency` (so resume continues on the new bound), record one `run-caps-changed`.
   * The service moves its own in-memory bound along, so the snapshot, the detail and `GetWorkflowRun` report the new value at once.
   *
   * **Optional member** (consumers `typeof`-probe), for the same reason as {@link resume}: a port stub need not keep pace for one control-surface member,
   * and "port absent" and "method absent" are the same business fact to the caller - fall back to a real revision.
   */
  retuneConcurrency?(
    request: DynamicWorkflowRunRetuneRequest,
  ): Promise<DynamicWorkflowRunRetuneResult>;
  getTask(taskId: string): Promise<DynamicWorkflowRunSnapshot | undefined>;
  waitForTask(
    taskId: string,
    options?: DynamicWorkflowRunWaitOptions,
  ): Promise<DynamicWorkflowRunSnapshot | undefined>;
  /**
   * Stops a run: aborts in-flight asks and kills the child process; the run settles `stopped(initiator)`. `initiator`
   * defaults to `user`; a main-agent stop via TaskStop passes `model` (the reason persisted from then on, no longer living only in the background-task registry); the amend path passes `{ superseded: newRunId }`.
   * An unknown runId returns false.
   */
  cancel(runId: string, initiator?: DynamicWorkflowRunCancelInitiator): Promise<boolean>;
  /** Pages the event log by cursor; an out-of-range cursor returns an empty page rather than an error. */
  listEvents(
    runId: string,
    options: DynamicWorkflowRunEventPage,
  ): Promise<DynamicWorkflowRunEventsResult>;
  /**
   * Enumerates runs by project (cwd), most recently updated first. Serves the `ListWorkflowRuns` tool.
   *
   * **Optional member**, the precedent from before {@link cancel} (consumers `typeof`-probe): an implementation provides it only when its journal
   * carries introspection queries, and existing port stubs need not keep pace for a read-only enumeration surface. Consumers give
   * "port absent" and "method absent" the same business failure - to the model they are the same thing (this session lacks the capability).
   */
  listRuns?(query: DynamicWorkflowRunListQuery): Promise<DynamicWorkflowRunListResult>;
  /**
   * Single-run detail (progress summary + artifacts / failure). Serves the `GetWorkflowRun` tool. An unknown runId returns
   * `undefined` (consumers normalize to `run_not_found`), **with no wait/block semantics** - waiting is
   * {@link waitForTask} work; this is an instant snapshot. Optional for the same reason as {@link listRuns}.
   */
  getRunDetail?(runId: string): Promise<DynamicWorkflowRunDetail | undefined>;
  /**
   * The run archived script text (`dwf_run.script_text`, the same bytes resume replays), byte for byte, unprocessed.
   * Two places in `AmendWorkflow` read it: backfilling the predecessor script into the
   * input when the script is omitted, and the `script_unchanged` precheck of a `path` revision -
   * that must compare bytes, not hashes: what the tool side reads is file content, not a compile artifact. The GUI "Configure" takes the same read path.
   *
   * Its own read face rather than a {@link DynamicWorkflowRunSnapshot} field: the snapshot is polled repeatedly by the background tracker, and
   * the script is the largest string on the port (the same reason as {@link DynamicWorkflowRunSummary.label}). An unknown run
   * and "the record holds no script" (an old run from before persisting) both return `undefined` - the same fact to the caller: no script
   * to inherit. Read-only, and does not care whether the service is closed. **Optional member** (consumers `typeof`-probe), same reason as {@link listRuns}:
   * when absent, a script-omitting revision fails on the spot, and the `script_unchanged` precheck is skipped (it is a net, not a gate).
   */
  getScript?(runId: string): Promise<string | undefined>;
  /**
   * Resumes a cancelled / process-death-interrupted run: reruns under the same runId (the engine takes the resume branch, journal
   * hits short-circuit, unfinished nodes redispatch). The gate is implementation-side: only a `cancelled` run, or a `failed` one whose failure code is
   * `Interrupted`, is resumable.
   *
   * **Optional member**, the {@link listEvents} cancel precedent (consumers `typeof`-probe):
   * a port stub need not keep pace for the resume surface; to consumers "port absent" and "method absent" are the same business failure.
   */
  resume?(runId: string): Promise<DynamicWorkflowRunResumeResult>;
  /**
   * Enumerates the run summaries under **this service parent session** (most recently updated first, journal-backed). The UI post-restart discovery surface:
   * the `workflowRuns` projection does not survive across processes, so the tool-card join and the Resume button availability can only be restored from here.
   * Deliberately takes no parentSessionId parameter - a service instance is already constructed per parent session (per-app); letting the caller pass any
   * session would open a cross-session read hole. Optional for the same reason as {@link resume}.
   */
  listRunsForSession?(limit?: number): Promise<DynamicWorkflowRunSessionSummary[]>;
  getActivityHistory?(): Promise<DynamicWorkflowActivityHistory>;
  /**
   * Cold replay: replays the runs under **this service parent session** that this process
   * never ran, from the journal into progress-event payloads - the **same kind** of
   * payload `onRunEvent` hands over live, the same minting chain, so cold materialization feeds them to the same reducer as in-memory events and the `workflowRuns` projection
   * is byte-identical before and after a restart.
   *
   *   - The bound matches the projection eviction (the 8 most recently updated), oldest run first;
   *   - `excludeRunIds`: runs the caller memory already has events for (this process ran / is running) are not replayed;
   *   - a run whose row is terminal while its event stream has no `run-settled` (rows rewritten by the orphan sweep after a process death) gets one
   *     **in-memory** synthesized settle payload appended (carrying status / failure / resumable), never written into the journal.
   *
   * Optional for the same reason as {@link listRunsForSession}: an in-memory journal has no enumeration surface, and replay has nothing to restore.
   */
  replayProgressForSession?(input: {
    excludeRunIds: ReadonlySet<string>;
  }): Promise<DynamicWorkflowRunProgressPayload[]>;
  /**
   * Answers a blocking question an actor escalated. Serves the
   * `ResolveWorkflowQuestion` tool.
   *
   * Takes one opaque token rather than a `(runId, qid)` pair: qid is globally unique (across runs), and making the model
   * pair them itself under concurrent runs breeds mismatches. The answer becomes, verbatim, the tool result of that actor `escalate` call,
   * and the actor turn continues at once; the run state never moves (an escalation is one slow tool call inside an ask,
   * not a run lifecycle event).
   *
   * **Optional member**, the {@link resume} precedent (consumers `typeof`-probe): a port stub need not keep pace for an
   * answering surface; to consumers "port absent" and "method absent" are the same business failure.
   */
  resolveQuestion?(qid: string, answer: string): Promise<DynamicWorkflowResolveQuestionResult>;
  /**
   * Fills the function body of a waiting hole (docs/dynamic-workflow/launch.md "The `FillWorkflowHole` tool";
   * engine doc "The fill service's checks"). Serves the `FillWorkflowHole` tool.
   *
   * The implementation pipeline: read the run archived script -> find the hole call by site id and splice the function body in as its last argument ->
   * compile the whole (diagnostics -> `compile_failed`, coordinates split body/script by `inFill`) -> the site-stability check
   * (-> `fill_ids_unstable`) -> the engine `fillHole` (-> `hole_not_waiting`) -> rewrite the run draft in place into the
   * effective script. **Refusal means zero side effects**: the hole keeps waiting as before.
   *
   * **Optional member** (consumers `typeof`-probe), same reason as {@link resolveQuestion}: a port stub need not keep pace for it;
   * to consumers "port absent" and "method absent" are the same business failure (this session cannot fill holes).
   */
  fillHole?(request: DynamicWorkflowRunFillHoleRequest): Promise<FillWorkflowHoleResult>;
  /**
   * The user-facing artifact list of this run (journal `kind = "artifact"` rows grouped by id, versions ascending). The durable read for UI cold restore and hub detail.
   * An unknown runId returns `undefined`. **Optional member**, same reason as {@link listRuns} (provided only when the journal carries an artifact
   * read surface; consumers `typeof`-probe).
   */
  listArtifacts?(runId: string): Promise<readonly DynamicWorkflowRunArtifact[] | undefined>;
  /**
   * The `report` items fed to one predeclared artifact, paged ascending by journal sequence (the board data face).
   * An out-of-range cursor returns an empty page rather than an error. Optional, same reason as {@link listArtifacts}.
   */
  listArtifactItems?(
    runId: string,
    artifactId: string,
    page: DynamicWorkflowRunArtifactItemPage,
  ): Promise<DynamicWorkflowRunArtifactItemsResult>;
  /**
   * Reads the bytes of one artifact version: **first** confirms in the journal that `(runId, artifactId, version)` has a
   * `completed` record, then fetches through the tool-artifact store by the `uri` on the row - no id the caller passes
   * ever becomes a path directly. No such version / not a content artifact /
   * store absent -> `undefined`. Chunking belongs to the gateway (v4 `workflowRunArtifactRead`, <= 512 KiB a chunk).
   * Optional member, same reason as {@link listArtifacts}.
   */
  readArtifact?(
    runId: string,
    artifactId: string,
    version: number,
  ): Promise<DynamicWorkflowRunArtifactBytes | undefined>;
  /**
   * This run workspace transcript: journal rows with
   * `kind` in {world-read, world-run}, in persistence order, **without bodies**.
   *
   * The authorization chain is the same as {@link readArtifact}: the run must belong to this service parent session, or `undefined`
   * (the same answer as "no such run" - an overstepping caller is not told which half it guessed right). A body may contain workspace file
   * content, so the list is not let through to other sessions either. Optional member, same reason as {@link listArtifacts}.
   */
  listWorkspaceNodes?(
    runId: string,
  ): Promise<readonly DynamicWorkflowRunWorkspaceNode[] | undefined>;
  /**
   * The body of one workspace node, shape-preserving bounded by `maxBytes`. Same authorization chain as {@link listWorkspaceNodes};
   * no such node / not a world row / not your run -> `undefined`. Optional member, same reason as {@link listArtifacts}.
   */
  readWorkspaceNodeResult?(
    runId: string,
    siteId: string,
    ordinal: number,
    query: DynamicWorkflowRunWorkspaceNodeResultQuery,
  ): Promise<DynamicWorkflowRunWorkspaceNodeResult | undefined>;
}

// ————————————————————————————————————————————————————————————————
// Run introspection (the data face of ListWorkflowRuns / GetWorkflowRun)
// ————————————————————————————————————————————————————————————————

/**
 * The run lifecycle state. Literally the same set as the journal `dwf_run.status`, but **deliberately re-declared here**
 * rather than imported from @spark/dynamic-workflow: a port carries only JSON shapes, and once the engine vocabulary enters
 * contracts, every port-holding layer compile-time-depends on engine-internal types (the same argument as {@link DynamicWorkflowRunEvent}
 * `type`).
 *
 * Deliberately different from the {@link DynamicWorkflowRunSnapshot} status: the latter is the background-task tracker vocabulary,
 * folding `pending` into `running`. The introspection face must keep `pending` - "submitted, the engine has not built the row yet" is a
 * distinction the model can read and act on.
 */
export type DynamicWorkflowRunLifecycleStatus =
  | "completed"
  | "errored"
  | "pending"
  | "running"
  | "stopped";

/**
 * The `stopped` reasons: `user` a user cancel / `model` a main-agent
 * TaskStop / `provider` a deterministic model-side error / `interrupted` the owning process died or the sandbox failed / `superseded`
 * stopped and replaced by an AmendWorkflow. The first four are resumable, `superseded` is not (what lives is its successor);
 * `errored` (the script fault) is not. Literally the same set as the engine `RunStopReason`, deliberately re-declared here.
 */
export type DynamicWorkflowRunStopReason =
  | "user"
  | "model"
  | "provider"
  | "interrupted"
  | "superseded";

/** The query bag of {@link DynamicWorkflowRunPort.listRuns}. */
export interface DynamicWorkflowRunListQuery {
  /**
   * The project key, **required**. Literally equality-matched against `dwf_run.cwd` (the write side stores it as-is, the read side queries it as-is).
   * The port does not guess a default cwd for the caller: the tool face always queries `context.workingDirectory`; the model has no right to scan across projects.
   */
  cwd: string;
  /** The return-count cap, **required**. The clamping policy belongs to the tool face ([1, 50]); the port does no unbounded enumeration. */
  limit: number;
  /** An optional status subset. Default means no filter; an empty array means "matches no status" (an empty list back). */
  statuses?: readonly DynamicWorkflowRunLifecycleStatus[];
}

/**
 * The **shared section** of list and detail. Label, ownership mark and timestamps must be field-for-field single-sourced across the two read faces -
 * the same run showing a different name or ownership in the list and in the detail is the class of inconsistency hardest for a test to catch
 * and most directly damaging to trust. Hence one shared base interface here, not two independently evolving field tables.
 */
export interface DynamicWorkflowRunSummary {
  runId: string;
  /**
   * The display label. **Already cooked**: the implementation side (the run service) derives it in the order name -> script first line -> runId,
   * and consumers show it directly. Why the raw materials (name / scriptText) are not handed out for the tool layer to assemble: that fallback chain
   * is a read-time heuristic, two tools assembling it once each would drift, and scriptText is the largest string on the port
   * (the list face should never haul 50 scripts across the boundary for a first line).
   */
  label: string;
  /** The label source: `"name"` = a user-given name; `"script"` = derived from the script at read time (with a runId fallback). */
  labelSource: "name" | "script";
  status: DynamicWorkflowRunLifecycleStatus;
  /** Present only on `status === "stopped"`. */
  stopReason?: DynamicWorkflowRunStopReason;
  /** Which run this run was revised from (`dwf_run.resumed_from`); absent when not a revision. */
  resumedFrom?: string;
  /** Which revision stopped and replaced this run (the settlement bag of `stopped(superseded)`); absent when not replaced. */
  supersededBy?: string;
  /** Whether this session launched this run (a journal parent_session_id hit, or present in this session registry). */
  ownedByThisSession: boolean;
  /**
   * "This session cannot confirm it is still alive": journal non-terminal and not this session and not in this session registry. Possibly a dead-process
   * relic, possibly a sibling session run in flight in this very process - so this is a **mark, not a state rewrite**; the read face never
   * collects another run body (the execution right of orphan sweeping belongs only to the owning session construction moment). Present only when true.
   */
  possiblyInterrupted?: boolean;
  /** The journal `time_created` / `time_updated` (epoch ms). */
  createdAt: number;
  updatedAt: number;
}

/** One list item: the shared section + usage. Deliberately light - no actors, no node counts, no artifact previews. */
export interface DynamicWorkflowRunListItem extends DynamicWorkflowRunSummary {
  /** Reads `dwf_run.spent_tokens` directly (the single authority on run-level token usage). */
  spentTokens: number;
}

/**
 * The return of `listRuns`. Deliberately an object, not a bare array: page-level fields (like {@link truncated}) are pure additive
 * changes, while a bare array can only change shape wholesale.
 */
export interface DynamicWorkflowRunListResult {
  runs: DynamicWorkflowRunListItem[];
  /**
   * This project has more runs that did not fit this page. **Present only when true**.
   *
   * The criterion is "fetch one extra" (the implementation queries `limit + 1` and falls back), not `length === limit`: the latter
   * false-positives when the count happens to equal limit, and a false positive sends the model chasing a page of history that does not exist. The same convention
   * was already used once on the v4 gateway event pagination (`hasMore`).
   */
  truncated?: boolean;
}

/**
 * The run progress and usage (the observation surface, no caps anywhere). `nodesObserved`
 * is **the row count of persisted nodes** (the sum of three states), never posing as "total steps": a dynamic workflow has no static total, and
 * `queued` exists only in the event phase, never persisted.
 */
export interface DynamicWorkflowRunUsage {
  spentTokens: number;
  nodesObserved: number;
  nodesRunning: number;
  nodesCompleted: number;
  nodesFailed: number;
}

/** One actor site instance. `persona` deliberately absent: a whole system prompt is a naturally unbounded field on a port. */
export interface DynamicWorkflowRunActor {
  siteId: string;
  ordinal: number;
  name?: string;
}

/** One `log()` narrative. */
export interface DynamicWorkflowRunLogEntry {
  sequence: number;
  /** Bounded to the port string cap ({@link DYNAMIC_WORKFLOW_RUN_EVENT_PAYLOAD_LIMITS}). */
  message: string;
  /**
   * The moment this event landed in the journal (`dwf_event.time_created`). The sequence locates; the moment answers "how long ago" -
   * all three field groups of the situation section compute ages on this one ruler, and the narrative tail has no reason to use another. **Absent on an old
   * journal without this column**; the read side gives no age from it, never falling back to the read-time `Date.now()`.
   */
  at?: number;
}

/** A structured failure. `code` is the stable discriminator - the model must be able to tell "the process died" from "the script truly failed". */
export interface DynamicWorkflowRunError {
  code: string;
  message: string;
  /** Present only on `code === "ProviderStop"` (the JSON mirror of the engine `ProviderStopDetails`). */
  providerStop?: DynamicWorkflowRunProviderStop;
}

/** The `ProviderStop` structured detail (mirror of the engine `ProviderStopDetails`; the port carries only JSON shapes). */
export interface DynamicWorkflowRunProviderStop {
  kind: "auth" | "not_configured" | "model_unavailable" | "invalid_request" | "quota" | "other";
  reason: string;
  providerId?: string;
  providerLabel?: string;
  modelId?: string;
  providerCode?: string;
  subagent?: string;
  subagentName?: string;
  phase?: string;
  rawMessage?: string;
  resetAt?: number;
}

// The situation-section types (phases / subagents / health) live in dynamic-workflow-run-roster.port.ts (as above),
// re-exported here as-is to keep the `@spark/contracts` import paths unchanged.
export type * from "./dynamic-workflow-run-roster.port.js";

// The three retune types (changing a live run concurrency cap in place) live in dynamic-workflow-run-retune.port.ts,
// re-exported as-is, same as above.
export type * from "./dynamic-workflow-run-retune.port.js";
// The hole types (snapshot entries, the fillHole request / result) live in dynamic-workflow-run-hole.port.ts, same split precedent.
export type * from "./dynamic-workflow-run-hole.port.js";

// The six workspace-transcript types live in dynamic-workflow-run-workspace.port.ts, re-exported as-is, same as above.
export type * from "./dynamic-workflow-run-workspace.port.js";

/** Single-run detail: the shared section + progress + the situation section + terminal-forked artifacts / failure. */
export interface DynamicWorkflowRunDetail extends DynamicWorkflowRunSummary {
  usage: DynamicWorkflowRunUsage;
  /**
   * This run own concurrency cap, semantics as {@link DynamicWorkflowRunSnapshot.maxConcurrency}: present only when below the current
   * ceiling. Deliberately kept out of {@link DynamicWorkflowRunSummary} - a list row should not widen for a rarely set field.
   */
  maxConcurrency?: number;
  /**
   * This run subagent model, semantics as {@link DynamicWorkflowRunSnapshot.subagentModel}: present only when set.
   * Kept out of {@link DynamicWorkflowRunSummary} for the same reason as `maxConcurrency` - a list row should not widen for a
   * rarely set field.
   */
  subagentModel?: string;
  /** The models this run script names, semantics as {@link DynamicWorkflowRunSnapshot.modelBindings}. */
  modelBindings?: Record<string, string>;
  /**
   * This run script file, semantics as {@link DynamicWorkflowRunSnapshot.scriptPath}: present only when a file was recorded.
   * `GetWorkflowRun` phrases the next step "edit this file in place" inside `<amendable>` from it.
   */
  scriptPath?: string;
  actors: DynamicWorkflowRunActor[];
  /** The tail of `log()` events, in time order (ascending sequence). An empty array when there are no log events. */
  logTail: DynamicWorkflowRunLogEntry[];
  /**
   * The phase table: declared phases in declaration order, followed by the "entered but undeclared" ones
   *
   * **Absent entirely when the script declares no phase and none was ever entered** - such a run has no such thing as phases,
   * and an empty array reads as "the phase table is empty", a different sentence.
   */
  phases?: DynamicWorkflowRunPhaseView[];
  /**
   * The subagent roster, in actor-row order (= minting order). **Always present**; a run with no actor is an empty
   * array: unlike `phases`, "how many subagents does this run have" is always an answerable question, and 0 is that answer.
   *
   * Deliberately not merged with the parallel `actors`: `actors` is a constant identity table (siteId / ordinal / name)
   * that consumers already join by; every item here is a **read-time snapshot** - the same run reads differently one second later.
   */
  subagents: DynamicWorkflowRunSubagentView[];
  /** Whether the run as a whole is still moving (see {@link DynamicWorkflowRunHealth}). Always present. */
  health: DynamicWorkflowRunHealth;
  /**
   * The script top-level return value, the **raw value** (unserialized). Present only on a completed run; an `undefined` artifact
   * means the field absent entirely.
   *
   * Why not serialized here: the model-facing text projection already has its single implementation (core
   * `serializeWorkflowArtifact`, shared by the completion notification and TaskOutput). The port doing it once more would produce
   * "the same run artifact looking different in the notification and in this tool" - exactly the loss class that sharing exists to exclude.
   * So serialization stays in core; the port only carries the raw value to the boundary.
   */
  result?: unknown;
  /** Always present on errored; on stopped only for provider / interrupted. The code passes through verbatim, never folded. */
  error?: DynamicWorkflowRunError;
  /**
   * The escalation questions currently parked on this run, waiting for the main agent answer.
   *
   * **Same source, same projection** as {@link DynamicWorkflowRunSnapshot.pendingQuestions} (both read the in-process escalation
   * parked table, both absent entirely when zero), just a different read face: the snapshot serves the background-task tracker, this field serves
   * `GetWorkflowRun` - and the latter is the **model-side only discovery surface**. This link is not an optional nicety: escalation notifications
   * have two known drop paths (stale branch generation / shutdown), the query is the fallback for both, and the `resolveQuestion` `unknown_question` copy explicitly sends the model here for a qid.
   * Without it, both promises would point at a tool that returns nothing.
   */
  pendingQuestions?: readonly DynamicWorkflowRunPendingQuestion[];
  /**
   * This run holes, **same source, same projection** as {@link DynamicWorkflowRunSnapshot.holes} (absent entirely when zero),
   * just a different read face: this field serves `GetWorkflowRun` - the model-side only discovery surface after a hole notification is lost.
   */
  holes?: readonly DynamicWorkflowRunHole[];
  /**
   * The user-facing artifacts of this run (attached in any state; journal-backed, same source as {@link DynamicWorkflowRunSnapshot.artifacts}).
   * `GetWorkflowRun` tells the model from it "these are already presented to the user as cards; cite them by title".
   * Absent entirely when zero.
   */
  artifacts?: readonly DynamicWorkflowRunArtifact[];
}

/** The structured failure reasons of {@link DynamicWorkflowRunPort.resume}. */
export type DynamicWorkflowRunResumeErrorReason =
  /** The journal holds no such run. */
  | "not_found"
  /** The run is outside the resumable set (completed or errored; only stopped is resumable). */
  | "not_resumable"
  /** The run was stopped and replaced by an AmendWorkflow: what lives is the successor; replaying it would do the same thing twice. */
  | "superseded"
  /** A run under the same runId is in flight inside this process. */
  | "already_running"
  /** The record lacks scriptText (an old run from before that field was persisted); there is no script to rerun. */
  | "script_missing"
  /** The recorded scriptHash disagrees with one recomputed from scriptText (the record itself was rewritten by an outside force). */
  | "script_mismatch"
  /**
   * The recorded scriptText no longer type-checks under the **current** facade (an old run after a facade refactor). A verbatim replay
   * would only fail; the way out is rewriting the script under the current facade and going through AmendWorkflow. `message` carries bounded diagnostics.
   */
  | "compile_failed";

/**
 * The structured result of resume. Failure goes through reason rather than throw: all five reasons are business branches the caller can expect
 * (flow judged by error code, not error text - house rule); throw is reserved for true wiring failures.
 */
export type DynamicWorkflowRunResumeResult =
  | { ok: true; runId: string; toolCallId?: string }
  | { ok: false; reason: DynamicWorkflowRunResumeErrorReason; message?: string };

/**
 * The run summary of {@link DynamicWorkflowRunPort.listRunsForSession}. Literally the same set as the journal
 * `dwf_run.status`, but **deliberately re-declared here**: a port carries only JSON shapes, and once the engine vocabulary
 * enters contracts, every port-holding layer compile-time-depends on engine-internal types.
 */
export interface DynamicWorkflowRunSessionSummary {
  runId: string;
  /** The CreateWorkflow tool call id that launched the run (the correlation key of tool card -> detail page/Resume); absent on old runs. */
  toolCallId?: string;
  /**
   * The display label, derived server-side at read time (`name` -> script first line -> runId; see bootstrap
   * `resolveDynamicWorkflowRunLabel`). Optional for **skew safety**: an old server does not send this key,
   * and the read side falls back to runId - a list missing one label is a degradation, not an error.
   *
   * Centralized server-side for the same reason as `resumable`: assembled once in each of two places, the same run would
   * show different names on `/dwf list` and the tool card.
   */
  label?: string;
  /**
   * The last-update time (epoch ms, from the journal `dwf_run.time_updated`). Optional as above:
   * absent on an old server, the read side shows no time column. List ordering stays the storage layer job (most recently updated first);
   * this field is for display only - the read side must not re-sort by it, or it drifts from the server tie-break.
   */
  updatedAt?: number;
  status: "completed" | "errored" | "pending" | "running" | "stopped";
  /** Present only on `status === "stopped"`. */
  stopReason?: DynamicWorkflowRunStopReason;
  /** Which run this run was revised from; absent when not a revision. */
  resumedFrom?: string;
  /** Which revision stopped and replaced this run; absent when not replaced. */
  supersededBy?: string;
  /** The structured failure code of errored / stopped(provider|interrupted) (`ProviderStop` / `Interrupted` etc.). */
  failureCode?: string;
  failureMessage?: string;
  /**
   * Whether resumable. **Computed server-side by the same predicate as the resume gate**: a UI re-deriving it from status+failureCode
   * would one day disagree with it - the button lit while the command is refused.
   */
  resumable: boolean;
}

/** Cold-restores the complete Activity index; carries identity, state and event watermarks only, no script or results. */
export interface DynamicWorkflowActivityHistory {
  runs: Array<{ runId: string; status: string; sequence: number }>;
  childSessionIds: string[];
}
