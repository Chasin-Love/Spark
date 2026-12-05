/**
 * The ask scheduler: "per-actor FIFO + hold rules + concurrency-capped dispatch + ask settlement" split out of the engine body,
 * keeping both files focused and readable (and within the single-file line cap). The engine injects its
 * dependencies via {@link SchedulerHost} (driver, caps, ordinal allocation, run-level failure); the scheduler owns only the ask lifecycle, never the run lifecycle.
 *
 * For the key rules see the note at the top of engine.ts: hit short-circuit, actorSeq admission order, the replay hold rule, serial actors.
 *
 * The internal types and SchedulerHost live in scheduler-types.ts; submit / turn upward-report handling in scheduler-submit.ts
 * (split reason: the oxlint max-lines limit of 400 lines). SchedulerHost is re-exported in place here, import paths unchanged.
 * The replay-hit hash-mismatch error {@link hashMismatch} lives in hash-mismatch.ts (the same reason).
 */

import { cachedAskFacts, headOfInstructions, type CachedAskFacts } from "./cached-ask-facts.js";
import { inputHash } from "./hash.js";
import { hashMismatch } from "./hash-mismatch.js";
import { importedAskRecord, type ImportedActorState } from "./imported-cache.js";
import { defer, type Actor, type AskNode, type Deferred, type SchedulerHost } from "./scheduler-types.js";
import { handleSubmitAttempted, handleTurnEnded, type SubmitSeam } from "./scheduler-submit.js";
import type {
  ActorId,
  ActorRef,
  AskMessage,
  AskSpec,
  AskStats,
  InstanceRef,
  JournalStorePort,
  NodeRecord,
  PersonaSpec,
  SessionRef,
} from "./types.js";
import {
  NUDGE_ATTEMPTS,
  refToString,
  REPAIR_ATTEMPTS,
  WorkflowError,
} from "./types.js";

export type { SchedulerHost } from "./scheduler-types.js";

export class AskScheduler {
  private readonly actors = new Map<ActorId, Actor>();
  private readonly actorOrder: Actor[] = [];
  private readonly liveNodes = new Map<string, AskNode>();
  /**
   * Ask instances whose "transcript predates this dispatch" (`siteId@ordinal`): those resuming a predecessor in-flight ask, and those
   * re-dispatched at resume from running rows. Their journaled stats must erase `worldToolCalls`; see {@link journaledStats}.
   * Not cleaned after settlement - a late stats backfill still looks it up.
   */
  private readonly priorTranscriptAsks = new Set<string>();
  /**
   * The ask row count each actor has recorded in the journal (`siteId@ordinal` -> count), built once by the engine resume branch from
   * the ask rows it has already read ({@link seedRecordedAsks}). Why the fix: registerActor used to read the whole node table and filter
   * on every actor registration - O(actor x rows) decodes under wide fan-out, decoding the answer of every ask
   * and every report item. One table build is right: an actor is always registered before its first ask, so at registration the journal
   * ask rows belonging to it can only come from previous lifetimes; the table of a fresh run is empty.
   */
  private readonly recordedAsks = new Map<string, number>();
  private activeAsks = 0;

  /** The free functions of scheduler-submit.ts use it to look up live nodes and settle by result (see {@link SubmitSeam}). */
  private readonly submitSeam: SubmitSeam;

  constructor(private readonly host: SchedulerHost) {
    this.submitSeam = {
      host,
      liveNode: (instance) => this.liveNodes.get(refToString(instance)),
      settleOk: (node, artifact) => this.settleOk(node, artifact),
      settleFailed: (node, error) => this.settleFailed(node, error),
    };
  }

  private get journal(): JournalStorePort {
    return this.host.driver.journal;
  }

  /** Feeds the ask rows this run already persisted at resume (results optional), building {@link recordedAsks}. */
  seedRecordedAsks(askRows: readonly NodeRecord[]): void {
    for (const row of askRows) {
      if (row.kind !== "ask" || row.actorSiteId === undefined || row.actorOrdinal === undefined) {
        continue;
      }
      const actorKey = refToString({ siteId: row.actorSiteId, ordinal: row.actorOrdinal });
      this.recordedAsks.set(actorKey, (this.recordedAsks.get(actorKey) ?? 0) + 1);
    }
  }

  hasActor(id: ActorId): boolean {
    return this.actors.has(id);
  }

  /**
   * Registers an actor (creation site x ordinal). `imported` is the amend-resume import candidate: the engine already
   * matched it by effective name + normalized persona in createActor; the scheduler only consumes it.
   */
  registerActor(
    ref: ActorRef,
    id: ActorId,
    name: string | undefined,
    persona: PersonaSpec,
    imported?: ImportedActorState,
  ): Actor {
    const recordedCount = this.recordedAsks.get(refToString(ref)) ?? 0;
    const actor: Actor = {
      ref,
      id,
      persona,
      name,
      recordedCount,
      nextAdmitSeq: 0,
      pendingRecorded: new Map(),
      pendingLive: [],
      liveQueue: [],
      ...(imported === undefined ? {} : { imported }),
    };
    // The journal-recorded sessionId must not be pre-resolved into actor.session/sessionPromise:
    // that would let post-resume ensureSession skip driver.createActorSession. But the production driver session table
    // is filled **only** in createActorSession, and startAsk looks sessions up by table - so every ask re-dispatched by resume
    // would fail with "unknown session". Pure replay (zero dispatch) and the fake driver (startAsk not consulting the table) both fail to expose
    // it. Session identity belongs to the driver anyway (the production minting function is purely deterministic on (runId, actorRef),
    // re-attaching mints the same id); the journal dwf_actor.session_id is a record, not the authority, so a session is never
    // short-circuited from the journal here - the first dispatch always goes through driver.createActorSession (see ensureSession).
    this.actors.set(id, actor);
    this.actorOrder.push(actor);
    return actor;
  }

  /** Admits one ask: a completed-hit short-circuits (via the hold rule); a running hit or a miss dispatches live. */
  admitAsk(siteId: string, actorId: ActorId, instructions: string, spec: AskSpec): Promise<unknown> {
    const actor = this.actors.get(actorId)!;
    const ordinal = this.host.nextOrdinal(siteId);
    const instance: InstanceRef = { siteId, ordinal };
    const hash = inputHash(instructions);
    const deferred = defer<unknown>();

    const recorded = this.journal.getNode(this.host.runId, siteId, ordinal);
    if (recorded !== undefined) {
      // A hit defensively validates inputHash - a mismatch means the purity contract is broken, and the run fails loudly.
      if (recorded.inputHash !== hash) {
        const err = hashMismatch(instance, recorded.inputHash, hash);
        this.host.failRun(err);
        return Promise.reject(err);
      }
      const seq = recorded.actorSeq ?? 0;
      const reconcile = (): void =>
        actor.imported?.reconcileRecorded(
          seq,
          recorded.inputHash,
          this.host.wasLiveBeforeResume(instance),
          this.host.wasQueuedBeforeImportClose(instance),
        );
      if (recorded.status === "running") {
        // Crashed mid-execution: re-dispatched live by the recorded actorSeq position (the hold rule guarantees its admission order).
        // This one transcript already contains the messages from the previous round, so stats are recorded as "transcript predates this dispatch".
        actor.pendingRecorded.set(seq, () => {
          reconcile();
          this.admitLive(instance, actor, seq, instructions, hash, spec, deferred, true);
        });
      } else {
        // completed / failed: short-circuit settlement, no driver call. The birth facts are taken **on the spot** after reconcile
        // (whether the answer was read from a predecessor transcript depends on the import-consumption state at this moment; the event may be postponed by the settle-order gate).
        actor.pendingRecorded.set(seq, () => {
          reconcile();
          this.releaseCachedAsk(instance, recorded, deferred, cachedAskFacts(actor.ref, seq, instructions, actor.imported));
        });
      }
      this.drainAdmission(actor);
      return deferred.promise;
    }

    // A miss (fresh): registered into pendingLive, admitted in arrival order after recorded nodes drain, and assigned a new actorSeq.
    // After the seq is assigned, the import cache is asked first (amend-resume): a hit is a cached settle, not live.
    actor.pendingLive.push(() => {
      const seq = actor.nextAdmitSeq++;
      if (this.tryImportedSettle(instance, actor, seq, hash, instructions, deferred)) return;
      // Only after the miss is it known whether it is "resuming a predecessor in-flight ask" - the judgment is made inside take, together with the divergence.
      const carried = actor.imported?.carriedAt(seq) === true;
      this.admitLive(instance, actor, seq, instructions, hash, spec, deferred, carried);
    });
    this.drainAdmission(actor);
    this.pumpAll();
    return deferred.promise;
  }

  /**
   * Admits an ask as a live node: builds the node, persists the running record at admission, enqueues and records the event.
   *
   * `priorTranscript` true means this one did not start from an empty transcript (resuming a predecessor in-flight ask, or re-dispatched at resume from a running
   * row) - it only affects how stats persist; see {@link journaledStats}.
   */
  private admitLive(
    instance: InstanceRef,
    actor: Actor,
    seq: number,
    instructions: string,
    hash: string,
    spec: AskSpec,
    deferred: Deferred<unknown>,
    priorTranscript = false,
  ): void {
    if (priorTranscript) this.priorTranscriptAsks.add(refToString(instance));
    // The instruction head lands on the rail together with the birth event (docs/execution-engine.md "Events"): the instructions here are still
    // the author original text - the driver quality / schema trailer is only appended in startAsk, so no engine words mix into the summary.
    // Computed once and kept on the node: dispatch repeats the birth facts, and both events must carry the same string.
    const instructionsHead = headOfInstructions(instructions);
    const node: AskNode = {
      instance,
      actor,
      actorSeq: seq,
      instructions,
      hash,
      spec,
      deferred,
      repairsRemaining: REPAIR_ATTEMPTS,
      nudgesRemaining: NUDGE_ATTEMPTS,
      settled: false,
      dispatched: false,
      ...(instructionsHead === undefined ? {} : { instructionsHead }),
    };
    this.liveNodes.set(refToString(instance), node);
    // Persist running at admission (with actorSeq + inputHash): a node that crashed mid-execution can be re-dispatched from it at resume.
    this.journal.putNode({
      runId: this.host.runId,
      siteId: instance.siteId,
      ordinal: instance.ordinal,
      kind: "ask",
      actorSiteId: actor.ref.siteId,
      actorOrdinal: actor.ref.ordinal,
      actorSeq: seq,
      inputHash: hash,
      status: "running",
    });
    actor.liveQueue.push(node);
    this.host.record({
      type: "node-queued",
      instance,
      kind: "ask",
      actor: actor.ref,
      actorSeq: seq,
      ...(instructionsHead === undefined ? {} : { instructionsHead }),
    });
    // Going live does **not** close the import cache. It used to close here: any ask going live
    // was treated as "the workspace may have been rewritten". That was a clock standing in for a dependency - sibling asks ordered after the first miss in the same Promise.all
    // were all judged invalid, with no dependency among them (measured: a 50-way fan-out lost 6 hits, a 5-way fan-out
    // lost its only 1). What closes the gate now is **the first write**: the driver reports
    // askMutating when a subagent is about to execute a rewriting tool, or a world.run executes live; before that, the world is the same one the predecessor left, and every cache hit holds.
  }

  /**
   * Asks the import cache once when a fresh ask is admitted (amend-resume). A hit is a **cached settle**, returning true
   * (the caller goes no further live); the judgment and divergence bookkeeping all live in {@link ImportedActorState}.
   *
   * A hit writes one **real** dwf_node row and emits only `node-settled cached:true` - the same posture as a replay-hit
   * {@link releaseCachedAsk}: no node-queued / node-dispatched emitted,
   * no liveQueue entry, no session built, no `actor.current` taken. That settlement is therefore the birth event, re-emitting the birth facts,
   * and naming the predecessor session holding this exchange ({@link cachedAskFacts}).
   */
  private tryImportedSettle(
    instance: InstanceRef,
    actor: Actor,
    seq: number,
    hash: string,
    instructions: string,
    deferred: Deferred<unknown>,
  ): boolean {
    // The cache closed => only **pure** asks pass (toolCalls === 0 recorded by the predecessor): such an ask depends only on the instructions and the transcript prefix,
    // unrelated to the workspace, so an answer true for the old world holds for the new one; an entry with tools goes live even at the same hash - the workspace
    // it read may have been rewritten. The ask going live diverges that actor (its transcript differs from then on), and the consumed prefix remains the basis
    // for the seed boundary.
    const entry = this.host.importCacheClosed()
      ? actor.imported?.takeIfPure(seq, hash)
      : actor.imported?.take(seq, hash);
    if (entry === undefined) return false;
    this.journal.putNode(importedAskRecord(this.host.runId, instance, actor.ref, seq, hash, entry));
    const facts = cachedAskFacts(actor.ref, seq, instructions, actor.imported);
    this.host.record({ type: "node-settled", instance, outcome: "ok", cached: true, ...facts });
    deferred.resolve(entry.result);
    return true;
  }

  // ----- Upward reports -----

  /** A submit_result arrives: the method body is handleSubmitAttempted of scheduler-submit.ts. */
  submitAttempted(instance: InstanceRef, payload: unknown): void {
    handleSubmitAttempted(this.submitSeam, instance, payload);
  }

  /** A turn ended (no submit): the method body is handleTurnEnded of scheduler-submit.ts. */
  turnEnded(instance: InstanceRef, finalText: string): void {
    handleTurnEnded(this.submitSeam, instance, finalText);
  }

  noteStats(instance: InstanceRef, stats: AskStats): void {
    const node = this.liveNodes.get(refToString(instance));
    if (node !== undefined) {
      node.lastStats = stats;
      return;
    }
    // The node has left liveNodes - the typed-accept dominant path: submit stops the turn and persists at settle, while the usage of a real
    // actor is only known after the turn resolves (after submit), so stats arrive after settlement. The backfill of a settled
    // journal record: only adds/overwrites stats, preserving status/result/actorSeq/inputHash/error/kind/actor identity.
    // Best-effort and idempotent; budget deduction still lives in engine.askStats (this only patches journal completeness).
    const recorded = this.journal.getNode(this.host.runId, instance.siteId, instance.ordinal);
    if (recorded === undefined) return;
    this.journal.putNode({ ...recorded, stats: this.journaledStats(instance, stats) });
  }

  /**
   * The stats persisted to the journal: an ask whose **transcript predates this dispatch** has `worldToolCalls` erased.
   *
   * Root cause: the driver tool counter is in-memory state, reset at each ask start, so an ask running on top of an existing transcript can only count
   * its own rounds, never the tool calls already in the transcript. The harm of under-reporting is not inaccurate bookkeeping (that is the tokens
   * business) but a **polluted purity criterion**: an ask reporting 0 would be treated by a later revision as a pure entry, settling from cache
   * even after the gate closed - while it actually touched the workspace. An absent key already reads as "touched" (the conservative reading), so erasing is the honest record.
   * tokens / toolCalls / turns are recorded as usual: they are usage, not purity claims.
   */
  private journaledStats(instance: InstanceRef, stats: AskStats): AskStats {
    if (!this.priorTranscriptAsks.has(refToString(instance))) return stats;
    const { worldToolCalls: _unreliable, ...rest } = stats;
    return rest;
  }

  failed(instance: InstanceRef, error: WorkflowError): void {
    const node = this.liveNodes.get(refToString(instance));
    if (node === undefined || node.settled) return;
    this.settleFailed(node, error);
  }

  /** Whether this instance is still an in-flight (admitted, unsettled) live ask - rate-limit observation events are meaningful only for such nodes. */
  isLive(instance: InstanceRef): boolean {
    const node = this.liveNodes.get(refToString(instance));
    return node !== undefined && !node.settled;
  }

  /** The effective name of the subagent owning an in-flight ask (for naming in the gate-closing event); undefined when not in flight. */
  liveActorName(instance: InstanceRef): string | undefined {
    const node = this.liveNodes.get(refToString(instance));
    return node === undefined || node.settled ? undefined : node.actor.persona.name;
  }

  /** Aborts all in-flight asks: used on run cancel/failure. When emitCancelled is true, a node-settled(cancelled) is additionally emitted. */
  abortInFlight(error: WorkflowError, emitCancelled: boolean): void {
    for (const node of this.liveNodes.values()) {
      if (node.settled) continue;
      node.settled = true;
      if (node.dispatched) this.host.driver.cancelAsk(node.instance);
      if (emitCancelled) {
        this.host.record({ type: "node-settled", instance: node.instance, outcome: "cancelled" });
      }
      node.deferred.reject(error);
    }
    this.liveNodes.clear();
    this.activeAsks = 0;
  }

  // ----- Internal: admission / dispatch -----

  private drainAdmission(actor: Actor): void {
    let progressed = true;
    while (progressed) {
      progressed = false;
      const release = actor.pendingRecorded.get(actor.nextAdmitSeq);
      if (release !== undefined) {
        actor.pendingRecorded.delete(actor.nextAdmitSeq);
        actor.nextAdmitSeq++;
        release();
        progressed = true;
        continue;
      }
      if (actor.nextAdmitSeq >= actor.recordedCount && actor.pendingLive.length > 0) {
        const admit = actor.pendingLive.shift()!;
        admit();
        progressed = true;
      }
    }
    this.pumpActor(actor);
  }

  /**
   * An ask that hit a record: released by the **settlement order** the journal recorded (docs/execution-engine.md
   * "Replaying the settle order"). The hold rule fixes the admission order within one actor; the cross-actor
   * completion order needs this gate to come back - every journal call of a fan-out branch after an await is numbered by it.
   */
  private releaseCachedAsk(instance: InstanceRef, recorded: NodeRecord, deferred: Deferred<unknown>, facts: CachedAskFacts): void {
    this.host.holdForReplay(instance, () => this.settleCachedAsk(instance, recorded, deferred, facts));
  }

  private settleCachedAsk(instance: InstanceRef, recorded: NodeRecord, deferred: Deferred<unknown>, facts: CachedAskFacts): void {
    if (recorded.status === "completed") {
      this.host.record({ type: "node-settled", instance, outcome: "ok", cached: true, ...facts });
      deferred.resolve(recorded.result);
    } else {
      // A recorded failure must also short-circuit and re-manifest: the script may already have try/catch-ed it and branched accordingly, so replay must replay the same rejection.
      this.host.record({ type: "node-settled", instance, outcome: "failed", cached: true, error: recorded.error, ...facts });
      deferred.reject(WorkflowError.fromJSON(recorded.error!));
    }
  }

  /**
   * Re-scans every actor pending-dispatch queue. The public surface exists **for exactly one caller**: the engine calls it
   * after raising this run's concurrency bound (docs/dynamic-workflow/concurrency.md "Two bounds on a run"). The bound itself is
   * re-read by {@link pumpActor} before each dispatch, but no other event would trigger a re-scan - a queued ask
   * would otherwise sit until the next settlement, and "run a few more immediately after the raise" is exactly what this command buys.
   */
  pumpAll(): void {
    for (const actor of this.actorOrder) this.pumpActor(actor);
  }

  private pumpActor(actor: Actor): void {
    if (this.host.isRunSettled()) return;
    if (actor.current !== undefined) return;
    if (actor.liveQueue.length === 0) return;
    if (this.activeAsks >= this.host.caps.maxConcurrency) return;
    const node = actor.liveQueue.shift()!;
    actor.current = node;
    this.activeAsks++;
    void this.dispatch(node);
  }

  private async dispatch(node: AskNode): Promise<void> {
    let session: SessionRef;
    try {
      session = await this.ensureSession(node.actor);
    } catch (cause) {
      if (this.host.isRunSettled() || node.settled) return;
      // The cause text is carried into message: WorkflowError.toJSON only persists code/message, and cause neither enters the journal nor
      // gets logged anywhere, so "failed to create the actor session" became an undiagnosable black box in the GUI / journal
      // (on the real machine the underlying cause was actually a session_task_link FOREIGN KEY constraint failed).
      this.settleFailed(
        node,
        new WorkflowError(
          "DriverError",
          `Failed to create the subagent session: ${describeCause(cause)}`,
          { cause },
        ),
      );
      return;
    }
    if (this.host.isRunSettled() || node.settled) return;
    // node-dispatched fires after the session is ready (docs/dynamic-workflow/concurrency.md "Two bounds on a run"). The process-level concurrency gate
    // is not here: it admits by **model request** and lives in the runtime deps below the driver (decisions 34/38); the scheduler only guards
    // the per-run ask-level bound (decision 17).
    // This one repeats the birth facts of the instance (`node-dispatched` of types.ts): what the scheduler has at hand
    // shares the source with its `node-queued`, and the two birth phase names are filled by the engine in record from the same minting table.
    this.host.record({
      type: "node-dispatched",
      instance: node.instance,
      kind: "ask",
      actor: node.actor.ref,
      ...(node.actor.name === undefined ? {} : { actorName: node.actor.name }),
      ...(node.actor.persona.model === undefined
        ? {}
        : { actorPersonaModel: node.actor.persona.model }),
      ...(node.instructionsHead === undefined ? {} : { instructionsHead: node.instructionsHead }),
    });
    node.dispatched = true;
    const message: AskMessage = {
      instructions: node.instructions,
      typed: node.spec.typed,
      schema: node.spec.schema,
    };
    this.host.driver.startAsk(session, node.instance, message);
  }

  private ensureSession(actor: Actor): Promise<SessionRef> {
    if (actor.sessionPromise !== undefined) return actor.sessionPromise;
    // The seed is only known at the divergence point (a runtime discovery), so it must be handed to the driver here, by the engine side - the engine holds
    // the import state, the driver holds the session store, and this signature is the minimal meeting point of the two.
    const seed = actor.imported?.seed();
    const promise = this.host.driver.createActorSession(actor.ref, actor.persona, seed).then((session) => {
      actor.session = session;
      // resolvedModel is written by the host-side runtime factory **inside** createActorSession (only it knows
      // which model "lite" lands on). putActor is a whole-record replacement, so this write must read the just-written value back
      // and carry it through, otherwise it would be erased here - the audit and resume basis of tier resolution lost with it.
      const resolvedModel = this.journal.getActor(
        this.host.runId,
        actor.ref.siteId,
        actor.ref.ordinal,
      )?.resolvedModel;
      this.journal.putActor({
        runId: this.host.runId,
        siteId: actor.ref.siteId,
        ordinal: actor.ref.ordinal,
        name: actor.name,
        persona: actor.persona,
        sessionId: session.id,
        resolvedModel,
      });
      return session;
    });
    actor.sessionPromise = promise;
    return promise;
  }

  // ----- Internal: settlement -----

  private settleOk(node: AskNode, artifact: unknown): void {
    if (node.settled) return;
    node.settled = true;
    this.journal.putNode(this.nodeRecordFor(node, { status: "completed", result: artifact }));
    this.host.record({ type: "node-settled", instance: node.instance, outcome: "ok" });
    this.finishLiveNode(node);
    node.deferred.resolve(artifact);
  }

  private settleFailed(node: AskNode, error: WorkflowError): void {
    if (node.settled) return;
    node.settled = true;
    // A settlement failure must land in the journal (overwriting the admission-time running): a failure is "finished", and the script may already have observed the rejection
    // and branched accordingly, so replay must reproduce it - journaling failures is a hard requirement of replay correctness, not optional.
    this.journal.putNode(this.nodeRecordFor(node, { status: "failed", error: error.toJSON() }));
    this.host.record({ type: "node-settled", instance: node.instance, outcome: "failed", error: error.toJSON() });
    this.finishLiveNode(node);
    // A node failure only rejects that ask, never failing the whole run (the script may try/catch).
    node.deferred.reject(error);
  }

  private finishLiveNode(node: AskNode): void {
    this.liveNodes.delete(refToString(node.instance));
    if (node.actor.current === node) {
      node.actor.current = undefined;
      this.activeAsks--;
    }
    this.pumpAll();
  }

  private nodeRecordFor(
    node: AskNode,
    outcome: { status: "completed"; result: unknown } | { status: "failed"; error: NodeRecord["error"] },
  ): NodeRecord {
    const record: NodeRecord = {
      runId: this.host.runId,
      siteId: node.instance.siteId,
      ordinal: node.instance.ordinal,
      kind: "ask",
      actorSiteId: node.actor.ref.siteId,
      actorOrdinal: node.actor.ref.ordinal,
      actorSeq: node.actorSeq,
      inputHash: node.hash,
      status: outcome.status,
    };
    if (outcome.status === "completed") record.result = outcome.result;
    else record.error = outcome.error;
    if (node.lastStats !== undefined)
      record.stats = this.journaledStats(node.instance, node.lastStats);
    return record;
  }
}

/** cause -> one bounded text line (Error takes message, everything else String(); a placeholder when empty). */
function describeCause(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : String(cause);
  const trimmed = text.trim();
  if (trimmed.length === 0) return "unknown error";
  return trimmed.length > 300 ? `${trimmed.slice(0, 300)}…` : trimmed;
}
