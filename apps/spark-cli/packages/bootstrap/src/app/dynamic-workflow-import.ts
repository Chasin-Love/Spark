// ============================================================
// The import build of amend-resume: read predecessor journal -> ImportedRunCache
// ============================================================
//
// This module is the only **predecessor-reading** place of amend-resume, shared by three call sites:
//   1. the **preflight** of `port.amend` ({@link preflightAmendImport}): judges
//      `run_not_found` / `missing_boundaries` before stopping the in-flight predecessor - on rejection the predecessor keeps running and no row is created;
//   2. `port.amend` builds the cache after the predecessor settles ({@link buildImportedCache});
//   3. `port.resume`, seeing `record.resumedFrom` present: rebuilds the same table after a crash.
//
// Both places share one build rule: a revised run journal only contains the consumed execution prefix; an unconsumed import needs rebuilding.
// Completed entries are decided by the journal alone, in the journal insertion order; the boundary of an unfinished ask also depends on the source transcript.
//
// One exception must be spelled out; it is the **first number in this table that is not a pure journal function**: the continuation boundary of an in-flight ask
// (`inFlight`) comes from **the predecessor session current message count**, not some journal column.
//
// It is roughly stable between two builds, relying on "the predecessor has settled and nobody writes its session anymore":
//   - At commit, guaranteed by {@link AmendImportOptions.quietSessions} (the superseded predecessor was just aborted and the driver waits for
//     its turn to land; a session not waited for is not continued);
//   - At rebuild, the predecessor reached its final state long ago and this process has no driver of it, so naturally nobody writes; the set is not carried (absent =
//     all quiet).
//
// But "roughly" is not "certainly", and it NEED NOT be: two paths can make a rebuild compute a larger M - the predecessor was resumed again
// and wrote a few more turns (a superseded predecessor cannot be resumed, so only "amend an already-stopped run, then
// resume it later" constructs this), or a late background notification message landed in that session. Both only make M **larger**,
// and correctness does not depend on M being stable:
//   - The copied-into side already shut the door - `seedActorTranscript` writes only into a target that is "empty, or holding only this-session seed
//     messages" (workflow-actor-transcript.ts property 2). Once the successor runs out its own messages, a larger
//     M coming back writes not a single byte, so the silent disorder of "predecessor messages appended after this-session history" is
//     impossible;
//   - While the successor has not run out its own messages, what a larger M copies is **a later snapshot of the same ask**, order still decided by index
//     (seed ids are purely deterministic by (session, index), re-copying is an upsert), so that only carries a bit more context, never turns wrong.
// This is also the backstop for **every future** non-journal fact: no need to prove one by one that they cannot grow; the copy point shuts it once and for all.
//
// One exception must be spelled out; it is the **first number in this table that is not a pure journal function**: the continuation boundary of an in-flight ask
// (`inFlight`) comes from **the predecessor session current message count**, not some journal column.
//
// It is roughly stable between two builds, relying on "the predecessor has settled and nobody writes its session anymore":
//   - At commit, guaranteed by {@link AmendImportOptions.quietSessions} (the superseded predecessor was just aborted and the driver waits for
//     its turn to land; a session not waited for is not continued);
//   - At rebuild, the predecessor reached its final state long ago and this process has no driver of it, so naturally nobody writes; the set is not carried (absent =
//     all quiet).
//
// But "roughly" is not "certainly", and it NEED NOT be: two paths can make a rebuild compute a larger M - the predecessor was resumed again
// and wrote a few more turns (a superseded predecessor cannot be resumed, so only "amend an already-stopped run, then
// resume it later" constructs this), or a late background notification message landed in that session. Both only make M **larger**,
// and correctness does not depend on M being stable:
//   - The copied-into side already shut the door - `seedActorTranscript` writes only into a target that is "empty, or holding only this-session seed
//     messages" (workflow-actor-transcript.ts property 2). Once the successor runs out its own messages, a larger
//     M coming back writes not a single byte, so the silent disorder of "predecessor messages appended after this-session history" is
//     impossible;
//   - While the successor has not run out its own messages, what a larger M copies is **a later snapshot of the same ask**, order still decided by index
//     (seed ids are purely deterministic by (session, index), re-copying is an upsert), so that only carries a bit more context, never turns wrong.
// This is also the backstop for **every future** non-journal fact: no need to prove one by one that they cannot grow; the copy point shuts it once and for all.
//
// The only I/O is journal reads and transcript-count reads (both injected through narrow ports); this module itself never touches the session storage implementation.

import type { Logger, SessionId } from "@spark/contracts";
import type {
  ActorRecord,
  ImportedActorCandidate,
  ImportedAskEntry,
  ImportedInFlightAsk,
  ImportedRunCache,
  ImportedWorldEntry,
  ListActorsOptions,
  ListNodesOptions,
  NodeKind,
  NodeRecord,
  RunRecord,
} from "@spark/dynamic-workflow";
import { TERMINAL_RUN_STATUSES } from "./dynamic-workflow-run-observation.js";
import type { ActorTranscriptStore } from "./workflow-actor-transcript.js";

/**
 * The journal read face needed to build the import cache: three read methods, all by runId.
 *
 * Structurally a true subset of the engine `JournalStorePort` (production passes the journal in directly); the narrowing reason matches
 * {@link ActorTranscriptStore}: the builder reads only these three, and declaring the whole port would make "import build depends
 * on all journal capabilities (including writes)" a true sentence - while it writes not a byte. **Predecessor read-only** is an invariant; let the type say it.
 */
interface ImportedCacheJournalReader {
  getRun(runId: string): RunRecord | undefined;
  listActors(runId: string, opts: ListActorsOptions): ActorRecord[];
  listNodes(runId: string, opts: ListNodesOptions): NodeRecord[];
}

/**
 * The node kinds the import cache reads: ask (continuation prefix) and world rows (world-read queue). report and artifact rows never
 * enter the import cache, not a single one is read - one predecessor can have reported 65,536 entries (docs/execution-engine.md "Reading the journal").
 */
const IMPORTED_NODE_KINDS: readonly NodeKind[] = ["ask", "world-read", "world-run"];

/**
 * The three reasons an import build is rejected. **Discriminants, not copy**: the model picks its next action from it (switch run / wait for it to settle /
 * abandon the amendment for a fresh run), so the three must be distinguishable. Actionable copy belongs to the tool layer.
 *
 * **Literally the same set** as the port `DynamicWorkflowRunSubmitRefusalReason` (contracts): the service hands the
 * reason out verbatim, so any drift between the two is a compile error, not a discriminant that quietly becomes `undefined`.
 * Deliberately not imported from contracts: this module is the domain-side builder, and the port vocabulary depending on it is the correct direction.
 */
type ImportedCacheRefusalReason =
  /** No such predecessor run in the journal. */
  | "run_not_found"
  /** The predecessor is still in flight (non-terminal). Amending a run of **any terminal state** is legal, including completed. */
  | "not_amendable"
  /** The predecessor has asks that finished but lack message boundaries: a marker-less predecessor is rejected wholesale (no fallback degradation). */
  | "missing_boundaries";

/** The build result: success carries the table and lineage pointer; failure carries only the discriminant. */
type BuildImportedCacheResult =
  | { ok: true; cache: ImportedRunCache; resumedFrom: string }
  | { ok: false; reason: ImportedCacheRefusalReason };

/**
 * The two refusal reasons of the amend preflight: literally the same set as the port `DynamicWorkflowRunAmendRefusalReason`.
 * There is no `not_amendable` - an in-flight predecessor is stopped by amend, not refused.
 */
type AmendPreflightRefusalReason = Exclude<ImportedCacheRefusalReason, "not_amendable">;

type AmendPreflightResult =
  | { ok: true; run: RunRecord }
  | { ok: false; reason: AmendPreflightRefusalReason };

/**
 * The amend **preflight**: the predecessor exists AND every finished ask has a message boundary. **State is not read** - both are properties of the
 * predecessor journal that stopping does not change, so they can be judged before stopping; only with a passed preflight do we stop, so a refused amend
 * never leaves behind a run stopped for nothing. The finished asks of an in-flight run already landed with boundaries, so the preflight on an in-flight
 * predecessor is as decisive as on a settled one.
 */
export function preflightAmendImport(
  journal: Pick<ImportedCacheJournalReader, "getRun" | "listNodes">,
  predecessorRunId: string,
): AmendPreflightResult {
  const run = journal.getRun(predecessorRunId);
  if (run === undefined) return { ok: false, reason: "run_not_found" };
  // The boundary check reads only the ask-row status and message_boundary, never their answers.
  const asks = journal.listNodes(predecessorRunId, { kinds: ["ask"], withResult: false });
  if (!completedAsksHaveBoundaries(asks)) {
    return { ok: false, reason: "missing_boundaries" };
  }
  return { ok: true, run };
}

/**
 * The gate-3 predicate, shared by preflight and build: a missing marker has only two causes - a journal written before the marker column
 * was introduced, and a driver-side bookkeeping failure - both mean "boundary bookkeeping for this run is untrustworthy", so strictness
 * covers the whole table instead of only the rows that would be imported. An unfinished ask having no boundary is **normal** (they never enter the import prefix), so only completed rows are checked.
 */
function completedAsksHaveBoundaries(nodes: readonly NodeRecord[]): boolean {
  for (const node of nodes) {
    if (node.kind !== "ask" || node.status !== "completed") continue;
    if (node.messageBoundary === undefined) return false;
  }
  return true;
}

/**
 * The three dependencies the import build needs. Field names align verbatim with `DynamicWorkflowRunServiceDeps` (this interface is its
 * structural subset), so both run-service call sites pass `deps` in as-is - one more layer of renaming mapping, one more
 * place of wiring that can drift, and the drift symptom is a silent degradation like "the transcript face is wired up but the honesty check never runs".
 */
interface AmendImportDeps {
  journal: ImportedCacheJournalReader;
  /**
   * The session-transcript read face. When present, one extra **source-honesty check** runs (see {@link honorsBoundary}); when absent,
   * candidates are still accepted - the driver-side seed fulfillment still fails loudly, the corruption-level backstop.
   */
  actorTranscriptStore?: ActorTranscriptStore;
  logger?: Logger;
}

/**
 * The **runtime side evidence** visible at build time, as opposed to journal facts. Today only one entry: which predecessor sessions have finished writing.
 *
 * Deliberately kept out of {@link AmendImportDeps}: deps are assembly (journal, transcript face, logger), the same
 * one set for the whole process lifetime; this object is an observation that holds only for **this one build**, and two builds may differ.
 * Mixing it into deps would bend the sentence "the same deps must give the same table".
 */
export interface AmendImportOptions {
  /**
   * The ids of predecessor sessions already **quiet** (no turn still writing). It only affects the continuation of an in-flight ask: the boundary of a finished prefix is
   * a journal fact, unrelated to how long the session is right now.
   *
   * **Absent = all quiet**, not "none quiet". The two call sites each take half: amend just aborted the in-flight predecessor,
   * and the aborted turn may still be landing its last messages, so it comes in with the driver-computed set; the resume-side rebuild
   * ({@link rebuildImportedCacheForResume}) faces a predecessor settled long ago with no driver in this process,
   * and nothing writes its sessions - that is what absent means. The other way around, the rebuilt table would have one fewer
   * `inFlight` than the commit-time one, while the two sides must be the same table (see this file header).
   */
  quietSessions?: ReadonlySet<string>;
}

/**
 * Reads the predecessor journal and builds {@link ImportedRunCache}. **Purely deterministic**: the same journal state always gives the same table.
 *
 * Three gates in order (gates before building: when a gate fails, not one row needs reading):
 *   1. predecessor missing -> `run_not_found`;
 *   2. predecessor non-terminal -> `not_amendable`;
 *   3. predecessor has completed asks without `messageBoundary` -> `missing_boundaries`.
 *
 * Why gate 3 is **strict across the whole table** (instead of checking only the rows that would actually be imported): a missing marker has only two causes -
 * a journal written before the marker column was introduced, and a driver-side bookkeeping failure - both mean "boundary bookkeeping for this run is untrustworthy",
 * not "this one row happened to miss a note". Letting rows pass one by one would let a half-broken-bookkeeping predecessor produce a table that looks complete,
 * truncating at a wrong position on divergence (the context the model sees quietly misaligns with the boundary the journal recorded).
 * A journal lacking completed-ask boundaries is rejected wholesale; no possibly-wrong transcript boundary is synthesized.
 * An unfinished ask having no boundary is **normal** (they never enter the import prefix), so the gate reads only completed rows.
 */
export async function buildImportedCache(
  deps: AmendImportDeps,
  predecessorRunId: string,
  options?: AmendImportOptions,
): Promise<BuildImportedCacheResult> {
  const { actorTranscriptStore: transcripts, journal, logger } = deps;

  const run = journal.getRun(predecessorRunId);
  if (run === undefined) return { ok: false, reason: "run_not_found" };
  // The amendable set = any terminal state, **deliberately not reusing** the plain-resume isResumableRecord: that predicate is
  // the gate for a byte-identical resume (stopped), while amendment is most useful precisely
  // for the two kinds it excludes - a script that truly failed (fix bug, keep cache) and completed (warm-start extended analysis). The two sets speak for themselves.
  if (!TERMINAL_RUN_STATUSES.has(run.status)) return { ok: false, reason: "not_amendable" };

  const nodes = journal.listNodes(predecessorRunId, {
    kinds: IMPORTED_NODE_KINDS,
    withResult: true,
  });
  if (!completedAsksHaveBoundaries(nodes)) return { ok: false, reason: "missing_boundaries" };

  // Ask rows are grouped by actor **once**: before, every candidate actor scanned the whole node table (O(actors x rows)).
  const asksByActor = groupAsksByActor(nodes);
  const actors = new Map<string, ImportedActorCandidate>();
  const records = journal.listActors(predecessorRunId, { withPersona: true });
  for (const record of namedUniqueActors(records, logger)) {
    const name = record.name!;
    const candidate = await buildActorCandidate({
      actor: record,
      journal,
      ...(logger === undefined ? {} : { logger }),
      asks: asksByActor.get(actorKey(record.siteId, record.ordinal)) ?? [],
      predecessorRunId,
      ...(options?.quietSessions === undefined ? {} : { quietSessions: options.quietSessions }),
      ...(transcripts === undefined ? {} : { transcripts }),
    });
    if (candidate !== undefined) actors.set(name, candidate);
  }

  return {
    ok: true,
    cache: { actors, world: buildWorldQueues(nodes) },
    resumedFrom: predecessorRunId,
  };
}

/**
 * The **candidatable** actor rows in the predecessor: non-empty name AND that name unique within this run.
 *
 * Anonymous rows are not accepted (the name is the cache identity key; without a name there are no coordinates to compare); duplicate names are **both rejected** -
 * the engine `DuplicateActorName` is a runtime invariant added later, and journals written before it can truly hold
 * duplicate-name rows, and "candidate by name" is a coin toss on such a predecessor. Picking one is worse than picking neither: the cost is those two actors rerun fresh,
 * while a wrong pick costs treating another actor session prefix as this actor context.
 */
function namedUniqueActors(records: ActorRecord[], logger?: Logger): ActorRecord[] {
  const byName = new Map<string, ActorRecord[]>();
  for (const record of records) {
    const name = record.name;
    if (name === undefined || name === "") continue;
    const bucket = byName.get(name);
    if (bucket === undefined) byName.set(name, [record]);
    else bucket.push(record);
  }
  const unique: ActorRecord[] = [];
  for (const [name, bucket] of byName) {
    if (bucket.length === 1) {
      unique.push(bucket[0]!);
      continue;
    }
    logger?.warn?.("Dynamic workflow amend: duplicate actor name in predecessor, skipped", {
      actorName: name,
      count: bucket.length,
      event: "dynamic_workflow.amend.duplicate_actor_name",
      module: "bootstrap.app",
    });
  }
  return unique;
}

/**
 * The importable prefix + transcript source of one candidate actor. Any missing link returns `undefined` (that actor reruns fresh).
 *
 * **Degrade, never fail** is the theme here (opposite of the gate wholesale refusal): missing prefix, missing persona, no session on the chain,
 * a cleaned-up source session - all just mean "this actor has no cache" - if the journal has no cache row, it has none; never lie.
 * The only wholesale refusal is untrustworthy boundary bookkeeping, because that would truncate **already-accepted** candidates at a wrong position.
 */
async function buildActorCandidate(input: {
  actor: ActorRecord;
  journal: ImportedCacheJournalReader;
  logger?: Logger;
  /** The ask rows of that actor (already grouped by actor, see {@link groupAsksByActor}). */
  asks: readonly NodeRecord[];
  predecessorRunId: string;
  quietSessions?: ReadonlySet<string>;
  transcripts?: ActorTranscriptStore;
}): Promise<ImportedActorCandidate | undefined> {
  const { actor, asks, journal, logger, predecessorRunId, quietSessions, transcripts } = input;
  const name = actor.name!;

  // persona is the frozen identity the engine lands synchronously at createActor, so it is present in the normal case; absence can only be a row
  // rewritten by an outside force. With nothing to compare at runtime there is no persona consistency to speak of - drop the candidate instead of propping it up with `{}`.
  if (actor.persona === undefined) return undefined;

  const { entries, next } = completedAskPrefix(asks);
  // Neither a finished prefix nor an in-flight ask after the prefix: this actor truly has nothing importable.
  // The early return saves the chain walk and one transcript read below.
  if (entries.length === 0 && next?.status !== "running") return undefined;

  const source = resolveTranscriptSource({
    actorName: name,
    journal,
    startRunId: predecessorRunId,
  });
  if (source === undefined) {
    // No ancestor on the chain holds that actor session (never created, or the session was cleaned up). A full-fidelity transcript is the
    // adjudicator of this feature; without a transcript there is no context to continue - degrade to a fresh actor.
    logger?.info?.("Dynamic workflow amend: no transcript source for actor, import dropped", {
      actorName: name,
      event: "dynamic_workflow.amend.transcript_source_missing",
      module: "bootstrap.app",
      runId: predecessorRunId,
    });
    return undefined;
  }

  // The boundary of an empty prefix is 0 (no finished exchange, so the continuation position can only count from 0).
  const boundary = entries.length === 0 ? 0 : entries[entries.length - 1]!.messageBoundary;
  // The transcript count is **read exactly once**: the source-honesty check and the in-flight-ask continuation position use the same number. Reading twice means
  // opening two observation windows on one fact, and they can disagree between the two.
  const messageCount =
    transcripts === undefined ? undefined : await countSource(transcripts, source.sessionId);
  if (transcripts !== undefined && (messageCount === undefined || messageCount < boundary)) {
    logger?.warn?.(
      "Dynamic workflow amend: transcript source shorter than boundary, import dropped",
      {
        actorName: name,
        event: "dynamic_workflow.amend.transcript_source_short",
        messageBoundary: boundary,
        module: "bootstrap.app",
        sessionId: source.sessionId,
      },
    );
    return undefined;
  }

  const inFlight = resolveInFlightAsk({
    actor,
    boundary,
    ...(logger === undefined ? {} : { logger }),
    ...(messageCount === undefined ? {} : { messageCount }),
    ...(next === undefined ? {} : { next }),
    predecessorRunId,
    ...(quietSessions === undefined ? {} : { quietSessions }),
    sourceSessionId: source.sessionId,
  });
  // Empty prefix and no continuation agreed: this candidate takes away not a byte, and accepting it would only make the engine create sessions for an empty table.
  if (entries.length === 0 && inFlight === undefined) return undefined;

  return {
    persona: actor.persona,
    entries,
    ...(inFlight === undefined ? {} : { inFlight }),
    transcriptSourceSessionId: source.sessionId,
    ...(source.resolvedModel === undefined ? {} : { resolvedModel: source.resolvedModel }),
  };
}

/**
 * The ask **still in flight** when the predecessor stopped (`docs/execution-engine.md` "What is imported"). All five conditions required:
 *
 *   1. There is a row at the position right after the prefix, and it is `running` - a canceled ask keeps its running row, so a stopped
 *      run also has one; `failed` and a sequence hole are not "still in flight", just two other reasons the prefix stopped;
 *   2. The transcript source is the session of the predecessor **own** row: that half-finished conversation exists only there; a source resolved
 *      from an earlier ancestor carries only the complete prefix (each chain hop guarantees only prefix equivalence);
 *   3. The session count is countable (transcript face present and readable) - without a count there is no continuation position and the driver cannot truncate;
 *   4. That session is already **quiet**, see {@link AmendImportOptions.quietSessions};
 *   5. The count is **strictly greater** than the prefix boundary. An ask queued but never dispatched has no extra transcript to carry, and a messageCount
 *      equal to the boundary (or 0) would make the driver seed a segment that is "actually just the prefix" or even empty,
 *      while marking the actor as continued - divergence judgment and transcript content then disagree.
 *
 * Any failed condition only means **no continuation** (the finished prefix is imported as usual), consistent with this module "degrade, never fail" theme.
 */
function resolveInFlightAsk(input: {
  actor: ActorRecord;
  boundary: number;
  logger?: Logger;
  messageCount?: number;
  next?: NodeRecord;
  predecessorRunId: string;
  quietSessions?: ReadonlySet<string>;
  sourceSessionId: string;
}): ImportedInFlightAsk | undefined {
  const { actor, boundary, logger, messageCount, next, quietSessions, sourceSessionId } = input;
  if (next === undefined || next.status !== "running") return undefined;

  const drop = (reason: string): undefined => {
    logger?.info?.("Dynamic workflow amend: in-flight ask not carried", {
      actorName: actor.name,
      event: "dynamic_workflow.amend.in_flight_dropped",
      module: "bootstrap.app",
      reason,
      runId: input.predecessorRunId,
      sessionId: sourceSessionId,
    });
    return undefined;
  };

  if (actor.sessionId === undefined || actor.sessionId !== sourceSessionId) {
    return drop("transcript_source_is_ancestor");
  }
  if (messageCount === undefined) return drop("no_transcript_count");
  // Absent = all quiet (see {@link AmendImportOptions.quietSessions}).
  if (quietSessions !== undefined && !quietSessions.has(sourceSessionId)) {
    return drop("session_not_quiescent");
  }
  if (messageCount <= boundary) return drop("no_transcript_beyond_prefix");

  return { inputHash: next.inputHash, messageBoundary: messageCount };
}

/**
 * The actor **longest all-completed ask prefix** (continuous by actorSeq 0..k), plus **the row right after it**.
 *
 * The prefix stops dead at the first non-completed row; the three stop shapes are handled the same: failed, mid-crash (running), sequence hole.
 * A failed ask has **no binding power** over the new run (the model is stochastic, and an amendment often exists exactly to pass a failure), so it
 * itself is not imported; but skipping it to import what follows would smuggle context - the skipped round Q&A still lives in the source session transcript,
 * while the cache claims it never happened. Stopping at the first non-completed row is the only self-consistent reading (spec "What is imported").
 *
 * `next` is exactly **the row that stopped the prefix** (absent on a hole). It comes and goes with the prefix, because "the in-flight ask"
 * is by definition exactly this row: starting another pass to find the `actorSeq === entries.length` row would compute the "right-after-prefix"
 * coordinate twice in two places.
 */
function completedAskPrefix(asks: readonly NodeRecord[]): {
  entries: ImportedAskEntry[];
  next?: NodeRecord;
} {
  const bySeq = new Map<number, NodeRecord>();
  for (const node of asks) {
    if (node.actorSeq === undefined) continue;
    bySeq.set(node.actorSeq, node);
  }

  const entries: ImportedAskEntry[] = [];
  for (let seq = 0; ; seq++) {
    const node = bySeq.get(seq);
    if (node === undefined || node.status !== "completed") {
      return { entries, ...(node === undefined ? {} : { next: node }) };
    }
    // The boundary must be present: gate 3 already vetted the whole predecessor, so this is not an optimistic read but the cashing of an invariant.
    const entry: ImportedAskEntry = {
      inputHash: node.inputHash,
      result: node.result,
      messageBoundary: node.messageBoundary!,
    };
    if (node.stats !== undefined) entry.stats = node.stats;
    entries.push(entry);
  }
}

/**
 * Walks the `resumed_from` chain back to the **nearest** ancestor run holding a session for an actor of that name.
 *
 * Why the chain walk is needed: when an actor hits the cache all the way in run B, B never created a session for it (lazy creation), so
 * when the B->C amendment continues that actor, the transcript exists only in A. The count boundary is invariant across prefix copies, so at any
 * session-holding ancestor on the chain, the boundary value B copied is directly usable - this is exactly the foundation chained amendment stands on.
 *
 * `resolvedModel` and the session come from **the same row**: the pin means "do not switch models while continuing this transcript"; taking it from another row
 * would promise for a transcript it does not belong to.
 *
 * The cycle defense (seen) is pure defense: supersede can only point at an already-finished earlier run, so no cycle is constructible. But if this while
 * truly met corrupted data it would spin forever, and the defense costs one Set.
 */
function resolveTranscriptSource(input: {
  actorName: string;
  journal: ImportedCacheJournalReader;
  startRunId: string;
}): { sessionId: string; resolvedModel?: string } | undefined {
  const { actorName, journal, startRunId } = input;
  const seen = new Set<string>();
  let runId: string | undefined = startRunId;

  while (runId !== undefined && !seen.has(runId)) {
    seen.add(runId);
    // Name-keyed row lookup pushes down into SQL without reading persona: before, every candidate actor read the whole actor table (with
    // each system prompt) at every chain generation, then filtered by name.
    const matches = journal.listActors(runId, { name: actorName, withPersona: false });
    // 0 = this generation has no such actor at all (the chain broke for that name); >1 = duplicate names, and session-by-name is a coin toss.
    // Both stop here instead of walking further up: the previous generation session is not the source of **this** transcript.
    if (matches.length !== 1) return undefined;
    const actor = matches[0]!;
    if (actor.sessionId !== undefined) {
      return {
        sessionId: actor.sessionId,
        ...(actor.resolvedModel === undefined ? {} : { resolvedModel: actor.resolvedModel }),
      };
    }
    runId = journal.getRun(runId)?.resumedFrom;
  }
  return undefined;
}

/**
 * The source session current message count; read failure returns `undefined`.
 *
 * Two readers share this one read (see {@link buildActorCandidate}):
 *
 *   - The **source-honesty check** (count >= prefix boundary). It joins the driver **loud-failure** semantics with the spec **degrade**
 *     semantics: the driver `seedActorTranscript` throws `DriverError` on a short session (corruption level,
 *     see property 3 there), while the spec says a missing transcript should silently degrade to a fresh rerun. Both are right, at different scopes -
 *     a **foreseeable** miss (session cleaned up / truncated) should drop the candidate at build time, so the driver-side failure
 *     degrades into a backstop for what truly should not happen.
 *   - The **continuation position of an in-flight ask** (see {@link resolveInFlightAsk}).
 *
 * A read failure is treated as "cannot fulfill": the builder is not responsible for classifying session-storage errors, and any unreadable source is not a usable source.
 * The count definition must match the driver bookkeeping and the core rehydration - three readers, one access face, see
 * the workflow-actor-transcript.ts file header.
 */
async function countSource(
  transcripts: ActorTranscriptStore,
  sessionId: string,
): Promise<number | undefined> {
  try {
    return (await transcripts.messages({ sessionID: sessionId as SessionId })).length;
  } catch {
    return undefined;
  }
}

/**
 * The world-node content table: `inputHash` -> the record queue sorted by journal insertion order (nth occurrence pairs with the nth record).
 *
 * Keys use the **predecessor-recorded inputHash** directly, never recomputed: the engine hashing of `{op,args}` (engine.ts
 * worldRead) is exactly the value written into this column; recomputing would copy the hash contract here, and once it drifts,
 * the surface symptom is "cache mysteriously misses".
 *
 * Only completed accepted: a failed world read re-executes (a failure has no binding power over the new run), a running one even less so.
 * world-run and world-read share the table - importing world-run is a **safety feature**, not an optimization: an amendment continuation never silently
 * replays an already-journaled effect (a deploy script running twice).
 */
/** The actor coordinate key (same shape as the engine `refToString`). */
function actorKey(siteId: string, ordinal: number): string {
  return `${siteId}@${ordinal}`;
}

/** The predecessor ask rows grouped by actor, journal order kept within each group. */
function groupAsksByActor(nodes: readonly NodeRecord[]): Map<string, NodeRecord[]> {
  const groups = new Map<string, NodeRecord[]>();
  for (const node of nodes) {
    if (node.kind !== "ask" || node.actorSiteId === undefined || node.actorOrdinal === undefined) {
      continue;
    }
    const key = actorKey(node.actorSiteId, node.actorOrdinal);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [node]);
    else group.push(node);
  }
  return groups;
}

function buildWorldQueues(nodes: readonly NodeRecord[]): ReadonlyMap<string, ImportedWorldEntry[]> {
  const world = new Map<string, ImportedWorldEntry[]>();
  for (const node of nodes) {
    if (node.kind !== "world-read" && node.kind !== "world-run") continue;
    if (node.status !== "completed") continue;
    const queue = world.get(node.inputHash);
    const entry: ImportedWorldEntry = {
      inputHash: node.inputHash,
      kind: node.kind,
      result: node.result,
    };
    if (queue === undefined) world.set(node.inputHash, [entry]);
    else queue.push(entry);
  }
  return world;
}

/**
 * The resume-side entry: rebuild the import cache of an amendment run. **Any failure only degrades, never refuses the resume**.
 *
 * Shared with the submit side through the same {@link buildImportedCache} - not casual reuse but a correctness premise: an amendment-run
 * journal is self-contained only for "the reached execution prefix"; an unconsumed import is restored by this rebuild, and two sides computing different tables would mean
 * "rebuild" turned into "build another one".
 *
 * Three reasons make "rebuild failure" and "submit-time build failure" entirely different:
 *   - The amendment run already exists. Refusing its resume would turn a resumable run into a permanently stuck one;
 *   - A consumed hit is a **real row** in this run journal, and replay does not need the table - run self-containedness does not depend on it;
 *   - An unconsumed import degrades into live re-execution: the result is correct, it just spends the tokens that could have been saved.
 *
 * So this side does not even distinguish the three gate reasons: for resume, `run_not_found` (predecessor cleaned up) and
 * `missing_boundaries` are the same thing - "no cache is available this time". The predecessor journal is therefore an amendment run **liveness
 * dependency, but only an acceleration structure**: losing it makes things more expensive, never wrong. One info line helps explain the bill later.
 *
 * **Without {@link AmendImportOptions.quietSessions}**: the predecessor reaching this point reached its final state long ago, this process has no
 * driver of it, and nothing writes its sessions. Bringing an empty set would make the rebuilt table have one fewer
 * `inFlight` than the commit-time one, while the two sides must be the same table (see this file header).
 */
export async function rebuildImportedCacheForResume(
  deps: AmendImportDeps,
  /** The resumed amendment run and its `resumed_from` (the caller already confirmed the latter is present). */
  run: { runId: string; predecessorRunId: string },
): Promise<ImportedRunCache | undefined> {
  const { predecessorRunId, runId } = run;
  const built = await buildImportedCache(deps, predecessorRunId);
  if (built.ok) return built.cache;
  deps.logger?.info?.("Dynamic workflow amend cache rebuild skipped; resuming without it", {
    event: "dynamic_workflow.amend.rebuild_skipped",
    module: "bootstrap.app",
    reason: built.reason,
    resumedFrom: predecessorRunId,
    runId,
  });
  return undefined;
}
