/**
 * scheduler.ts hit the oxlint max-lines limit (400 lines), so the scheduler internal types (Deferred /
 * AskNode / Actor) and the engine-injected dependency surface SchedulerHost split into this file; the public surface is still exported from scheduler.ts
 * (SchedulerHost is re-exported in place there, and the engine.ts import path is unchanged).
 *
 * Its own file for more than line count: the free functions in scheduler-submit.ts also need AskNode / SchedulerHost;
 * importing from here, neither side has to import the scheduler body back.
 */

import type { ImportedActorState } from "./imported-cache.js";
import type {
  ActorId,
  ActorRef,
  AskSpec,
  AskStats,
  Caps,
  InstanceRef,
  PersonaSpec,
  RunEvent,
  SessionRef,
  ValidateFn,
  WorkflowDriver,
  WorkflowError,
} from "./types.js";

/** An externally settleable promise. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The dependency surface the engine injects into the scheduler. */
export interface SchedulerHost {
  readonly runId: string;
  /**
   * The concurrency upper bound of this run. **Read fresh before every dispatch**, not a copy taken at construction: `setMaxConcurrency`
   * replaces the whole caps the engine holds (docs/dynamic-workflow/concurrency.md "Two bounds on a run"),
   * and the scheduler dispatch criterion must see the new value. The engine side therefore implements this property as a getter.
   */
  readonly caps: Caps;
  readonly driver: WorkflowDriver;
  readonly validate: ValidateFn;
  /** Allocates the next execution ordinal of a site (one shared counter set with world-read/actor). */
  nextOrdinal(siteId: string): number;
  /**
   * Releases one hit subject to the replay settle order (docs/execution-engine.md "Replaying the settle order").
   * Not a resume, or the instance absent from the order table: `release` executes immediately.
   */
  holdForReplay(instance: InstanceRef, release: () => void): void;
  /** An event both persisted into the journal and fanned out (Boundary C). */
  record(event: RunEvent): void;
  isRunSettled(): boolean;
  /** The error used to reject once the run has settled. */
  runError(): WorkflowError;
  /** A run-level failure. */
  failRun(error: WorkflowError): void;
  /**
   * Whether the import cache has closed (amend-resume). The engine closes the gate itself
   * (a driver reports askMutating, or a live world-run); the scheduler only reads this bit - an ask turning live by itself
   * does **not** close the gate: it has changed nothing yet.
   */
  importCacheClosed(): boolean;
  /** Whether this recorded row ran live before the crash (restored from events at resume; always false otherwise). */
  wasLiveBeforeResume(instance: InstanceRef): boolean;
  /**
   * Whether this recorded row was admitted **before** the import cache closed (restored by event order, see
   * recoverImportClosure of engine-world.ts). Continuing a predecessor in-flight ask needs it to restore precisely at resume; always false otherwise.
   */
  wasQueuedBeforeImportClose(instance: InstanceRef): boolean;
}

/** A live ask node (needing a real dispatch). */
export interface AskNode {
  instance: InstanceRef;
  actor: Actor;
  actorSeq: number;
  instructions: string;
  hash: string;
  spec: AskSpec;
  deferred: Deferred<unknown>;
  repairsRemaining: number;
  nudgesRemaining: number;
  settled: boolean;
  dispatched: boolean;
  lastStats?: AskStats;
  /**
   * The instruction head computed at admission (the first N characters of {@link AskNode.instructions}). Stored on the node rather than computed
   * in two places: `node-queued` and `node-dispatched` must carry the **same** string (dispatch repeats the birth facts,
   * see `node-dispatched` of types.ts); storing it is guaranteed by construction instead of keeping two call sites in sync.
   */
  instructionsHead?: string;
}

/** The actor runtime state the scheduler maintains. */
export interface Actor {
  ref: ActorRef;
  id: ActorId;
  persona: PersonaSpec;
  name?: string;
  /** The ask-node count of this actor already recorded in the journal - at replay, a live node must wait for all of them to be admitted before release. */
  recordedCount: number;
  /** The next actorSeq awaiting admission. */
  nextAdmitSeq: number;
  /** Recorded-node release actions that arrived but are not yet admitted, parked by actorSeq (the hold rule). */
  pendingRecorded: Map<number, () => void>;
  /** Live-node release actions that arrived but wait for recorded nodes to drain, in arrival order. */
  pendingLive: Array<() => void>;
  /** Live nodes admitted and awaiting dispatch (FIFO = admission order). */
  liveQueue: AskNode[];
  /** Live nodes executing (actor-serial, at most one). */
  current?: AskNode;
  /** Session lazily created, its promise cached (once per actor). */
  sessionPromise?: Promise<SessionRef>;
  session?: SessionRef;
  /**
   * The amend-resume import-consumption state (attached by the engine in createActor after matching by name + persona, see
   * `matchImportedActor` of imported-cache.ts). Absent means this actor reruns from scratch.
   */
  imported?: ImportedActorState;
}
