// ============================================================
// AgentRuntime-backed WorkflowDriver（Boundary B）
// ============================================================
// Landing the dynamic-workflow engine-core downward side-effect port WorkflowDriver onto the real Spark AgentRuntime:
// one **persistent** child runtime per actor (repeated executeTurn accumulates messageHistory), one
// executeTurn per ask, the result of a typed ask bridged back to engine adjudication via the session-level WorkflowSubmitPort.
//
// The other two halves of Boundary B - `executeWorldRead` and `executeArtifactPublish` - live in
// workflow-world-read.ts and workflow-artifact-publish.ts respectively; this file only forwards. Neither shares
// state with this file (no session, turn or submit bridging touched), so after the split this file keeps only "session and turn orchestration",
// the one thing left.
//
// Three timelines (the core invariants of this file):
//   1. accept: the model calls submit_result -> the handler blocks on port.respond -> this driver reports
//      askSubmitAttempted -> the engine validates -> respondToSubmit(accept) -> the deferred releases as {accept:true}
//      -> the handler returns success (hangs turnControl, stopping the turn) -> executeTurn resolves -> only askStats is reported (no
//      askTurnEnded, because the engine has settled that ask).
//   2. reject (repair within the same turn): respondToSubmit(reject, violations) -> the deferred releases as
//      {accept:false, violations} -> the handler throws -> an error tool_result (no turnControl) -> the same turn continues
//      -> the model retries -> another respond -> another deferred. When the repair budget runs out, the engine switches to cancelAsk.
//   3. nudge (turn ended uncommitted): executeTurn resolves without accept -> askTurnEnded reported -> the engine decides nudge
//      -> respondToSubmit(nudge) (**no** parked deferred at this point, the turn has ended) -> fire a
//      **brand-new** executeTurn on the same persistent runtime (the nudge prompt).
//
// The ternary-to-binary adjudication mapping (engine SubmitVerdict is ternary; contracts WorkflowSubmitPort is binary):
//   accept -> {accept:true}; reject -> {accept:false, violations} (Violation mapped 1:1); nudge -> no deferred,
//   start a new turn. See respondToSubmit.
//
// A fourth timeline (escalation Q&A) sits at the **same layer** as the three above:
//   4. escalate: the model calls escalate -> the handler blocks on escalatePort -> the driver mints a qid, parks the deferred,
//      registers the question into the escalation registry and emits escalation-raised on both tracks (journal + emit) -> the main agent looks the table up via the run
//      service resolveQuestion -> driver.respondToEscalation releases the deferred and emits
//      escalation-resolved -> the tool result = the answer text -> the actor round continues in place, and the ask settles as usual.
//      The engine core has **zero awareness** of this: escalation happens inside the boundary of the driver executing the ask (same layer as repair/nudge rounds)
//      and writes no dwf_node row. The escape hatch is cancelAsk - it rejects the parked escalation deferred along with everything else.
//
// amend-resume adds two driver-private affairs to this file, both
// about session transcripts only, so the mechanism lives in workflow-actor-transcript.ts while this file does only the orchestration (the three orchestration bodies in
// workflow-driver-transcript.ts）：
//   - **Ask-boundary bookkeeping**: when one exchange (including repair / nudge rounds and the wrap-up messages after submit) ends, write that actor
//     sessions persisted message count into this asks journal row. Written for every ask - any run is a potential predecessor
//     of a future amendment.
//   - **Transcript truncation**: when `createActorSession` carries a seed, copy the first N messages of the source session into the freshly minted session, then rehydrate.
// This round adds a third, likewise transcript-only and likewise in its own module (workflow-driver-quiescence.ts):
//   - **Session quiescence registration**: at dispose, record whether each session still has a writing turn. Amending an in-flight predecessor,
//     amend judges by it whether "the message count taken right now" is trustworthy before any continuation of that unfinished ask.

import type { SessionId, WorkflowEscalatePort } from "@spark/contracts";
import type { TurnResult } from "@spark/core";
import {
  GENERIC_SUBMIT_PROFILE,
  refToString,
  WorkflowError,
  type ActorRef,
  type ActorSessionSeed,
  type ArtifactPublishRequest,
  type ArtifactVersionRecord,
  type AskMessage,
  type InstanceRef,
  type JournalStorePort,
  type PersonaSpec,
  type RunEvent,
  type SessionRef,
  type SubmitVerdict as EngineSubmitVerdict,
  type WorkflowDriver,
  type WorkflowReportSink,
  type WorldReadOp,
} from "@spark/dynamic-workflow";
import { executeArtifactPublish } from "./workflow-artifact-publish.js";
import { qualityEpilogue } from "./workflow-ask-epilogue.js";
import { ensureSubmitProfileFits } from "./workflow-driver-submit-profile.js";
import { executeWorldRead } from "./workflow-world-read.js";
import {
  createActorModelActivity,
  createRunStallClock,
  type RunStallClock,
} from "./workflow-driver-concurrency.js";
import { handleModelTurnFailure, type ModelFailureHost } from "./workflow-driver-model-failure.js";
import {
  createActorSessionQuiescence,
  releaseActorSessions,
  type ActorSessionQuiescenceLedger,
} from "./workflow-driver-quiescence.js";
import {
  makeSessionEscalatePort,
  respondToParkedEscalation,
  withdrawSessionEscalations,
  type EscalationHost,
} from "./workflow-driver-escalation.js";
import {
  NUDGE_PROMPT,
  TYPED_TOOL_EPILOGUE,
  effectiveActorName,
  isTurnCancelled,
  mapViolations,
  mintActorSessionId,
  reportTurnObservations,
  schemaEpilogue,
  toWorkflowError,
} from "./workflow-driver-helpers.js";
import { makeSessionSubmitPort, type SubmitBridgeHost } from "./workflow-driver-submit-bridge.js";
import { makeWebSearchBudgetPort, webSearchLimitOf } from "./workflow-driver-web-search-budget.js";
import {
  countSessionTranscript,
  journalAskMessageBoundary,
  seedActorSession,
} from "./workflow-driver-transcript.js";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/**
 * The real implementation of WorkflowDriver. Construct via {@link createAgentRuntimeWorkflowDriver} (binds deps, backfills sink).
 */
class AgentRuntimeWorkflowDriver implements WorkflowDriver {
  readonly journal: JournalStorePort;
  readonly emit: (event: RunEvent) => void;

  private readonly sink: WorkflowReportSink;
  private readonly deps: AgentRuntimeWorkflowDriverDeps;
  private readonly sessions = new Map<string, SessionState>();
  /** refToString(instance) -> the session it belongs to, for respondToSubmit / cancelAsk reverse lookup. */
  private readonly instanceToSession = new Map<string, SessionState>();
  /** qid -> the session parking it, for respondToEscalation reverse lookup (same family as instanceToSession). */
  private readonly qidToSession = new Map<string, SessionState>();
  /** The per-run monotonic escalation sequence; the second segment of a qid. Together with runId it makes a collision-free id. */
  private escalationSeq = 0;
  /** The dispose idempotence gate (the engine contract is exactly-once, but a gate here is cheaper and steadier). */
  private disposed = false;
  /** This runs subscription to governor cap changes (once per run, unsubscribed at dispose). */
  private readonly concurrencyUnsubscribe?: () => void;
  /**
   * The host face handed to the escalation bridge (workflow-driver-escalation.ts): the two tables shared by reference, the sequence and record
   * returning to this class through closures - private state is not exposed, and the bridge functions need not know the class shape.
   */
  private readonly escalationHost: EscalationHost;
  /** The host face handed to model-side failure containment (workflow-driver-model-failure.ts): the same share-by-reference idea. */
  private readonly modelFailureHost: ModelFailureHost;
  /** The host face handed to the submit bridge (workflow-driver-submit-bridge.ts): as above, both shared by reference. */
  private readonly submitHost: SubmitBridgeHost;
  /** The run-level stall clock (decision 4): every actors success / retry beats converge on this one clock. */
  private readonly stallClock: RunStallClock;
  /**
   * The session quiescence ledger (workflow-driver-quiescence.ts): at the dispose moment, whether each session still has a writing turn.
   * amend queries turn quiescence; App.close waits for the full actor release through the drain.
   */
  private readonly quiescence: ActorSessionQuiescenceLedger;

  constructor(deps: AgentRuntimeWorkflowDriverDeps, sink: WorkflowReportSink) {
    this.deps = deps;
    this.sink = sink;
    this.journal = deps.journal;
    // The engine record() calls driver.emit right after **every** event (engine.ts), so this is the only
    // place the driver can see an asks end: `node-settled` is the common exit of the three settlement paths (settleOk / settleFailed /
    // abortInFlight), exactly the "this one stopped working" the seat gate waits for.
    //
    // Why not judge by driver state: `state.currentInstance` is never cleared, and after an untyped ask settles engine-side via
    // askTurnEnded, `live()` is still true - freeing seats by it would never free any, and the FIFO would wait dead.
    //
    // What is passed down **must be the same object reference**: the launch-side sequence capture checks sequences by reference equality
    // (createJournalSequenceCapture in dynamic-workflow-run-launch.ts).
    this.emit =
      deps.seatGate === undefined
        ? deps.emit
        : (event) => {
            if (event.type === "node-settled") deps.seatGate?.askSettled(event.instance);
            deps.emit(event);
          };
    this.escalationHost = {
      deps,
      sessions: this.sessions,
      qidToSession: this.qidToSession,
      nextEscalationSeq: () => ++this.escalationSeq,
      record: (event) => this.record(event),
    };
    this.submitHost = { sessions: this.sessions, sink };
    this.modelFailureHost = {
      deps,
      sink,
      isDisposed: () => this.disposed,
      runTurn: (state, instance, input, epilogueStart) =>
        this.runTurn(state, instance, input, epilogueStart),
    };
    this.stallClock = createRunStallClock({
      ...(deps.clock?.now === undefined ? {} : { now: deps.clock.now }),
      ...(deps.clock?.schedule === undefined ? {} : { schedule: deps.clock.schedule }),
      ...(deps.clock?.stallAfterMs === undefined ? {} : { afterMs: deps.clock.stallAfterMs }),
      onStalled: (info) => this.sink.runStalled(info),
    });
    this.quiescence = createActorSessionQuiescence({
      ...(deps.clock === undefined ? {} : { clock: deps.clock }),
      ...(deps.clock?.quiesceMs === undefined ? {} : { quiesceMs: deps.clock.quiesceMs }),
    });
    // The probe is handed out **at construction**: the run service must hang it on the entry, and amend can arrive at
    // any moment of this runs life. Handing it out after dispose is too late - the service is already counting sessions by then.
    deps.onQuiescenceProbe?.(this.quiescence);
    if (deps.concurrency !== undefined) {
      // Fan-out reaches only runs with in-flight/queued requests on that key, so the subscription itself can be done once at construction.
      this.concurrencyUnsubscribe = deps.concurrency.subscribe(deps.runId ?? "run", (change) => {
        this.stallClock.noteCap(change.next);
        this.sink.concurrencyChanged(change);
      });
    }
  }

  createActorSession(
    actor: ActorRef,
    persona: PersonaSpec,
    seed?: ActorSessionSeed,
  ): Promise<SessionRef> {
    if (this.disposed) return Promise.reject(new Error("Workflow driver is closed"));
    const creation = this.createOwnedActorSession(actor, persona, seed);
    // When the factory persists asynchronously, dispose must see it too, or a new actor could land outside the closing snapshot.
    this.quiescence.trackRelease(
      creation.then(
        () => undefined,
        () => undefined,
      ),
    );
    return creation;
  }

  private async createOwnedActorSession(
    actor: ActorRef,
    persona: PersonaSpec,
    seed?: ActorSessionSeed,
  ): Promise<SessionRef> {
    const sessionId = mintActorSessionId(this.deps.runId ?? "run", actor);
    // Resume session-identity mutual proof: the journal dwf_actor.session_id is a **record**, while the minting function is the authority
    // (purely deterministic on (runId, actorRef), so re-attaching must mint the same id). A disagreement can only mean the minting rule
    // drifted (a rename / a second implementation) - the consequence, rehydrating the wrong session or a details page opening a nonexistent one, is far from the cause,
    // so fail loudly at the very first re-attach step, carrying a structured mismatch (same shape as the two hash-mismatch errors).
    const journaled = this.journal.getActor(
      this.deps.runId ?? "run",
      actor.siteId,
      actor.ordinal,
    )?.sessionId;
    if (journaled !== undefined && journaled !== sessionId) {
      throw new WorkflowError(
        "DriverError",
        `Subagent session identity mismatch for ${refToString(actor)}: the journaled session ` +
          `id and the minted one differ.`,
        { mismatch: { expected: journaled, got: sessionId } },
      );
    }
    const ref: SessionRef = { id: sessionId };
    // The session-level submit port (implementation in workflow-driver-submit-bridge.ts, symmetric line by line with the escalation port right after):
    // the closure binds this session, so the model cannot override the routing identity (the instance comes from currentInstance).
    const submitPort = makeSessionSubmitPort(this.submitHost, sessionId);
    // The escalation port is isomorphic: likewise bound by session closure, likewise always injected (see the field comment of ActorRuntimeFactory).
    // The persona goes into the closure too: the effective name is **frozen** (settled by the engine at createActor, unchanged thereafter),
    // so computing it once here beats looking it up per escalate, and the name cannot change midway.
    const escalatePort = this.makeEscalatePort(sessionId, actor, persona);
    // The WebSearch budget port is isomorphic: bound by session closure, the count in the session state built below (the port looks it up late by id).
    const webSearchBudgetPort = makeWebSearchBudgetPort(this.sessions, sessionId);
    // The model-activity face: the admission port goes down with runtime deps (every runner attempt passes the gate first);
    // waiting / executing observations are reported only while an ask is in flight and not yet settled/cancelled by the engine - a late observation means nothing to a
    // finished ask, and the engine side blocks it once more. state is built below, so late-bind through the closure.
    let state: SessionState | undefined;
    const live = (): InstanceRef | undefined =>
      state === undefined ||
      state.currentInstance === undefined ||
      state.accepted ||
      state.cancelled
        ? undefined
        : state.currentInstance;
    const modelActivity = createActorModelActivity({
      port: this.deps.concurrency,
      runId: this.deps.runId ?? "run",
      live,
      // The seat gate keys by **actor** (not ask instance): per-actor FIFO guarantees at most one in-flight
      // ask per actor, so "working sub-agents" and "in-flight asks" are the same count, and the admission port is built per actor session
      // anyway. See docs/dynamic-workflow/concurrency.md "Park and unpark".
      ...(this.deps.seatGate === undefined
        ? {}
        : { seat: { gate: this.deps.seatGate, key: refToString(actor) } }),
      handlers: {
        // A sub-agents first workspace write => the engine closes the import cache.
        onMutating: (instance) => this.sink.askMutating(instance),
        onWaiting: (info) => {
          const instance = live();
          if (instance !== undefined) this.sink.askWaiting(instance, info);
        },
        onExecuting: () => {
          const instance = live();
          if (instance !== undefined) this.sink.askExecuting(instance);
        },
        // The two beats of the run-level stall clock: any actors success zeroes it, any retry arms it.
        onRequestCompleted: () => this.stallClock.noteSuccess(),
        onRetryScheduled: (reason) => this.stallClock.noteRetryScheduled(reason),
      },
    });
    // The submit profile is looked up by actor **site** - every ordinal of the same site
    // (every fan-out lane) runs the same ask sites, so the profile is naturally the same. Absent = generic.
    const submitProfile =
      this.deps.actorSubmitProfiles?.get(actor.siteId) ?? GENERIC_SUBMIT_PROFILE;
    // await: the production factory persists the session and builds the task link before returning (the FK requires the session row first).
    // The engine ensureSession awaits this method, so persistence is complete before the first ask dispatch.
    const runtime = await this.deps.runtimeFactory({
      sessionId,
      actor,
      persona,
      submitPort,
      submitProfile,
      escalatePort,
      webSearchBudgetPort,
      ...(seed === undefined ? {} : { seed }),
      ...(modelActivity.admission === undefined
        ? {}
        : { modelRequestAdmission: modelActivity.admission }),
    });
    state = {
      ref,
      sessionId,
      runtime,
      submitProfile,
      currentTyped: false,
      accepted: false,
      cancelled: false,
      turnGeneration: 0,
      pendingEscalations: new Map(),
      escalationsUsed: 0,
      webSearchesUsed: 0,
      webSearchLimit: webSearchLimitOf(persona),
      modelActivity,
      actor,
      actorName: effectiveActorName(persona),
      transientAttempts: 0,
    };
    try {
      if (seed !== undefined) {
        await seedActorSession(this.deps, {
          journaledSessionId: journaled,
          runtime,
          seed,
          sessionId,
        });
      }
      if (this.disposed) throw new Error("Workflow driver closed during actor creation");
      modelActivity.observe(runtime, sessionId);
      this.sessions.set(sessionId, state);
      return ref;
    } catch (error) {
      // A session not yet registered at creation still belongs to this driver; a seed-restore failure or a closing arriving first must release the created instance.
      await releaseActorSessions(this.deps, [state], this.quiescence);
      throw error;
    }
  }

  startAsk(session: SessionRef, instance: InstanceRef, message: AskMessage): void {
    const state = this.sessions.get(session.id);
    if (state === undefined) {
      // Theoretically impossible (the engine creates the session before asking); normalized into DriverError and reported, not silent.
      this.sink.askFailed(
        instance,
        new WorkflowError("DriverError", `Unknown subagent session: ${session.id}`),
      );
      return;
    }
    // If the previous ask left parked items on an abnormal path (the turn interrupted otherwise than aborted), withdraw them all here:
    // once the new ask starts, nobody will ever read those answers, and leaving them in the registry only makes the snapshot lie.
    this.withdrawEscalations(state);
    state.currentInstance = instance;
    state.currentTyped = message.typed;
    state.accepted = false;
    state.cancelled = false;
    state.pendingSubmit = undefined;
    // Per-ask budgets zeroed (a nudge goes through runTurn, not here - a nudge is still inside the same ask).
    state.escalationsUsed = 0;
    state.webSearchesUsed = 0;
    state.abortController = new AbortController();
    // The previous asks waiting / executing phases and tool counts must not carry onto this ask; the transient re-drive count likewise.
    state.modelActivity.reset();
    // The asks start feeds the seat gate (the end is recognized as `node-settled` in emit): from this moment the sub-agent counts as "working",
    // so its next turn step must pass a seat. When the same actor immediately takes the next ask, this is an idempotent join -
    // it was working all along, never idle in between.
    this.deps.seatGate?.askStarted(refToString(state.actor), instance);
    state.transientAttempts = 0;
    state.cancelRedrive?.();
    state.cancelRedrive = undefined;
    this.instanceToSession.set(refToString(instance), state);

    // The quality epilogue treats typed / untyped alike; the schema epilogue exists only for typed. Both are appended after the scheduler computes
    // inputHash, so neither enters the cache identity.
    // The schema epilogue of a typed ask forks by submit profile: a mono sub-agent has the schema in the tool declaration, leaving the epilogue
    // one sentence; a generic sub-agent keeps writing the whole schema into the epilogue. The guard runs first: when the static profile disagrees with this ask, it
    // degrades the session to generic (or fails the ask), and what is read below is the corrected shape.
    if (message.typed && !ensureSubmitProfileFits(this.deps, this.sink, state, instance, message)) {
      return;
    }
    const input = message.typed
      ? `${message.instructions}${qualityEpilogue(message.schema)}${
          state.submitProfile.kind === "mono" ? TYPED_TOOL_EPILOGUE : schemaEpilogue(message.schema)
        }`
      : `${message.instructions}${qualityEpilogue(undefined)}`;
    // The epilogue boundary: the GUI folds the epilogue into disclosure by it. Everything after the instruction body
    // is engine text, and the boundary is the body length; the model still receives the full text, and so does the persisted text part.
    // fire-and-forget: never await turn completion inside startAsk (the Boundary B contract).
    this.runTurn(state, instance, input, message.instructions.length);
  }

  respondToSubmit(instance: InstanceRef, verdict: EngineSubmitVerdict): void {
    const state = this.instanceToSession.get(refToString(instance));
    if (state === undefined) return;
    switch (verdict.kind) {
      case "accept": {
        // Mark accept: when this asks turn resolves, askTurnEnded is no longer reported (the engine has settleOk).
        state.accepted = true;
        const deferred = state.pendingSubmit;
        state.pendingSubmit = undefined;
        deferred?.resolve({ accept: true });
        return;
      }
      case "reject": {
        // Repair within the same turn: the handler receiving {accept:false} throws -> error tool_result -> the model retries.
        const deferred = state.pendingSubmit;
        state.pendingSubmit = undefined;
        deferred?.resolve({ accept: false, violations: mapViolations(verdict.violations) });
        return;
      }
      case "nudge": {
        // Turn ended, no parked deferred: fire a brand-new turn on the same persistent runtime to urge submission.
        // A nudge is engine text all the way: boundary 0.
        this.runTurn(state, instance, NUDGE_PROMPT, 0);
        return;
      }
    }
  }

  cancelAsk(instance: InstanceRef): void {
    const state = this.instanceToSession.get(refToString(instance));
    if (state === undefined) return;
    // Engine-initiated cancel (repair/nudge budget exhausted, run cancelled/failed): abort the in-flight turn and release any hanging submit
    // deferred, so the handler does not block forever; mark cancelled so a turn reject no longer reports askFailed.
    state.cancelled = true;
    const deferred = state.pendingSubmit;
    state.pendingSubmit = undefined;
    deferred?.reject(new WorkflowError("Cancelled", "The ask was cancelled by the engine."));
    // Parked escalation Q&A gets the **same treatment** as a submit deferred: rejected along, or the `escalate` handler would block
    // forever inside an already cancelled ask. This is exactly the escape hatch of "no answer = blocked indefinitely" (no timeout by design):
    // run cancel and CLI process death thereby behave byte-identically to today - the ask rejects Cancelled, the run turns
    // Interrupted, and after resume the ask reruns, the actor asks again and gets a new qid.
    this.withdrawEscalations(state);
    // A re-drive mid-backoff is withdrawn too: the ask has been settled by the engine, and another round would only burn tokens on a node nobody listens to.
    state.cancelRedrive?.();
    state.cancelRedrive = undefined;
    state.abortController?.abort(new Error("workflow ask cancelled"));
  }

  /**
   * Resource release after run settlement (the engine calls it exactly once after run-settled, see WorkflowDriver.dispose).
   *
   * Runs the **same** chain as app session-closing for each actor runtime - `closeBrowserSession` internally does
   * beginShutdown, node_repl session release, browser session close in order; do not build a second sub-agent closing chain, it would drift.
   * Does not close execution / MCP / session store: the sub-agent does not own them. A session with an in-flight turn is closed after it lands
   * (see SessionState.turn); a close failure only warns, settlement never throws for it. The three tables are then cleared.
   *
   * This method is **synchronous** and deliberately does not wait for in-flight turns - the engine contract is to release resources right after settlement. The cost is
   * "the settlement promise resolved" not implying "the aborted turn finished writing its tail", so while releasing, each session
   * turn in flight at this moment is recorded into the quiescence ledger: amend then judges by it which session message counts are trustworthy. The orchestration of the two is in
   * {@link releaseActorSessions} (the workflow-driver-quiescence.ts file header has the full argument).
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stallClock.dispose();
    releaseActorSessions(this.deps, this.sessions.values(), this.quiescence);
    this.concurrencyUnsubscribe?.();
    this.sessions.clear();
    this.instanceToSession.clear();
    this.qidToSession.clear();
  }

  /**
   * Settle a parked escalation Q&A (the run service calls in through the registry). The implementation is in
   * workflow-driver-escalation.ts ({@link respondToParkedEscalation}); this is only a delegation.
   */
  respondToEscalation(qid: string, answer: string): boolean {
    return respondToParkedEscalation(this.escalationHost, qid, answer);
  }

  /** Withdraw every escalation Q&A parked on a session; the implementation is in {@link withdrawSessionEscalations}. */
  private withdrawEscalations(state: SessionState): void {
    withdrawSessionEscalations(this.escalationHost, state);
  }

  /**
   * World reading: delegated wholesale to {@link executeWorldRead} (workflow-world-read.ts).
   *
   * This is only forwarding, because world reading shares **no state** with the rest of this file: it touches no actor session,
   * no turn, no submit bridging, and needs only three things (two ports plus a cwd). After the split, this file
   * keeps only "session and turn orchestration", while op arity, ceiling enforcement and the fixed git argv live in one place.
   */
  async executeWorldRead(op: WorldReadOp, args: unknown[]): Promise<unknown> {
    if (this.disposed) throw new Error("Workflow driver is closed");
    const work = executeWorldRead(this.deps, op, args);
    this.quiescence.trackRelease(
      work.then(
        () => undefined,
        () => undefined,
      ),
    );
    return await work;
  }

  /**
   * Publishing user-facing artifacts: delegated wholesale to {@link executeArtifactPublish} (workflow-artifact-publish.ts),
   * for reasons verbatim identical to world reading above - it shares no state with this file and needs only two ports, a cwd and
   * a session id.
   *
   * The method is **optional** on Boundary B (`executeArtifactPublish?`), yet this driver always implements it:
   * "is there a store" is an assembly fact, expressed by `artifactStore` in deps and failing loudly on that side; it should not be
   * expressed a second time through the second channel "does the method exist" (two channels would give one thing two failure shapes).
   */
  async executeArtifactPublish(request: ArtifactPublishRequest): Promise<ArtifactVersionRecord> {
    if (this.disposed) throw new Error("Workflow driver is closed");
    const work = executeArtifactPublish(this.deps, request);
    this.quiescence.trackRelease(
      work.then(
        () => undefined,
        () => undefined,
      ),
    );
    return await work;
  }

  // ---- internals: turn orchestration ----

  private runTurn(
    state: SessionState,
    instance: InstanceRef,
    input: string,
    epilogueStart: number,
  ): void {
    const abortSignal = state.abortController?.signal;
    state.turnGeneration++;
    state.turn = state.runtime
      .executeTurn(input, undefined, {
        ...(abortSignal ? { abortSignal } : {}),
        epilogueStart,
      })
      .then(
        (result) => this.onTurnResolved(state, instance, result),
        (error) => this.onTurnRejected(state, instance, error),
      );
  }

  private onTurnResolved(state: SessionState, instance: InstanceRef, result: TurnResult): void {
    // The two reports of one turn resolution (progress before usage); the order and the payload both live in reportTurnObservations.
    reportTurnObservations(this.sink, state, instance, result);
    if (this.deps.actorTranscriptStore === undefined) {
      // No transcript access face: the verbatim synchronous path, not one await more owed (boundary bookkeeping absent wholesale, see the deps field comment).
      this.reportTurnOutcome(state, instance, result);
      return;
    }
    void this.settleExchange(state, instance, result);
  }

  /**
   * Report the final state of a turn, and answer "is this asks exchange over by now".
   *
   * Beyond accept there is only one road: hand the final text to the engine (typed -> nudge or exhaustion failure; untyped -> settle by it).
   * On nudge the engine starts a brand-new turn via respondToSubmit **inside this call stack**, so turnGeneration has changed -
   * exactly the test of "the exchange not over yet" (repair rounds are not in this class: they live inside the same turn, and this method is not called at all).
   */
  private reportTurnOutcome(
    state: SessionState,
    instance: InstanceRef,
    result: TurnResult,
  ): boolean {
    // Submitted and accepted by the engine: the ask has settled, the turn ending is only a confirmation, askTurnEnded is not reported.
    if (state.accepted) return true;
    const generation = state.turnGeneration;
    this.sink.askTurnEnded(instance, result.response);
    return state.turnGeneration === generation;
  }

  /**
   * The wrap-up of one exchange: count messages -> report the final state -> if the exchange is truly over, write the boundary into the asks journal row.
   *
   * **Count first, report after**; the order is payload-bearing: once reported, the engine may immediately dispatch this actors next
   * ask on the same session (per-actor FIFO guarantees seriality, not a gap in between), and that rounds messages would land in the same session, inflating
   * this count. Counted first, what is read is the length at the very moment this exchange ended.
   */
  private async settleExchange(
    state: SessionState,
    instance: InstanceRef,
    result: TurnResult,
  ): Promise<void> {
    const boundary = await countSessionTranscript(this.deps, state, instance);
    const ended = this.reportTurnOutcome(state, instance, result);
    if (!ended || boundary === undefined) return;
    journalAskMessageBoundary(this.deps, state, instance, boundary);
  }

  private onTurnRejected(state: SessionState, instance: InstanceRef, error: unknown): void {
    // A dead turn has nobody reading tool results anymore: parked escalation Q&A must be withdrawn along, or they would stay forever in
    // the snapshot pendingQuestions, asking the main agent to answer a question with no audience.
    this.withdrawEscalations(state);
    if (state.cancelled || isTurnCancelled(error)) {
      // Engine-initiated cancel (abort): the engine has settled that ask; the driver does not report twice.
      return;
    }
    // Model-side error containment lives in workflow-driver-model-failure.ts (the policy table judges stop / context_exceeded /
    // transient re-drive); a non-model-layer error is a driver-side failure.
    if (handleModelTurnFailure(this.modelFailureHost, state, instance, error)) return;
    this.sink.askFailed(instance, toWorkflowError(error));
  }

  // ---- internals: escalation Q&A bridging ----

  /**
   * Mint a session-level escalation port; the implementation is in workflow-driver-escalation.ts ({@link makeSessionEscalatePort}),
   * where the argument symmetric line by line with {@link makeSessionSubmitPort} is also written.
   */
  private makeEscalatePort(
    sessionId: SessionId,
    actor: ActorRef,
    persona: PersonaSpec,
  ): WorkflowEscalatePort {
    return makeSessionEscalatePort(this.escalationHost, sessionId, actor, persona);
  }

  /**
   * The dual-track landing of one driver-side event: durable into `dwf_event`, real-time fanned out through emit.
   *
   * Byte-identical in shape to the engine `record()` (engine.ts), and the order is not swappable: the launch-side sequence capture relies on
   * the premise "emit synchronously right after appendEvent, with the same event object reference" to hand the just-allocated sequence to
   * emit (createJournalSequenceCapture in dynamic-workflow-run-launch.ts).
   */
  private record(event: RunEvent): void {
    this.journal.appendEvent(this.deps.runId ?? "run", event);
    this.emit(event);
  }
}

/**
 * Mint a deps-bound driver factory that serves directly as the harness makeDriver. journal and emit come from deps,
 * and the caller (test/production) holds their references for assertions and Boundary C fan-out.
 */
export function createAgentRuntimeWorkflowDriver(
  deps: AgentRuntimeWorkflowDriverDeps,
): (sink: WorkflowReportSink) => WorkflowDriver {
  return (sink) => new AgentRuntimeWorkflowDriver(deps, sink);
}

export { mintActorSessionId } from "./workflow-driver-helpers.js";
export type { ActorRuntimeFactory } from "./workflow-driver-types.js";
