// ============================================================
// AgentRuntime-backed WorkflowDriver: session release and the quiescence ledger on dispose
// ============================================================
// The two things share one module because they are two faces of the same moment: dispose does **not** wait for in-flight turns, and the quiescence ledger is
// kept precisely for that. The release orchestration ({@link releaseActorSessions}) incidentally registers "is any turn still writing right now"
// into the ledger - there is no second observation point between the two.
//
// See the "Amend-resume" section in apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md,
// the rows "What is imported" and "Tool contract and refusals".
//
// Why this ledger is needed: amending an **in-flight** predecessor first aborts it, then awaits its own settlement promise,
// then counts the predecessor session messages and takes that count as the "continuation position" (`inFlight.messageBoundary`). But
// `dispose()` is synchronous - for a session with an in-flight turn it only hangs a `state.turn.then(close, close)`,
// it does not wait; and the engine settles immediately after `cancelAsk` aborts the turn. So "the settlement promise resolved" does not imply
// "the aborted turn has finished writing its tail": the count taken at that moment can be one message short, or catch a message whose parts
// have not all landed. Finished prefixes are unaffected - their boundaries were journaled when the ask settled.
//
// So at the moment of dispose the driver records every session turn still in flight into this ledger, and amend then asks once
// "which sessions have gone quiet", talking continuation only for the quiet ones.
//
// **This is not masking a race with a timeout**: a session still unlanded at the deadline is not "treated as quiet and used" - it simply does not get
// `inFlight`, which is the behavior from before this feature (the whole in-flight transcript dropped, the ask reopened from the full prefix). We would rather lose
// one optimization than truncate a transcript by a count that is still moving.
//
// ——————————————————————————————————————————————————————————————
// The one thing this gate **cannot** close (verified 2026-09-19, adjudicated and accepted)
// ——————————————————————————————————————————————————————————————
// The core turn main line is fully awaited: on abort it awaits `abandon("cancelled")`
// (core/src/runtime/methods/turn-model-step.ts:365), `persistCancelledStreamSnapshot` (same file :372)
// and `persistAssistantMessage` (same file :405) in order, so the "turn landed" this gate waits for does imply those steps finished.
//
// What leaks outside is the **parts of streaming tools**, along two paths, both unrelated to message count:
//   1. The `throwIfTurnAborted` at :633 of the same file sits **outside** the try/catch running `abandon()` (`drain()` at :646),
//      so an abort arriving in the "stream ended -> drain" window bypasses abandon and leaves the in-flight streaming-tool handle outside;
//   2. `abandon()` itself waits only 250ms (core/src/runtime/methods/streaming-tool-coordinator.ts:38, :121).
// Both let an already-persisted assistant message **grow one more part** after this gate lets through
// (the pending part at :253 and the running part at :294 of the same file). It cannot be waited for: those handles are already decoupled
// from the promise we await. Session closing now additionally waits on the tool-execution ledger via runtime.closeOwnedWork;
// the amend count optimization still waits only on turns and does not mix resource cleanup into its bounded query.
//
// Why this is acceptable: **the count is taken at amend time; the messages are copied at the successor sub-agent first dispatch**
// (seedActorTranscript in workflow-actor-transcript.ts reads parts together with `messageCount`).
// A part landing in between is copied verbatim; what is truly lost is only a part "still absent at the moment of copying". Both shapes
// rehydrate normally (core/src/agent/session-history-hydrator.ts):
//   - The part is present but stuck at pending / running: the hydrator branches only on `completed` and `error`, everything else
//     lands on the `INTERRUPTED_TOOL_RESULT` at :189, so pending and running walk the same path;
//   - The part is absent entirely: the assistant tool call is taken from the parts **present** (`addAssistant` at :173 of the same file),
//     so no `tool_use` without a result appears out of nowhere; and an assistant message with neither text, reasoning, tool parts,
//     nor a token baseline is skipped whole (same file :162), leaving no empty message either.
// Neither shape produces history the provider would call illegal (no tool_use missing its tool_result, no empty
// assistant). Also the three part states are **upserts on the same part id** (`savePart` in adapters
// storage/session-store/repositories/messages.ts, `on conflict(id) do update`),
// not appends, so a late part does not change the message count and cannot move any boundary.
//
// The true fix for path 1 lives in core (move that `throwIfTurnAborted` into the abandon protection zone), not in this file.

import type { WorkflowClock } from "./workflow-driver-concurrency.js";
import { defaultSchedule } from "./workflow-driver-helpers.js";
import type { AgentRuntimeWorkflowDriverDeps, SessionState } from "./workflow-driver-types.js";

/**
 * The bound on waiting for an aborted turn to finish writing its tail.
 *
 * The value rationale: what it waits for is an **already aborted** turn walking the few awaited core-side persistence steps
 * (abandon -> cancel snapshot -> assistant message) - a millisecond-scale wrap-up, not a model request. 5 seconds leaves ample
 * room for a slow disk and one retry, without making "amend an in-flight run" noticeably slower - and overruns only cost
 * one continuation, not a failure.
 */
export const AMEND_TRANSCRIPT_QUIESCE_MS = 5_000;

/** The actor-session quiescence query face of one run. A driver-private capability, **not** on Boundary B `WorkflowDriver`. */
export interface ActorSessionQuiescence {
  /**
   * The ids of sessions already quiet right now (no turn still writing). Bounded waiting, see {@link AMEND_TRANSCRIPT_QUIESCE_MS}.
   *
   * "Not in the set" has two causes, and the caller treats both alike (no continuation): the session was still writing at the deadline, or this
   * driver does not know it at all - the latter appears only in the shape "the predecessor incarnation never built a session for that actor",
   * read conservatively as not quiet (the cost is one lost continuation; the reverse would truncate a transcript by a count nobody answers for).
   */
  quietSessions(): Promise<ReadonlySet<string>>;
  /** Closing must wait for full cleanup; it cannot be replaced by the bounded quiescence query of amend. */
  drain(): Promise<void>;
}

/** The driver-side write face: {@link ActorSessionQuiescence} plus a registration port at dispose. */
export interface ActorSessionQuiescenceLedger extends ActorSessionQuiescence {
  /**
   * Register a session with the wrap-up chain of the turn **right now** still in flight on it (`SessionState.turn`). Absent `pendingTurn`
   * means the session has no in-flight turn and counts as quiet immediately.
   *
   * Called once per session under `dispose()`: the one moment that "still sees every session and no new
   * turn will be started" (after dispose, `sessions` is cleared).
   */
  noteDisposed(sessionId: string, pendingTurn: Promise<unknown> | undefined): void;
  /** Register the actual release chain, so session closing can wait on it and receive cleanup failures. */
  trackRelease(work: Promise<unknown>, retry?: () => Promise<unknown>): void;
}

/**
 * Mint a session quiescence ledger. Pure memory, no I/O; the clock is injectable, so tests need not really sleep.
 *
 * Ownership: exactly one ledger per driver instance, living and dying with the driver. Deliberately **no** process-level registry - which run
 * a session belongs to is already said by driver ownership, and a second table would only raise "whom to trust when the two disagree".
 */
export function createActorSessionQuiescence(options?: {
  clock?: WorkflowClock;
  /** Defaults to {@link AMEND_TRANSCRIPT_QUIESCE_MS}. */
  quiesceMs?: number;
}): ActorSessionQuiescenceLedger {
  /** sessionId -> the turn still in flight at the dispose moment (`undefined` = no in-flight turn then). */
  const disposed = new Map<string, Promise<unknown> | undefined>();
  const schedule = options?.clock?.schedule ?? defaultSchedule;
  const quiesceMs = options?.quiesceMs ?? AMEND_TRANSCRIPT_QUIESCE_MS;

  const releases = new Set<Promise<unknown>>();
  const failed = new Map<Promise<unknown>, { error: unknown; retry?: () => Promise<unknown> }>();
  return {
    trackRelease(work, retry) {
      releases.add(work);
      void work.then(
        () => releases.delete(work),
        (error: unknown) => {
          releases.delete(work);
          failed.set(work, { error, retry });
        },
      );
    },
    async drain() {
      while (releases.size > 0) await Promise.allSettled(releases);
      // Retry only explicitly held idempotent release handles; failure history is not current resource state.
      const retries = [...failed.entries()];
      await Promise.all(
        retries.map(async ([work, failure]) => {
          if (!failure.retry) return;
          try {
            await failure.retry();
            failed.delete(work);
          } catch (error) {
            failure.error = error;
          }
        }),
      );
      if (failed.size) throw failed.values().next().value!.error;
    },
    noteDisposed(sessionId, pendingTurn) {
      disposed.set(sessionId, pendingTurn);
    },

    async quietSessions() {
      const quiet = new Set<string>();
      const waits: Promise<unknown>[] = [];
      for (const [sessionId, pending] of disposed) {
        if (pending === undefined) {
          quiet.add(sessionId);
          continue;
        }
        // The success or failure of the turn wrap-up chain is irrelevant to quiescence: resolve or reject, it will not write this session again.
        waits.push(
          pending.then(
            () => quiet.add(sessionId),
            () => quiet.add(sessionId),
          ),
        );
      }
      if (waits.length > 0) await settleWithin(Promise.all(waits), quiesceMs, schedule);
      // Snapshot before handing out: a session landing after the deadline still writes into `quiet`, but the caller must read
      // the facts "at the moment of asking" - a set that grows behind your back is far more dangerous than a conservative one.
      return new Set(quiet);
    },
  };
}

/**
 * The per-session release of dispose: unsubscribe activity observation, retract the backoff re-drive, **register quiescence**, then close after in-flight turns land.
 * actor runtime。
 *
 * runtime.close first cancels and awaits sub-agents, tools and auxiliary tasks, then releases node_repl and browser resources.
 * dispose still returns synchronously; close failures are logged and kept in the ledger; the App.close drain must receive failures.
 *
 * Registration uses the state.turn of this moment; dispose returns synchronously, and the real release Promise is left for the owner to drain.
 */
export function releaseActorSessions(
  deps: AgentRuntimeWorkflowDriverDeps,
  sessions: Iterable<SessionState>,
  ledger: ActorSessionQuiescenceLedger,
): Promise<void> {
  const releases: Promise<void>[] = [];
  for (const state of sessions) {
    state.modelActivity.unsubscribe();
    state.cancelRedrive?.();
    state.cancelRedrive = undefined;
    ledger.noteDisposed(state.sessionId, state.turn);
    // Close each actor admission and fire cancellation first, then wait; the first slow turn must not stop the other actors from stopping.
    state.runtime.beginShutdown?.();
    const owned = state.runtime.close();
    const release = (async () => {
      const results = await Promise.allSettled([state.turn, owned]);
      const ownedResult = results[1];
      if (ownedResult?.status === "rejected") throw ownedResult.reason;
    })();
    void release.catch((error: unknown) =>
      deps.logger?.warn?.("Workflow actor cleanup failed", {
        event: "dynamic_workflow.actor_runtime.close_failed",
        sessionId: state.sessionId,
        errorMessage: error instanceof Error ? error.message : String(error),
      }),
    );
    ledger.trackRelease(release, () => state.runtime.close());
    releases.push(release);
  }
  const completion = Promise.allSettled(releases).then((results) => {
    const failure = results.find((result) => result.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  });
  // Callers of synchronous dispose need not wait; failures stay in the ledger and App.close must consume them.
  void completion.catch(() => undefined);
  return completion;
}

/** Wait for `work` to land, at most `delayMs`. Returns at the deadline (never throws); the alarm is cancelled after either branch. */
async function settleWithin(
  work: Promise<unknown>,
  delayMs: number,
  schedule: (callback: () => void, delayMs: number) => () => void,
): Promise<void> {
  let cancel: (() => void) | undefined;
  const deadline = new Promise<void>((resolve) => {
    cancel = schedule(resolve, delayMs);
  });
  try {
    await Promise.race([work, deadline]);
  } finally {
    // When work lands first the alarm must be cancelled: an unfired setTimeout would drag CLI exit to the bound.
    cancel?.();
  }
}
