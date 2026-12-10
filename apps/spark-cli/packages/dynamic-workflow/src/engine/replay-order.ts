/**
 * The replay **settle-order gate** (docs/execution-engine.md "Replaying the settle order").
 *
 * A site ordinal is a counter at call arrival, so every journal call a branch makes **after** an await,
 * numbered by the fan-out completion order, not the script initiation order. That order is wall-clock, and nothing in the node rows
 * can reproduce it: releasing cached settlements in admission order, the replayed `Promise.all` runs the continuations in array order, and the first
 * `report` after the join then gets the ordinal the journal gave "the branch that finished first", and the run dies in its own defensive check
 * (`InputHashMismatch`), with a pure script fingered as nondeterministic. Live run 2026-09-17: five parallel research branches,
 * completion order 1, 4, 2, 5, 3; resume blew up on report#2@2.
 *
 * So resume replays the **scheduling**, not only the answers: this gate holds the first-born settle order, and a cache-hit settlement suspends
 * at its release point until every entry before it has been released. Instances outside the order table pass straight through - the gate only constrains
 * those it has evidence of, so it degrades to the original behavior on old journals (events predating this rule) and can never deadlock a run it knows nothing about.
 */

import { isArtifactPresetOp } from "../facade/registry.js";
import { NODE_KINDS, type RunEventType } from "./journal-read-types.js";
import type { InstanceRef, JournalStorePort, NodeKind, NodeRecord, RunEvent } from "./types.js";
import { refToString } from "./types.js";

/**
 * The node kinds that always resolve a promise at replay: everything except `report` (void) and `artifact` (depends on the member family,
 * see {@link claimsOnReplay}). Derived from {@link NODE_KINDS}: a newly added kind is counted in by default.
 */
export const REPLAY_WORK_KINDS: readonly NodeKind[] = NODE_KINDS.filter(
  (kind) => kind !== "report" && kind !== "artifact",
);

/** The settle order only looks at these three event kinds ({@link settledInstanceKey}); no other event needs reading out. */
const SETTLE_EVENT_TYPES: readonly RunEventType[] = [
  "node-settled",
  "artifact-published",
  "artifact-failed",
];

/**
 * The node rows the settle order needs: work rows **without results** (only kind / status / coordinates are read), artifact rows with results (the member family lives on
 * `result.kind`, and artifact rows are bounded: 32 ids x 16 versions per id). Report rows are never read out - they never claim
 * the gate, and a run can have 65,536 of them (docs/execution-engine.md "Reading the journal").
 */
export function readReplayRows(
  journal: JournalStorePort,
  runId: string,
): { workRows: NodeRecord[]; artifactRows: NodeRecord[] } {
  return {
    workRows: journal.listNodes(runId, { kinds: REPLAY_WORK_KINDS, withResult: false }),
    artifactRows: journal.listNodes(runId, { kinds: ["artifact"], withResult: true }),
  };
}

export class ReplaySettleOrder {
  /** Instance key -> its position in the first-born settle order. */
  private readonly position: ReadonlyMap<string, number>;
  /** Released up to which position (the cursor of the order table). */
  private cursor = 0;
  /** Release actions that arrived and are waiting for their own position. */
  private readonly parked = new Map<string, () => void>();
  /** Release actions whose turn came, queued on a microtask awaiting delivery (FIFO, see {@link enqueue}). */
  private queue: Array<() => void> = [];
  private flushing = false;
  /** The gate opens permanently after the run settles (see {@link open}). */
  private opened = false;

  constructor(private readonly order: readonly string[] = []) {
    const position = new Map<string, number>();
    order.forEach((key, index) => position.set(key, index));
    this.position = position;
  }

  static empty(): ReplaySettleOrder {
    return new ReplaySettleOrder([]);
  }

  /** The first-born settle order (for diagnostics and tests). */
  recorded(): readonly string[] {
    return this.order;
  }

  /**
   * Releases one replay hit subject to the order. Executes immediately when the instance is not in the table (a brand-new call, an old journal), the gate is open,
   * or its position has already been passed; otherwise suspends until its turn.
   */
  hold(instance: InstanceRef, release: () => void): void {
    const key = refToString(instance);
    const at = this.position.get(key);
    if (this.opened || at === undefined || at < this.cursor) {
      release();
      return;
    }
    this.parked.set(key, release);
    this.pump();
  }

  /**
   * Delivery always lands later than **the call that produced this promise**: the release action enqueues first and executes a microtask later.
   *
   * Without that hop the order inverts: inside `Promise.all` every branch initiates its call in the same synchronous slice,
   * and the queue-head release would happen **synchronously inside its own `ask()`** - its `await` not yet attached then, so
   * its continuation would queue behind the one "attached earlier and just resolved by this pump". The microtask hop lets every `await`
   * attach first, so delivery order equals release order. This is not a clock: the hop is one deterministic step and the queue is FIFO.
   */
  private enqueue(release: () => void): void {
    this.queue.push(release);
    if (this.flushing) return;
    this.flushing = true;
    queueMicrotask(() => this.flush());
  }

  /** Runs the queued deliveries to completion in FIFO order (an empty queue is a no-op, so repeated calls are safe). */
  private flush(): void {
    this.flushing = false;
    const batch = this.queue;
    this.queue = [];
    for (const release of batch) release();
  }

  /**
   * Run settled: the gate opens permanently, the suspended release in recorded order.
   *
   * Not releasing leaves the script-side promises never resolving - in the harness the sandbox shuts down right away, but in assemblies
   * running the script in-process (engine tests, `EvalWorkflowSnippet`) that is a hang. Releasing after settlement is safe:
   * the engine is markSettled and every host path starts with `isRunSettled()`.
   */
  open(): void {
    if (this.opened) return;
    this.opened = true;
    // The queued release first in order: the settlement path calls this method **before** `run-settled`, synchronously draining this batch,
    // so no hit event lands behind that terminal event. Every suspended item await is long attached by now; no further hop needed.
    this.flush();
    for (let i = this.cursor; i < this.order.length; i++) {
      const key = this.order[i];
      if (key === undefined) continue;
      const release = this.parked.get(key);
      if (release === undefined) continue;
      this.parked.delete(key);
      release();
    }
    this.cursor = this.order.length;
    // Keys outside the order table never enter parked, so this round is theoretically empty; clear defensively anyway, never leaving a promise nobody resolves.
    const leftovers = [...this.parked.values()];
    this.parked.clear();
    for (const release of leftovers) release();
  }

  /** The cursor walks as far as it can: the queue head released once arrived, then look at the next position. */
  private pump(): void {
    while (this.cursor < this.order.length) {
      const key = this.order[this.cursor];
      if (key === undefined) break;
      const release = this.parked.get(key);
      if (release === undefined) break;
      this.parked.delete(key);
      this.cursor++;
      this.enqueue(release);
    }
  }
}

/**
 * Restores the first-born settle order from the run own event log.
 *
 * The source of truth is the events, not a new column: the settle order is **already** recorded entry by entry in `dwf_event`, written in the same
 * persist as the journal row; reading it back needs no migration and makes journals run before this rule immediately resumable (of 258 runs
 * in the local database, 54 sit in exactly this shape). `recoverImportClosure` already walked the same path (restoring the closure judgment
 * from event order with zero schema change).
 *
 * Only **each instance first** settlement is kept: a replay lifetime re-emits cached events in the order this gate released them, so taking the first
 * is stable across lifetimes - the third lifetime still restores the same table.
 *
 * The table keeps only "terminal rows that resolve a promise at replay": `report` is void and preset artifact declarations are synchronous, both
 * never coming to claim, and keeping them would jam the cursor; rows still `running` are treated as re-running live and do not claim either.
 */
export function recoverSettleOrder(
  journal: JournalStorePort,
  runId: string,
  /** The node rows already read (the engine resume branch reads them once anyway; passing them in saves a second read). */
  nodes: readonly NodeRecord[] = Object.values(readReplayRows(journal, runId)).flat(),
): ReplaySettleOrder {
  const claimable = new Set<string>();
  for (const node of nodes) {
    if (node.status !== "completed" && node.status !== "failed") continue;
    if (!claimsOnReplay(node)) continue;
    claimable.add(refToString(node));
  }
  if (claimable.size === 0) return ReplaySettleOrder.empty();

  const order: string[] = [];
  const seen = new Set<string>();
  for (const { event } of journal.listEvents(runId, {
    types: SETTLE_EVENT_TYPES,
    reportItems: { limit: 0 },
  })) {
    const key = settledInstanceKey(event);
    if (key === undefined || seen.has(key) || !claimable.has(key)) continue;
    seen.add(key);
    order.push(key);
  }
  return new ReplaySettleOrder(order);
}

/** Settle event -> the instance key it settles; undefined for a non-settle event. */
function settledInstanceKey(event: RunEvent): string | undefined {
  if (
    event.type === "node-settled" ||
    event.type === "artifact-published" ||
    event.type === "artifact-failed"
  ) {
    return refToString(event.instance);
  }
  return undefined;
}

/**
 * Whether this row resolves a script-awaitable promise at replay.
 * ask / world nodes do; `report` does not (void); artifact rows depend on the member family - content members are effects (async),
 * preset declarations synchronous, and only the former come to claim the gate. A failed artifact row can only come from a content member (declarations have no rejection channel).
 */
function claimsOnReplay(node: NodeRecord): boolean {
  if (node.kind === "report") return false;
  if (node.kind !== "artifact") return true;
  if (node.status === "failed") return true;
  const kind = (node.result as { kind?: unknown } | undefined)?.kind;
  return typeof kind === "string" && !isArtifactPresetOp(kind);
}

/**
 * Resolves one replay hit subject to the order gate: executes `settle` when its turn comes and resolves / rejects by its result.
 * The promise path is given here (world nodes and content artifacts); ask release is callback-based anyway, use {@link ReplaySettleOrder.hold} directly.
 */
export function heldResolution<T>(
  hold: (instance: InstanceRef, release: () => void) => void,
  instance: InstanceRef,
  settle: () => T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    hold(instance, () => {
      try {
        resolve(settle());
      } catch (cause) {
        reject(cause);
      }
    });
  });
}
