/**
 * The deterministic state machine of the execution engine (the Boundary A implementation + driving Boundary B downward + reporting to the sink upward).
 *
 * The core does no I/O, reads no clock, uses no randomness: decisions varying with time/scheduling are either journal-recorded or
 * pinned by the deterministic rule of "per-site ordinal + per-actor FIFO actorSeq", so first execution and replay agree verbatim.
 *
 * Key invariants:
 * - instance identity = site id x per-site execution ordinal (the nth ask#3 = ask#3@n). actor identity = creation site x ordinal.
 * - journal decisions: every host call first looks up (siteId, ordinal); a hit short-circuits (no driver call) and defensively
 *   validates inputHash - a mismatch fails the whole run loudly (a structured error, never a silent drift).
 * - per-actor FIFO + actorSeq admission order + the replay hold rule: see scheduler.ts (this file delegates the ask lifecycle to it).
 *
 * This file focuses on the run lifecycle: host API entries, usage accounting, run settlement and event recording. The method bodies of user-facing artifacts, report,
 * world nodes and the import cache, and the three run terminal-state paths each live in a sibling module (engine-artifacts.ts / engine-report.ts /
 * engine-world.ts / engine-settlement.ts), reading and writing the private state here through the {@link EngineState} seam of engine-state.ts;
 * only thin delegates stay on this class (split reason: the oxlint max-lines limit of 400 lines). The two birth-phase-coordinate
 * stamping functions (events and ProviderStop) are pure functions living in engine-phase-stamp.ts, reading only the
 * `instancePhases` table this class owns.
 */

import { ImportedWorldQueue, matchImportedActor } from "./imported-cache.js";
import type { ArtifactContentOp, ArtifactPresetOp } from "../facade/registry.js";
import { AskScheduler, type SchedulerHost } from "./scheduler.js";
import type { ArtifactIdState, EngineState, ReportTally, RunSettlement } from "./engine-state.js";
import { declarePresetArtifact, publishContentArtifact } from "./engine-artifacts.js";
import { publishReport } from "./engine-report.js";
import { closeImportCache, readWorld, recoverImportClosure } from "./engine-world.js";
import { ReplaySettleOrder } from "./replay-order.js";
import { restoreFromJournal } from "./engine-resume.js";
import { settleCompleted, settleFailed, settleStopped } from "./engine-settlement.js";
import type { EngineConfig } from "./engine-config.js";
import {
  HoleRegistry,
  fillHole as fillHoleBody,
  reachHole,
  type FilledHole,
  type FillHoleResult,
  type HoleFill,
  type OpenHole,
} from "./engine-holes.js";
import type {
  ActorId,
  ArtifactRef,
  AskProgress,
  AskSpec,
  AskStats,
  AskWaitInfo,
  Caps,
  ConcurrencyChange,
  ImportedRunCache,
  InstanceRef,
  JournalStorePort,
  PersonaSpec,
  RunEvent,
  RunStallInfo,
  RunStatus,
  RunStopReason,
  ValidateFn,
  WorkflowDriver,
  WorkflowHostApi,
  WorkflowReportSink,
  WorldReadOp,
} from "./types.js";
import { refToString, WorkflowError } from "./types.js";
import { runLaunchedEvent } from "./engine-launch.js";
import { normalizePersona } from "./persona.js";
import { enrichProviderStopPhase, stampBirthPhase } from "./engine-phase-stamp.js";

/** The engine construction config (definition moved to engine-config.ts, re-exported in place here). */
export type { EngineConfig } from "./engine-config.js";

/** The final settlement of a run (definition moved with the settlement-module seam to engine-state.ts, re-exported in place here). */
export type { RunSettlement } from "./engine-state.js";

interface SettledDeferred {
  promise: Promise<RunSettlement>;
  resolve: (value: RunSettlement) => void;
}

export class WorkflowEngine implements WorkflowHostApi, WorkflowReportSink {
  private readonly runId: string;
  private readonly driver: WorkflowDriver;
  private readonly journal: JournalStorePort;
  /**
   * The concurrency upper bound of this run. **Mutable** (see {@link setMaxConcurrency}): a revision changing only `max_concurrency`
   * applies in place on the living run. Whole-copy replacement rather than in-place field edits - the few caps copies
   * already recorded into events and the journal must stay as they were when recorded (the object the caller passed in is likewise never written back).
   */
  private caps: Caps;
  /**
   * The static spec of each ask site. **Mutable** (see {@link fillHole}): a fill replaces it wholesale with the valid script table
   * (a superset of the original). Whole replacement rather than in-place edits, the same discipline as caps.
   */
  private askSpecs: ReadonlyMap<string, AskSpec>;
  private readonly validate: ValidateFn;
  private readonly scheduler: AskScheduler;

  /** The per-site execution-ordinal counter (shared by ask / world-read / actor; site ids are mutually distinct). */
  private readonly ordinals = new Map<string, number>();
  /**
   * Phase-entry counts, by name. **Not** shared with
   * `ordinals`: a phase name is the author arbitrary string, and a phase that happens to be named `report#1` must not move that
   * site node ordinal (site-id stability), and vice versa.
   */
  private readonly phaseOrdinals = new Map<string, number>();
  /**
   * The phase name the control flow is currently in (maintained by `enterPhase`; undefined before the first marker). Read only
   * at minting points - see {@link nextOrdinal}.
   */
  private currentPhase: string | undefined;
  /** Site -> lexical birth phase (see {@link EngineConfig.sitePhases}). Mutable, swapped on the same path as `askSpecs`. */
  private sitePhases: ReadonlyMap<string, string>;
  /** The hole parked table and this lifetime fill memory (engine-holes.ts). */
  private readonly holes: HoleRegistry;
  /**
   * Instance (`siteId@ordinal`) -> the phase name **at its birth**. Written at the minting point, read in the stamping funnel of {@link record}: the static causal graph copies
   * sites per phase, and a runtime instance must carry the same coordinate, otherwise the instances on one lane would be claimed
   * simultaneously by every phase copy of that site (the shape of this bug: five phases of 20 subagents each, five cards each showing 100).
   */
  private readonly instancePhases = new Map<string, string>();

  /**
   * The **non-empty effective actor names** already claimed within this run -> the actor claiming them (for naming the earlier site in a failure message).
   * See the dedup and replay-safety notes of {@link createActor}.
   */
  private readonly actorNames = new Map<string, string>();

  /** The amend-resume import cache (pure data; absent means this is not a revision continuation). */
  private readonly importedCache?: ImportedRunCache;
  /** The consumption cursor of the world-import queue (the nth occurrence matches the nth entry). */
  private readonly importedWorld: ImportedWorldQueue;
  /**
   * Whether the import cache is **closed**: set true before the first write, never reopening
   * - a live subagent is about to execute a mutating tool (the driver reports askMutating), or a world.run executes live.
   * After closure, world nodes and tool-bearing asks no longer consult the import table (the hash only compares text and cannot tell the workspace was rewritten);
   * pure asks (toolCalls 0) still hit as usual. Restored from the `import-cache-closed` event at resume, see {@link recoverImportClosure}.
   */
  private importClosed = false;
  /**
   * The replay settle-order gate (docs/execution-engine.md "Replaying the settle order"): cache-hit
   * settlements release in the **first-born settle order** the journal recorded, not admission order - every site ordinal
   * after a join is decided by that order. Always an empty gate when not a resume (everyone passes).
   */
  private replaySettleOrder = ReplaySettleOrder.empty();
  /** The "ask instances that were live before the crash" restored from events at resume (`siteId@ordinal`); empty when not a resume. */
  private liveAskInstances: ReadonlySet<string> = new Set();
  /** The "ask instances admitted before the closure" restored from event order at resume; the continue-in-flight-ask judgment restores from it. */
  private queuedBeforeImportClose: ReadonlySet<string> = new Set();

  /**
   * The report count and item byte count this run has published (the counters of the two REPORT_CAPS run-level caps). Restored from
   * journal kind:"report" rows at resume - the caps are run-level and must count continuously across resumes, otherwise a repeatedly
   * resumed run could report without bound.
   */
  private reportTally: ReportTally = { count: 0, bytes: 0 };
  /**
   * The state of each **user-facing artifact** id of this run. The same restoration method as `reportTally`:
   * rebuilt from journal `kind: "artifact"` rows at resume, then maintained in memory -
   * the caps (32 ids / 16 versions per id) and version numbers are run-level facts that must be continuous across resumes, otherwise a repeatedly
   * resumed run could publish without bound.
   *
   * Note on terminology: artifact = user-facing product, not `RunSettlement.artifact` (the top-level return value).
   */
  private readonly artifacts = new Map<string, ArtifactIdState>();
  /** The accumulated token usage (observation surface: it only accounts and broadcasts, never failing a run). */
  private spentTokens = 0;
  private runSettled = false;
  private runFailure?: WorkflowError;

  private readonly settledDeferred: SettledDeferred;
  /** The seam through which sibling-module free functions read and write private state (assembled with arrow closures in the constructor, see engine-state.ts). */
  private readonly state: EngineState;

  constructor(config: EngineConfig) {
    this.runId = config.runId;
    this.driver = config.driver;
    this.journal = config.driver.journal;
    // Keep a copy: the object in the caller (harness / run service) hands should not be rewritten by a retune.
    this.caps = { maxConcurrency: config.caps.maxConcurrency };
    this.askSpecs = config.askSpecs;
    this.validate = config.validate;
    this.sitePhases = config.sitePhases ?? new Map();
    this.holes = new HoleRegistry(config.now ?? Date.now);
    this.importedCache = config.importedCache;
    this.importedWorld = new ImportedWorldQueue(config.importedCache?.world ?? new Map());

    let resolve!: (value: RunSettlement) => void;
    const promise = new Promise<RunSettlement>((res) => {
      resolve = res;
    });
    this.settledDeferred = { promise, resolve };

    this.state = {
      runId: this.runId,
      driver: this.driver,
      journal: this.journal,
      artifacts: this.artifacts,
      importedCache: this.importedCache,
      importedWorld: this.importedWorld,
      isRunSettled: () => this.runSettled,
      runError: () => this.runError(),
      failRun: (error) => this.failRun(error),
      record: (event) => this.record(event),
      nextOrdinal: (siteId) => this.nextOrdinal(siteId),
      holdForReplay: (instance, release) => {
        this.replaySettleOrder.hold(instance, release);
      },
      reportTally: () => this.reportTally,
      countReport: (bytes) => {
        this.reportTally = {
          count: this.reportTally.count + 1,
          bytes: this.reportTally.bytes + bytes,
        };
      },
      importClosed: () => this.importClosed,
      closeImport: () => {
        this.importClosed = true;
      },
      markSettled: (failure) => {
        this.runSettled = true;
        if (failure !== undefined) this.runFailure = failure;
        // The gate opens permanently at settlement: every release action still hanging on the order table is let go, otherwise the script-side promises
        // never resolve (the sandbox gets shut down, but an in-process script assembly hangs for good).
        this.replaySettleOrder.open();
      },
      abortInFlight: (error, emitCancelled) => {
        this.scheduler.abortInFlight(error, emitCancelled);
        // Branches parked on a hole get the same rejection as in-flight asks: after settlement nothing can fill it anymore.
        this.holes.rejectAll(error);
      },
      resolveSettled: (settlement) => this.settledDeferred.resolve(settlement),
    };

    // caps are **read fresh** by the scheduler: setMaxConcurrency replaces this.caps wholesale, and the dispatch criterion must see the new value
    // (see SchedulerHost.caps). An arrow closure rather than `this` inside an object literal - the latter would point at the literal itself.
    const readCaps = (): Caps => this.caps;
    const host: SchedulerHost = {
      runId: this.runId,
      get caps(): Caps {
        return readCaps();
      },
      driver: this.driver,
      validate: this.validate,
      nextOrdinal: (siteId) => this.nextOrdinal(siteId),
      holdForReplay: (instance, release) => {
        this.replaySettleOrder.hold(instance, release);
      },
      record: (event) => this.record(event),
      isRunSettled: () => this.runSettled,
      runError: () => this.runError(),
      failRun: (error) => this.failRun(error),
      importCacheClosed: () => this.importClosed,
      wasLiveBeforeResume: (instance) => this.liveAskInstances.has(refToString(instance)),
      wasQueuedBeforeImportClose: (instance) =>
        this.queuedBeforeImportClose.has(refToString(instance)),
    };
    this.scheduler = new AskScheduler(host);

    const existing = this.journal.getRun(this.runId);
    if (existing === undefined) {
      // A revision run starts its ledger from the predecessor cumulative value;
      // a fresh run absent means 0. Normalization (non-finite values and negatives treated as absent, decimals floored) happens right here: this number lands
      // in the `spent_tokens` column, the protocol schema requires a non-negative integer, and it is pure data past the harness boundary - a NaN
      // would poison both the column value and the projection patch, so a dirty value must die before the write, not in the projection patch validation.
      const inherited = config.inheritedTokens ?? 0;
      this.spentTokens = Number.isFinite(inherited) ? Math.max(0, Math.floor(inherited)) : 0;
      this.journal.createRun({
        runId: this.runId,
        caps: this.caps,
        spentTokens: this.spentTokens,
        status: "running",
        // Metadata persists only at run creation; the passed-in script and session fields are kept for restore and the script_hash check.
        // name is display metadata added later onto the same path. Unset fields stay absent (never persisted as undefined keys).
        ...(config.scriptText === undefined ? {} : { scriptText: config.scriptText }),
        // Arguments ride the same metadata path as scriptText, likewise written only once at run creation: resume reads them back
        // from here for replay, never accepting new arguments from the caller.
        ...(config.args === undefined ? {} : { args: config.args }),
        ...(config.name === undefined ? {} : { name: config.name }),
        ...(config.scriptHash === undefined ? {} : { scriptHash: config.scriptHash }),
        ...(config.parentSessionId === undefined
          ? {}
          : { parentSessionId: config.parentSessionId }),
        ...(config.cwd === undefined ? {} : { cwd: config.cwd }),
        ...(config.toolCallId === undefined ? {} : { toolCallId: config.toolCallId }),
        // The lineage is likewise written only once at run creation: a revision is a supersede (a new run); the predecessor row is untouched.
        ...(config.resumedFrom === undefined ? {} : { resumedFrom: config.resumedFrom }),
      });
    } else {
      // The resume precondition: the script must be byte-identical to the one at run creation. A hash
      // mismatch means the caller reused the same runId with a different script - site ids are journal keys, and continuing
      // would match the new script sites against the old script results. Reject **this resume** (throw synchronously) rather than accept
      // then failRun: the latter would stamp failed onto a record that could still resume with the correct script.
      if (
        existing.scriptHash !== undefined &&
        config.scriptHash !== undefined &&
        existing.scriptHash !== config.scriptHash
      ) {
        throw new WorkflowError(
          "ScriptHashMismatch",
          `Cannot resume run ${this.runId}: its script changed (recorded hash ${existing.scriptHash}, ` +
            `got ${config.scriptHash}). Resume needs the byte-identical script; to run a revised ` +
            `script, start a new run with resume_from instead.`,
          { mismatch: { expected: existing.scriptHash, got: config.scriptHash } },
        );
      }
      // resume: the order gate, each actor recorded ask count, the report count and artifact state restore from the journal (engine-resume.ts).
      ({ replaySettleOrder: this.replaySettleOrder, reportTally: this.reportTally } =
        restoreFromJournal(this.state, this.scheduler));
      // Usage restores from the record (continuous across lifetimes).
      this.spentTokens = existing.spentTokens;
      // Crash recovery of a revision run: the import table is rebuilt wholesale, while "whether the gate closed" is not persisted - restored precisely from events.
      if (this.importedCache !== undefined) {
        const recovered = recoverImportClosure(this.journal, this.runId);
        this.liveAskInstances = recovered.live;
        this.queuedBeforeImportClose = recovered.queuedBeforeClose;
        this.importClosed = recovered.closed;
      }
      this.journal.updateRunStatus(this.runId, "running");
    }
    this.record({ type: "run-started", runId: this.runId, caps: this.caps });
    // The anchor is recorded only in the run lifetime, placed after run-started: the projection treats run-started as the entry-creation event,
    // and the anchor event only raises its water level (the reducer default branch).
    if (existing === undefined && config.launch !== undefined) {
      this.record(runLaunchedEvent(config.launch, config));
    }
    // Inherited (amend) or restored (resume) usage gets one re-emission here: the projection treats `run-started` as
    // "usage reset to zero" (workflow-runs-started.ts strips the settlement residue of the previous lifetime), so without the re-emission the card would
    // show 0 until the first live turn lands - while "this run has spent nothing" would be false. Worse when a lifetime has no live ask at all:
    // the projection would sit at 0 until a cold replay reconciles it with the row value.
    // Zero is not emitted: the reset itself already said zero, and one more event would be noise every fresh run pays for.
    if (this.spentTokens > 0) this.record({ type: "usage-updated", spentTokens: this.spentTokens });
  }

  /** The run settlement promise: resolved on completion/failure/cancellation. */
  get settled(): Promise<RunSettlement> {
    return this.settledDeferred.promise;
  }

  /** The current run state. */
  status(): RunStatus {
    return this.journal.getRun(this.runId)?.status ?? "running";
  }

  // ——————————————————————————————— Boundary A ———————————————————————————————

  /**
   * Creates an actor. The **effective name** is the `spec.name` after `normalizePersona` (persona.name overrides the name
   * argument); non-empty means it must be unique within this run - a duplicate fails the whole run loudly (DuplicateActorName).
   *
   * Why a run-level failure rather than a rename/warning: a named actor is the identity key of amend-resume cache import, and any
   * run is a potential predecessor of a future revision, and duplicate names in the predecessor make import matching ambiguous.
   * The rule therefore holds for all runs, not only revision runs. Anonymous (absent or empty string) is never checked and any number is legal -
   * the adjudicated cost: no cache eligibility.
   *
   * **Replay safety**: the dedup table is pure memory, born with the engine instance. A resume of a byte-identical script reruns the same createActor
   * call sequence from scratch in a **brand-new** engine instance, so each name is registered exactly once, never colliding
   * with its own registration from the previous round. This is also why it cannot persist into the journal - a persisted table would collide with itself at resume.
   *
   * **The import-cache attachment also lives here** (amend-resume): look up `importedCache.actors` by effective name,
   * and only attach the candidate onto the scheduler actor state when the personas agree after normalization. The comparison happens at **runtime** rather than
   * statically comparing two scripts at submit: names and personas are both runtime values (the `agent()` argument can be a dynamic expression),
   * and a static comparison is a second source of truth, exactly what this package guards against everywhere (the judgment in `matchImportedActor` of imported-cache.ts).
   */
  createActor(siteId: string, name?: string, persona?: string | PersonaSpec): ActorId {
    this.assertRunning("createActor");
    const ordinal = this.nextOrdinal(siteId);
    const ref = { siteId, ordinal };
    const id = refToString(ref);
    const spec = normalizePersona(name, persona);
    const effectiveName = spec.name;
    if (effectiveName !== undefined && effectiveName !== "") {
      const claimed = this.actorNames.get(effectiveName);
      if (claimed !== undefined) {
        // A synchronous surface in the same posture as assertRunning: createActor has no promise to reject, it can only throw.
        const err = new WorkflowError(
          "DuplicateActorName",
          `Subagent name "${effectiveName}" is used twice in this run (${claimed} and ${id}). ` +
            `A named subagent is the identity an amended re-run matches its cache by, so names must ` +
            `be unique; give this one its own name or drop the name to make it anonymous.`,
        );
        this.failRun(err);
        throw err;
      }
      this.actorNames.set(effectiveName, id);
    }
    this.scheduler.registerActor(ref, id, name, spec, matchImportedActor(this.importedCache, spec));
    // putActor replaces the whole record, while sessionId / resolvedModel are **driver-owned** fields
    // (the former written by ensureSession, the latter by the host-side runtime factory). The existing values must be carried over verbatim here,
    // otherwise a replay hitting the same (siteId, ordinal) would blank both.
    const existing = this.journal.getActor(this.runId, siteId, ordinal);
    this.journal.putActor({
      runId: this.runId,
      siteId,
      ordinal,
      name,
      persona: spec,
      sessionId: existing?.sessionId,
      resolvedModel: existing?.resolvedModel,
    });
    this.record({ type: "actor-created", actor: ref, name, persona: spec });
    return id;
  }

  ask(siteId: string, actorId: ActorId, instructions: string): Promise<unknown> {
    if (this.runSettled) return Promise.reject(this.runError());
    if (!this.scheduler.hasActor(actorId)) {
      // Unknown actor: the script/lowering contract is broken, the whole run fails loudly.
      const err = new WorkflowError("UnknownActor", `Unknown subagent handle: ${actorId}.`);
      this.failRun(err);
      return Promise.reject(err);
    }
    const spec = this.askSpecs.get(siteId);
    if (spec === undefined) {
      // The site table and the schema synthesis come from the same compilation, so a miss can only be a wiring mistake (two compilation artifacts
      // stitched together). A `?? { typed: false }` fallback would silently degrade a typed ask into untyped:
      // no submit_result registered, the last-turn text taken as the result, schema validation gone entirely - a type system degraded to
      // "the result is always legal" is worse than no type system, so the whole run fails loudly instead.
      const err = new WorkflowError(
        "MissingAskSpec",
        `Ask site ${siteId} has no spec: askSpecs is incomplete (compile output mismatch).`,
      );
      this.failRun(err);
      return Promise.reject(err);
    }
    return this.scheduler.admitAsk(siteId, actorId, instructions, spec);
  }

  /** world nodes (world-read / world-run): the method body is readWorld of engine-world.ts. */
  worldRead(siteId: string, op: WorldReadOp, args: unknown[]): Promise<unknown> {
    return readWorld(this.state, siteId, op, args);
  }

  log(message: string): void {
    if (this.runSettled) return;
    this.record({ type: "log", message });
  }

  /**
   * The control flow passed a `phase("…")` marker (Boundary A `enterPhase`). The same posture as `log`: synchronous, no return value,
   * a no-op after settlement, **no journal row persisted** - a marker is not a site, there is no `dwf_node` to write.
   *
   * ordinals count by name in their own table ({@link phaseOrdinals}): phase names and site ids never consume each other
   * ordinals (site-id stability).
   * **Emitted on every evaluation**: the second round of `for { phase("B"); ask }` is the second entry of B; if "same name as the current phase
   * means no emission", the rounds of a single-phase loop body would be lost. A resume rerun re-emits the prefix - deliberately no dedup here
   * (dedup would need the engine to read the event table); the reducer monotonically folds with `rounds = max(rounds, ordinal)`.
   */
  enterPhase(name: string): void {
    if (this.runSettled) return;
    const trimmed = name.trim();
    if (trimmed.length === 0) return;
    const ordinal = (this.phaseOrdinals.get(trimmed) ?? 0) + 1;
    this.phaseOrdinals.set(trimmed, ordinal);
    // Every instance minted from here on is born in this phase.
    this.currentPhase = trimmed;
    this.record({ type: "phase-entered", name: trimmed, ordinal });
  }

  /** The script reached an unfilled hole (Boundary A `hole`): the method body is reachHole of engine-holes.ts. */
  hole(siteId: string, name: string, prompt?: string): Promise<{ code: string }> {
    return reachHole(this.state, this.holes, siteId, name, prompt);
  }

  /**
   * The main agent fills a hole (docs/execution-engine.md "The engine's part"): in one synchronous step, swap the spec table
   * and the phase table, write back the valid script, record `hole-filled`, remember the code, and release every parked branch. The method body is
   * fillHole of engine-holes.ts; the two no-ops (`not_waiting` / `settled`) neither write nor emit.
   */
  fillHole(fill: HoleFill): FillHoleResult {
    return fillHoleBody(this.state, this.holes, fill, (askSpecs, sitePhases) => {
      this.askSpecs = askSpecs;
      this.sitePhases = sitePhases;
    });
  }

  /** The holes still waiting (a snapshot projection: besides the events, ask the engine; after a process death no promise is waiting). */
  openHoles(): OpenHole[] {
    return this.holes.open();
  }

  /** The holes filled in this lifetime. */
  filledHoles(): FilledHole[] {
    return this.holes.filledList();
  }

  /** Publishes an intermediate result (Boundary A `report`): the method body is publishReport of engine-report.ts. */
  report(siteId: string, item: unknown, artifactId?: string): void {
    publishReport(this.state, siteId, item, artifactId);
  }

  /**
   * Publishes a **content artifact** (`artifact.file` / `artifact.markdown`): the method body is
   * publishContentArtifact of engine-artifacts.ts.
   */
  publishArtifact(siteId: string, op: ArtifactContentOp, args: unknown[]): Promise<ArtifactRef> {
    return publishContentArtifact(this.state, siteId, op, args);
  }

  /**
   * Declares a **preset artifact** (`artifact.chart` / `table` / `metrics` / `board`): the method body is
   * declarePresetArtifact of engine-artifacts.ts.
   */
  declareArtifact(siteId: string, op: ArtifactPresetOp, args: unknown[]): void {
    declarePresetArtifact(this.state, siteId, op, args);
  }

  // ---------------------- Externally driven run lifecycle ----------------------

  /** The sandbox script successfully returned the top-level artifact, settling as completed: the method body is settleCompleted of engine-settlement.ts. */
  complete(artifact: unknown): void {
    settleCompleted(this.state, artifact);
  }

  /**
   * An external stop: abort in-flight asks (deferreds rejected with Cancelled, node-settled(cancelled) re-emitted), the run
   * settles `stopped(reason)`; finished journal entries are kept (resumable). All four reasons walk the same path:
   * `user` / `model` (the initiator passed into the cancel entry), `interrupted` (a harness sandbox failure),
   * `provider` (a deterministic model-side error the driver reports through `stopRun`). `error` is present only for the latter two.
   * first-wins: ignored once settled. The method body is settleStopped of engine-settlement.ts.
   */
  stop(reason: RunStopReason, error?: WorkflowError, supersededBy?: string): void {
    settleStopped(this.state, reason, error, supersededBy);
  }

  /**
   * An external failure: the failure dual of complete. The harness uses it to classify the child process `{complete, ok:false, error}` (a script throw),
   * a child-process crash, a wall-clock timeout, an NDJSON parse failure, etc. as run failures,
   * rather than masquerading them as cancel - otherwise the journal failure and the caller-observed result would diverge.
   * Walks the internal failRun path: first-wins (against complete/cancel/internal failure), driver-side cancellation of in-flight asks,
   * journal run state failed + failure_json, a run-failure event emitted, settled resolved as failed.
   */
  fail(error: WorkflowError): void {
    this.failRun(error);
  }

  /**
   * Changes this run own concurrency upper bound in place (docs/dynamic-workflow/concurrency.md "Two bounds on a run").
   * A revision carrying only `max_concurrency` applies on the living run: the same runId, no successor minted, no supersede,
   * not one in-flight ask lost - exactly its whole difference from AmendWorkflow, and the sole reason it exists.
   *
   * Returns **whether it truly changed this time**. Both no-ops return false, persisting nothing and emitting no event: the run already settled (the race
   * between the host liveness check and this call - the caller falls back to a real amend from it), and the new value equaling the current.
   *
   * On a change, three things happen in the same synchronous step, so the three never disagree: swap the caps wholesale (the scheduler reads fresh), write
   * `dwf_run.caps_max_concurrency` (resume keeps the row caps; unpersisted, it would restore to the old bound), record one
   * `run-caps-changed`. A **raise** also runs one extra `pumpAll()` - the bound is read fresh before dispatch, but no other event would
   * trigger a rescan, and queued asks would otherwise wait until the next settlement. Lowering recalls no in-flight ask: they finish as usual; the bound only governs
   * "whether one more may start".
   *
   * Clamping to `[1, ceiling]` belongs to the caller - the ceiling is a host fact (machine core count) the engine neither sees nor should see.
   * Here only persistence normalization happens, the same discipline as `inheritedTokens` in the constructor: this number lands in
   * `caps_max_concurrency` (integer not null), and a NaN would poison both the column value and the dispatch criterion.
   */
  setMaxConcurrency(maxConcurrency: number): boolean {
    if (this.runSettled) return false;
    if (!Number.isFinite(maxConcurrency)) return false;
    const previous = this.caps;
    const next = Math.max(1, Math.floor(maxConcurrency));
    if (next === previous.maxConcurrency) return false;
    const caps: Caps = { maxConcurrency: next };
    this.caps = caps;
    this.journal.updateRunCaps(this.runId, caps);
    this.record({ type: "run-caps-changed", runId: this.runId, caps, previous });
    if (next > previous.maxConcurrency) this.scheduler.pumpAll();
    return true;
  }

  // --------------------------- Boundary B (reporting upward) ---------------------------

  askSubmitAttempted(instance: InstanceRef, payload: unknown): void {
    this.scheduler.submitAttempted(instance, payload);
  }

  askTurnEnded(instance: InstanceRef, finalText: string): void {
    this.scheduler.turnEnded(instance, finalText);
  }

  /**
   * In-ask progress observation: **pure pass-through**,
   * the same posture as askStats -> usage-updated - no scheduling change, no inputHash entry, no replay comparison.
   * Like usage, a late observation arriving after settlement only drops the event (there is no ledger to enter here), never growing a tail onto a finished run.
   */
  askProgress(instance: InstanceRef, progress: AskProgress): void {
    if (this.runSettled) return;
    this.record({ type: "node-progress", instance, ...progress });
  }

  askStats(instance: InstanceRef, stats: AskStats): void {
    this.scheduler.noteStats(instance, stats);
    this.spentTokens += stats.tokens;
    // Usage cannot be persisted only once at createRun(0): without cumulative write-back, a resume would restore zero usage.
    // Persist immediately after accumulating, and before the event - the event payload and the column value are produced in the same synchronous step, forever equal.
    this.journal.updateRunUsage(this.runId, this.spentTokens);
    // Straggler stats arriving after settlement (a real actor usage is only known after turn resolution, and the last
    // ask stats often arrive later than complete/cancel) cannot be emitted as events - an event appended after run-settled
    // is unexpected by downstream projections (run-settled must be the last of the event stream). After settlement only the ledger is kept (the usage row and the noteStats
    // node backfill are both journal-row updates, not events), and no event is emitted. The ledger is still kept: the usage of a resumable run
    // is continuous across lifetimes.
    if (this.runSettled) return;
    this.record({ type: "usage-updated", spentTokens: this.spentTokens });
  }

  askFailed(instance: InstanceRef, error: WorkflowError): void {
    this.scheduler.failed(instance, error);
  }

  /**
   * A deterministic model-side error: do not settle the node,
   * stop the whole run as `stopped(provider)`. Calls arriving after the run settled are ignored by the first-wins of `stop`.
   */
  stopRun(error: WorkflowError): void {
    this.stop("provider", enrichProviderStopPhase(error, this.instancePhases));
  }

  /** Run-level stall observation: record only; calls arriving after the run settled are ignored. */
  runStalled(info: RunStallInfo): void {
    if (this.runSettled) return;
    this.record({ type: "run-stalled", ...info });
  }

  // The three pure observations of adaptive concurrency: the engine only records them,
  // making no decision from them. Calls arriving after the run or the node settled are ignored - those are late observations,
  // and persisting them into the journal would only grow a tail onto a finished run.
  askWaiting(instance: InstanceRef, info: AskWaitInfo): void {
    if (this.runSettled || !this.scheduler.isLive(instance)) return;
    this.record({ type: "node-waiting", instance, ...info });
  }

  askExecuting(instance: InstanceRef): void {
    if (this.runSettled || !this.scheduler.isLive(instance)) return;
    this.record({ type: "node-executing", instance });
  }

  /**
   * The one driver observation the engine decides from: an in-flight ask subagent
   * is about to rewrite the workspace => close the import cache. Late observations (run or node settled) are ignored, the same posture as the two above.
   */
  askMutating(instance: InstanceRef): void {
    if (this.runSettled || !this.scheduler.isLive(instance)) return;
    closeImportCache(this.state, instance, "mutating-tool", this.scheduler.liveActorName(instance));
  }

  concurrencyChanged(change: ConcurrencyChange): void {
    if (this.runSettled) return;
    this.record({ type: "concurrency-changed", ...change });
  }

  // ------------------------------- Internal -------------------------------

  /** A run-level failure (first-wins): the method body is settleFailed of engine-settlement.ts. */
  private failRun(error: WorkflowError): void {
    settleFailed(this.state, error);
  }

  /**
   * The **sole** minting point of site ordinals (createActor / the first line of admitAsk / worldRead / report / artifact all
   * pass through it synchronously), hence also the sole recording point of instance birth phases: this line always executes in the same tick as the script call,
   * while an event may not - an ask `node-queued` can be deferred by the hold rule past the next marker.
   */
  private nextOrdinal(siteId: string): number {
    const next = (this.ordinals.get(siteId) ?? 0) + 1;
    this.ordinals.set(siteId, next);
    // Lexical first, dynamic fallback: when two concurrent futures each carry their own marker, "the most recently passed marker" is whoever timing says;
    // the phase in the compile-time table is the one the user sees on the confirmed graph (docs/execution-engine.md).
    const phase = this.sitePhases.get(siteId) ?? this.currentPhase;
    if (phase !== undefined) this.instancePhases.set(refToString({ siteId, ordinal: next }), phase);
    return next;
  }

  private assertRunning(op: string): void {
    if (this.runSettled)
      throw (
        this.runFailure ??
        new WorkflowError("Cancelled", `Run already settled; ${op} is no longer accepted.`)
      );
  }

  private runError(): WorkflowError {
    return this.runFailure ?? new WorkflowError("Cancelled", "Run already settled.");
  }

  /**
   * Every event both persists into the journal (dwf_event, durable) and fans out through driver.emit (Boundary C, real-time).
   *
   * The sole funnel of all events, where the birth phase is also stamped ({@link stampBirthPhase}). Both routes must get
   * **the same object**: bootstrap `createJournalSequenceCapture` checks ordinals by reference equality.
   */
  private record(event: RunEvent): void {
    const stamped = stampBirthPhase(event, this.instancePhases);
    this.journal.appendEvent(this.runId, stamped);
    this.driver.emit(stamped);
  }
}
