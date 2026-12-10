/**
 * The boundary types of the execution engine.
 *
 * This module is a vocabulary of pure types + structured errors + constants, the contract of all three boundaries:
 * - Boundary A (host API): the sandbox script facade shim calls {@link WorkflowHostApi}.
 * - Boundary B (driver port): the engine core (a deterministic state machine) drives {@link WorkflowDriver} downward,
 *   and the driver reports progress upward through {@link WorkflowReportSink}.
 * - Journal: {@link JournalStorePort} exposes run/actor/node/event records through repository-style methods,
 *   onto which both the in-memory implementation and the future SQLite implementation land naturally (synchronous methods fit the node:sqlite DatabaseSync, and keep the core deterministic).
 */

import type {
  ArtifactContentOp,
  ArtifactOp,
  ArtifactPresetOp,
  WorldReadOp,
} from "../facade/registry.js";
import type { AskProgress, AskStats } from "./ask-observation-types.js";
import type { ActorSessionSeed } from "./imported-cache-types.js";
import type {
  GetNodeOptions,
  ListActorsOptions,
  ListEventsOptions,
  ListNodesOptions,
} from "./journal-read-types.js";

// ————————————————————————————————————————————————————————————————
// identity
// ————————————————————————————————————————————————————————————————

/**
 * The identity of one ask instance: site id x per-site execution ordinal.
 * The nth `ask("ask#3", …)` call is instance `ask#3@n` (ordinal starts at 1).
 */
export interface InstanceRef {
  siteId: string;
  ordinal: number;
}

/** The actor identity: creation site x ordinal (isomorphic to InstanceRef, but semantically an actor rather than an ask). */
export interface ActorRef {
  siteId: string;
  ordinal: number;
}

/**
 * The opaque actor handle handed to the script. The script-side `Agent` is only a thin wrapper holding it.
 * The engine maps an ActorId back to {@link ActorRef} internally; the format is invisible to the script but must be stably parseable.
 */
export type ActorId = string;

/** Renders an InstanceRef / ActorRef as a stable string `site@ordinal`, for logs and handles. */
export function refToString(ref: InstanceRef | ActorRef): string {
  return `${ref.siteId}@${ref.ordinal}`;
}

// ————————————————————————————————————————————————————————————————
// persona / ask message
// ————————————————————————————————————————————————————————————————

/**
 * The frozen actor persona, handed to {@link WorkflowDriver.createActorSession}.
 *
 * persona keeps identity only (name + system prompt). The model tier (`model?: "main" | "lite"`)
 * and the tool tier (`tools?: "default" | "readonly" | "none"`) are both retired: the host has no lite-model source, and
 * the only thing a tool tier bought was "the judge cannot edit files" - ordinary subagents never relied on a tier for that either; the ask text says it plainly.
 * Subagents always run on the parent session current model, with the full work toolset minus the interactive tools that could hang or overstep.
 * Whether submit_result is registered is decided by the driver together with the site graph (an all-untyped actor does not register it),
 * not expressed here - keeping persona describing identity only.
 *
 * Addendum 2026-09-26: a persona may name a **concrete** model (`model`, docs/dynamic-workflow/authoring.md
 * "Choosing a model per subagent"). That is not the retired tier coming back: a tier asked the host for a mapping it does not have,
 * while this is a model name the script wrote down verbatim, resolved at launch against the host model catalog into a binding table (of run-launched,
 * `modelBindings`). The engine only records this name, never interpreting it - table lookup and session building are the host business (bootstrap
 * workflow-actor-model.ts). It is **not** part of the cache identity (matchImportedActor of imported-cache.ts).
 */
export interface PersonaSpec {
  name?: string;
  system?: string;
  /** The model name the script wrote verbatim (`ModelRef` already erased into its name by lowering); absent = the model of the subagent running the run. */
  model?: string;
  /**
   * The tool budget of each ask (docs/dynamic-workflow/authoring.md "A subagent search budget").
   * The engine records without interpreting; the driver caps WebSearch accordingly. Like `model`, it does not enter the cache identity.
   */
  budget?: PersonaBudget;
}

/** The persona tool budget. `webSearch`: WebSearch count per ask, an integer in 0-{@link MAX_WEB_SEARCH_BUDGET_PER_ASK}. */
export interface PersonaBudget {
  webSearch?: number;
}

/** The default WebSearch cap per ask: in effect when the persona does not write `budget.webSearch`. */
export const DEFAULT_WEB_SEARCH_BUDGET_PER_ASK = 128;

/** The maximum WebSearch cap a persona may write (shared by compile-time 9013 and engine normalization). There is no "unlimited": a degenerate model would search forever. */
export const MAX_WEB_SEARCH_BUDGET_PER_ASK = 1024;

/**
 * The dispatched message of one ask: the instruction body + whether typed + the schema when typed (the structure is opaque to the core,
 * passed through only to {@link ValidateFn} and the driver schema trailer). The schema is produced by the schema-synthesis side,
 * and the core never interprets its shape.
 */
export interface AskMessage {
  instructions: string;
  typed: boolean;
  schema?: unknown;
}

// ————————————————————————————————————————————————————————————————
// validation
// ————————————————————————————————————————————————————————————————

/**
 * One validation violation, designed to be readable by the model in the repair tool_result: JSON path + expected + actual.
 * Shared with the schema submodule as one type (declared separately during parallel development, unified into schema/types after landing).
 */
export type { Violation } from "../schema/types.js";
import type { Violation } from "../schema/types.js";

/**
 * The injected validation function: `(schema, value) => violation list` (an empty list is a pass). The real validator is implemented
 * in parallel by another agent (src/schema/); the core depends only on this minimal contract, never importing its implementation.
 */
export type ValidateFn = (schema: unknown, value: unknown) => Violation[];

/** The static spec of each ask site: whether typed and its schema. An untyped site has no schema. */
export interface AskSpec {
  typed: boolean;
  schema?: unknown;
}

// ————————————————————————————————————————————————————————————————
// statistics / budgets
// ————————————————————————————————————————————————————————————————

/** The two reasons the import cache closes its gate: the subagent rewrite tools, and a live `world.run`. */
export type ImportCloseCause = "mutating-tool" | "world-run";

/**
 * The run-level capacity bound, fixed at submit and stored in dwf_run. Only the concurrency bound remains: the token budget and node cap were
 * removed wholesale (docs/dynamic-workflow/authoring.md) - they were never set in production or were mere gateposts; removal is the control surface.
 *
 * The value **may change more than once during the run lifetime**: a revision changing only `max_concurrency` acts on the live run
 * （{@link WorkflowEngine.setMaxConcurrency}，docs/dynamic-workflow/concurrency.md
 * ("Two bounds on a run"). The engine therefore replaces its whole held caps rather than mutating fields in place - the copies already recorded in
 * `run-started` / `run-caps-changed` events must stay as they were when recorded.
 */
export interface Caps {
  maxConcurrency: number;
}

// The terminal-state structured details (ProviderStop details, run-level stall observations) live in run-terminal.ts, re-exported
// verbatim from here: this file already hit the 400-line gate, and their consumers conventionally still take them from types.
import type { ProviderStopDetails, RunStallInfo } from "./run-terminal.js";

export type { ProviderStopDetails, RunStallInfo };

// ————————————————————————————————————————————————————————————————
// Structured errors (errors are first-class)
// ————————————————————————————————————————————————————————————————

// The error codes, the serializable form and WorkflowError itself live in errors.ts, re-exported verbatim from here (same
// reason as run-terminal.ts above: this file hit the 400-line gate, and consumers conventionally take them from types).
import type { WorkflowError, WorkflowErrorJson } from "./errors.js";

export { WorkflowError } from "./errors.js";
export type { WorkflowErrorCode, WorkflowErrorJson, WorkflowErrorMismatch } from "./errors.js";

// ————————————————————————————————————————————————————————————————
// Boundary A: host API (called by the sandbox script)
// ————————————————————————————————————————————————————————————————

/**
 * World-read operations (read-only, journalable). The vocabulary is derived from the world-read registry - adding a primitive is
 * one line in `facade/registry.ts`, no change needed here (see the container-key note at that module top).
 */
export type { WorldReadOp };

/**
 * The ops of user-facing artifacts (the vocabulary derived from the artifact registry, see `facade/registry.ts`).
 * `ArtifactContentOp` goes through {@link WorkflowHostApi.publishArtifact} (an effect, via the driver),
 * `ArtifactPresetOp` through {@link WorkflowHostApi.declareArtifact} (a declaration, not via the driver).
 */
export type { ArtifactContentOp, ArtifactOp, ArtifactPresetOp };

/**
 * The artifact reference handed to the script (the facade `ArtifactRef`): id + the version number minted by this publish.
 * The promise of a content member resolves with it.
 */
export interface ArtifactRef {
  id: string;
  version: number;
}

/**
 * The persisted form of one artifact version (the shape of `dwf_node.result_json`; a zod mirror exists on the shared side).
 *
 * Content members and preset members share one shape, each filling only its own half: content has `bytes`/`uri`/`sourcePath`,
 * presets have `spec`. Bytes **never** enter the journal - `uri` points at the tool-artifact store, which is the home of bytes.
 */
export interface ArtifactVersionRecord {
  id: string;
  kind: ArtifactOp;
  /** Starting from 1. A preset declaration is always 1 (a declaration has no versions, it happens once). */
  version: number;
  title?: string;
  description?: string;
  /** The MIME type of a content member (the extension table or `opts.contentType`). */
  contentType?: string;
  /** The byte count of a content member. */
  bytes?: number;
  /** The `forge-artifact://…` the store returns (a content member). */
  uri?: string;
  /** The workspace-relative original path (`file` only, for provenance and "show in workspace"). */
  sourcePath?: string;
  /** The spec of a preset member (the normalized shape; the engine compares duplicate declarations by canonicalJson). */
  spec?: unknown;
  /** The publish moment (epoch millis). Written by the driver / host - the engine has no clock. */
  publishedAt?: number;
  /**
   * This id is the run deliverable. Stamped by the **engine**,
   * not the driver: sticky by id - once one version carries it, every later version does, whether or not `primary` is written again at publish.
   */
  primary?: true;
}

/**
 * The driver request to execute one content-artifact publish (Boundary B).
 *
 * `version` is computed by the **engine** before dispatch (the count of completed rows of this id in the journal + 1) and passed down,
 * rather than letting the driver count it itself: the driver should not know the journal shape, and the store `toolCallId` must carry it
 * (one copy of bytes per version). Exactly one of `path` / `content`, by `op`; argument validation belongs to the driver.
 */
export interface ArtifactPublishRequest {
  runId: string;
  siteId: string;
  ordinal: number;
  op: ArtifactContentOp;
  id: string;
  version: number;
  /** `file`: a workspace-relative path. */
  path?: string;
  /** `markdown`: the body. */
  content?: string;
  /** The script-given `opts` (passed through verbatim; shape validation belongs to the driver). */
  opts?: unknown;
}

/**
 * The host API: the surface the facade shim of a lowered script calls across the sandbox boundary. All serializable, all async.
 * `createActor` returns the opaque handle synchronously; the session is created lazily at the first live dispatch.
 *
 * `worldRead` carries a **positional argument array**, not a per-op payload object: `files.grep(pattern, glob?)`
 * and `git.diff(base?, path?)` are multi-argument, `git.status()` takes none, and a single-string signature cannot hold them; a payload object
 * would move "branching by op" into lowering - exactly the place a new primitive most needs zero change. Lowering only passes through verbatim,
 * and the arity and validation of each op belong to the driver (the side that knows what a base ref looks like).
 */
export interface WorkflowHostApi {
  createActor(siteId: string, name?: string, persona?: string | PersonaSpec): ActorId;
  ask(siteId: string, actor: ActorId, instructions: string): Promise<unknown>;
  worldRead(siteId: string, op: WorldReadOp, args: unknown[]): Promise<unknown>;
  /**
   * Publishes an intermediate result. **Fire-and-forget (synchronous signature, no return value) yet sited and journaled** - this combination
   * is the entire design of report, and both halves are forced: a script publishing a finding has nothing to await, and
   * the run panel and completion notifications must not show the same finding twice after a resume, so it must journal.
   *
   * No driver round trip: the engine persists the node and emits the event in core (or silently skips on a replay hit), done.
   */
  report(siteId: string, item: unknown, artifactId?: string): void;
  /**
   * Control flow passed a `phase("…")` marker. Synchronous, no return value, no driver round trip, **no journal row**:
   * the engine emits one `phase-entered` event and is done. `name` is taken from the literal by lowering and edge-trimmed.
   */
  enterPhase(name: string): void;
  /**
   * The script reached an **uncompleted hole** (docs/execution-engine.md "Holes"). A Boundary A call, same posture as ask
   * minus one driver: the engine mints the ordinal, stamps the birth phase, records `hole-reached`, and parks the promise under the site,
   * until the main agent sends the body of this hole in the effective script via {@link import("./engine.js").WorkflowEngine.fillHole}
   * (`{code}`, the lowering `holeBodies[siteId]`). **No journal row**: a hole is not a node that settles itself,
   * and what the completion produces already sits on the run row as the effective script.
   *
   * A completed site (a hit in the cell fill table, or code the engine remembers this lifetime) should never reach here; the engine still answers
   * immediately with the remembered code, never parking, never recording an event, as defense. `prompt` is truncated before recording to
   * {@link import("./engine-holes.js").HOLE_PROMPT_MAX_CHARS}。
   */
  hole(siteId: string, name: string, prompt?: string): Promise<{ code: string }>;
  /**
   * Publishes a **content artifact** (`artifact.file` / `artifact.markdown`). The effect: the driver copies the bytes into
   * the store, one journal row lands, success resolves the {@link ArtifactRef}, failure **rejects catchably**.
   *
   * The same rule as `worldRead`: `args` is the positional argument array at the script call site (`[id, path, opts]`), packed verbatim
   * by lowering; this layer takes only the id the engine itself needs (the cap and version number want it), the rest passed through to the driver.
   */
  publishArtifact(siteId: string, op: ArtifactContentOp, args: unknown[]): Promise<ArtifactRef>;
  /**
   * Declares a **preset artifact** (`artifact.chart` / `table` / `metrics` / `board`). Synchronous, no return value,
   * **no driver**: a declaration has nothing to await; the engine validates the spec, persists the node and emits the event in core, done.
   *
   * Failures (illegal spec / same id different spec / over the cap) all failRun - a void return has no rejection channel, the same
   * argument as `report`.
   */
  declareArtifact(siteId: string, op: ArtifactPresetOp, args: unknown[]): void;
  log(message: string): void;
}

// ————————————————————————————————————————————————————————————————
// Boundary B：driver port
// ————————————————————————————————————————————————————————————————

/** An opaque reference of an actor session (on the production side, a spark session id). */
export interface SessionRef {
  readonly id: string;
}

/** The core verdict on one submit attempt, dispatched to the driver via respondToSubmit. */
export type SubmitVerdict =
  | { kind: "accept" }
  | { kind: "reject"; violations: Violation[] }
  | { kind: "nudge" };

/**
 * The downward port: side effects the core asks the driver to execute. The core is a pure deterministic state machine; side effects and progress reporting all live in the driver.
 * journal and emit hang on the driver: the core makes journal decisions through `driver.journal`,
 * and Boundary C fan-out through `driver.emit`.
 */
export interface WorkflowDriver {
  /**
   * Mints an actor session. `seed` is present **only when the actor consumed >=1 imported ask entries**
   * (the transcript truncation of amend-resume, see {@link ActorSessionSeed}): the driver must copy the first
   * `messageCount` messages of the source session into the freshly minted session before returning, and this step must be **idempotent** - skipped when the target session already has content,
   * which is the case of a post-crash resume re-attaching the same session id (session ids are minted by the driver purely deterministically from (runId, actorRef)).
   *
   * The parameter is optional: an existing driver implementation missing one parameter is legal TS, and a driver without seed semantics (fake,
   * pure-replay tests) may ignore it outright.
   */
  createActorSession(
    actor: ActorRef,
    persona: PersonaSpec,
    seed?: ActorSessionSeed,
  ): Promise<SessionRef>;
  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage): void;
  respondToSubmit(instance: InstanceRef, verdict: SubmitVerdict): void;
  cancelAsk(instance: InstanceRef): void;
  /**
   * Executes one world read. `args` is the **positional argument array** at the script call site, packed verbatim by lowering with no checking;
   * the arity and argument validation of each op belong to the driver (see {@link WorkflowHostApi.worldRead}).
   */
  executeWorldRead(op: WorldReadOp, args: unknown[]): Promise<unknown>;
  /**
   * Publishes the bytes of a content artifact: validates the argument shape,
   * resolves the workspace-relative path (out-of-bounds rejected), reads the bytes (cap+1 probe, over-limit rejected not truncated), decides
   * contentType by extension, writes the tool-artifact store, and returns the persistence record.
   *
   * **Optional**: a pure-replay / fake assembly has neither a store nor a filesystem. When absent, the engine
   * `ArtifactStoreUnavailable` rejects that node - a loud named failure, not a silent degradation (preset members are
   * unaffected, never passing through the driver anyway).
   */
  executeArtifactPublish?(request: ArtifactPublishRequest): Promise<ArtifactVersionRecord>;
  journal: JournalStorePort;
  emit(event: RunEvent): void;
  /**
   * Resource release after a run settles: the engine calls it exactly once after recording `run-settled` on each of the three terminal paths (complete / cancel / fail).
   * The production driver here runs the same app close-session chain for each actor runtime
   * (the runtime `closeBrowserSession`: beginShutdown + node_repl session release + browser session close)
   * and clears the session table; in-flight asks have already been aborted by cancelAsk at this point. Optional: a fake / pure-replay assembly has nothing
   * to release.
   */
  dispose?(): void;
}

/**
 * The model request of an in-flight ask is **waiting**:
 * - `cause: "slot"`: the next request queues at the process-level admission gate (the driver `tryAdmit` missed); no other fields.
 * - `cause: "backoff"`: the runner has scheduled a retry (`model_retry_scheduled`), carrying reason / attempt / delayMs / retryAfterMs.
 *   `reason` is a contracts `ModelRetryReason` value (`rate_limited` / `provider_overloaded` / `server_error` /
 *   `network_error` / `timeout` / `stream_idle_timeout` / `stale_connection` / `offpeak_queued` …），
 *   the pure package does not import contracts, hence an open string. `delayMs` is a relative quantity: the engine has no clock.
 */
export interface AskWaitInfo {
  cause: "slot" | "backoff";
  reason?: string;
  attempt?: number;
  delayMs?: number;
  retryAfterMs?: number;
}

/**
 * The reason for a process-level concurrency cap change (decision 8/22). `limit_lowered`: the governor lowered the growth ceiling of this key
 * (a run with a higher bound settled or was tuned down), pulling the cap to the new ceiling (docs/dynamic-workflow/concurrency.md
 * "The governor"). `seeded`: the user raised the bound of a run, the cap jumping straight to it (same doc, "Seeding").
 * An open string on the wire; old readers display it as an ordinary change.
 */
export type ConcurrencyChangeReason =
  | "rate_limited"
  | "provider_overloaded"
  | "offpeak_queued"
  | "recovered"
  | "idle_reset"
  | "limit_lowered"
  | "seeded";

/**
 * The governor cap adjustment of some provider key, fanned out to every run with an in-flight or waiting ask on that key
 * (persisting a process-level fact per run is acceptable redundancy - the journal can explain "why this run slowed down").
 */
export interface ConcurrencyChange {
  /** provider key（`${providerId}/${modelId}`）。 */
  key: string;
  previous: number;
  next: number;
  reason: ConcurrencyChangeReason;
  lastGood?: number;
  lastBad?: number;
  /** Rate limiting with Retry-After: the duration (relative) for which new dispatch is frozen. */
  cooldownMs?: number;
}

/**
 * The upward surface: the driver reports session progress into the core. The core implements this interface (the production driver holds its reference;
 * in phase-one tests the test itself plays "the model" calling these methods).
 */
export interface WorkflowReportSink {
  /** One submit attempt; the core validates and returns a verdict via respondToSubmit. */
  askSubmitAttempted(instance: InstanceRef, payload: unknown): void;
  /** A turn ended without a submit: the core decides a nudge, or settles the untyped ask from finalText. */
  askTurnEnded(instance: InstanceRef, finalText: string): void;
  /**
   * A progress observation at one turn resolution: the engine only
   * `record()`s it into `node-progress`, making no decision from it. **Must be called before the askStats of the same turn**
   * - the ordering of the two events is a read-side contract. Calls arriving after the run has settled are ignored.
   */
  askProgress(instance: InstanceRef, progress: AskProgress): void;
  /** Usage statistics: accumulates run usage and broadcasts usage/instance updates. */
  askStats(instance: InstanceRef, stats: AskStats): void;
  /** A driver-side unrecoverable error, settling the ask as failed. */
  askFailed(instance: InstanceRef, error: WorkflowError): void;
  /**
   * A deterministic model-side error: does **not** settle
   * the node, but stops the whole run as `stopped(provider)` (in-flight asks all aborted, same as cancel).
   * `error.code` must be `ProviderStop`. Calls arriving after the run has settled are ignored.
   */
  stopRun(error: WorkflowError): void;
  /** A run-level stall observation: the engine only `record()`s. */
  runStalled(info: RunStallInfo): void;
  /**
   * Three pure observations: the engine only `record()`s, making no decision.
   * Calls arriving after the run / the node has settled are ignored.
   */
  /** The next model request of this ask is waiting: the process-level admission gate (slot) or runner backoff. */
  askWaiting(instance: InstanceRef, info: AskWaitInfo): void;
  /** A model request of this ask truly went out (`model_request_started`, and not in executing before entering). */
  askExecuting(instance: InstanceRef): void;
  /**
   * The subagent of this ask is **about to** execute a tool that rewrites the workspace:
   * the engine closes the import cache accordingly. This is the only driver observation the engine decides from - the cache answers were spoken to the predecessor world,
   * which ceases to exist after the first write. The report comes before the tool acts (after PreToolUse, before the handler),
   * so the gate closes before the first byte lands on disk. Calls arriving after the run / the node has settled are ignored.
   */
  askMutating(instance: InstanceRef): void;
  /** The process-level governor adjusted the cap of the provider key this run sits on. */
  concurrencyChanged(change: ConcurrencyChange): void;
}

// ————————————————————————————————————————————————————————————————
// Boundary C: run events
// ————————————————————————————————————————————————————————————————

/**
 * Node kinds: ask, world-read, world-run or report (the latter three all actor-less, actorSeq-less).
 * `world-run` is the journaled command execution of world.run - a mechanism fully isomorphic to world-read, listed separately
 * for audit-surface honesty (an effect must not masquerade as a read).
 * `report` has a journal row yet is a node in neither graph - it emits progress, not order.
 * `artifact` is one publish or one declaration of a **user-facing product**,
 * having a row without a node in the same family as `report`: a deliverable is not a step anyone can await. Note: unrelated to `RunSettlement.artifact`
 * (the top-level return value).
 */
export type NodeKind = "ask" | "world-read" | "world-run" | "report" | "artifact";

/**
 * The **bounded** input of a world-read / world-run node (`dwf_node.input_json`). `args` is kept verbatim by position,
 * but when serialization exceeds {@link WORLD_READ_INPUT_MAX_BYTES} each item is cut into a string preview and
 * `truncated` set - the audit surface would rather honestly say "truncated" than stuff a 200 KB `node -e` code string whole into
 * a high-frequency-read table.
 */
export interface WorldReadInput {
  op: string;
  args: unknown[];
  truncated?: true;
}

/** The serialized byte cap of `WorldReadInput` (4 KB). */
export const WORLD_READ_INPUT_MAX_BYTES = 4096;

/** The semantic result of a node settlement. Replay hits are told apart by the `cached` flag on the event, not merged in here. */
export type NodeOutcome = "ok" | "failed" | "cancelled";

/**
 * The run lifecycle states. Three terminal states:
 * - `completed`: the script returned;
 * - `errored`: the script fault (the script threw, an engine contract violation) - not resumable, only revisable via `resume_from`;
 * - `stopped`: the run was stopped (`RunStopReason`), **always resumable**.
 *
 * The physical column `dwf_run.status` still holds the old five values (`failed` / `cancelled`) and is not migrated: this is the **logical** vocabulary,
 * and the old-new mapping lives only in the encoding/decoding of the SQLite repository (adapters `dwf-journal-codecs.ts`).
 */
export type RunStatus = "pending" | "running" | "completed" | "errored" | "stopped";

/**
 * Why a run stopped: `user` (the user canceled) / `model` (the main agent TaskStop) / `provider` (a deterministic model-side
 * error, see `ProviderStop`) / `interrupted` (the holding process died, the sandbox crashed / timed out / the protocol broke - host-side,
 * a re-run very likely fixes it) / `superseded` (stopped and replaced by an AmendWorkflow, the successor id in `supersededBy`;
 * **not resumable** - the living one is the successor).
 */
export type RunStopReason = "user" | "model" | "provider" | "interrupted" | "superseded";

/**
 * The run event vocabulary (Boundary C). Every state transition worth observing emits one event.
 * `compaction` is reserved for long-context compression - v1 never emits it, a placeholder so it can join non-destructively later.
 */
export type RunEvent =
  | { type: "run-started"; runId: string; caps: Caps }
  /**
   * The turn that initiated the run: `inputId` is the inputId of the turn
   * in the parent session that initiated this run (a hub-direct launch mints a UUID v7). **Recorded once, only in the lifetime that built the run**, right after the first
   * `run-started`; a resume re-emitting `run-started` does not emit it again - the subagent steps of one run therefore always hang under the same
   * message. Zero SQL: the anchor lives in journal events, not on a dwf_run column (deliberately no migration).
   * `phaseNames` is the script-declared phase table (declaration order), filled in by the submitting side from the causality graph; the sidebar mini-rail draws the stations
   * ahead from it. Likewise recorded once,
   * rebuilt for free by cold replay; absent when the script has no `phase()` marker.
   * `subagentModel` is which model the subagents of this run run on, canonical form `providerId/modelId[$reasoningLevel]`. Same host-metadata path as the anchor and the phase table: the engine **never reads it**,
   * recording it once with this event in the lifetime that built the run; the host reads the same string back from the event header on resume and on both read surfaces
   * (subagent sessions pick the model by "this field > resume pin > parent-session model", bootstrap
   * workflow-actor-model.ts). Likewise zero SQL - not on a `dwf_run` column. Absent means subagents run on the session model.
   * `phaseAlongside` and `phaseNames` **align by position**: `phaseAlongside[i]` is the index of the other phases
   * whose strands were still running when `phaseNames[i]` was entered (indexes land in the same `phaseNames`). The sidebar draws two parallel stations as
   * a double line segment from it; absent when no phases run in parallel, absence meaning "this rail is a straight line".
   * `scriptPath` is **which file** the script of this run came from (an absolute path). Rule-for-rule identical to `subagentModel`: the engine never reads it, recorded once
   * in the lifetime that built the run, zero SQL, and the host reads the same string back from the event header on both read surfaces. Absent means this run has no editable script
   * file (a project the draft could not be written into, a run initiated before this feature), the model side therefore falling back to the old inline-resubmit wording.
   * `subagentPermissionMode` is the permission mode of the subagents of this run (docs/dynamic-workflow/launch.md
   * "Permissions inside a run"): the permission-mode name of the initiating session (plan not carried in). Rule-for-rule identical to `subagentModel`:
   * the engine never reads it, recorded once in the lifetime that built the run, zero SQL, and the host reads it back from the event header at resume and
   * validates it, running subagents in that mode accordingly. Absent, or a value the host does not recognize, means subagents run on the strictest build
   * （decision 42）。
   */
  | {
      type: "run-launched";
      inputId: string;
      toolCallId?: string;
      parentSessionId?: string;
      phaseNames?: string[];
      subagentModel?: string;
      subagentPermissionMode?: string;
      /**
       * Every model name (verbatim) the script names -> the canonical string `providerId/modelId[$level]`
       * (docs/dynamic-workflow/launch.md "Models the script names"). The same path as `subagentModel`:
       * given by the submitting side, recorded once in the lifetime that built the run, never read by the engine. Absent when the script names no model.
       */
      modelBindings?: Record<string, string>;
      scriptPath?: string;
      phaseAlongside?: number[][];
      /**
       * Which indexes of `phaseNames` are **uncompleted holes** (docs/execution-engine.md "Holes"): a hole takes
       * its position in the phase table by name, and the sidebar draws that station dashed accordingly. Aligned by the same rule as `phaseAlongside`, same vehicle same rule
       * (given by the submitting side, not read by the engine); absent when the script has no holes.
       */
      holes?: number[];
    }
  /**
   * `phaseName` records the phase name the most recent `enterPhase` specified at instance birth.
   * Appears only on **birth events** - the actor `actor-created`,
   * the node `node-queued`, and on a cache hit (replay / amend-resume) the
   * `node-settled { cached: true }` standing in for queued; the other `node-*` events do not carry it, reducers carrying it forward by the
   * `actorSiteId` precedent. Instances born before any marker lack the key entirely.
   *
   * It is **not** the current phase at the moment this event is emitted: a node-queued may be postponed by a hold rule past the next marker
   * emitted only after, while the birth moment was in the previous phase.
   */
  | {
      type: "actor-created";
      actor: ActorRef;
      name?: string;
      persona?: PersonaSpec;
      phaseName?: string;
    }
  | {
      type: "node-queued";
      instance: InstanceRef;
      kind: NodeKind;
      actor?: ActorRef;
      actorSeq?: number;
      phaseName?: string;
      /**
       * The first {@link INSTRUCTIONS_HEAD_MAX_CHARS} characters of the author instruction (edge-trimmed, no ellipsis added),
       * present only on ask nodes. The only answer on the event rail to "what is this subagent doing": the full instructions live only in
       * `dwf_node.input_json`, and the read surfaces (run detail, GetWorkflowRun) never read that table for a one-line summary.
       *
       * What is taken is the instruction at the **admission moment**, the copy before the engine trailer is appended - the trailer is the engine words, not the author's.
       */
      instructionsHead?: string;
    }
  /**
   * Dispatch: the driver is told to start. The ask one **repeats its own birth facts** - `kind` / `actor` /
   * `phaseName` / `instructionsHead` verbatim identical to the instance `node-queued`, and `actorName` /
   * `actorPhaseName` are the `name` / `phaseName` its subagent `actor-created` carried.
   *
   * Why repeat facts already emitted: the read-side table is **bounded**, and "important" happens at dispatch, not
   * at queueing (docs/dynamic-workflow/presentation.md). A run of 2000 agents emits all its
   * `actor-created` / `node-queued` in the first few seconds, the table filled by the first 1024 queuers with none settled,
   * and every instance **actually running** after that would never enter the table. Carrying the birth facts, this event is a self-sufficient birth:
   * the read side can take the instance together with its subagent into the table without looking back for the long-rejected queued.
   *
   * Both phase names are **birth stamps**, not the current phase when this event is emitted: a queued ask can be stuck behind the concurrency ceiling
   * while the script has long walked into later phases (for stamping see engine-phase-stamp.ts, reading the table written at mint points).
   * A world-read dispatch carries none of these keys: it is emitted right after its own `node-queued`, and has no subagent.
   */
  | {
      type: "node-dispatched";
      instance: InstanceRef;
      kind?: NodeKind;
      actor?: ActorRef;
      actorName?: string;
      actorPhaseName?: string;
      /**
       * The `model` of its subagent persona (the name written in the script, verbatim): repeating the birth fact for the same reason as `actorName`,
       * letting a subagent the read side takes into the table at dispatch also carry its model (the host derives the canonical string from the binding table).
       */
      actorPersonaModel?: string;
      phaseName?: string;
      instructionsHead?: string;
    }
  | { type: "node-repairing"; instance: InstanceRef; attempt: number; violations: Violation[] }
  | { type: "node-nudged"; instance: InstanceRef }
  /**
   * The three observation events of adaptive concurrency. Same family as escalation:
   * the engine core makes no decision from them; they are only facts the driver / governor observed, `record()`ed by the engine into
   * journal + fan-out. `node-waiting` <-> `node-executing` is a self-loop between dispatched and settled
   * (`executing` thereby becoming an **observable** phase), changing no journal record of the node
   * (writing no dwf_node).
   */
  | ({ type: "node-waiting"; instance: InstanceRef } & AskWaitInfo)
  | { type: "node-executing"; instance: InstanceRef }
  | ({ type: "concurrency-changed" } & ConcurrencyChange)
  /**
   * This run's **own** concurrency bound was changed in place (docs/dynamic-workflow/concurrency.md
   * "Two bounds on a run"): a revision carrying only `max_concurrency` acts on the live run, same
   * runId, no successor minted, no in-flight ask lost.
   *
   * Belongs to a **different boundary** from the adjacent `concurrency-changed`, do not conflate: that one is the governor observation of the process-level shared cap
   * (unit: model requests, the engine only records); this one is the in-flight ask bound of this run, and the result of a **command**
   * - swapping caps, writing `dwf_run.caps_max_concurrency`, and emitting this event happen in one synchronous step, the three always consistent.
   * `previous` is the copy before the change: the read side wants to say "8 -> 2", underivable from a single caps value.
   */
  | { type: "run-caps-changed"; runId: string; caps: Caps; previous: Caps }
  | {
      type: "node-settled";
      instance: InstanceRef;
      outcome: NodeOutcome;
      cached?: boolean;
      error?: WorkflowErrorJson;
      /** Present only with `cached: true`: a hit node has no queued, and this is its birth event. */
      phaseName?: string;
      /**
       * The following four are present only on an **ask cache hit** (replay hit and amend import hit share the same posture): this settlement
       * is the birth event, so it **re-emits the birth facts** - the `kind` / `actor` /
       * `actorSeq` / `instructionsHead` a `node-queued` would have carried, for the same reason `node-dispatched` re-emits them: a read side that never saw this
       * instance queued (a revision run starts from an empty table) must also know whose answer this is. Without them, a subagent whose asks all hit is
       * "not started" on the read surface. A world node cache settlement carries none: it has no subagent.
       */
      kind?: NodeKind;
      actor?: ActorRef;
      actorSeq?: number;
      instructionsHead?: string;
      /**
       * Present when the answer is read from the **predecessor transcript** (an import hit, or a replay of an imported row at revision-run resume); the value is
       * the session holding that exchange (the import candidate `transcriptSourceSessionId`). This run built no session for this hit,
       * and the transcript read surface must look in that session (docs/dynamic-workflow/presentation.md "Subagent
       * transcripts"). Absent means the answer was produced in a session of this run itself.
       */
      sourceSessionId?: string;
    }
  /**
   * The progress of one ask at one turn resolution.
   * Same family as the escalation / concurrency observations: **the engine core never interprets it**, only `record()`s - it changes no scheduling
   * decision, enters no inputHash, and replay never compares it. The order of the two events of one turn is payload-bearing:
   * this one precedes `usage-updated`, so whoever reads the new usage has already read the progress that earned it.
   */
  | ({ type: "node-progress"; instance: InstanceRef } & AskProgress)
  /** Run-level token usage update: carries the total spent directly (the journal spent_tokens written in sync, the two always equal). */
  | { type: "usage-updated"; spentTokens: number }
  | { type: "log"; message: string }
  /**
   * The import cache of amend-resume closed: some live subagent is about to
   * rewrite the workspace (`cause: "mutating-tool"`, `actorName` its effective name), or a `world.run` executed live
   * (`cause: "world-run"`). At most one per run; a revision run crashed and resumed restores "the gate is closed" from it - this is
   * the **only** fact source of the gate closing, no longer inferred from "an ask once went live". A non-revision run has no table to close and never emits it.
   */
  | { type: "import-cache-closed"; instance: InstanceRef; cause: ImportCloseCause; actorName?: string }
  /**
   * Control flow passed a `phase("…")` marker. **No site, no journal row, no driver round trip** - a marker is not a step of work, only
   * a tick of "how far it ran". `name` is the author original word (edge-trimmed, the same key the analyzer mints phase ids with);
   * `ordinal` counts by name, **emitted on every evaluation**: a same-named re-entry is +1, and the analyzer likewise reads a second same-named marker as
   * a back edge. At resume the script re-run re-emits the prefix (no journal row to dedupe by), and monotone-reducing consumers are immune.
   */
  | { type: "phase-entered"; name: string; ordinal: number }
  /**
   * The script reached an uncompleted hole (docs/execution-engine.md "Holes"). `instance` is
   * `<hole id>@ordinal` - the ordinal minted in the same family as nodes, but with **no journal row**; `phaseName` is the birth phase,
   * stamped from the same table as `node-queued`. `prompt` is already truncated to 4000 characters. After resume a still-waiting hole is
   * re-reached by the script and recorded again (no row, no ordinal to collide).
   */
  | {
      type: "hole-reached";
      instance: InstanceRef;
      name: string;
      prompt?: string;
      phaseName?: string;
    }
  /**
   * `fillHole`: the effective script has been written back onto the run row, and the parked branch released. `phaseNames` is the phase table of the effective script
   * (holes taking positions by name), `holes` the indexes of still-uncompleted holes in it (aligned by the same rule as `run-launched.holes`),
   * the sidebar redrawing stations from it without waiting for the display payload; `filledBy` is the session that completed it.
   */
  | {
      type: "hole-filled";
      siteId: string;
      filledAt: number;
      filledBy?: string;
      phaseNames: string[];
      holes?: number[];
      /**
       * The draft this completion minted for a run that originally had none (docs/dynamic-workflow/launch.md "The draft
       * after a fill"). `run-launched.scriptPath` is written only once, in the lifetime that built the run; a cold read surface looking only at it would, after a restart,
       * never find the one the completion minted - so the later-minted path lands in the journal with this event, and cold reads take the last one present.
       * A completion over an existing draft (rewritten in place, path unchanged) does not carry it.
       */
      scriptPath?: string;
    }
  /**
   * One published intermediate result, exactly once per **non-skipped** report call (a replay hit is silently skipped,
   * never re-emitted). It walks exactly the same route as other run events (progress sink -> bounded session event -> projection reducer),
   * ending at the Results area of the run panel.
   *
   * `artifactId` present means this item was also fed to that preset artifact (`report(item, "perf")`) - the projection increments
   * its `itemCount` accordingly, and the board hook takes the count change as the signal for incremental fetching.
   */
  | { type: "report"; instance: InstanceRef; item: unknown; artifactId?: string }
  /**
   * A new version of a **user-facing product** is in place: one per successful publish of a content member, one per truly-landed
   * declaration of a preset member (an idempotent no-op emits none). The same rule as report - a replay hit does not re-emit, cold recovery reads from the journal.
   *
   * The success path **emits only this one**, none of the node lifecycle events (node-queued / dispatched / settled).
   * The same argument as `report`: an artifact is a deliverable, not a step anyone can await, and it is a node in neither graph.
   */
  | { type: "artifact-published"; instance: InstanceRef; artifact: ArtifactVersionRecord }
  /**
   * A content-artifact publish failed (the node lands in the journal as `failed`, the script side gets a catchable rejection).
   *
   * **Deliberately not reusing `node-settled{failed}`**: readers of that event reduce it into `nodes[]` and require the site to
   * have a corresponding node in the graph, while an artifact site **enters no graph** - a node-settled landing on such a site is, in the run
   * panel, an unexplainable "unknown node", and the graph layer reports an unrecognized site id. A publish failure therefore
   * needs its own event: carrying enough to render a failure card (id / kind / structured error) without masquerading as a step of
   * work. A replay hitting a failure record **does not re-emit** (same as report / artifact-published).
   */
  | {
      type: "artifact-failed";
      instance: InstanceRef;
      id: string;
      op: ArtifactContentOp;
      error: WorkflowErrorJson;
    }
  | { type: "compaction"; actor: ActorRef }
  /**
   * An actor escalated a blocking question to the main agent and parked inside its own ask awaiting the answer.
   *
   * **The engine core never emits these two events** - they are emitted by the driver within the boundary of executing the ask (same layer as the repair /
   * nudge rounds); the zero-I/O state machine does not perceive escalations. Why they still live in this vocabulary: they walk the same two rails as
   * other run events (the journal dwf_event + the real-time fan-out of driver.emit), and the shape of those two rails
   * is defined by `RunEvent`. An escalation **writes no dwf_node row** (waiting is not work).
   */
  | {
      type: "escalation-raised";
      qid: string;
      actor: ActorRef;
      /**
       * The actor **effective name** (= the `spec.name` after `normalizePersona`, the one on the `actor-created`
       * event, and the one amend-resume uses as the cache identity key). Absent for an anonymous actor,
       * and no fallback label is synthesized - each consumer decides how to render "nameless".
       */
      actorName?: string;
      question: string;
      context?: string;
      /**
       * The asking moment (epoch millis). **Required**: the first question a reader asks is always "how long has this question been waiting",
       * and no other clock is available on the event rail - `dwf_event.time_created` exists only on the durable rail, and the real-time rail
       * (driver.emit -> progress sink -> sidebar) cannot reach it; letting the UI fall back to "the local moment the event was received" would
       * display every question as just-asked when a cold start replays the whole history.
       *
       * The **same instant** as the snapshot `pendingQuestions[].askedAt` (the driver takes `Date.now()` once,
       * shared by the event and the parking record), so the waiting durations on the two read surfaces always agree.
       */
      askedAt: number;
    }
  | { type: "escalation-resolved"; qid: string; answer: string }
  /** A run-level stall observation (see {@link RunStallInfo}); calls arriving after the run settles are ignored. */
  | ({ type: "run-stalled" } & RunStallInfo)
  /**
   * `stopReason` is present only when `status === "stopped"`; `error` is always present on `errored`, and on
   * `stopped` only for `provider` (`ProviderStop`) and `interrupted` (`Interrupted`).
   */
  | {
      type: "run-settled";
      status: RunStatus;
      stopReason?: RunStopReason;
      /** Present when `stopReason === "superseded"`: the new run minted by the revision that stopped this run. */
      supersededBy?: string;
      error?: WorkflowErrorJson;
    };

// ————————————————————————————————————————————————————————————————
// Journal store port + records
// ————————————————————————————————————————————————————————————————

/** The dwf_run record (the core hard-depends only on caps/status/failure; the rest is reserved for phase-two shaping). */
export interface RunRecord {
  runId: string;
  parentSessionId?: string;
  cwd?: string;
  /**
   * The human-given run name (the optional `input.name` of `CreateWorkflow`). Pure display metadata: the engine never reads it,
   * persisted only at createRun together with scriptText / cwd, for the host enumeration surface to use as a label - otherwise a cross-session
   * listing could only show bare runIds. Absent means unnamed (the read side falls back to the script first line, never writing back).
   */
  name?: string;
  /**
   * The CreateWorkflow tool call id that initiated this run. Pure host metadata: the engine never reads it, persisting it only at createRun
   * together with scriptText / cwd. It is the only association anchor surviving a restart - the `workflowRuns` projection does not live
   * across processes, and the tool-card join and resume notification anchors can only be restored from here.
   */
  toolCallId?: string;
  scriptText?: string;
  scriptHash?: string;
  /**
   * The arguments of this run (the declarative parameters of a saved workflow, validated with defaults backfilled).
   *
   * Part of the run **identity**, level with `scriptText`, not display metadata: resume replays the arguments stored
   * here and never accepts new ones - new arguments are a different run and should walk a fresh confirmation window. Absence (the NULL of old rows)
   * reads as `{}`, never backfilled (invariant 6/7).
   */
  args?: Record<string, unknown>;
  /**
   * The amend-resume lineage pointer: which predecessor run this run was revised from. Host metadata the engine never reads, persisted only at createRun with the rest
   * of the metadata. A revision is a **supersede** - a new runId, a new script, zero touches on the predecessor row - so the only link between the two sides
   * is this pointer: resume rebuilding the import cache (`port.resume` rebuilds the ImportedCache upon seeing it present) and
   * the UI "continued from run X" are both restored from here. Absent means this run is not a revision (most runs).
   */
  resumedFrom?: string;
  caps: Caps;
  /** The accumulated token usage (an observation surface, not a control surface). */
  spentTokens: number;
  status: RunStatus;
  /** Present when `status === "stopped"` (old rows decode absence => `user`; see the repository codecs). */
  stopReason?: RunStopReason;
  /** Present when `stopReason === "superseded"`: the successor run replacing this one (the two ends of the same edge as its `resumedFrom`). */
  supersededBy?: string;
  failure?: WorkflowErrorJson;
  /** The script top-level return value. Present only for completed runs (an `undefined` artifact means the whole field is absent). */
  result?: unknown;
}

/** The dwf_actor record, unique(runId, siteId, ordinal). */
export interface ActorRecord {
  runId: string;
  siteId: string;
  ordinal: number;
  name?: string;
  persona?: PersonaSpec;
  sessionId?: string;
  /**
   * Which model the actor actually ran on (`providerId/modelId`), written by the driver side.
   *
   * Why not stuffed into `persona`: persona is the frozen identity the engine writes synchronously at createActor, while the model is a host
   * fact (the parent-session choice **at that moment**), invisible to the engine. Two fields, so identity and host fact each have one author,
   * and whoever wrote it answers for it.
   *
   * Why persist it: the run cost becomes auditable, and resume can re-attach to **the same** model - the parent session switching its main model between two
   * runs will not quietly swap the model mid-run (a pin; see bootstrap),
   * workflow-actor-model.ts）。
   *
   * Same family as `sessionId` ("driver-owned fields"): the engine putActor only carries an existing value through verbatim
   * (see createActor of engine.ts and ensureSession of scheduler.ts), never producing one itself.
   */
  resolvedModel?: string;
}

/**
 * The persisted state of a node. A node persists as `running` at **admission** (carrying actorSeq and inputHash),
 * updated to completed/failed at settlement. A node that crashed mid-execution therefore leaves a `running` record in the journal,
 * re-dispatched live at resume by its recorded actorSeq position (rather than short-circuited as a finished result).
 *
 * **The report node is the only exception to this "two-write" rule**: it is written once, persisted directly as `completed` - with no driver
 * call between admission and settlement, there is nothing that could fail in between.
 */
export type NodeRecordStatus = "running" | "completed" | "failed";

/**
 * The dwf_node record. unique(runId, siteId, ordinal); asks additionally
 * unique(runId, actorSiteId, actorOrdinal, actorSeq). world-read and report have empty actor* and
 * actorSeq; a report row further satisfies: one write, status always `completed`, `result` being the reported item,
 * `inputHash` covering that item (defensively compared on a replay hit).
 */
export interface NodeRecord {
  runId: string;
  siteId: string;
  ordinal: number;
  kind: NodeKind;
  actorSiteId?: string;
  actorOrdinal?: number;
  actorSeq?: number;
  inputHash: string;
  status: NodeRecordStatus;
  result?: unknown;
  error?: WorkflowErrorJson;
  stats?: AskStats;
  /**
   * The id of a **user-facing product** (the `dwf_node.artifact_id` column). Two kinds of rows carry it: the `kind: "artifact"` row
   * (the artifact it publishes/declares), and a labeled `kind: "report"` row (which preset this item was fed to).
   * The latter is exactly where the invariant "a board = a projection of the journal" lands - every point of a board is a row
   * `kind = report and artifact_id = ?`. All other rows leave it empty.
   */
  artifactId?: string;
  /**
   * **World-read / world-run nodes only**: the op and arguments this station
   * actually executed, **bounded** ({@link WorldReadInput}). `inputHash` only answers "is it the same input",
   * never "what the input was" - the workspace transcript must say *what ran*, not just *something ran*.
   * Written at admission (the same putNode as `inputHash`), carried verbatim by the settle upsert; rows before 0030 and
   * ask / report / artifact rows all lack it.
   */
  input?: WorldReadInput;
  /**
   * **Ask nodes only**: after the full exchange of this ask (repair / nudge rounds and the closing messages after submit included) ends,
   * the length of that actor session message log - a count offset, not a message id range.
   *
   * A driver-owned backfill field (same family as the `stats` backfill, likewise persisted via a getNode + putNode read-modify-write), never
   * produced by the engine. A count is stored rather than an id range because the key property of a count is **invariance under prefix copying**: copy the first
   * N messages of a source session into a new session, every message id changes while the count holds, so the boundary value of a copied ask stays
   * valid in the new session verbatim. This is exactly the foundation of the amend-resume full-fidelity transcript truncation (and of chained revisions).
   */
  messageBoundary?: number;
}

/** One persisted event, its sequence monotonically assigned by appendEvent. */
export interface StoredEvent {
  sequence: number;
  event: RunEvent;
  /**
   * The moment the storage layer appended this event (epoch millis). The only clock of every "how long ago" in the event log:
   * the age of a log row, the moment of a subagent last action, how long a run has stalled - all computed from it alone.
   * Letting readers fall back to `Date.now()` on the spot is wrong - it would mark a whole week-old history as "just now" in a cold replay.
   *
   * Optional in the type, so test doubles implementing the port keep compiling; both **real** implementations (the SQLite `time_created`
   * column, the append-time stamp of the in-memory one) must fill it, and the contract tests pin this.
   */
  timeCreated?: number;
}

// The read-side options (kinds / types / withResult / reportItems …) live in journal-read-types.ts (the max-lines split).
export type {
  GetNodeOptions,
  ListActorsOptions,
  ListEventsOptions,
  ListNodesOptions,
  RunEventType,
} from "./journal-read-types.js";

/**
 * The persisted content accompanying a run settlement. Its reason to exist is **one write**: terminal state and artifact in two UPDATEs,
 * with a crash in between, would mint a run that is `completed` but whose artifact is unrecoverable. An absent key means "do not touch the column"
 * (the engine `running` writes and historical rows predating the column both rely on this semantics).
 */
export interface RunSettlementRecord {
  /** Written together with `status === "stopped"`; other states do not carry it. */
  stopReason?: RunStopReason;
  /** Written in the same stroke as `stopReason === "superseded"` (the stopped envelope is rewritten wholesale; two strokes would lose it). */
  supersededBy?: string;
  failure?: WorkflowErrorJson;
  result?: unknown;
}

/**
 * The journal store port: repository-style, synchronous methods, no SQL leakage. The in-memory implementation is journal-memory.ts;
 * the SQLite implementation and the in-memory one share this port. The old test entry was removed with the Vitest cleanup, keeping the production compile free of undeclared test frameworks.
 */
export interface JournalStorePort {
  createRun(record: RunRecord): void;
  getRun(runId: string): RunRecord | undefined;
  updateRunStatus(runId: string, status: RunStatus, settlement?: RunSettlementRecord): void;
  /**
   * Persists the accumulated token usage alone (a high-frequency small write outside run settlement). An unknown runId must throw;
   * never touches status / failure - usage updates and run settlement are two independent write paths.
   */
  updateRunUsage(runId: string, spentTokens: number): void;
  /**
   * Persists the concurrency bound of this run alone (`dwf_run.caps_max_concurrency`). An unknown runId must throw;
   * **touches only this column** - state, usage and the settlement bag are all outside this write, same family as {@link updateRunUsage}.
   *
   * It is the **second writer** of that column (the first being {@link createRun}): a revision changing only `max_concurrency`
   * acts in place on the live run, and resume reuses the caps on the row - unpersisted, a recovery comes back with the old bound.
   * （docs/dynamic-workflow/concurrency.md「Two bounds on a run」）。
   */
  updateRunCaps(runId: string, caps: Caps): void;
  /**
   * Writes the **effective script** back onto the run row (`dwf_run.script_text` / `script_hash`, docs/execution-engine.md
   * "Holes"). It is the second writer of these two columns after {@link createRun}: a completion splices the hole body into
   * the script, and resume thereafter matches the hash on the row against the text on the row, so the two columns **must be written in one stroke**. An unknown runId must throw;
   * everything else on the row (state, usage, bounds, settlement bag, metadata) is outside this write, same family as
   * {@link updateRunUsage}.
   */
  updateRunScript(runId: string, scriptText: string, scriptHash: string): void;

  putActor(record: ActorRecord): void;
  getActor(runId: string, siteId: string, ordinal: number): ActorRecord | undefined;
  listActors(runId: string, opts: ListActorsOptions): ActorRecord[];

  putNode(record: NodeRecord): void;
  getNode(
    runId: string,
    siteId: string,
    ordinal: number,
    opts?: GetNodeOptions,
  ): NodeRecord | undefined;
  /** The read side must say what it wants (docs/execution-engine.md "Reading the journal"); a whole-table read or write takes `"all"`. */
  listNodes(runId: string, opts: ListNodesOptions): NodeRecord[];
  /** `count(*)`: a reader wanting only the row count need not read the rows out. */
  countNodes(runId: string, kind: NodeKind): number;
  /**
   * The sum of the UTF-8 serialized byte counts of `result` across the rows of that kind (the bytes of `JSON.stringify(result)`; rows without results
   * count 0). A reader wanting only the byte count (resume restoring the run-level byte count of reports) need not read the results: on the SQLite side it is
   * `sum(octet_length(result_json))`, the length read from the row header, never touching the result itself.
   */
  sumResultBytes(runId: string, kind: NodeKind): number;

  appendEvent(runId: string, event: RunEvent): StoredEvent;
  /**
   * Lists events in ascending sequence. Type filtering, cursor, limit and report-item stripping must all happen at the storage layer,
   * never fetch-all-then-slice - the whole point of pagination and filtering is not reading the whole journal into memory.
   * An unknown runId and an out-of-range cursor both return an empty array (no throw): within the race window between projection and journal,
   * a client coming back with a not-yet-existing cursor is normal timing.
   */
  listEvents(runId: string, opts: ListEventsOptions): StoredEvent[];
}

// The driver observation vocabulary for asks (usage + progress) lives in ask-observation-types.ts (same reason); re-exported here to keep the reference path.
export {
  INSTRUCTIONS_HEAD_MAX_CHARS,
  LAST_TOOL_NAME_MAX_CHARS,
  LAST_TOOL_TARGET_MAX_CHARS,
} from "./ask-observation-types.js";
export type { AskLastTool, AskProgress, AskStats } from "./ask-observation-types.js";

// ————————————————————————————————————————————————————————————————
// The import cache (amend-resume)
// ————————————————————————————————————————————————————————————————

// The import-cache data structures live in imported-cache-types.ts (split out when this file hit max-lines); re-exported here to keep the reference path.
export type {
  ActorSessionSeed,
  ImportedActorCandidate,
  ImportedAskEntry,
  ImportedInFlightAsk,
  ImportedRunCache,
  ImportedWorldEntry,
} from "./imported-cache-types.js";

// ————————————————————————————————————————————————————————————————
// Policy constants (part of this contract)
// ————————————————————————————————————————————————————————————————

/** The cap on in-node repairs (rejection retries): 3. */
export const REPAIR_ATTEMPTS = 3;

/** The cap on nudges when a turn ends without a submit: 1. */
export const NUDGE_ATTEMPTS = 1;
