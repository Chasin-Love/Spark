/**
 * engine.ts hit the oxlint max-lines limit (400 lines); the explicit seam of the engine private state is split into this file;
 * the public surface is still exported from engine.ts.
 *
 * Several method groups of WorkflowEngine (user-facing artifacts, report, world nodes and the import cache, run settlement) are split into free
 * functions in sibling modules (engine-artifacts.ts / engine-report.ts / engine-world.ts / engine-settlement.ts).
 * They hold no state of their own, reading and writing the engine private fields through this seam: the seam is assembled by the engine in its constructor with arrow closures,
 * the fields themselves stay private, so the engine public surface changes zero; only a thin layer of delegate methods remains on the class.
 *
 * Mutable scalars (the report count, the import gate) are exposed as "a read method + a one-way write method", not getter/setter - there is only
 * one way to write (the count only grows, the gate only closes), and the seam surface says exactly that.
 */

import type { ImportedWorldQueue } from "./imported-cache.js";
import type { ArtifactOp } from "../facade/registry.js";
import type {
  ImportedRunCache,
  InstanceRef,
  JournalStorePort,
  RunEvent,
  RunStopReason,
  WorkflowDriver,
  WorkflowError,
} from "./types.js";

/**
 * The final settlement of a run: `completed` (the script returned) /
 * `errored` (the script fault, not resumable) / `stopped` (stopped, always resumable; `error` present only for
 * `provider` / `interrupted`).
 */
export type RunSettlement =
  | { status: "completed"; artifact: unknown }
  | { status: "errored"; error: WorkflowError }
  | { status: "stopped"; reason: RunStopReason; supersededBy?: string; error?: WorkflowError };

/**
 * The state of one user-facing artifact id within this run: which member kind it belongs to, how many versions succeeded, (presets only) its
 * canonicalized spec. All three derive from journal rows, so resume rebuilds the same table that live bookkeeping maintains.
 */
export interface ArtifactIdState {
  kind: ArtifactOp;
  /** The count of successful versions (+1 per successful publish of a content member; a preset declaration is always 1). */
  versions: number;
  /** The canonicalJson of a preset spec (the idempotence judgment of duplicate declarations compares by it). Absent for content members. */
  spec?: string;
  /** This id is the run deliverable (primary). At most one id per run carries it; rebuilt from completed rows. */
  primary?: true;
}

/** The seam of the engine private state: the free functions in the sibling modules read and write the WorkflowEngine private fields through it. */
/**
 * The run-level report count: the number of items plus the sum of their UTF-8 serialized bytes (`JSON.stringify(item)`, the
 * same ruler as the bytes persisted in `result_json`, so `sumResultBytes` restores it verbatim at resume).
 */
export interface ReportTally {
  count: number;
  bytes: number;
}

export interface EngineState {
  readonly runId: string;
  readonly driver: WorkflowDriver;
  readonly journal: JournalStorePort;
  /**
   * The state of each **user-facing artifact** id of this run. Rebuilt at resume from the journal
   * `kind: "artifact"` rows, maintained in memory thereafter - the cap and the version number are run-level facts, continuous across resumes.
   *
   * Note on terminology: artifact = the user-facing product, not `RunSettlement.artifact` (the top-level return value).
   */
  readonly artifacts: Map<string, ArtifactIdState>;
  /** The amend-resume import cache (plain data; absent means this is not a revision resumption). */
  readonly importedCache: ImportedRunCache | undefined;
  /** The consumption cursor of the world import queue (the nth occurrence pairs with the nth record). */
  readonly importedWorld: ImportedWorldQueue;

  isRunSettled(): boolean;
  /** The error to reject / throw with once the run has settled. */
  runError(): WorkflowError;
  /** A run-level failure (first-wins; see settleFailed of engine-settlement.ts). */
  failRun(error: WorkflowError): void;
  /** Events both land in the journal and fan out (Boundary C); the birth phase is backfilled in the engine funnel. */
  record(event: RunEvent): void;
  /** The only minting point of site ordinals. */
  nextOrdinal(siteId: string): number;
  /**
   * Releases one hit subject to the replay settle order (docs/execution-engine.md "Replaying the settle order").
   * Not a resume, or the instance absent from the order table: `release` executes immediately.
   */
  holdForReplay(instance: InstanceRef, release: () => void): void;

  /** The report count and item byte count this run has published (the counters of the two REPORT_CAPS run-level caps, continuous across resumes). */
  reportTally(): ReportTally;
  /** One report passed the cap check and is about to persist: count +1, bytes plus the serialized byte count of this item. */
  countReport(bytes: number): void;

  /** Whether the import cache has closed. */
  importClosed(): boolean;
  /** Closes the gate (never reopens). */
  closeImport(): void;

  /** Marks the run settled; with a failure, also records the run-level failure reason (for runError reuse). */
  markSettled(failure?: WorkflowError): void;
  /** Aborts all in-flight asks (delegated to the scheduler). */
  abortInFlight(error: WorkflowError, emitCancelled: boolean): void;
  /** Resolves `engine.settled`. */
  resolveSettled(settlement: RunSettlement): void;
}
