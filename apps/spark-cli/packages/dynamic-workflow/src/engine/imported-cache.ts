/**
 * The **consumption state** of the amend-resume import cache.
 *
 * The injected {@link ImportedRunCache} is read-only data built by the caller - the run service reads the predecessor journal to get it,
 * and a post-crash resume rebuilds the same table with the same pure function. So "how far it has been consumed" cannot be written back into that table and must be the engine
 * own state: this module is that state, plus every judgment around it (hit / divergence / seed).
 *
 * Split out of scheduler.ts and engine.ts for the same reason the scheduler was split out of the engine: three files each
 * focused and readable, and within the single-file line cap.
 */

import { canonicalJson } from "./hash.js";
import { personaIdentity } from "./persona.js";
import type {
  ActorRef,
  ActorSessionSeed,
  ImportedActorCandidate,
  ImportedAskEntry,
  ImportedRunCache,
  ImportedWorldEntry,
  InstanceRef,
  NodeRecord,
  PersonaSpec,
} from "./types.js";

/**
 * The import consumption state of an actor with an attached candidate: the consumption cursor + the divergence flag.
 *
 * **Divergence is monotone**: once `diverged` is true the cache is never consulted again; the import suffix is discarded beyond revival.
 */
export class ImportedActorState {
  /** The count of consumed import entries = the next hittable actorSeq (also the transcript-truncation boundary index + 1). */
  private consumed = 0;
  private diverged = false;
  /**
   * The seq of the "resumed predecessor in-flight ask" (absent when there is none). At most one: a resumption is itself a divergence,
   * and divergence is monotone, so a second one cannot occur.
   */
  private carriedSeq?: number;

  constructor(private readonly candidate: ImportedActorCandidate) {}

  /**
   * A fresh ask asks the cache at seq: a hit returns the entry (and advances the cursor), otherwise sets divergence and returns undefined.
   *
   * Both kinds of miss are handled alike: a hash mismatch (the instructions changed) and `seq >= entries.length` (the new script
   * grew new asks on this actor). The **cascade** of divergence is free and dynamic - an upstream ask going live gets a new result, the hash of the
   * instructions downstream interpolates from it must change, so downstream diverges automatically, no explicit propagation needed.
   *
   * This method is only called while the import cache is **open** (after closing, {@link takeIfPure} handles it), so a miss may speak of resumption.
   */
  take(seq: number, hash: string): ImportedAskEntry | undefined {
    if (this.diverged) return undefined;
    const entry = this.candidate.entries[seq];
    if (entry === undefined || entry.inputHash !== hash) {
      this.diverge(seq, hash, true);
      return undefined;
    }
    this.consumed = seq + 1;
    return entry;
  }

  /**
   * The asking method after the cache closed: only **pure** entries (the predecessor recorded `worldToolCalls === 0`) can still hit. A pure ask depends only on the instructions and the
   * transcript prefix - both in the hash chain - and not on the workspace, so closing the gate does not affect its answer. An entry that touched the outside world is not given even at the same hash:
   * the workspace it read may have been rewritten; this ask goes live, and the actor diverges from then on (its transcript no longer matches the predecessor,
   * suffix entries beyond revival). Old entries without stats, or without this key in stats, are treated as "touched" (conservative).
   *
   * After closing, an in-flight ask is likewise not resumed: that half-transcript is full of predecessor observations of the **old workspace**, same reasoning as tool-bearing entries.
   */
  takeIfPure(seq: number, hash: string): ImportedAskEntry | undefined {
    if (this.diverged) return undefined;
    const entry = this.candidate.entries[seq];
    if (entry === undefined || entry.inputHash !== hash || entry.stats?.worldToolCalls !== 0) {
      this.diverge(seq, hash, false);
      return undefined;
    }
    this.consumed = seq + 1;
    return entry;
  }

  /**
   * Whether the answer of the ask at this seq was **read from the predecessor transcript**: if so, returns the session holding it, otherwise undefined.
   *
   * Holds if and only if it has not diverged by now and the cursor has passed that seq - divergence is monotone and admission ascends by seq, so this is exactly
   * "this one was consumed by import". Both paths ask immediately after their judgment: a fresh ask after a {@link take} hit,
   * a revision run resume after {@link reconcileRecorded} (the settle-order gate may postpone the event until a later row of the same
   * actor has already set divergence, and asking then would call an imported row one this run ran itself).
   */
  sourceSessionAt(seq: number): string | undefined {
    return !this.diverged && seq < this.consumed
      ? this.candidate.transcriptSourceSessionId
      : undefined;
  }

  /** Whether the ask at this seq resumed a predecessor in-flight ask (the scheduler decides by it whether stats record worldToolCalls). */
  carriedAt(seq: number): boolean {
    return this.carriedSeq === seq;
  }

  /**
   * Re-derives the divergence state from a **recorded** ask row (used by a revision-run resume after a crash).
   *
   * The divergence state is not persisted, while a revision-run resume rebuilds the whole import-cache table. Without re-deriving the divergence point from journal rows,
   * an actor that had already diverged at seq k in the original execution could have a fresh ask at seq k+n happen to match an import entry
   * hash and get **wrongly imported** - that would stuff back a stretch of history unrelated to this run actual transcript. Comparing, seq by seq, the
   * inputHash of recorded rows against the import entries exactly rebuilds the judgment the original execution made (admission ascends by seq, the hold rule guarantees
   * this), so the re-derivation is exact, not a conservative approximation. `wasLive` adds the kind of live a hash cannot see
   * (a tool-bearing ask after the cache closed; see tryImportedSettle of the scheduler).
   *
   * `queuedBeforeClose` is the fact half of the resumption judgment: the resumption and the `node-queued` of that ask happen in the same
   * synchronous slice of admission, so "the gate was open then" is equivalent to "this node-queued predates the first import-cache-closed"
   * (see recoverImportClosure of engine-world.ts). It must be exact - misjudging it as a resumption would make seedActorTranscript
   * copy one extra stretch of predecessor messages into an **already diverged** session (the driver idempotence check only looks at whether the target is long enough).
   */
  reconcileRecorded(
    seq: number,
    recordedHash: string,
    wasLive: boolean,
    queuedBeforeClose: boolean,
  ): void {
    if (this.diverged) return;
    // After the cache closed, an ask of a tool-bearing actor ran live even at the same hash as the import
    // entry - counting it as "consumed" by hash would take the seed boundary from the predecessor entry, while the real
    // transcript of this session at that position is not those messages at all. Live-or-not is a fact of the events (node-queued), not something a hash
    // can derive.
    if (wasLive) {
      this.diverge(seq, recordedHash, queuedBeforeClose);
      return;
    }
    const entry = this.candidate.entries[seq];
    if (entry === undefined || entry.inputHash !== recordedHash) {
      // A row that never went live cannot be a resumption (a resumed ask was necessarily dispatched, necessarily has a node-queued).
      this.diverged = true;
      return;
    }
    this.consumed = Math.max(this.consumed, seq + 1);
  }

  /**
   * The session seed of a diverged actor: the source session + how many messages to copy + the inherited model pin.
   *
   * The boundary takes the recorded value of the **last consumed** import entry: diverging at seq k means the Q&As of 0..k-1 were all settled
   * from cache, and the new session continues from exactly the position after those k complete exchanges (their repair / nudge rounds included).
   * Nothing consumed means no seed - a fresh session, a fresh model resolution, no pin: the pin exists for "never silently
   * swapping the model across a transcript continuation", and without a continuation it has no place.
   *
   * **Resumption is the exception**: the boundary instead takes `inFlight.messageBoundary` (the predecessor whole session), so even with nothing consumed there is
   * a seed - exactly the shape "revised while the first fan-out round was in flight".
   */
  seed(): ActorSessionSeed | undefined {
    const inFlight = this.candidate.inFlight;
    if (this.carriedSeq !== undefined && inFlight !== undefined) {
      return this.seedAt(inFlight.messageBoundary);
    }
    if (this.consumed === 0) return undefined;
    const last = this.candidate.entries[this.consumed - 1];
    if (last === undefined) return undefined;
    return this.seedAt(last.messageBoundary);
  }

  /**
   * Sets divergence, and along the way judges whether this miss is **resuming a predecessor in-flight ask**.
   *
   * The four conditions of a resumption are all required: not diverged before (otherwise this actor transcript is no longer the predecessor one), `seq` right
   * after the prefix (the position of the in-flight ask), the whole prefix consumed, and the instruction hash matching the in-flight ask. `cacheOpen`
   * is the fifth: after closing, that half-transcript is only observations of the old workspace, no more trustworthy than cached world reads.
   */
  private diverge(seq: number, hash: string, cacheOpen: boolean): void {
    const inFlight = this.candidate.inFlight;
    if (
      cacheOpen &&
      inFlight !== undefined &&
      seq === this.candidate.entries.length &&
      this.consumed === seq &&
      inFlight.inputHash === hash
    ) {
      this.carriedSeq = seq;
    }
    this.diverged = true;
  }

  private seedAt(messageCount: number): ActorSessionSeed {
    const seed: ActorSessionSeed = {
      sourceSessionId: this.candidate.transcriptSourceSessionId,
      messageCount,
    };
    if (this.candidate.resolvedModel !== undefined) seed.resolvedModel = this.candidate.resolvedModel;
    return seed;
  }
}

/**
 * The import-queue consumption state of world nodes: one cursor per content hash (the nth occurrence pairs with the nth record).
 * Same reasoning as {@link ImportedActorState}: the cursor is engine state, the injected queue stays read-only.
 */
export class ImportedWorldQueue {
  private readonly cursors = new Map<string, number>();

  constructor(private readonly world: ReadonlyMap<string, ImportedWorldEntry[]>) {}

  /** Takes the next record of that content hash; undefined when exhausted or never recorded (the caller goes live). */
  take(hash: string): ImportedWorldEntry | undefined {
    const queue = this.world.get(hash);
    if (queue === undefined) return undefined;
    const cursor = this.cursors.get(hash) ?? 0;
    const entry = queue[cursor];
    if (entry === undefined) return undefined;
    this.cursors.set(hash, cursor + 1);
    return entry;
  }
}

/**
 * Finds the import candidate for a freshly created actor: looked up by **effective name**, accepted only when the normalized persona matches.
 *
 * Persona comparison uses `canonicalJson` - it skips undefined members and sorts object keys, exactly the wanted normalization
 * (`{name:"a"}` and `{name:"a", system: undefined}` are the same value). A mismatch **discards the whole candidate**, and that actor
 * re-runs fresh: under full-fidelity transcripts this is doubly right - a transcript produced by the old system prompt joined to a new persona is identity confusion,
 * and the intent "I fixed the persona" means a re-run anyway.
 *
 * An anonymous actor never attaches: the name is the cache identity key, and without a name there is no coordinate to compare (the cost was adjudicated).
 * Why the comparison happens at **runtime** rather than statically comparing two scripts at submit: both the name and the persona are runtime values
 * (the arguments of `agent()` may be dynamic expressions), and a static comparison would be a second truth, exactly what this package guards against everywhere.
 */
export function matchImportedActor(
  cache: ImportedRunCache | undefined,
  spec: PersonaSpec,
): ImportedActorState | undefined {
  if (cache === undefined) return undefined;
  const name = spec.name;
  if (name === undefined || name === "") return undefined;
  const candidate = cache.actors.get(name);
  if (candidate === undefined) return undefined;
  if (canonicalJson(personaIdentity(spec)) !== canonicalJson(personaIdentity(candidate.persona))) {
    return undefined;
  }
  return new ImportedActorState(candidate);
}

/**
 * The **real** dwf_node row one ask cache hit must persist (a new siteId, copying result / stats / the boundary).
 *
 * The boundary value must be copied along, otherwise **this** run itself can no longer be revised - chained revisions rely exactly on the count offset
 * being invariant across prefix copies.
 */
export function importedAskRecord(
  runId: string,
  instance: InstanceRef,
  actor: ActorRef,
  seq: number,
  hash: string,
  entry: ImportedAskEntry,
): NodeRecord {
  const record: NodeRecord = {
    runId,
    siteId: instance.siteId,
    ordinal: instance.ordinal,
    kind: "ask",
    actorSiteId: actor.siteId,
    actorOrdinal: actor.ordinal,
    actorSeq: seq,
    inputHash: hash,
    status: "completed",
    result: entry.result,
    messageBoundary: entry.messageBoundary,
  };
  if (entry.stats !== undefined) record.stats = entry.stats;
  return record;
}
