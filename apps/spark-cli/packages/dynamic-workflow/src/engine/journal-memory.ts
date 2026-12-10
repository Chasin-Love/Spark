/**
 * The in-memory {@link JournalStorePort}: used in phase one for fake-driver tests and replay/resume.
 * Pure in-memory, synchronous; deep-copied in and out so a reference the caller holds can never be mutated by a later write (simulating the storage boundary).
 * The production implementation lands on the spark session store node:sqlite (DatabaseSync, synchronous), sharing the JournalStorePort;
 * transactionality is not on the port surface, composed by the driver across journal+session writes.
 */

import type {
  ActorRecord,
  Caps,
  GetNodeOptions,
  JournalStorePort,
  ListActorsOptions,
  ListEventsOptions,
  ListNodesOptions,
  NodeKind,
  NodeRecord,
  RunEvent,
  RunRecord,
  RunSettlementRecord,
  RunStatus,
  StoredEvent,
} from "./types.js";

/** A structured deep copy: isolates references across the storage boundary. Values are all JSON-compatible or plain data like PersonaSpec. */
function clone<T>(value: T): T {
  return structuredClone(value);
}

/** The out-of-store copy of a node row; `withResult: false` is the same semantics as the SQLite side not selecting `result_json` (the key absent). */
function nodeCopy(node: NodeRecord, withResult: boolean): NodeRecord {
  const copy = clone(node);
  if (!withResult) delete copy.result;
  return copy;
}

/** The composite key of an actor / node. */
function key(siteId: string, ordinal: number): string {
  return `${siteId}@${ordinal}`;
}

export class InMemoryJournalStore implements JournalStorePort {
  // Bucketed by runId, fitting the storage semantics of "one store can host multiple runs".
  private readonly runs = new Map<string, RunRecord>();
  private readonly actors = new Map<string, Map<string, ActorRecord>>();
  private readonly nodes = new Map<string, Map<string, NodeRecord>>();
  private readonly events = new Map<string, StoredEvent[]>();

  createRun(record: RunRecord): void {
    if (this.runs.has(record.runId)) {
      throw new Error(`journal: run ${record.runId} already exists`);
    }
    this.runs.set(record.runId, clone(record));
    this.actors.set(record.runId, new Map());
    this.nodes.set(record.runId, new Map());
    this.events.set(record.runId, []);
  }

  getRun(runId: string): RunRecord | undefined {
    const r = this.runs.get(runId);
    return r === undefined ? undefined : clone(r);
  }

  updateRunStatus(runId: string, status: RunStatus, settlement?: RunSettlementRecord): void {
    const r = this.runs.get(runId);
    if (r === undefined) throw new Error(`journal: unknown run ${runId}`);
    r.status = status;
    if (status === "pending" || status === "running") {
      // Non-terminal = no settlement: when resume flips a run back to running, the residue of the previous lifetime must be cleared, otherwise
      // the failure_json written by an orphan sweep would coexist with running (the journal snapshot read surface reporting both "running" and
      // "failed" at once). A contradictory settlement bag (non-terminal yet carrying failure/result) is likewise cleared.
      delete r.failure;
      delete r.result;
      delete r.stopReason;
      delete r.supersededBy;
      return;
    }
    // The failure triple (failure / stopReason / supersededBy) is **rewritten wholesale**: the settlement bag is the whole truth of a failure at this moment,
    // absence meaning no failure. Under the old "absent = do not touch" semantics, an externally written failed + Interrupted
    // would survive into a later completed settlement, the row saying both "completed" and "interrupted" at once
    // (the SQLite side is the same coalesce; the two implementations share one semantics).
    if (settlement?.stopReason === undefined) delete r.stopReason;
    else r.stopReason = settlement.stopReason;
    if (settlement?.supersededBy === undefined) delete r.supersededBy;
    else r.supersededBy = settlement.supersededBy;
    if (settlement?.failure === undefined) delete r.failure;
    else r.failure = clone(settlement.failure);
    // The artifact is the opposite: an absent key means "do not touch", and a repeated settlement carrying no artifact does not erase the settled one.
    // `result: null` is a legal artifact; only undefined counts as absent.
    if (settlement?.result !== undefined) r.result = clone(settlement.result);
  }

  updateRunUsage(runId: string, spentTokens: number): void {
    const r = this.runs.get(runId);
    if (r === undefined) throw new Error(`journal: unknown run ${runId}`);
    r.spentTokens = spentTokens;
  }

  updateRunCaps(runId: string, caps: Caps): void {
    const r = this.runs.get(runId);
    if (r === undefined) throw new Error(`journal: unknown run ${runId}`);
    // Deep copy, same rule as the other writes (no shared references across the storage boundary): the caps copy in the caller hand may be swapped later,
    // and must not incidentally mutate the persisted row.
    r.caps = clone(caps);
  }

  updateRunScript(runId: string, scriptText: string, scriptHash: string): void {
    const r = this.runs.get(runId);
    if (r === undefined) throw new Error(`journal: unknown run ${runId}`);
    // The two columns written in one stroke (resume matches the hash against the text); everything else on the row untouched (same family as updateRunUsage).
    r.scriptText = scriptText;
    r.scriptHash = scriptHash;
  }

  putActor(record: ActorRecord): void {
    const bucket = this.requireActorBucket(record.runId);
    bucket.set(key(record.siteId, record.ordinal), clone(record));
  }

  getActor(runId: string, siteId: string, ordinal: number): ActorRecord | undefined {
    const a = this.actors.get(runId)?.get(key(siteId, ordinal));
    return a === undefined ? undefined : clone(a);
  }

  listActors(runId: string, opts: ListActorsOptions): ActorRecord[] {
    const bucket = this.actors.get(runId);
    if (bucket === undefined) return [];
    const matched = [...bucket.values()].filter(
      (actor) => opts.name === undefined || actor.name === opts.name,
    );
    return matched.map((actor) => {
      const copy = clone(actor);
      if (!opts.withPersona) delete copy.persona;
      return copy;
    });
  }

  putNode(record: NodeRecord): void {
    const bucket = this.requireNodeBucket(record.runId);
    bucket.set(key(record.siteId, record.ordinal), clone(record));
  }

  getNode(
    runId: string,
    siteId: string,
    ordinal: number,
    opts?: GetNodeOptions,
  ): NodeRecord | undefined {
    const n = this.nodes.get(runId)?.get(key(siteId, ordinal));
    return n === undefined ? undefined : nodeCopy(n, opts?.withResult ?? true);
  }

  listNodes(runId: string, opts: ListNodesOptions): NodeRecord[] {
    const bucket = this.nodes.get(runId);
    if (bucket === undefined) return [];
    // Map iteration order = first-insertion order, the same semantics as the SQLite-side `order by id` (an upsert changes neither the id nor
    // its position in the Map).
    const kinds = opts.kinds;
    const matched = [...bucket.values()].filter(
      (node) => kinds === "all" || kinds.includes(node.kind),
    );
    const limited = opts.limit === undefined ? matched : matched.slice(0, Math.max(0, opts.limit));
    const budgeted =
      opts.maxResultBytes === undefined ? limited : withinBytes(limited, opts.maxResultBytes);
    return budgeted.map((node) => nodeCopy(node, opts.withResult));
  }

  countNodes(runId: string, kind: NodeKind): number {
    const bucket = this.nodes.get(runId);
    if (bucket === undefined) return 0;
    let count = 0;
    for (const node of bucket.values()) if (node.kind === kind) count += 1;
    return count;
  }

  sumResultBytes(runId: string, kind: NodeKind): number {
    const bucket = this.nodes.get(runId);
    if (bucket === undefined) return 0;
    let bytes = 0;
    for (const node of bucket.values()) if (node.kind === kind) bytes += resultBytes(node);
    return bytes;
  }

  appendEvent(runId: string, event: RunEvent): StoredEvent {
    // An orphan event (its run not yet createRun-ed) is a contract violation like putActor/putNode: silently creating a bucket
    // would write a batch of events forever attributable to no run; the SQLite side has the FK backstop, the in-memory side has this line.
    const list = this.events.get(runId);
    if (list === undefined) throw new Error(`journal: unknown run ${runId}`);
    // The append moment, same semantics as the SQLite-side `dwf_event.time_created` (the two implementations share one contract test): every
    // "how long ago" in the event log can only be computed from it; letting readers take Date.now() on the spot would mark a whole cold-replayed history as "just now".
    const stored: StoredEvent = {
      sequence: list.length,
      event: clone(event),
      timeCreated: Date.now(),
    };
    list.push(stored);
    return clone(stored);
  }

  listEvents(runId: string, opts: ListEventsOptions): StoredEvent[] {
    const list = this.events.get(runId);
    if (list === undefined) return [];
    // Report ranking counts across the **whole run** (independent of types / cursor / limit), so each report event is ranked on the unfiltered
    // sequence first, then filtered - the SQLite-side row_number() likewise opens before filtering.
    const reportLimit = opts.reportItems === "all" ? undefined : opts.reportItems.limit;
    const stripped = new Set<number>();
    if (reportLimit !== undefined) {
      let rank = 0;
      for (const stored of list) {
        if (stored.event.type !== "report") continue;
        rank += 1;
        if (rank > reportLimit) stripped.add(stored.sequence);
      }
    }
    // sequence and the array index are identical in the in-memory implementation (appendEvent assigns with list.length), yet comparison here is still by
    // sequence rather than by index offset: the cursor semantics is "strictly greater than that sequence", and the SQLite side is likewise
    // `where sequence > ?`. The two sides share one contract test, and the semantics must be verbatim identical.
    const types = opts.types;
    const after = opts.afterSequence;
    const filtered = list.filter(
      (e) =>
        (types === "all" || types.includes(e.event.type)) &&
        (after === undefined || e.sequence > after),
    );
    const limited =
      opts.limit === undefined ? filtered : filtered.slice(0, Math.max(0, opts.limit));
    return limited.map((stored) => {
      const copy = clone(stored);
      if (stripped.has(stored.sequence)) delete (copy.event as { item?: unknown }).item;
      return copy;
    });
  }

  private requireActorBucket(runId: string): Map<string, ActorRecord> {
    const bucket = this.actors.get(runId);
    if (bucket === undefined) throw new Error(`journal: unknown run ${runId}`);
    return bucket;
  }

  private requireNodeBucket(runId: string): Map<string, NodeRecord> {
    const bucket = this.nodes.get(runId);
    if (bucket === undefined) throw new Error(`journal: unknown run ${runId}`);
    return bucket;
  }
}

/**
 * The UTF-8 serialized byte count of one row `result`, the same ruler as the SQLite-side `octet_length(result_json)`
 * (`result_json` being `JSON.stringify(result)`). Rows without results count 0.
 */
function resultBytes(node: NodeRecord): number {
  if (node.result === undefined) return 0;
  const text = JSON.stringify(node.result);
  return text === undefined ? 0 : new TextEncoder().encode(text).length;
}

/** The `maxResultBytes` prefix rule: truncates when one more row would exceed the bound, the first row always carried (same as the SQLite side). */
function withinBytes(nodes: readonly NodeRecord[], maxResultBytes: number): NodeRecord[] {
  const kept: NodeRecord[] = [];
  let total = 0;
  for (const node of nodes) {
    const bytes = resultBytes(node);
    if (kept.length > 0 && total + bytes > maxResultBytes) break;
    kept.push(node);
    total += bytes;
  }
  return kept;
}
