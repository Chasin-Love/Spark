// ============================================================
// The launch execution body of a Dynamic Workflow Run (the shared half of submit and resume)
// ============================================================
// submit (new runId) and resume (existing runId, engine walking the
// resume branch) are fully isomorphic over "assemble driver -> run runWorkflowScript"; extracted into this file to share:
// two entries each maintaining their own copy would sooner or later forget to wire the event-sequence cut or the actor rehydration on one side.
//
// This file holds three things:
//   1. journal-sequence capture (the emit side gets the sequence of the event just appended);
//   2. RunEvent -> session-event payload (bounding + derived fields; implemented in dynamic-workflow-run-progress-payload.ts);
//   3. actor-runtime wiring: fresh (session row + task link) or rehydrated (resumeFromStore).

import { randomUUID } from "node:crypto";
import {
  CoreErrorType,
  SPARK_DWF_CHILD_COMMAND,
  type CreateSessionTaskLinkInput,
  type SessionId,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import { parseModelPickerValue, type ModelSelection } from "@spark/shared/model-selection";
import {
  type ActorSubmitProfile,
  refToString,
  validate,
  type ActorRef,
  type AskSpec,
  type Caps,
  type ImportedRunCache,
  type JournalStorePort,
  type JsonSchema,
  type RunSettlement,
  type ValidateFn,
} from "@spark/dynamic-workflow";
import { runWorkflowScript } from "@spark/dynamic-workflow-runtime";
import { createJournalSequenceCapture } from "./dynamic-workflow-run-sequence-capture.js";
import type { CompiledHole } from "./dynamic-workflow-run-holes.js";
import { toProgressPayload } from "./dynamic-workflow-run-progress-payload.js";
import {
  readRunLaunchAnchor,
  readRunModelBindings,
  readRunSubagentModel,
  readRunSubagentPermissionMode,
  type RunLaunch,
} from "./dynamic-workflow-run-launch-anchor.js";
import { resolveWorkflowDefaultConcurrency } from "./workflow-default-concurrency.js";
import type { ActorSessionQuiescence } from "./workflow-driver-quiescence.js";
import { resolveActorPersonaModel } from "./workflow-actor-model.js";
import { createAgentRuntimeWorkflowDriver } from "./workflow-driver.js";
import type { WorkflowEscalationRegistry } from "./workflow-escalation-registry.js";
import { runBoundTarget, type WorkflowRunControl } from "./workflow-run-control.js";
import { createWorkflowRunSeatGate } from "./workflow-seat-gate.js";
import type { DynamicWorkflowRunServiceDeps } from "./dynamic-workflow-run-service.js";

export { toProgressPayload, toProtocolEvent } from "./dynamic-workflow-run-progress-payload.js";

/** Adapt the package-internal validator to the engine ValidateFn contract (launch is the only call site of runWorkflowScript). */
const validateFn: ValidateFn = (schema, value) => validate(schema as JsonSchema, value);

/** All products of one compilation. Four consumers share one ts.Program (compile once, see run-service invariant 2). */
export interface CompiledDynamicWorkflowScript {
  lowered: string;
  scriptHash: string;
  askSpecs: Map<string, AskSpec>;
  /** The submit profile of each actor site. */
  actorSubmitProfiles: ReadonlyMap<string, ActorSubmitProfile>;
  /** Site -> lexical birth-phase name (docs/execution-engine.md "Identity: sites, ordinals, phases"). */
  sitePhases: ReadonlyMap<string, string>;
  /**
   * The function-body text of filled holes (site id -> `(async () => { ... })`; docs/execution-engine.md "The text
   * that runs"). The fill service hands `holeBodies[siteId]` to the engine as the `code` of that hole.
   */
  holeBodies: Readonly<Record<string, string>>;
  /** The compile-time facts of every hole in the script (open and filled alike, source order): the type / line source of snapshot and progress payloads. */
  holes: readonly CompiledHole[];
  /**
   * The phase table projected from control flow, with the indices of open holes in it (`collectPhaseNames`). The fill service uses it for the engine
   * `fillHole` `phaseNames` / `holes`; the launch declaration table still comes from the submitter (the tool layer computes it from the same projection).
   */
  phases: { phaseNames: string[]; holes: number[] };
}

interface LaunchDynamicWorkflowRunInput {
  caps: Caps;
  compiled: CompiledDynamicWorkflowScript;
  cwd: string;
  deps: DynamicWorkflowRunServiceDeps;
  /** The display name of the run (the optional `input.name` of `CreateWorkflow`): persisted to dwf_run.name at createRun with EngineConfig. */
  name?: string;
  /**
   * The arguments of this run (the validated argument bag of a saved workflow). Two destinations: persisted with EngineConfig to
   * `dwf_run.args_json`, and into the spawn payload as the sandbox `args` global.
   *
   * The resume branch passes **the copy read back from the journal**, not a caller-fresh one - see the run-service
   * resume comment.
   */
  args?: Record<string, unknown>;
  parentSessionId?: string;
  runId: string;
  scriptText: string;
  signal: AbortSignal;
  toolCallId?: string;
  /**
   * The lineage pointer of an amendment continuation (`dwf_run.resumed_from`) and the import cache. The two appear **paired**:
   * the pointer is a row-level fact (the UI "continued from run X", post-crash resume rebuilds by it); the cache is an acceleration structure for this execution.
   *
   * The same road as the rest of the metadata - launch -> harness -> EngineConfig, zero processing en route. The build (reading the predecessor journal,
   * walking the `resumed_from` chain, resolving transcript sources) all happens in the run service: this is already the execution side, and building here
   * would mean resume and submit each build once (while they must be two calls of the same pure function).
   */
  resumedFrom?: string;
  importedCache?: ImportedRunCache;
  /**
   * The usage start point at run creation: the predecessor settled `spentTokens`.
   * The same road as the lineage pointer - launch -> harness -> EngineConfig, zero processing en route; given on the amend path,
   * absent on fresh submit and resume (the latter restores usage from the existing row).
   */
  inheritedTokens?: number;
  /**
   * The anchor of the turn that launched the run. Given on the submit path (the engine records `run-launched` in the run-creating
   * incarnation); absent on the resume path, where this function reads it back from the journal - both paths derive `launchInputId`
   * for `actor-created` / `run-settled` progress events from the same value. The submit path also carries the script-declared
   * phase table (`phaseNames`) and this-run sub-agent model (`subagentModel`, canonical picker string), all three likewise
   * persisted to the journal only in the run-creating incarnation; the resume path reads them all back from that event.
   */
  launch?: RunLaunch;
  /**
   * The park registry of escalation Q&A. The run service holds one map
   * across all in-flight runs under its name, and both entries (submit / resume) pass **the same object** - the registry indexes by full qid,
   * and two entries each holding their own would leave a post-resume run unable to answer the question it just asked.
   */
  escalationRegistry: WorkflowEscalationRegistry;
  /**
   * The live control face of this run (docs/dynamic-workflow/concurrency.md "The control path"). The run
   * service builds one per **registry entry** (all three entries - submit / amend / resume - build one), and this function wires
   * its two ends here: the harness does `bind(engine)`, this function does `bindSeatGate`.
   *
   * Absent means this launch has no control face (snippet, integration test) - the run finishes as usual, only the cap cannot change midway.
   */
  control?: WorkflowRunControl;
  /**
   * Receives the **session-quiescence probe** of the driver this launch creates (workflow-driver-quiescence.ts).
   * All three entries pass the same thing: hang it on this-run registry entry, so a future amend of it
   * can ask "has the predecessor session finished writing". Passed through as-is; this file never reads it.
   */
  onQuiescenceProbe?: (probe: ActorSessionQuiescence) => void;
  /**
   * The type-argument source text of one hole (the progress payload adds `type` for `hole-reached`, docs/execution-engine.md
   * "Holes"). A function, not a table: one fill replaces the effective script and new holes nested in the function body appear with it,
   * so the table changes over the run lifetime - the caller (run service) makes it read the one currently on the registry entry. Absent means no enrichment.
   */
  holeTypeOf?: (siteId: string) => string | undefined;
}

/**
 * Launch (or resume) a run: assemble sequence capture -> emit hook -> real driver -> runWorkflowScript.
 * Fire-and-forget semantics are the caller decision (this function only returns the settlement promise and does no registry bookkeeping).
 */
export function launchDynamicWorkflowRun(
  input: LaunchDynamicWorkflowRunInput,
): Promise<RunSettlement> {
  const {
    args,
    caps,
    compiled,
    control,
    cwd,
    deps,
    escalationRegistry,
    importedCache,
    name,
    parentSessionId,
    resumedFrom,
    runId,
    scriptText,
    signal,
    toolCallId,
  } = input;
  const childSpawn = dynamicWorkflowChildSpawn();
  // The **second** enforcement point of this-run own cap (docs/dynamic-workflow/concurrency.md "Two enforcement
  // points"): the scheduler governs "may one more ask be dispatched", the gate governs "may the already-running ones send their next request".
  // The starting point is this-launch caps (submit is the clamped request value, resume the copy on the journal row), so a run
  // never retuned always walks the gate fast path - no events, no tickets held, verbatim identical to before.
  const seatGate = createWorkflowRunSeatGate({ limit: caps.maxConcurrency });
  // The same cap is also registered with the process-level governor (docs/dynamic-workflow/concurrency.md "The governor"):
  // what it raises is the growth ceiling of the provider keys this run has used - the bucket cap climbs to 40 only when the user asks for 40, otherwise
  // the scheduler releases 40 sub-agents while the governor grants 2x requests, most parked at "waiting for a slot". Cleared when launch settles.
  // A retune lands here through the control face, swapping values in the same instant as the seat gate, so the three places (scheduler, gate, governor) never disagree.
  deps.concurrency?.setRunBound(runId, caps.maxConcurrency);
  control?.bindSeatGate(runBoundTarget(seatGate, deps.concurrency, runId));
  // The anchor: submit-given (this run creation) or journal-held (resume). A pre-upgrade run has neither -> absent,
  // progress events carry no launchInputId, and sub-agents do not report.
  const launch = input.launch ?? readRunLaunchAnchor(deps.journal, runId);
  // The lineage pointer: given as input on the submit/amend paths; absent as input on the resume path (createRun froze it long ago), read back from
  // the journal row - so the `run-started` payload is the same shape on both paths.
  const lineageFrom = resumedFrom ?? deps.journal.getRun(runId)?.resumedFrom;
  // Default concurrency: the second host-derived field of the `run-started` payload (wire key `concurrencyCeiling`). Computed once per launch
  // instead of once per event - it is a process fact, the core count does not change mid-run, and
  // `availableParallelism()` is a system call.
  const defaultConcurrency = resolveWorkflowDefaultConcurrency(deps.availableParallelism);
  // Sub-agent model: submit-given (riding with the anchor) or journal-held (resume reads it back from the same run-launched).
  // The same argument as the anchor, so both paths are the same shape; a pre-upgrade run has neither -> absent = runs on the session model.
  const subagentModel = input.launch?.subagentModel ?? readRunSubagentModel(deps.journal, runId);
  // String -> choice, parsed once per launch. The progress payload walks the original string (toProgressPayload below),
  // while the actor-runtime factory wants the structured choice (with reasoning tier; the pin two-part identity cannot be brought back).
  const runSubagentModel =
    subagentModel === undefined ? undefined : parseModelPickerValue(subagentModel);
  // The binding table of script-named models: same source and same road as the sub-agent model (submit-given, or resume reads back from the same run-launched).
  // Names were resolved once at launch and are never re-resolved against the catalog afterwards - a resumed run still runs the models the user approved.
  const modelBindings = input.launch?.modelBindings ?? readRunModelBindings(deps.journal, runId);
  // The sub-agent permission mode (docs/dynamic-workflow/launch.md "Permissions inside a run"): the submit-given one
  // is the session mode at the run-creation moment; resume reads only from run-launched, **never looking at the session current mode** -
  // a session switching to Full access midway must not release the sub-agents of a guarded / build run.
  const subagentPermissionMode =
    input.launch === undefined
      ? readRunSubagentPermissionMode(deps.journal, runId)
      : input.launch.subagentPermissionMode;

  // Only appendEvent knows the event journal sequence, and the engine inside record()
  // **synchronously** follows `journal.appendEvent(...)` with `driver.emit(...)`, discarding the returned
  // StoredEvent (engine.ts). So wrap the journal here to capture the allocated sequence:
  // what emit gets is guaranteed to be the entry just appended. The alternatives are all worse - a local incrementing counter would shift wholesale on resume (sequence
  // continues from the existing maximum), and re-querying the journal per event is one wasted IO.
  // The premise "append immediately followed by emit, one to one" is pinned by tests: the sequence series the hook sees must equal
  // what listEvents returns, entry by entry.
  const sequenceCapture = createJournalSequenceCapture(deps.journal);

  const makeDriver = createAgentRuntimeWorkflowDriver({
    journal: sequenceCapture.journal,
    emit: (event) => {
      // The event fan-out must never bring the run down: the hook is an observer, exceptions are swallowed at this boundary and logged.
      try {
        if (deps.onRunEvent === undefined) return;
        deps.onRunEvent(
          toProgressPayload({
            event,
            runId,
            sequence: sequenceCapture.sequenceOf(event),
            ...(toolCallId === undefined ? {} : { toolCallId }),
            // The two host-derived fields of a hole arrival: the type comes from the compiled products, the arrival moment from the stamp the journal put on this event
            // (cold replay reads the same number back from `timeCreated`, so the two-side payloads are byte-identical).
            ...(input.holeTypeOf === undefined ? {} : { holeTypeOf: input.holeTypeOf }),
            ...(() => {
              const reachedAt = sequenceCapture.timeCreatedOf(event);
              return reachedAt === undefined ? {} : { reachedAt };
            })(),
            ...(launch === undefined ? {} : { launchInputId: launch.inputId }),
            ...(lineageFrom === undefined ? {} : { resumedFrom: lineageFrom }),
            concurrencyCeiling: defaultConcurrency,
            ...(subagentModel === undefined ? {} : { subagentModel }),
            ...(modelBindings === undefined ? {} : { modelBindings }),
          }),
          // Routing and payload are separate: the event must land in the session that **launched the run**, and parentSessionId is
          // the only basis for judging "is it that session".
          parentSessionId === undefined ? {} : { parentSessionId },
        );
      } catch (error) {
        deps.logger?.warn?.("Dynamic workflow run event hook failed", {
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "dynamic_workflow.run_event.hook_failed",
          module: "bootstrap.app",
          runId,
        });
      }
    },
    executionPort: deps.executionPort,
    fileSystemPort: deps.fileSystemPort,
    escalationRegistry,
    cwd,
    // Where user-facing artifacts land. The session scope takes **this-service
    // own** parent session (= this app session), not the optional parentSessionId in the launch input: the two agree in
    // production (run start passes the runtime own sessionId), but only the former is required, and
    // "which session directory the bytes go into" must not have an undefined branch. When the store is absent the pair is not passed,
    // and the driver side therefore refuses loudly with ArtifactStoreUnavailable.
    ...(deps.artifactStore === undefined
      ? {}
      : {
          artifactStore: deps.artifactStore,
          parentSessionId: deps.parentSessionId as SessionId,
        }),
    // Which submit_result each actor site gets (typed / generic / none) was fixed at compile time.
    actorSubmitProfiles: compiled.actorSubmitProfiles,
    runId,
    // Boundary bookkeeping and seed copying both read and write actor-session messages (driver side, see the workflow-driver.ts file header).
    ...(deps.actorTranscriptStore === undefined
      ? {}
      : { actorTranscriptStore: deps.actorTranscriptStore }),
    ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    // The narrow port of the process-level concurrency governor: when present, the driver gives each
    // actor runtime a request-level admission port (passed through as-is by runtimeFactory below); absent means actors are not gate-bound.
    ...(deps.concurrency === undefined ? {} : { concurrency: deps.concurrency }),
    // This-run seat gate: the driver wraps each actor admission port into it and feeds it ask starts and ends
    // (startAsk and the engine `node-settled`).
    seatGate,
    // The test-injected driver clock (fault matrix); absent in production, where the driver uses real time.
    ...(deps.driverClock === undefined ? {} : { clock: deps.driverClock }),
    // The backfill port of the session-quiescence probe (see the input-field comment): the driver calls it once at construction.
    ...(input.onQuiescenceProbe === undefined
      ? {}
      : { onQuiescenceProbe: input.onQuiescenceProbe }),
    runtimeFactory: async ({
      sessionId,
      actor,
      persona,
      escalatePort,
      webSearchBudgetPort,
      seed,
      submitPort,
      submitProfile,
      modelRequestAdmission,
    }) => {
      const runtime = await deps.createActorRuntime({
        runId,
        sessionId,
        actor,
        persona,
        submitPort,
        // The factory decides by profile whether the port is injected and whether the declaration is typed (createActorRuntime in create-app.ts).
        submitProfile,
        // The request-level admission port is passed down to runtime deps on the same road as the two tool ports.
        ...(modelRequestAdmission === undefined ? {} : { modelRequestAdmission }),
        // The escalation port is passed down on the same road as the submit port: the core-side registration gate goes by port presence, so it is always passed.
        escalatePort,
        webSearchBudgetPort,
        // The resume pin: which model this actor ran on last time. Must be read **before the runtime is built**,
        // because the journalActorResolvedModel line below writes this-round resolution back into the same field.
        //
        // A seed-carried pin is **inherited** (amend-resume): at the first dispatch of an amendment run, this-run journal still
        // has no resolution yet, so the pin can only come from the predecessor - a silent model switch under transcript continuation is exactly the identity mutation the pin guards. When both are
        // present (resume after an amendment-run crash), this-run record wins: it is the model this actor **actually ran on in this run**,
        // more specific than the predecessor, and the two should be equal anyway. A malformed pin fails loudly the established way
        // (WorkflowActorPinnedModelError in workflow-actor-model.ts); no fork here.
        pinnedModel:
          pinnedActorModel({ actor, journal: deps.journal, runId }) ?? seed?.resolvedModel,
        // This-run sub-agent model: **above** the pin (the priority table in workflow-actor-model.ts). It is the user
        // explicit statement about this one run (AmendWorkflow carrying subagent_model is exactly the explicit
        // decision to "switch models on resume"); the pin only guards the implicit default in its absence. Unlike the pin, it goes down whole, with reasoning tier -
        // the journal pin records only the two-part identity.
        ...(runSubagentModel === undefined ? {} : { runSubagentModel }),
        // The persona-named model (highest priority, workflow-actor-model.ts): looked up in this-run binding table into a whole choice.
        // A name missing from the table can only come from a type assertion bypassing 9010 - throw here at session creation, and this ask fails with DriverError.
        ...(() => {
          const actorModel = resolveActorPersonaModel(persona.model, modelBindings);
          return actorModel === undefined ? {} : { actorModel };
        })(),
        ...(subagentPermissionMode === undefined ? {} : { subagentPermissionMode }),
      });
      // Which model the persona tier actually resolved to, only the built runtime can say (the tier mapping is in
      // workflow-actor-model.ts). Persist before wiring into the session: a failed session persistence fails this ask,
      // but the audit fact "which model was chosen" stays in the journal as usual. The rehydrate path writes too -
      // when the pin is absent (a pre-upgrade old run), this round is the first time a resolution exists to record.
      journalActorResolvedModel({
        actor,
        journal: deps.journal,
        selection: requireActorModelSelection(runtime, actor),
        runId,
      });
      const attached = await attachActorSession({
        actor,
        deps,
        runId,
        runtime,
        sessionId,
      });
      if (attached === "rehydrated") return runtime;
      await persistActorSession({
        actor,
        deps,
        parentSessionId,
        runId,
        runtime,
        sessionId,
      });
      return runtime;
    },
  });

  const settlement = runWorkflowScript({
    askSpecs: compiled.askSpecs,
    sitePhases: compiled.sitePhases,
    caps,
    // The spawn strategy must change under SEA; never passed outside SEA.
    ...(childSpawn === undefined ? {} : { childSpawn }),
    cwd,
    lowered: compiled.lowered,
    makeDriver,
    // When the entry file cannot be written into the project `.spark/`, the harness falls back to the OS temp directory and says so - the run still starts,
    // but this log line is the only clue for investigating "why is there no workflow-runs archive in the project".
    onWarning: (warning) => {
      deps.logger?.warn?.("Dynamic workflow entry file fell back to the OS temp dir", {
        event: "dynamic_workflow.entry_file.fallback",
        module: "bootstrap.app",
        runId,
        ...warning,
      });
    },
    // name walks the same metadata road as scriptText: the harness passes it to EngineConfig as-is (on resume a journal
    // hit short-circuits createRun; passing it is harmless and keeps the submit/resume launch inputs the same shape).
    ...(name === undefined ? {} : { name }),
    // Arguments walk the same metadata road as name / scriptText, but with one more destination: the harness both passes them to EngineConfig
    // (persisted to args_json) and puts them into the spawn payload for sandbox injection.
    ...(args === undefined ? {} : { args }),
    ...(parentSessionId === undefined ? {} : { parentSessionId }),
    runId,
    // What persists is the author original text and its hash, not the lowered function bodies (the resume comparison base is the original).
    scriptHash: compiled.scriptHash,
    scriptText,
    // The association anchor persists with the run: after a restart, both the tool-card join and the resume notification can only restore it from dwf_run.
    ...(toolCallId === undefined ? {} : { toolCallId }),
    // Amendment continuation: the lineage pointer persists (written once by createRun), the import cache is injected into the engine (pure data, zero I/O in core).
    // What is passed is lineageFrom, not the input: it is also the run.resumedFrom the script reads; the resume incarnation has no input,
    // and passing only the input would let the script read undefined during continuation (when the engine hits an existing row it does not persist again, so passing it is harmless).
    ...(lineageFrom === undefined ? {} : { resumedFrom: lineageFrom }),
    ...(importedCache === undefined ? {} : { importedCache }),
    // The usage start point rides with the cache: the engine writes it as the initial spent_tokens at createRun, ignoring it on an existing-row hit.
    ...(input.inheritedTokens === undefined ? {} : { inheritedTokens: input.inheritedTokens }),
    // The anchor persists to the journal only in the run-creating incarnation (the engine-side gate); passing it on resume is harmless.
    ...(launch === undefined ? {} : { launch }),
    signal,
    // The control face and signal share one seam: that one is "stop this run", this one is "change one setting of this run".
    // The harness binds in the same synchronous slice the engine is constructed (harness.ts), so the run is changeable from its first event.
    ...(control === undefined ? {} : { control }),
    validate: validateFn,
  });
  // The governor ceiling ends with the launch: after settlement (failure, cancellation included) this run no longer raises any key growth ceiling,
  // and a cap above the new ceiling is pulled down on the spot by the governor (`limit_lowered`).
  return settlement.finally(() => deps.concurrency?.clearRunBound(runId));
}

/**
 * The spawn strategy of the sandbox subprocess: under SEA, self re-exec through a hidden subcommand; otherwise no opinion (the harness default
 * `node --max-old-space-size=… <entry>`）。
 *
 * A SEA single-file binary does not interpret Node CLI flags, and the
 * `--max-old-space-size` in the harness default argv would land verbatim in the CLI strict parseArgs, making the subprocess exit with an error at once - **under SEA every
 * workflow run necessarily fails**. The fix matches the official plugin host
 * (`officialPluginHostPrefixArgs` in official-plugin-runtime.ts).
 *
 * The SEA judgment stays in bootstrap instead of sinking into the harness: the harness is app-free (depending only on
 * `@spark/dynamic-workflow` and node builtins), can reach neither the contracts subcommand constant, nor should it know
 * which host packaged it. `isSea` is injectable only for testability - the default probe necessarily returns false in a test process,
 * so "non-SEA must not carry argsPrefix" is also an assertable fact.
 */
export function dynamicWorkflowChildSpawn(
  isSea: boolean = isSeaRuntime(),
): { argsPrefix: readonly string[] } | undefined {
  return isSea ? { argsPrefix: [SPARK_DWF_CHILD_COMMAND] } : undefined;
}

/** The SEA runtime probe (a local mirror of the private same-named helper in official-plugin-runtime.ts, deliberately not shared across files). */
function isSeaRuntime(): boolean {
  const getBuiltinModule = process.getBuiltinModule as
    | ((id: "node:sea") => { isSea(): boolean })
    | undefined;
  try {
    return getBuiltinModule?.("node:sea").isSea() === true;
  } catch {
    return false;
  }
}

/**
 * resume rehydration: the journal already recorded this actor session id -> this is a re-attach (the session row and messages persisted long ago,
 * `mintActorSessionId` is purely deterministic so the sessionId is the very one from back then, and the driver side cross-verifies separately).
 * `resumeFromStore` rebuilds messageHistory from the persisted message/part rows - an interrupted tool call gets
 * pinned by the hydrator as "[Tool execution was interrupted before resume]", exactly the right semantics for a killed ask.
 *
 * `SessionNotFound` (the session row was cleaned up) is not an error but a documented exception: fall back to the fresh persistence path and the actor starts over with empty context - more honest than jamming the whole run.
 * Every other exception is rethrown as-is (lower layers never swallow errors, house rule).
 */
async function attachActorSession(input: {
  actor: ActorRef;
  deps: DynamicWorkflowRunServiceDeps;
  runId: string;
  runtime: AgentRuntime;
  sessionId: SessionId;
}): Promise<"fresh" | "rehydrated"> {
  const { actor, deps, runId, runtime } = input;
  const journaledSessionId = deps.journal.getActor(runId, actor.siteId, actor.ordinal)?.sessionId;
  if (journaledSessionId === undefined) return "fresh";
  try {
    await runtime.resumeFromStore();
    // The session row and task link persisted in the previous incarnation (both upserts); re-attaching does not rebuild them.
    return "rehydrated";
  } catch (error) {
    if (!isSessionNotFound(error)) throw error;
    deps.logger?.warn?.("Dynamic workflow actor session pruned; starting fresh", {
      actor: refToString(actor),
      event: "dynamic_workflow.actor.rehydrate_fallback",
      module: "bootstrap.app",
      runId,
      sessionId: input.sessionId,
    });
    return "fresh";
  }
}

/** Structurally detects core SessionNotFound (no flow judgment from error text). */
function isSessionNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { type?: unknown }).type === CoreErrorType.SessionNotFound
  );
}

/**
 * Materializing an actor session: persist the session row + create the task link (the legacy-path demonstration in
 * script-workflow-runtime.ts）。
 *
 * The order is **load-bearing**: `session_task_link.child_session_id` has an FK on `session(id)`,
 * so the session row must land before the link is created. This is also why ActorRuntimeFactory may return a Promise.
 *
 * Here it **no longer** subscribes to actor-runtime events: the live channel is installed during the child-runtime **construction**
 * (script-workflow-child-runtime.ts eventSink -> the parent-runtime external sink set). The old
 * `subscribeEvents` channel was installed after the `ensureSessionPersistedForExternalActivity` line below,
 * and it would write SessionTitleUpdated as sequenceNumber 1 - the v4 gateway drains only continuously-sequenced rows,
 * so the subscription would forever wait from seq 2 for a seq 1 that never comes, leaving the transcript permanently blank.
 */
async function persistActorSession(input: {
  actor: ActorRef;
  deps: DynamicWorkflowRunServiceDeps;
  parentSessionId?: string;
  runId: string;
  runtime: AgentRuntime;
  sessionId: SessionId;
}): Promise<void> {
  const { actor, deps, parentSessionId, runId, runtime, sessionId } = input;
  const title = `workflow subagent ${refToString(actor)}`;

  await runtime.ensureSessionPersistedForExternalActivity(title);

  if (deps.taskLinkStore) {
    await deps.taskLinkStore.createSessionTaskLink({
      childSessionId: sessionId,
      id: `tasklink_${randomUUID()}`,
      // rootWorkflowRunId is deliberately left empty. **Verified fact** (not a guess): the column is declared as
      // `root_workflow_run_id text references workflow_run(id)`（migration 0007，
      // referencing (see the session_task_link table creation) the **legacy** workflow_run table, while workflow-run records live in
      // dwf_run; the migration runner runs with pragma foreign_keys = on. Probed against a real store:
      // calling with a workflow runId yields `FOREIGN KEY constraint failed`, omitting succeeds. So the run identity goes
      // through the FK-free path column below. Do not "fix" it back.
      //
      // path is a mini contract: `dwf/<runId>/<siteId>@<ordinal>`. runId is already charset-safe; the siteId segment
      // keeps the original `#`/`@` (a free-text column, and the sanitized form lives in the session id). **No code parses it
      // today** - it serves human reading and a possible future prefix scan ("all actor sessions of this run").
      // If an indexed query by run id is ever wanted, a migration rebuilding
      // session_task_link that repoints or drops the FK is needed.
      path: `dwf/${runId}/${refToString(actor)}`,
      ...(parentSessionId === undefined ? {} : { parentSessionId: parentSessionId as SessionId }),
      // Deliberately distinct from the legacy "workflow_agent" (script-workflow-runtime.ts), not reused:
      // the two are different populations. A legacy-row root_workflow_run_id points at workflow_run and is non-empty; a dwf-row
      // always has it empty, the run identity living in path. Sharing one role value would let a consumer that "fetches rows by role and dereferences
      // root_workflow_run_id" get null from dwf rows. The column is `text not null`, no CHECK,
      // no enum, no zod on the contract side either (verified), so the new value is legal.
      role: "workflow_actor",
      status: "running",
    } satisfies CreateSessionTaskLinkInput);
  }
}

/**
 * Writes which model the actor actually ran on into the journal (`ActorRecord.resolvedModel`, persisted to the
 * resolved_model column of dwf_actor).
 *
 * Why **read-modify-write** is a must: `putActor` replaces the whole record, and the other fields of this record (name /
 * persona / sessionId) are not this function own; writing a record with only resolvedModel would erase the frozen
 * persona the engine just wrote.
 *
 * Why the driver side writes: which model a sub-agent runs on is a host fact (the parent-session choice at the time), invisible to the engine at createActor
 * when it synchronously persists the persona. The two putActor sites on the engine side carry this field through as-is, see
 * engine.ts / scheduler.ts of dynamic-workflow.
 */
export function journalActorResolvedModel(input: {
  actor: ActorRef;
  journal: JournalStorePort;
  selection: ModelSelection;
  runId: string;
}): void {
  const { actor, journal, selection, runId } = input;
  const existing = journal.getActor(runId, actor.siteId, actor.ordinal);
  journal.putActor({
    ...(existing ?? { runId, siteId: actor.siteId, ordinal: actor.ordinal }),
    resolvedModel: formatActorResolvedModel(selection),
  });
}

/** The journal spelling of `resolvedModel`: `providerId/modelId`, the inverse of the pin reading (workflow-actor-model.ts). */
function formatActorResolvedModel(selection: ModelSelection): string {
  return `${selection.providerId}/${selection.modelId}`;
}

/**
 * A built actor runtime must already have a model choice: the child inherits the parent-session current choice (script-workflow-child-runtime.ts),
 * and with no parent-session choice it cannot even send its first model request. Fail loudly here instead of persisting "no model chosen" as an empty pin.
 */
function requireActorModelSelection(runtime: AgentRuntime, actor: ActorRef): ModelSelection {
  const selection = runtime.getSessionModelSelection();
  if (selection === undefined) {
    throw new Error(
      `actor 会话没有模型选择，无法记录 resolvedModel: ${actor.siteId}#${actor.ordinal}`,
    );
  }
  return selection;
}

/**
 * The resume pin read: this actor journal-recorded `resolvedModel` (`providerId/modelId`).
 *
 * Only resume can read a value: the engine replay of `createActor` carry-forwards the field;
 * a fresh run has no resolution at the moment the runtime factory runs, naturally absent. **Must be read before the runtime is built**,
 * because `journalActorResolvedModel` will write this-round resolution back into the same field - reading late would mistake this-round
 * result for the previous-round pin. Who wins between the pin and this-run subagentModel, see workflow-actor-model.ts
 * (the run choice on top; the pin only guards the default when no run choice exists, the persisted half of the persona-freeze invariant).
 */
export function pinnedActorModel(input: {
  actor: ActorRef;
  journal: JournalStorePort;
  runId: string;
}): string | undefined {
  return input.journal.getActor(input.runId, input.actor.siteId, input.actor.ordinal)
    ?.resolvedModel;
}
