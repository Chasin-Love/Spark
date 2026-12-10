// ============================================================
// Dynamic Workflow Run Service (the production implementation of DynamicWorkflowRunPort)
// ============================================================
// This service owns:
// compile once -> register the AbortController -> start the engine (fire-and-forget; the execution body is in
// dynamic-workflow-run-launch.ts) -> hand the run observation faces (snapshot / wait / cancel / resume / enumerate /
// event pagination) out through the narrow port.
//
// Seven invariants - violating any one shows up "far from its cause", so they are written in the file header:
//
//   1. **The engine owns createRun**. This service never pre-inserts a dwf_run row. A pre-existing row flips the engine constructor into the
//      resume branch (engine.ts): node counts recomputed from completed records, the budget restored from records, the status
//      overwritten by updateRunStatus. A brand-new run walking the resume branch reports no error - it just silently "resumes" from an empty journal.
//      resume is exactly the reverse: it **depends on** this mechanism - it launches again against an existing runId so the engine hits
//      the existing row. The two entries point in opposite directions and never share a gate.
//   2. **Compile exactly once**. One ts.Program feeds the site table, schema synthesis, and lowering; scriptHash is computed by
//      this service (the harness deliberately does not - if it hashed "the text it saw", the lowered path would persist the hash of
//      the lowered function body, and the resume check comparison target would silently be wrong).
//   3. **No journal, no service construction**. Durability is a run precondition: a run that silently loses persistence
//      is worse than no run (resume groundless, the detail page sourceless, cancellation unrecorded). When narrowing fails,
//      {@link createDynamicWorkflowRunService} callers get undefined, and CreateWorkflow falls back to
//      the placeholder diagnostic path - a visible degradation, not a broken feature.
//   4. **Converge this-session orphan runs at construction, and only this-session**. See {@link reconcileOrphanRuns}:
//      `running` rows left by a dead process can only be judged at this moment, and "this session" is the only safe scope.
//      Convergence writes `stopped(interrupted)` (carrying the `Interrupted` failure code), resumable like every other stopped.
//   5. **resume replaces the registry entry first, then starts**. `waitForTask` answers with the
//      journal snapshot for a runId not in the registry - one step late with the entry, the heavy-arm notification watcher would settle right away against the old terminal row.
//   6. **Every launch registers as resident blocking work in the launch own synchronous slice**. The engine is a closure of the parent-session App and does not enter
//      the runtime task registry; the residency pool therefore sees only "registry retired" and closes the App carrying an in-flight engine
//      as idle (10 minutes), and resume starts a second engine. There is exactly one registration point -
//      {@link trackSettlement}, shared by submit / amend / resume - the count goes up in the launch synchronous slice
//      and is released in the settlement finally.
//   7. **close stops every run it owns, and that record is written by the engine itself**. When the App closes, this service aborts
//      every in-flight entry with `"interrupted"` and **waits for their settlement** (not a timeout, not polling); the harness normalizes
//      that reason into `engine.stop("interrupted", Interrupted)`, so the row lands, through the engine normal finishRun
//      tail, as a resumable `stopped(interrupted)`. The service never writes a terminal row itself: writing around the engine would
//      create a second writer of dwf_run (the argument of invariant 1), and the journal would hold no corresponding run-settled.
//      After close, submit / amend / resume throw outright - the residency pool close gate already blocks commands, so reaching here is
//      a wiring error, and the contracts rejection enumeration should not be widened for it (the argument of invariant 1 again).

import type { DwfRunSessionListItem } from "@spark/adapters/storage";
import type {
  CollaborationMode,
  TraceContext,
  DynamicWorkflowRunArtifact,
  DynamicWorkflowRunArtifactBytes,
  DynamicWorkflowRunArtifactItemPage,
  DynamicWorkflowRunArtifactItemsResult,
  DynamicWorkflowRunWorkspaceNode,
  DynamicWorkflowRunWorkspaceNodeResult,
  DynamicWorkflowRunWorkspaceNodeResultQuery,
  DynamicWorkflowRunEventPage,
  DynamicWorkflowRunEventsResult,
  DynamicWorkflowResolveQuestionResult,
  DynamicWorkflowRunPort,
  DynamicWorkflowRunProgressPayload,
  DynamicWorkflowRunResumeResult,
  DynamicWorkflowRunRetuneRequest,
  DynamicWorkflowRunRetuneResult,
  DynamicWorkflowRunSessionSummary,
  DynamicWorkflowRunSnapshot,
  DynamicWorkflowRunAmendRequest,
  DynamicWorkflowRunAmendResult,
  DynamicWorkflowRunCancelInitiator,
  DynamicWorkflowRunFillHoleRequest,
  DynamicWorkflowRunSubmitRequest,
  DynamicWorkflowRunSubmitResult,
  FillWorkflowHoleResult,
  ExecutionPort,
  FileSystemPort,
  Logger,
  SessionId,
  ModelRequestAdmission,
  ModelSelection,
  ToolArtifactStorePort,
  WorkflowEscalatePort,
  WorkflowWebSearchBudgetPort,
  WorkflowSubmitPort,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import {
  WORKFLOW_RUN_EVENTS_PAGE_LIMITS,
  WORKFLOW_RUNS_LIMITS,
} from "@spark/shared/forge-protocol-v4";
import type {
  ActorSubmitProfile,
  ActorRef,
  Caps,
  JournalStorePort,
  PersonaSpec,
} from "@spark/dynamic-workflow";
import { toProtocolEvent } from "./dynamic-workflow-run-launch.js";
import { readWorkflowArtifactBytes } from "./dynamic-workflow-run-artifact-read.js";
import { replayRunProgress } from "./dynamic-workflow-run-replay.js";
import { listArtifactItemsFrom } from "./dynamic-workflow-run-artifact-queries.js";
import {
  pageByCountOnly,
  supportsEventPages,
  supportsRunEnumeration,
  supportsRunIntrospection,
  type DynamicWorkflowTaskLinkStore,
} from "./dynamic-workflow-run-journal.js";
import { createRunIntrospectionMethods } from "./dynamic-workflow-run-introspection.js";
import { reconcileOrphanRuns } from "./dynamic-workflow-run-reconcile.js";
import {
  resumeDynamicWorkflowRun,
  amendDynamicWorkflowRun,
  submitDynamicWorkflowRun,
  type DynamicWorkflowRunEntryContext,
} from "./dynamic-workflow-run-submit.js";
import {
  listWorkspaceNodesFrom,
  readWorkspaceNodeResultFrom,
} from "./dynamic-workflow-run-workspace.js";
import {
  artifactsOf,
  settleOrAbort,
  snapshotOf,
  toSessionSummary,
  type RunRegistryEntry,
} from "./dynamic-workflow-run-observation.js";
import {
  createRunServiceLifecycle,
  type DynamicWorkflowRunSettledNotice,
} from "./dynamic-workflow-run-lifecycle.js";
import { retuneRunConcurrency } from "./dynamic-workflow-run-retune.js";
import { fillDynamicWorkflowHole } from "./dynamic-workflow-run-fill.js";
import { runHolesOf } from "./dynamic-workflow-run-holes.js";
import type { ActorTranscriptStore } from "./workflow-actor-transcript.js";
import {
  normalizeRunConcurrency,
  resolveWorkflowDefaultConcurrency,
} from "./workflow-default-concurrency.js";
import type { WorkflowConcurrencyPort } from "./workflow-concurrency-governor.js";
import type { WorkflowSubagentPermissionMode } from "./workflow-actor-permission.js";
import type { AgentRuntimeWorkflowDriverDeps } from "./workflow-driver-types.js";
import {
  createWorkflowEscalationRegistry,
  type WorkflowEscalationRegistry,
} from "./workflow-escalation-registry.js";

/** The default/cap count of listRunsForSession (the enumeration face is bounded, never an unbounded table scan). */
const DEFAULT_LIST_RUNS_LIMIT = 16;
const MAX_LIST_RUNS_LIMIT = 64;

/** The input of the actor-runtime factory. runId is in it because both the session id and the task link are run-scoped. */
export interface DynamicWorkflowActorRuntimeInput {
  runId: string;
  sessionId: SessionId;
  actor: ActorRef;
  persona: PersonaSpec;
  submitPort: WorkflowSubmitPort;
  /**
   * The actor submit profile: `untyped` injects no
   * submitPort (no tools), `mono` injects the port plus the typed declaration, `generic` injects only the port. The factory is the
   * only landing spot of this mapping (the same seam as the fixed sub-agent tool-surface disallowlist).
   */
  submitProfile: ActorSubmitProfile;
  /**
   * The session-level escalation port: injecting it registers the `escalate`
   * tool for that actor session, exactly isomorphic to submitPort. **Always present**, no opt-in - the actor most likely to hit an unforeseen wall
   * is precisely the one the author did not mark.
   */
  escalatePort: WorkflowEscalatePort;
  /**
   * The per-ask WebSearch budget port: counting lives in the driver session state (zeroed at startAsk), and the cap comes from
   * the persona `budget.webSearch`, defaulting when absent. Always injected, handed down to runtime deps by the same road as the escalation port.
   */
  webSearchBudgetPort: WorkflowWebSearchBudgetPort;
  /**
   * The model this actor last resolved (`resolvedModel` in the journal, `providerId/modelId`) -
   * only a resume carries it. Without {@link DynamicWorkflowActorRuntimeInput.runSubagentModel} the factory
   * must adopt it ahead of the parent-session model: see the pin reasoning in `workflow-actor-model.ts` (the persisted half of
   * the persona freeze invariant).
   */
  pinnedModel?: string;
  /**
   * This-run own sub-agent model (the `subagent_model` of `CreateWorkflow` / `AmendWorkflow`, parsed back from
   * the journal `run-launched` event). A whole selection, reasoning tier included.
   *
   * **Highest** priority, above {@link DynamicWorkflowActorRuntimeInput.pinnedModel} and the parent-session model
   * (`workflowActorModelPolicy` in workflow-actor-model.ts): this one is the user explicit statement about this particular run;
   * the pin only guards the implicit default when it is absent. Governs sub-agents only, never the main agent. Absent means running on the pin or the session model.
   */
  runSubagentModel?: ModelSelection;
  /**
   * The model this actor persona names, already resolved through this-run binding table (run-launched `modelBindings`) into a whole
   * selection (docs/dynamic-workflow/launch.md "Models the script names"). Priority above {@link runSubagentModel}:
   * it is the choice written down for this one sub-agent. Absent means the persona named no model.
   */
  actorModel?: ModelSelection;
  /**
   * The permission mode of this-run sub-agents (the one on the journal `run-launched`; docs/dynamic-workflow/launch.md
   * "Permissions inside a run"). The factory runs the actor under this mode (workflow-actor-permission.ts);
   * absent means YOLO.
   */
  subagentPermissionMode?: WorkflowSubagentPermissionMode;
  /**
   * The admission port for model requests of that actor runtime (docs/dynamic-workflow/concurrency.md "One ticket per request attempt"):
   * the driver supplies it when the governor port is present; the factory puts it into runtime deps as-is. Absent means no gate constraint.
   */
  modelRequestAdmission?: ModelRequestAdmission;
}

export interface DynamicWorkflowRunServiceDeps {
  /** The durable journal (the dwf_* tables). Missing means the service is not constructed at all - see invariant 3 in the file header. */
  journal: JournalStorePort;
  /**
   * The launch-anchor resolution: gives the
   * inputId of the parent runtime active turn at the submit moment; returns `undefined` when `trace.turnId` disagrees with the active turn or there is none (the submit side backstops with a minted value).
   * Absent means the host has no "current turn" concept (CLI, test assemblies).
   */
  resolveLaunchInputId?: (trace: TraceContext) => string | undefined;
  /**
   * The parent-session id of this service instance (= this app session, see create-app.ts).
   *
   * It is **the scope of orphan convergence and enumeration**, so it is not optional: absent leaves only two roads - a global sweep (which would mark dead the runs
   * sibling sessions in the same process have in flight; both share one sqlite while keeping separate in-memory registries) or no convergence at all
   * (exactly the "run stuck running forever" bug). Better to have a wiring error show up at compile time.
   */
  parentSessionId: string;
  /**
   * The parent-session permission mode **right now** (create-app wires `runtime.getMode()`). Read only once, at run-minting time
   * (submit / amend), and recorded into `run-launched` (docs/dynamic-workflow/launch.md
   * "Permissions inside a run"); resume reads the event only, never this. Lazy: the run service is constructed before the runtime.
   * Absent means the host has no mode concept (CLI test assemblies), and sub-agents stay YOLO as usual.
   */
  permissionMode?: () => CollaborationMode;
  /** The filesystem port world-read (files.glob / files.read / files.grep) lands on. */
  fileSystemPort: FileSystemPort;
  /** The subprocess-execution port the git.* world-read lands on (cwd = the run workspace). */
  executionPort: ExecutionPort;
  /**
   * Where the bytes of user-facing artifacts (`artifact.file` / `artifact.markdown`) land, handed to the driver as-is. Note: artifact here means the **output delivered
   * to the user**, not the engine internal top-level return value.
   *
   * **Optional**: assemblies without a store (tests, minimal stubs) still run runs fine - the content members just refuse with the named
   * `ArtifactStoreUnavailable` - a script-catchable failure, not a silent degradation. The session scope
   * uses this service {@link DynamicWorkflowRunServiceDeps.parentSessionId} (= this app session,
   * i.e. the parent session).
   */
  artifactStore?: ToolArtifactStorePort;
  /** Build one actor child AgentRuntime (production wraps createScriptWorkflowAgentRuntime). */
  createActorRuntime: (
    input: DynamicWorkflowActorRuntimeInput,
  ) => AgentRuntime | Promise<AgentRuntime>;
  /** Where the actor-session task link persists; absent means link creation is skipped (the session itself still persists). */
  taskLinkStore?: DynamicWorkflowTaskLinkStore;
  /**
   * The transcript access face of actor sessions (in production, the session store itself). The driver uses it for two things: counting for ask-boundary accounting,
   * and transcript-truncation copying of amend-resume diverged actors.
   *
   * When absent, boundary accounting is absent as a whole - the run still finishes, but it **can no longer be the predecessor of an amendment** (the service
   * "predecessor without markers refused wholesale" gate blocks it). Optional rather than required, because an assembly without session storage has no
   * transcript to count in the first place; seeded session creation fails loudly in the driver when absent.
   */
  actorTranscriptStore?: ActorTranscriptStore;
  /**
   * The engine event hook: what is handed out is **an already-prepared session event payload** (bounded payload + journal sequence +
   * two derived fields); the caller only appends it to the parent session (create-app wires the runtime record method).
   *
   * Why this service prepares it instead of letting the caller assemble: sequence and spentTokens can only be read from the journal,
   * and the journal is this service dependency; the actor session id can only be computed by the function that mints it. Pushing these three things onto
   * the caller would copy three contracts into a layer with no journal.
   *
   * The second argument is **routing** information, deliberately separate from the payload: `parentSessionId` decides which session the event lands in,
   * but it is not part of the payload itself (the event is already in that session; storing another copy would be redundant). The caller gates identity by it -
   * see {@link createDynamicWorkflowRunProgressSink}.
   */
  onRunEvent?: (
    progress: DynamicWorkflowRunProgressPayload,
    routing: { parentSessionId?: string },
  ) => void;
  logger?: Logger;
  /** Inject the concurrency probe so caps-default tests pin a dual-core machine (the floor must be 1). */
  availableParallelism?: () => number;
  /**
   * The narrow port of the process-level concurrency governor. Handed to the driver as-is:
   * effective concurrency = min(this-run caps.maxConcurrency, the shared live cap of that provider key). Absent means only the
   * per-run ceiling (test assemblies, hosts without a governor).
   */
  concurrency?: WorkflowConcurrencyPort;
  /**
   * Register one launch as the parent runtime **resident blocking work**.
   *
   * The engine lives in the session App closure and does not enter the runtime task registry, while the residency pool at the time
   * read only the registry - a run still going read as idle, the App got closed, and resume started a second engine. Registration goes through
   * the runtime single door (`trackResidencyBlockingWork`), so the residency pool never has to guess about sidecars again.
   *
   * Absent means the host has no residency concept (CLI one-shot execution, test assemblies): the run still finishes, it just does not block closing.
   */
  registerResidencyBlockingWork?: (work: Promise<unknown>) => void;
  /**
   * The driver clock and timers: the run-level
   * stall clock and the backoff re-drive of transient failures both read it. **Injected for tests only** (the failure matrix compresses the 2s->60s re-drive curve and
   * the 20-minute stall window down to milliseconds); production assemblies never set it, and absent means the driver uses real time.
   */
  driverClock?: AgentRuntimeWorkflowDriverDeps["clock"];
  /**
   * Mint a draft by the inline rules (docs/dynamic-workflow/launch.md "The draft after a fill"): when a completion
   * lands on a run with no draft, the effective script needs a home. The rules (slug, `-2`/`-3` succession, exclusive creation, the directory
   * `.gitignore`) have exactly one implementation, in the tool layer; the host assembly injects it, and this service does not copy it. Returns `undefined` when it cannot be written
   * (never throws). Absent means no minting - completion still succeeds, only the reply has no path.
   */
  writeWorkflowDraft?: (input: {
    cwd: string;
    name: string;
    source: string;
  }) => Promise<{ path: string } | undefined>;
}

export {
  isDynamicWorkflowTaskLinkStore,
  resolveDynamicWorkflowJournalStore,
  supportsRunIntrospection,
  type DynamicWorkflowTaskLinkStore,
} from "./dynamic-workflow-run-journal.js";

/**
 * The complete surface of this service: {@link DynamicWorkflowRunPort} (used by the engine / tool layer) plus two **session-level** lifecycle
 * read faces. The latter have exactly one consumer - the host provider-registry safety boundary:
 * sub-agents share the parent-session live adapter, and a run in flight is a stretch of active Loop of the parent session -
 * a registry replace must wait for it to settle.
 */
interface DynamicWorkflowRunService extends DynamicWorkflowRunPort {
  /** The number of runs not yet settled right now (registry entries with `terminal === undefined`). */
  countLiveRuns(): number;
  /**
   * Subscribe to settlement: every run is notified exactly once after entering a terminal state (completed / errored / stopped, including pre-launch failure),
   * with the bookkeeping already done (its count already deducted). Returns the unsubscribe function. A throwing listener is only logged; settlement is unaffected.
   */
  subscribeRunSettled(listener: (notice: DynamicWorkflowRunSettledNotice) => void): () => void;
  /**
   * Stop every in-flight run this service owns and wait for their settlement (file-header invariant 7). **Not in contracts,
   * {@link DynamicWorkflowRunPort}**: it is the host App lifecycle action, not a capability of the engine or the tool layer.
   * Idempotent - a second call returns the same promise and aborts nothing more.
   */
  close(): Promise<void>;
}

/**
 * Build the workflow run service. Returns {@link DynamicWorkflowRunService}: the port implementation plus two session-level
 * lifecycle read faces (in-flight run count, settlement subscription). The latter do not enter the contracts narrow port - they serve
 * the host registry safety boundary, not the engine or the tool layer.
 */
export function createDynamicWorkflowRunService(
  deps: DynamicWorkflowRunServiceDeps,
): DynamicWorkflowRunService {
  const runs = new Map<string, RunRegistryEntry>();
  /**
   * The parked table of escalation questions. **One table, across all in-flight runs under this service**:
   * qids are globally unique exactly for this - `resolveQuestion` takes a single opaque token, and with concurrent runs, having the model pair up
   * `(runId, qid)` itself is a breeding ground for mismatches. Pure in-memory, same life as the parked deferreds (cleared when the process dies; self-heals when actors re-ask after a resume,
   * a persisted pending table would only lie).
   */
  const escalations: WorkflowEscalationRegistry = createWorkflowEscalationRegistry();
  /** The per-run completion serial chain (the dynamic-workflow-run-fill.ts file header); the key is deleted once drained. */
  const fillQueues = new Map<string, Promise<unknown>>();

  // Converge at construction: this instance owns zero in-flight runs right now, so any non-terminal row of this session is a dead-process relic.
  // See file-header invariant 4 and {@link reconcileOrphanRuns}.
  reconcileOrphanRuns(deps);

  /**
   * This-process default concurrency D (docs/dynamic-workflow/concurrency.md "Two bounds on a run").
   * The same implementation as the bucket start of the process-level governor (decision 30): a run default ceiling and the bucket start always agree.
   *
   * It has four readers inside this service, all through this one function: the caps default of a new run, the port
   * {@link DynamicWorkflowRunPort.defaultConcurrency} (the tool layer uses it to write "(default)" and to judge "not worth mentioning"),
   * the `maxConcurrency` criterion of the two read faces, and the derived field on the `run-started` payload.
   */
  const defaultConcurrency = (): number =>
    resolveWorkflowDefaultConcurrency(deps.availableParallelism);

  // caps is down to just the concurrency ceiling (docs/dynamic-workflow/authoring.md: the token budget and node cap were removed wholesale,
  // no wall-clock timeout; cancel is the only stop). Absent means the default concurrency; when given, it is used as-is (floored, at least 1),
  // and used as-is above the default too - there is no upper cap (docs/dynamic-workflow/concurrency.md).
  const caps = (requested?: number): Caps => {
    return { maxConcurrency: normalizeRunConcurrency(requested, defaultConcurrency()) };
  };

  // The introspection faces are wired in by capability probing (those four queries are not on the engine port). When absent, the two **optional members below are not implemented at all**:
  // the consumer `typeof port.listRuns === "function"` probe then comes out false, and the tool layer normalizes it into
  // a business failure "this session does not have this capability" - instead of a silent empty list.
  const introspection = supportsRunIntrospection(deps.journal) ? deps.journal : undefined;

  // The lifecycle bookkeeping (settlement / close / close gate / foreign terminal-row traces; file-header invariants 6, 7) implementation body is in
  // dynamic-workflow-run-lifecycle.ts: they only borrow the registry and journal here, handed over through narrow dependencies.
  const {
    countLiveRuns,
    subscribeRunSettled,
    trackSettlement,
    close,
    assertOpen,
    trackOperation,
    noteForeignTerminalRow,
  } = createRunServiceLifecycle({
    journal: deps.journal,
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    parentSessionId: deps.parentSessionId,
    ...(deps.registerResidencyBlockingWork === undefined
      ? {}
      : { registerResidencyBlockingWork: deps.registerResidencyBlockingWork }),
    runs,
  });

  // The two entries (submit / resume) implementation body is in dynamic-workflow-run-submit.ts: they only borrow the
  // registry, parked table, caps, and settlement bookkeeping here, handed over explicitly through ctx - this file no longer copies those two stretches.
  const entryContext: DynamicWorkflowRunEntryContext = {
    deps,
    runs,
    escalations,
    caps,
    assertOpen,
    trackSettlement,
  };

  return {
    countLiveRuns,
    subscribeRunSettled,
    close,

    // The close gate of the three entries. `async` exists only to turn this wiring error into a rejection instead of a synchronous throw; there is no await between the gate and the
    // delegation that follows, so invariant 6 ("registration in the same synchronous slice as launch") is unaffected.
    async submit(
      request: DynamicWorkflowRunSubmitRequest,
    ): Promise<DynamicWorkflowRunSubmitResult> {
      assertOpen();
      return trackOperation(() => submitDynamicWorkflowRun(entryContext, request));
    },

    async amend(request: DynamicWorkflowRunAmendRequest): Promise<DynamicWorkflowRunAmendResult> {
      assertOpen();
      return trackOperation(() => amendDynamicWorkflowRun(entryContext, request));
    },

    /**
     * This-process default concurrency (the port contract is at {@link DynamicWorkflowRunPort.defaultConcurrency}).
     * **The same** {@link defaultConcurrency} as the caps default: the "default N" written in the confirmation window must be exactly the number
     * a run without an explicit ceiling will run at.
     */
    defaultConcurrency,

    /**
     * Retune this-run own concurrency ceiling in place (the port contract is at
     * {@link DynamicWorkflowRunPort.retuneConcurrency}; the implementation body is in dynamic-workflow-run-retune.ts).
     *
     * Deliberately **not through the close gate**: the three launch entries need `assertOpen` because they start an engine, while this one starts nothing -
     * in a closing service every entry is settling, and the liveness check reports `not_live` by itself.
     */
    async retuneConcurrency(
      request: DynamicWorkflowRunRetuneRequest,
    ): Promise<DynamicWorkflowRunRetuneResult> {
      return retuneRunConcurrency({ runs, journal: deps.journal, defaultConcurrency }, request);
    },

    async resume(runId: string): Promise<DynamicWorkflowRunResumeResult> {
      assertOpen();
      return trackOperation(() => resumeDynamicWorkflowRun(entryContext, runId));
    },

    async getActivityHistory() {
      const journal = deps.journal as typeof deps.journal & {
        getActivityHistory?: (
          sessionId: string,
        ) => import("@spark/contracts").DynamicWorkflowActivityHistory;
      };
      return (
        journal.getActivityHistory?.(deps.parentSessionId) ?? { runs: [], childSessionIds: [] }
      );
    },

    async listRunsForSession(limit?: number): Promise<DynamicWorkflowRunSessionSummary[]> {
      if (!supportsRunEnumeration(deps.journal)) {
        // No enumeration query (e.g. the in-memory journal): an empty list is the honest answer - runs in an in-memory journal never
        // outlive the process anyway, so the post-restart discovery face has nothing to restore.
        return [];
      }
      const capped = Math.max(1, Math.min(limit ?? DEFAULT_LIST_RUNS_LIMIT, MAX_LIST_RUNS_LIMIT));
      let rows: DwfRunSessionListItem[];
      try {
        rows = deps.journal.listRunsByParentSession(deps.parentSessionId, capped);
      } catch (error) {
        deps.logger?.warn?.("Dynamic workflow run enumeration failed", {
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "dynamic_workflow.run.list_failed",
          module: "bootstrap.app",
        });
        return [];
      }
      // Live entries are handed to the summary along with the rest: the session enumeration face shares the same priority with snapshot / list / detail (rule three),
      // otherwise this face alone would show a run marked dead by a foreign write.
      return rows.map((row) => toSessionSummary(row, runs.get(row.runId)));
    },

    async replayProgressForSession(input: {
      excludeRunIds: ReadonlySet<string>;
    }): Promise<DynamicWorkflowRunProgressPayload[]> {
      if (!supportsRunEnumeration(deps.journal)) return [];
      let rows: DwfRunSessionListItem[];
      try {
        // The ceiling shares one constant with the projection eviction: cold state = the state a long-lived process would hold right now.
        rows = deps.journal.listRunsByParentSession(
          deps.parentSessionId,
          WORKFLOW_RUNS_LIMITS.maxRuns,
        );
      } catch (error) {
        deps.logger?.warn?.("Dynamic workflow run replay enumeration failed", {
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "dynamic_workflow.run.replay_failed",
          module: "bootstrap.app",
        });
        return [];
      }
      const payloads: DynamicWorkflowRunProgressPayload[] = [];
      // The enumeration face is most-recently-updated first; replay wants oldest first, so the reducer eviction keeps the same shape as the arrival order live.
      for (const row of [...rows].reverse()) {
        // Runs whose events the caller already holds in memory (ran in this process) and runs in flight in the registry are not replayed:
        // their events are all in the memory store, and feeding them again would just have run-started reset the phase back to the start.
        if (input.excludeRunIds.has(row.runId) || runs.has(row.runId)) continue;
        // The default concurrency shares a source with the live side: the cold-replay `run-started` payload must be byte-identical to the live one.
        payloads.push(...replayRunProgress(row, deps.journal, defaultConcurrency()));
      }
      return payloads;
    },

    async getTask(taskId: string): Promise<DynamicWorkflowRunSnapshot | undefined> {
      noteForeignTerminalRow(taskId);
      return snapshotOf(
        taskId,
        runs,
        deps.journal,
        escalations.pendingFor(taskId),
        defaultConcurrency(),
        // Holes and parked questions are likewise projected here and passed in: `waiting` reads the engine parked table (through the entry control face).
        runHolesOf(taskId, runs.get(taskId), deps.journal),
      );
    },

    /**
     * Fill a function body into a waiting hole (the port contract is at {@link DynamicWorkflowRunPort.fillHole}; the implementation body is in
     * dynamic-workflow-run-fill.ts). Same rule as `retuneConcurrency`: **not through the close gate** - it starts nothing,
     * and in a closing service the engine itself refuses with `settled`.
     */
    async fillHole(request: DynamicWorkflowRunFillHoleRequest): Promise<FillWorkflowHoleResult> {
      return fillDynamicWorkflowHole({ deps, runs, fillQueues }, request);
    },

    /**
     * The run archived script (the port contract is at {@link DynamicWorkflowRunPort.getScript}). The registry entry comes first:
     * in the gap between submit and createRun the journal has no row yet, and what is on the entry is the same bytes. The journal copy is also
     * the bytes the resume hash check reads, so `AmendWorkflow` carry-over, the `script_unchanged` pre-check, and resume
     * never have two answers to "what is this run running".
     */
    async getScript(runId: string): Promise<string | undefined> {
      return runs.get(runId)?.scriptText ?? deps.journal.getRun(runId)?.scriptText;
    },

    async waitForTask(
      taskId: string,
      options?: { signal?: AbortSignal },
    ): Promise<DynamicWorkflowRunSnapshot | undefined> {
      const entry = runs.get(taskId);
      // Not in the registry: either a run from this-process past (the journal has a record) or wholly unknown. Neither can be waited on.
      if (entry === undefined) {
        return snapshotOf(
          taskId,
          runs,
          deps.journal,
          escalations.pendingFor(taskId),
          defaultConcurrency(),
          runHolesOf(taskId, undefined, deps.journal),
        );
      }
      if (entry.terminal === undefined) await settleOrAbort(entry.settlement, options?.signal);
      // Parked items are re-projected **after the wait**: during the wait the question may have been answered or pulled down with a cancel.
      return snapshotOf(
        taskId,
        runs,
        deps.journal,
        escalations.pendingFor(taskId),
        defaultConcurrency(),
        runHolesOf(taskId, entry, deps.journal),
      );
    },

    /**
     * Answer a blocking question an actor escalated. Table lookup -> driver settlement -> the `escalate` tool result becomes this
     * answer, and the actor turn continues in place. **The run status never moves throughout**: an escalation is one slow tool call inside an ask,
     * not a run-lifecycle event (by design escalate neither terminates nor freezes a run).
     *
     * The discrimination and wording of the three structured refusals both live in the registry (it alone knows whether a qid never existed, was already answered,
     * or was pulled down with its ask). This method deliberately adds no second judgment - with two places each judging once, the same qid would sooner or later
     * get different explanations at the two layers.
     */
    async resolveQuestion(
      qid: string,
      answer: string,
    ): Promise<DynamicWorkflowResolveQuestionResult> {
      return escalations.resolve(qid, answer);
    },

    async cancel(
      runId: string,
      initiator: DynamicWorkflowRunCancelInitiator = "user",
    ): Promise<boolean> {
      const entry = runs.get(runId);
      // An unknown (or already settled) run has nothing to abort. Returning false lets the upper layer normalize a structured not_found,
      // instead of reporting a cancel that never happened.
      if (entry === undefined || entry.terminal !== undefined) return false;
      // abort is the only "true stop" in the harness: abort in-flight asks, kill subprocesses, and the engine settles stopped via stop(initiator)
      // (finished journal entries are kept -> resumable). The abort reason is exactly the initiator -
      // the harness reads `signal.reason` to decide stopped(user) or stopped(model), and from there the reason persists,
      // no longer living only in the background-task registry.
      entry.controller.abort(initiator);
      return true;
    },

    async listEvents(
      runId: string,
      options: DynamicWorkflowRunEventPage,
    ): Promise<DynamicWorkflowRunEventsResult> {
      // The audit face wants byte-exact events (report items included, trimmed by the payload bound on the wire), but both the count and the bytes of a page
      // are bounded (docs/execution-engine.md "Reading the journal"): when the caller gives neither, take the protocol
      // two caps. The gateway always passes both; the defaults here only stop other callers from writing an unbounded read.
      const page = {
        ...(options.afterSequence === undefined ? {} : { afterSequence: options.afterSequence }),
        limit: options.limit ?? WORKFLOW_RUN_EVENTS_PAGE_LIMITS.maxEvents,
        maxBytes: options.maxBytes ?? WORKFLOW_RUN_EVENTS_PAGE_LIMITS.maxBytes,
      };
      const { events, hasMore } = supportsEventPages(deps.journal)
        ? deps.journal.listEventPage(runId, page)
        : pageByCountOnly(deps.journal, runId, page);
      return {
        events: events.map((stored) => toProtocolEvent(stored.sequence, stored.event)),
        hasMore,
      };
    },

    /**
     * This-run user-facing artifact list. The
     * durable reading of UI cold restore and hub detail: the `workflowRuns.artifacts` projection is memory-only, empty after a restart, while the version history
     * durable home has always been the journal `kind = "artifact"` rows.
     *
     * The merge rules are reused wholesale from {@link artifactsOf} - the terminal snapshot (`getTask`) and this method must give **the same**
     * list; two places each merging their own copy would sooner or later diverge on things like "does a failed row count as a version".
     *
     * Note on terminology: artifact here is the output the script publishes for the user to see, not the port `output` (the script top-level
     * return value, also called artifact inside the engine).
     *
     * An unknown runId and "this journal has no artifact read face" both return `undefined`: the same business fact to the caller.
     */
    async listArtifacts(runId: string): Promise<readonly DynamicWorkflowRunArtifact[] | undefined> {
      return artifactsOf(runId, deps.journal).artifacts;
    },

    /**
     * The `report` entries fed into a given preset artifact, paged in ascending journal sequence (the data face of the board).
     * An out-of-range cursor gets an empty page, not an error - reaching the tail is a normal pagination ending.
     */
    async listArtifactItems(
      runId: string,
      artifactId: string,
      page: DynamicWorkflowRunArtifactItemPage,
    ): Promise<DynamicWorkflowRunArtifactItemsResult> {
      return listArtifactItemsFrom(deps.journal, runId, artifactId, page);
    },

    /**
     * Read the bytes of an artifact version. The authorization chain (the run belongs to this session AND the journal has a completed row of that version => take
     * the uri on the row) lives wholesale in {@link readWorkflowArtifactBytes}, where the chain diagram is drawn.
     *
     * `parentSessionId` uses **this-service own** one (= this app session), deliberately taking no parameter: a service instance is built
     * per parent session, and letting the caller pass any session would open a cross-session read hole - the same
     * argument as `listRunsForSession`, except that side enumerates and this side reads bytes.
     */
    async readArtifact(
      runId: string,
      artifactId: string,
      version: number,
    ): Promise<DynamicWorkflowRunArtifactBytes | undefined> {
      return readWorkflowArtifactBytes(
        {
          journal: deps.journal,
          parentSessionId: deps.parentSessionId,
          ...(deps.artifactStore === undefined ? {} : { artifactStore: deps.artifactStore }),
        },
        runId,
        artifactId,
        version,
      );
    },

    /**
     * The workspace transcript listing and bodies. The authorization chain
     * is the same as readArtifact (the run belongs to this session), and both walk it - the args on the listing are already paths and command lines.
     * Wholesale in dynamic-workflow-run-workspace.ts.
     */
    async listWorkspaceNodes(
      runId: string,
    ): Promise<readonly DynamicWorkflowRunWorkspaceNode[] | undefined> {
      return listWorkspaceNodesFrom(
        { journal: deps.journal, parentSessionId: deps.parentSessionId },
        runId,
      );
    },

    async readWorkspaceNodeResult(
      runId: string,
      siteId: string,
      ordinal: number,
      query: DynamicWorkflowRunWorkspaceNodeResultQuery,
    ): Promise<DynamicWorkflowRunWorkspaceNodeResult | undefined> {
      return readWorkspaceNodeResultFrom(
        { journal: deps.journal, parentSessionId: deps.parentSessionId },
        runId,
        siteId,
        ordinal,
        query,
      );
    },

    ...(introspection === undefined
      ? {}
      : createRunIntrospectionMethods({
          introspection,
          journal: deps.journal,
          parentSessionId: deps.parentSessionId,
          runs,
          escalations,
          defaultConcurrency,
        })),
  };
}
