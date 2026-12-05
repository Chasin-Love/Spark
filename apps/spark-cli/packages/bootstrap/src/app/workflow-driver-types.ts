// ============================================================
// AgentRuntime-backed WorkflowDriver: shared types
// ============================================================
// workflow-driver.ts hit the oxlint max-lines cap (400 lines), so the driver dependency bag
// (AgentRuntimeWorkflowDriverDeps), the runtime factory signature (ActorRuntimeFactory) and the per-actor session
// runtime state (SessionState) were split into this file, shared by workflow-driver.ts / workflow-driver-escalation.ts /
// workflow-driver-helpers.ts; the public surface (ActorRuntimeFactory) is still exported from workflow-driver.ts.
// Types only here, zero runtime code.

import type {
  ExecutionPort,
  FileSystemPort,
  Logger,
  ModelRequestAdmission,
  SessionId,
  SubmitVerdict as ContractsSubmitVerdict,
  ToolArtifactStorePort,
  WorkflowEscalatePort,
  WorkflowWebSearchBudgetPort,
  WorkflowSubmitPort,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import type {
  ActorSubmitProfile,
  ActorRef,
  ActorSessionSeed,
  InstanceRef,
  JournalStorePort,
  PersonaSpec,
  RunEvent,
  SessionRef,
} from "@spark/dynamic-workflow";
import type { ActorTranscriptStore } from "./workflow-actor-transcript.js";
import type { WorkflowConcurrencyPort } from "./workflow-concurrency-governor.js";
import type { ActorModelActivity, WorkflowClock } from "./workflow-driver-concurrency.js";
import type { ActorSessionQuiescence } from "./workflow-driver-quiescence.js";
import type { WorkflowEscalationRegistry } from "./workflow-escalation-registry.js";
import type { WorkflowRunSeatGate } from "./workflow-seat-gate.js";

/** An externally settleable promise. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

/**
 * The actor runtime factory: given session id / actor / persona / the session-level submit port, produce an assembled
 * child AgentRuntime. Injecting submitPort registers the submit_result tool for that session (the core registration gate is the port being present).
 *
 * Abstracting "how to construct the runtime" into an injection point: production wraps createScriptWorkflowAgentRuntime (with the real model adapter
 * and the full deps); tests use a minimal deps bag + a scripted model adapter. The driver body manages only lifecycle and bridging.
 *
 * Returning a Promise is allowed: production must persist the actor session and build the task link before returning, and
 * `session_task_link.child_session_id` has an FK on `session(id)`, so "build the session row" must come before "build the link".
 * The engine ensureSession awaits createActorSession, so awaiting here is naturally safe - before the first ask
 * is dispatched, the session is fully persisted.
 */
export type ActorRuntimeFactory = (input: {
  sessionId: SessionId;
  actor: ActorRef;
  persona: PersonaSpec;
  submitPort: WorkflowSubmitPort;
  /**
   * The submit profile of that actor. The factory decides by it which submit_result to register: `untyped` -> **no submitPort injected** (the core
   * registration gate is the port being present, so no tool); `mono` -> inject the port + `workflowSubmitSchema` (the typed declaration);
   * `generic` -> inject only the port (todays generic declaration). The driver looks it up from deps.actorSubmitProfiles by actor site,
   * absent reading as generic.
   */
  submitProfile: ActorSubmitProfile;
  /**
   * The session-level escalation port. Injection is exactly isomorphic to submitPort:
   * the port being present registers the `escalate` tool for that session (the core registration gate is the port being present), **always injected, no
   * opt-in** - the actor most likely to hit an unforeseen wall is exactly the one its author did not mark.
   */
  escalatePort: WorkflowEscalatePort;
  /**
   * The per-ask WebSearch budget port: the count lives in the driver session state (zeroed at startAsk), the ceiling comes from
   * the persona `budget.webSearch`, the default when absent. Always injected, passed down to runtime deps by the same road as the escalation port.
   */
  webSearchBudgetPort: WorkflowWebSearchBudgetPort;
  /**
   * The amend-resume session seed, present only when this actor consumed >= 1 imported ask entry.
   *
   * The factory needs one thing of it: `resolvedModel` is the **model pin the predecessor resolved**, and it must
   * override tier re-resolution like a pin in the journal (silently swapping models under transcript continuation is exactly the identity mutation pins exist to prevent). The transcript copy itself is not the factorys business - the driver does it **after** the factory returns (the session row must exist first,
   * `message.session_id` having an FK on `session(id)`).
   */
  seed?: ActorSessionSeed;
  /**
   * The model-request admission port of that actor runtime:
   * present only when the driver got the governor port; the factory puts it into the runtime deps `modelRequestAdmission`,
   * and every model-request attempt of the runner passes the gate through it first. Absent means this runtime is not gate-constrained.
   */
  modelRequestAdmission?: ModelRequestAdmission;
}) => AgentRuntime | Promise<AgentRuntime>;

/** The deps needed to construct an AgentRuntime-backed driver (journal and emit are provided and held by the caller/harness). */
export interface AgentRuntimeWorkflowDriverDeps {
  journal: JournalStorePort;
  emit: (event: RunEvent) => void;
  /** The filesystem port where world-read (files.glob / files.read / files.grep) lands. */
  fileSystemPort: FileSystemPort;
  /**
   * The subprocess execution port where git.* world-read lands (cwd = the workspace root).
   *
   * **Required, not optional**: optional would give a silently degraded run path - `git.*` works in production but silently becomes
   * "not a git repository" in an assembly that forgot the wiring, and those two failures look exactly alike in a script. Rather let a wiring error
   * surface at compile time (this packages established practice for fileSystemPort as well).
   */
  executionPort: ExecutionPort;
  /**
   * The parking registry of escalation Q&A. The driver registers parked questions here,
   * and the run service `resolveQuestion` sends answers back through the same table.
   *
   * **Required, not optional**, for the same reason as executionPort above: optional would give a silently degraded run path - without the table,
   * `escalate` either hangs forever (the worst) or silently degrades into "this capability does not exist", which looks exactly like
   * "the author gave the actor no escalation right" to the model. Rather let a wiring error surface at compile time.
   */
  escalationRegistry: WorkflowEscalationRegistry;
  /** The path-resolution base directory shared by world-read and artifact publishing (the workspace root). */
  cwd: string;
  /**
   * The byte landing spot of user-facing artifacts
   * (`artifact.file` / `artifact.markdown`). Note: artifact here means **output delivered for the user to see**, not the engine-internal artifact
   * (the top-level return value of `RunSettlement.artifact`, which is for the model to see).
   *
   * **Optional**, same argument as `actorTranscriptStore`: an assembly without a store (pure replay, fake driver,
   * minimal stub) has nowhere to put bytes anyway. Absent is **not a silent degradation** - content members are refused with the named
   * `ArtifactStoreUnavailable` (the script may catch, the node lands in the journal as failed), instead of
   * falling back to writing the workspace, and no empty artifact is published either. Preset members (chart/table/...) are unaffected: they are declarations
   * and never go through the driver.
   */
  artifactStore?: ToolArtifactStorePort;
  /**
   * The parent session id of this run, **used only by artifact publishing**: store writes are accounted by session scope
   * (`zcode-artifact://<session>/<id>`), and that scope is the parent session.
   *
   * Appears paired with `artifactStore` (the production assembly gives both from the same app
   * session); given only half, publishing likewise fails loudly with `ArtifactStoreUnavailable`, see
   * {@link ArtifactPublishDeps}. The actor session id does not go through this field - that is minted by mintActorSessionId.
   */
  parentSessionId?: SessionId;
  /**
   * The submit profile per actor site, computed at compile time by `deriveActorSubmitProfiles` (compileOnce of the run submit path).
   * Optional: absent = every actor generic (the historical behavior), so assemblies not aware of profiles
   * (snippet, fake driver, existing tests) change not a word.
   */
  actorSubmitProfiles?: ReadonlyMap<string, ActorSubmitProfile>;
  runtimeFactory: ActorRuntimeFactory;
  /**
   * The narrow port of the process-level concurrency governor. When present,
   * the driver gives each actor runtime a `ModelRequestAdmission` (passed down into runtime deps via the runtimeFactory parameter):
   * **every model-request attempt** of the runner passes the gate first; and it subscribes to this runs cap changes, fanned out as
   * `concurrency-changed`. Absent means actors are not gate-constrained (fake / pure-replay assemblies unchanged). The engine side is unaware
   * (v1 `acquireSlot` has been deleted).
   */
  concurrency?: WorkflowConcurrencyPort;
  /**
   * The seat gate of this run (docs/dynamic-workflow/concurrency.md "Retuning a live run"): when this runs
   * **own** concurrency ceiling is lowered midway, the excess sub-agents stop before their next turn step. When present, the driver does two
   * things - wrap each actor admission port into the gate, and feed it ask starts and ends (startAsk and the engine
   * `node-settled`, see workflow-driver.ts).
   *
   * Optional: absent means this runs ceiling never changes midway (snippet, fake driver, existing test assemblies), and the admission port is
   * verbatim what it used to be. **Present, it also changes nothing for a run never lowered**: requests up to the ceiling pass in place, the gate fires
   * no event and holds no ticket.
   */
  seatGate?: WorkflowRunSeatGate;
  /**
   * The transcript access face of actor sessions (production is the session store itself). Two consumers share it, and it **must** be the same one:
   * the counting of ask-boundary bookkeeping, and the copying of seed truncation (see the module note of workflow-actor-transcript.ts).
   *
   * Optional, because an assembly without session storage (pure-replay tests, minimal stub runtimes) has no transcript to count anyway:
   * absent, boundary bookkeeping is absent wholesale, the cost being **this run can no longer serve as an amendment predecessor** (the service-side "no-marker
   * predecessor rejected wholesale" gate catches it) - not a wrong boundary. Seeded session creation, by contrast, fails loudly when absent:
   * the engine has already decided from import facts that a transcript must be continued, and having no access face then is a wiring error.
   */
  actorTranscriptStore?: ActorTranscriptStore;
  logger?: Logger;
  /**
   * The id of this run. Actor session ids are scoped by it - a scheme without runId would let two concurrent runs with the same
   * site x ordinal actor colliding into the same session id (`createSessionId("wf-actor-" + refToString(actor))`
   * was exactly that bug). The default "run" exists only to keep existing test assemblies working.
   */
  runId?: string;
  /**
   * Clock and timers (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md): the run-level stall clock, the backoff
   * re-drive of transient failures and the bounded quiescence wait all use them. Injectable only for test fake time; `stallAfterMs` defaults to 20 minutes;
   * `quiesceMs` defaults to {@link AMEND_TRANSCRIPT_QUIESCE_MS}; `random` feeds the backoff jitter.
   */
  clock?: WorkflowClock & {
    stallAfterMs?: number;
    quiesceMs?: number;
    random?: () => number;
  };
  /**
   * Hand out this driver **session quiescence probe** (workflow-driver-quiescence.ts). Called exactly once at construction;
   * the caller hangs the probe on the registry entry of its own run - amend asks it before continuing an in-flight ask.
   *
   * A callback instead of `createAgentRuntimeWorkflowDriver` returning a pair: the driver instance is built by the **engine**
   * at `makeDriver(sink)`, and the assembly side cannot reach that return value. Absent means the caller does not care about quiescence
   * (test assemblies, paths that drive the harness directly).
   */
  onQuiescenceProbe?: (probe: ActorSessionQuiescence) => void;
}

/**
 * The runtime state of each actor session. Per-actor FIFO (engine guaranteed) -> at most one in-flight ask per session, so
 * currentInstance / pendingSubmit / accepted / cancelled are all "current instance" semantics, with no need to split by instance.
 */
export interface SessionState {
  readonly ref: SessionRef;
  /** Same value as `ref.id`, only keeping the branded type (the transcript access face reads by SessionId). */
  readonly sessionId: SessionId;
  readonly runtime: AgentRuntime;
  /**
   * The submit_result shape actually registered on this session. Taken from the static profile at creation; the **only** path that changes it is the runtime guard
   * (ensureSubmitProfileFits in workflow-driver.ts): a mono declaration that disagrees with the actual ask schema degrades to
   * generic and never climbs back.
   */
  submitProfile: ActorSubmitProfile;
  /** The instance of the ask currently in flight; set by startAsk. */
  currentInstance?: InstanceRef;
  /** Whether the current ask is typed (untyped does not walk the submit bridge). */
  currentTyped: boolean;
  /** The adjudication deferred the submit_result handler blocks on; at most one (single previous instance). */
  pendingSubmit?: Deferred<ContractsSubmitVerdict>;
  /**
   * Parked escalation Q&A, keyed by qid. Unlike pendingSubmit, there **must be several possible**: within one round the model can fire
   * several escalate tool calls in parallel, each an independent Q&A (the ceiling is managed by escalationsUsed).
   */
  readonly pendingEscalations: Map<string, Deferred<string>>;
  /**
   * Escalations used in this ask (the ones short-circuited by the ceiling do not count - see makeEscalatePort).
   * Per-ask counted, zeroed at startAsk; nudge rounds do **not** zero it (a nudge is still inside the same ask).
   */
  escalationsUsed: number;
  /**
   * WebSearches fired in this ask (budget-denied ones do not count). Same family as escalationsUsed: per-ask,
   * zeroed at startAsk, not zeroed across nudge / repair rounds.
   */
  webSearchesUsed: number;
  /** This sub-agents per-ask WebSearch ceiling: the persona `budget.webSearch` or the default, settled at session creation. */
  readonly webSearchLimit: number;
  /** The turn cancellation controller of the current ask; rebuilt per ask by startAsk. */
  abortController?: AbortController;
  /** The current ask has been accepted by the engine: its turn resolving no longer reports askTurnEnded (the engine has settled it). */
  accepted: boolean;
  /** The current ask was cancelled by the engine: a turn reject does not report askFailed (the engine has settled failed/cancelled). */
  cancelled: boolean;
  /**
   * The turn rounds fired on this session. One use only: tell whether the engine **started another round** after `askTurnEnded`
   * (a nudge walks exactly this road), and so whether this asks exchange is truly over - boundary bookkeeping wants the end of the whole
   * exchange, not the end of any one turn.
   */
  turnGeneration: number;
  /**
   * The wrap-up chain of the turn currently in flight (executeTurn together with onTurnResolved / onTurnRejected). One reader only:
   * dispose waits for it to land before closing the runtime - on the accept path askStats arrives only after settle (the turn resolves
   * after submit), and closing synchronously would race that tail.
   */
  turn?: Promise<void>;
  /**
   * The model-activity face of that actor: the admission port + session-event observation (the source of the waiting / executing badges).
   */
  modelActivity: ActorModelActivity;
  /** The actor identity of this session (the ProviderStop detail names the sub-agent that triggered the stop). */
  readonly actor: ActorRef;
  readonly actorName: string | undefined;
  /**
   * The driver-side transient re-drives in the current ask: a transient failure the runner let through (stream recovery exhausted, etc.) does not settle the node; another round starts on the backoff curve.
   * Zeroed at startAsk.
   */
  transientAttempts: number;
  /** The re-drive alarm mid-backoff; cancelled by cancelAsk / dispose. */
  cancelRedrive?: () => void;
}
