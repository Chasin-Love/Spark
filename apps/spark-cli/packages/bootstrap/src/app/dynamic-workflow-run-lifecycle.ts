// ============================================================
// Dynamic Workflow Run: the lifecycle bookkeeping of runs this session owns (settlement / close / close gate / foreign terminal-row marking)
// ============================================================
// Split reason: dynamic-workflow-run-service.ts hit the oxlint max-lines cap (400 lines); the stretch of lifecycle from settlement to
// close moved into this file - the settlement bookkeeping (terminal state into entries, failure normalization, residency registration, settlement notification, terminal
// entry eviction) and the service-side close and foreign-terminal-row check closures.
// They only borrow the service registry and journal, handed in through narrow deps; invariants 6 and 7 of the service file header remain their spec.

import type { Logger } from "@spark/contracts";
import type { JournalStorePort, RunSettlement } from "@spark/dynamic-workflow";
import {
  TERMINAL_RUN_STATUSES,
  type RunRegistryEntry,
} from "./dynamic-workflow-run-observation.js";

/** The retention count of terminal runs in the in-memory registry (artifacts live only in the settlement; the journal does not store script return values). */
const TERMINAL_REGISTRY_LIMIT = 32;

/** The notification after a run settles; `liveRunCount` is the number of runs still in flight under this service at the notification moment. */
export interface DynamicWorkflowRunSettledNotice {
  runId: string;
  liveRunCount: number;
}

interface RunServiceLifecycleDeps {
  /** Read-only `getRun`: judging a foreign terminal row needs the status on the row. */
  journal: Pick<JournalStorePort, "getRun">;
  logger?: Logger;
  parentSessionId: string;
  /** See the service `DynamicWorkflowRunServiceDeps.registerResidencyBlockingWork` (invariant 6). */
  registerResidencyBlockingWork?: (work: Promise<unknown>) => void;
  /** The service registry itself (not a snapshot): evict old terminal entries on settlement, enumerate in-flight entries on close, set the flag when marking. */
  runs: Map<string, RunRegistryEntry>;
}

interface RunServiceLifecycle {
  /** The number of runs not yet settled right now (registry entries with `terminal === undefined`). */
  countLiveRuns(): number;
  /** Subscribe to settlement notifications (sent after the bookkeeping; a throwing listener is only logged). Returns the unsubscribe function. */
  subscribeRunSettled(listener: (notice: DynamicWorkflowRunSettledNotice) => void): () => void;
  /** The settlement bookkeeping (shared by submit / amend / resume): terminal state into the entry, failure normalization, residency registration. Never rejects. */
  trackSettlement(
    runId: string,
    entry: RunRegistryEntry,
    launched: Promise<RunSettlement>,
  ): Promise<RunSettlement>;
  /** See the close note of {@link createRunServiceLifecycle}. Idempotent. */
  close(): Promise<void>;
  /** A launch after close is a wiring error: throw, instead of adding a member to the contracts refusal enum. */
  assertOpen(): void;
  trackOperation<T>(operation: () => Promise<T>): Promise<T>;
  /** A terminal row appearing under a live entry -> foreign write; one warn per entry. */
  noteForeignTerminalRow(runId: string): void;
}

/**
 * Close (service file-header invariant 7).
 *
 * The engine is a closure of this App (actor runtimes, the event chain, cancellation controllers, settlement
 * promises all live here); once the App closes it has no host, yet the journal rows would stay at running - the next activation could only
 * guess via orphan convergence. So closing **actively stops**: abort every in-flight entry with `"interrupted"`, the harness normalizes
 * into `engine.stop("interrupted", Interrupted)`, and the engine itself writes the row as a resumable stopped.
 *
 * Wait without timeout: the harness settles synchronously on stop, and "waiting for the predecessor own settlement promise" is exactly
 * the discipline amend already uses (never substituting a timer for state). The settlement promise never rejects (see {@link RunServiceLifecycle.trackSettlement}).
 */
export function createRunServiceLifecycle(deps: RunServiceLifecycleDeps): RunServiceLifecycle {
  const { runs } = deps;
  const terminalOrder: string[] = [];
  const cleanup = new Set<Promise<void>>();
  const unreleased = new Set<RunRegistryEntry>();
  const operations = new Set<Promise<unknown>>();
  const settledListeners = new Set<(notice: DynamicWorkflowRunSettledNotice) => void>();
  const countLiveRuns = (): number => {
    let live = 0;
    for (const entry of runs.values()) if (entry.terminal === undefined) live += 1;
    return live;
  };
  // The settlement notification is sent **after** the bookkeeping: the counts a listener (the host registry security boundary) reads must already exclude this run.
  const notifySettled = (runId: string): void => {
    if (settledListeners.size === 0) return;
    const notice: DynamicWorkflowRunSettledNotice = { runId, liveRunCount: countLiveRuns() };
    for (const listener of settledListeners) {
      try {
        listener(notice);
      } catch (error: unknown) {
        deps.logger?.warn?.("Dynamic workflow run settled listener threw", {
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "dynamic_workflow.run.settled_listener_failed",
          module: "bootstrap.app",
          runId,
        });
      }
    }
  };
  const subscribeRunSettled = (
    listener: (notice: DynamicWorkflowRunSettledNotice) => void,
  ): (() => void) => {
    settledListeners.add(listener);
    return () => {
      settledListeners.delete(listener);
    };
  };

  const rememberTerminal = (runId: string): void => {
    terminalOrder.push(runId);
    while (terminalOrder.length > TERMINAL_REGISTRY_LIMIT) {
      const evicted = terminalOrder.shift();
      if (evicted !== undefined && runs.get(evicted)?.terminal !== undefined) runs.delete(evicted);
    }
  };

  /**
   * The settlement bookkeeping (shared by submit and resume): terminal state into the entry, failure normalization.
   * Failures outside the harness (engine construction throwing, etc.) normalize into an errored terminal state: never coded as stopped - the two differ
   * in journal semantics and resume UX (stopped is resumable, errored can only be amended).
   */
  const trackSettlement = (
    runId: string,
    entry: RunRegistryEntry,
    launched: Promise<RunSettlement>,
  ): Promise<RunSettlement> => {
    const settlement = launched.then(
      (result) => {
        entry.terminal = result;
        entry.completedAt = new Date();
        rememberTerminal(runId);
        notifySettled(runId);
        return result;
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        deps.logger?.warn?.("Dynamic workflow run failed before settling", {
          errorMessage: message,
          event: "dynamic_workflow.run.start_failed",
          module: "bootstrap.app",
          runId,
        });
        entry.completedAt = new Date();
        const result: RunSettlement = {
          status: "errored",
          error: error instanceof Error ? (error as never) : (new Error(message) as never),
        };
        entry.terminal = result;
        rememberTerminal(runId);
        notifySettled(runId);
        return result;
      },
    );
    // Service file-header invariant 6: all three entries (submit / amend / resume) share this one registration point, and it must register in the
    // same synchronous slice as launch - one microtask late, and a residency rebalance can land between start and registration. What registers is the **post-settlement**
    // promise (`settlement` never rejects, the bookkeeping already done); the count releases with its finally.
    // run terminal and actor drain differ; uncompleted cleanup stays registered independently and must not be evicted with the terminal registry.
    const released = settlement.then(() => entry.quiescence?.drain());
    unreleased.add(entry);
    cleanup.add(released);
    void released.then(
      () => {
        cleanup.delete(released);
        unreleased.delete(entry);
      },
      () => {
        cleanup.delete(released);
      },
    );
    deps.registerResidencyBlockingWork?.(released.catch(() => undefined));
    return settlement;
  };

  let closed = false;
  let closePromise: Promise<void> | undefined;
  const close = (): Promise<void> => {
    // Idempotent + **synchronous** set: `closed` must be true within this synchronous slice, otherwise a launch arriving during close
    // slips in and creates an engine nobody owns.
    closePromise ??= (async () => {
      closed = true;
      const live = [...deps.runs.values()].filter((entry) => entry.terminal === undefined);
      deps.logger?.info?.("Dynamic workflow run service closing", {
        event: "dynamic_workflow.service.closing",
        liveRunCount: live.length,
        module: "bootstrap.app",
        parentSessionId: deps.parentSessionId,
      });
      for (const entry of live) entry.controller.abort("interrupted");
      while (operations.size) await Promise.allSettled(operations);
      await Promise.all(live.map((entry) => entry.settlement));
      while (cleanup.size > 0) await Promise.allSettled(cleanup);
      const results = await Promise.allSettled(
        [...unreleased].map(async (entry) => {
          await entry.quiescence?.drain();
          unreleased.delete(entry);
        }),
      );
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length) throw new AggregateError(errors, "Workflow actor cleanup failed");
      deps.logger?.info?.("Dynamic workflow run service closed", {
        event: "dynamic_workflow.service.closed",
        module: "bootstrap.app",
        parentSessionId: deps.parentSessionId,
        stoppedRunCount: live.length,
      });
    })().catch((error) => {
      // The actors whose release failed; a rejected flight must not be treated as a permanent close result.
      closePromise = undefined;
      throw error;
    });
    return closePromise;
  };

  /**
   * A launch after close is a **wiring error**, not a business refusal: the residency-pool close gate already blocked the command face, and reaching
   * here means somebody bypassed it. So throw, instead of adding a member to the contracts refusal enum - that would make every caller
   * handle a branch that never occurs in normal operation.
   */
  const assertOpen = (): void => {
    if (closed) {
      throw new Error(
        "dynamic workflow run service is closed; a launch after App close is a wiring fault",
      );
    }
  };

  /**
   * A terminal row appearing under a live entry -> foreign write; one warn per entry.
   *
   * A second desktop instance cold-recovered the same session, and its orphan convergence wrote the runs
   * this process is still running as terminal rows. The read face already ignores it by the live entry of {@link RunRegistryEntry}
   * (observation synthesizeRunStatus), but the fact itself must be marked - otherwise "two instances stepping on each other" can only
   * be guessed after the fact.
   *
   * Once per entry: the tracker polls `getTask` every second, and without the mark that is the same warn every second. When the mark is unset,
   * one extra `getRun` read (an indexed single-row query); once set, even that read is saved.
   */
  const noteForeignTerminalRow = (runId: string): void => {
    const entry = deps.runs.get(runId);
    if (entry === undefined || entry.terminal !== undefined || entry.foreignTerminalLogged) return;
    const record = deps.journal.getRun(runId);
    if (record === undefined || !TERMINAL_RUN_STATUSES.has(record.status)) return;
    entry.foreignTerminalLogged = true;
    deps.logger?.warn?.("Dynamic workflow run has a foreign terminal row under a live engine", {
      event: "dynamic_workflow.run.foreign_terminal_row",
      journalStatus: record.status,
      module: "bootstrap.app",
      runId,
      ...(record.stopReason === undefined ? {} : { stopReason: record.stopReason }),
    });
  };

  return {
    countLiveRuns,
    subscribeRunSettled,
    trackSettlement,
    close,
    assertOpen,
    trackOperation<T>(operation: () => Promise<T>): Promise<T> {
      assertOpen();
      const work = operation();
      operations.add(work);
      void work.then(
        () => operations.delete(work),
        () => operations.delete(work),
      );
      return work;
    },
    noteForeignTerminalRow,
  };
}
