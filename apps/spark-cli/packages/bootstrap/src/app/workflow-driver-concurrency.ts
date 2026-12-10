// ============================================================
// The driver-side adaptive-concurrency half: per-actor admission + model-state observation + failure attribution
// ============================================================
// Split out of workflow-driver.ts:
// that file owns only "session and turn orchestration", while the three things here touch no turn orchestration - they only wrap the governor port into
// one actor `ModelRequestAdmission`, only read the actor-runtime session event stream, only watch the run-level success/retry rhythm
// (the stall clock). Model-failure attribution (the former modelFailureReasonOf)
// has moved to the adapters policy table (`inspectWorkflowModelFailure`): the runner and the driver read the same one.

import {
  SessionEventType,
  type ModelNetworkStatusEvent,
  type ModelRequestAdmission,
  type SessionEvent,
  type SessionId,
} from "@spark/contracts";
import type { AgentRuntime } from "@spark/core";
import type {
  AskLastTool,
  AskProgress,
  AskWaitInfo,
  InstanceRef,
  RunStallInfo,
} from "@spark/dynamic-workflow";
import { createActorToolActivity, type ActorToolCounts } from "./workflow-driver-tool-activity.js";
import {
  workflowConcurrencyKey,
  type WorkflowConcurrencyPort,
} from "./workflow-concurrency-governor.js";
import type { WorkflowRunSeatGate } from "./workflow-seat-gate.js";

/** The same discipline as the governor: these two retry kinds are not provider failures and are not worth a badge. */
const NON_FAILURE_RETRY_REASONS: ReadonlySet<string> = new Set([
  "reasoning_signature_repair",
  "auth_refresh",
]);

interface ActorModelActivityHandlers {
  /** The next model request of that ask is waiting: for a slot (`cause: "slot"`) or in backoff (`cause: "backoff"`). */
  onWaiting(info: AskWaitInfo): void;
  /** A model request of that ask truly went out (the first one, or the one after a stretch of waiting). */
  onExecuting(): void;
  /** Any model request of this actor (turn-side or tool-side) completed successfully - the zeroing signal of the run-level stall clock. */
  onRequestCompleted?(): void;
  /** The runner scheduled a retry (signature repair / auth refresh excepted) - the arming signal of the run-level stall clock. */
  onRetryScheduled?(reason: string): void;
  /**
   * The sub-agent of an in-flight ask is about to execute a workspace-rewriting tool (at most once per ask; the instance is resolved by this module from `live`,
   * not reported when not in flight). The engine accordingly closes the amend-resume import cache.
   */
  onMutating?(instance: InstanceRef): void;
}

/**
 * One actor **observation face**: its runtime `ModelRequestAdmission` (admission), the model states in its session event stream
 * (the source of the executing / waiting badges), and the tool calls in the same stream (the first workspace write -> close the import cache,
 * plus this-ask tool counts, see workflow-driver-tool-activity.ts). The three share the per-ask lifecycle, so the
 * driver holds one object, observing / resetting / unsubscribing once; the `model_request_started` after a "waiting for a slot"
 * is thereby recognizable as a resumption.
 */
export interface ActorModelActivity {
  /** The admission port handed to runtime deps; undefined when the governor port is absent (no gate constraint). */
  readonly admission: ModelRequestAdmission | undefined;
  /** Zeroed on ask switch: the previous-ask waiting / executing phases and tool counts must not carry into the next ask. */
  reset(): void;
  /** The tool-call count observed so far in this ask (feeds AskStats). */
  toolCounts(): ActorToolCounts;
  /** The most recent tool call started so far in this ask (feeds the `node-progress` lastTool). */
  lastTool(): AskLastTool | undefined;
  /**
   * Record "another turn resolved", giving the ask progress of this moment (`turn` starts at 1).
   * The count lives here instead of on SessionState, because it shares one per-ask lifecycle with the tool counts:
   * the same reset zeroes it, it accumulates within the same ask, and a nudge-started new round counts as a second turn.
   */
  noteTurnResolved(): AskProgress;
  /** Subscribe to the runtime session events (model states + tool calls); a no-op when a minimal stub runtime has no subscribeEvents. */
  observe(runtime: AgentRuntime, sessionId: SessionId): void;
  unsubscribe(): void;
}

/**
 * The phase of one request chain. Chain = "one logical request and all its retries", keyed by (querySource, queryId, toolCallId) -
 * a turn step has a queryId and no toolCallId, two parallel WebSearches each have their own toolCallId, the compact / title sidecars
 * each have a querySource - a retry changes the requestId but not the key, so a chain in backoff and its next attempt are the same chain.
 */
type ChainPhase = "queued" | "executing" | "backoff";

interface Chain {
  phase: ChainPhase;
  /** The most recent waiting info (queued / backoff); when only waiters remain after chains end, waiting is reported with the newest one. */
  wait?: AskWaitInfo;
  waitSeq: number;
}

/**
 * The aggregation rule (replacing the single phase): the driver keeps, per actor, the set of in-flight request chains -
 *   - `model_request_queued` (`tryAcquire` missed) -> chain queued;
 *   - `model_request_admitted` / `model_request_started` -> chain executing;
 *   - `model_retry_scheduled` (except `reasoning_signature_repair` / `auth_refresh`) -> chain backoff;
 *   - `model_request_completed` / a non-retryable `model_request_failed` -> chain ends (leaves the set).
 * The sub-agent phase: any chain executing -> executing; else any chain waiting -> waiting (with the newest waiting info); the set empty ->
 * keep the previous phase and emit no event (while tools execute inside the same ask, the sub-agent still shows executing when the tools themselves do not queue).
 * One sub-agent can hold several tickets at once (parallel tool calls), so the single phase no longer works.
 *
 * This is a driver-**internal** observation subscription, not the transcript live channel: the v4 gateway drains only contiguous seq, so
 * the transcript live channel must walk the child-runtime construction-time eventSink (a run-service test pins this); here only model
 * network states are read, and missing seq 1 does not matter.
 */
export function createActorModelActivity(input: {
  port: WorkflowConcurrencyPort | undefined;
  runId: string;
  /** The instance of the current in-flight ask (undefined after settlement / cancel); only the tool-activity reporting needs it. */
  live?: () => InstanceRef | undefined;
  handlers: ActorModelActivityHandlers;
  /**
   * This-run seat gate and this sub-agent key inside it (docs/dynamic-workflow/concurrency.md
   * "Retuning a live run"). When present, the admission port wraps one more layer: seat first, governor after. Absent means this-run
   * ceiling never changes midway (snippet execution, gateless assemblies), and the admission port is verbatim what it was.
   */
  seat?: { gate: WorkflowRunSeatGate; key: string };
}): ActorModelActivity {
  const chains = new Map<string, Chain>();
  let executing = false;
  /** The last reported waiting info; cleared the moment executing is reported. An identical wait within the same stretch is reported only once. */
  let reportedWait: AskWaitInfo | undefined;
  /** The turns resolved inside this ask (the `node-progress` `turn`); zeroed on ask switch. */
  let turnsResolved = 0;
  let waitSeq = 0;
  let unsubscribeEvents: (() => void) | undefined;
  const { handlers, live, port, runId, seat } = input;
  // The second reader of the same session event stream: tool calls. The implementation is a file of its own (judgment and counting live there); here it is only
  // woven into the same lifecycle, so the driver side still has exactly one observation object.
  const toolActivity = createActorToolActivity({
    onMutating: () => {
      const instance = live?.();
      if (instance !== undefined) handlers.onMutating?.(instance);
    },
  });

  const anyExecuting = (): boolean => {
    for (const chain of chains.values()) if (chain.phase === "executing") return true;
    return false;
  };
  /**
   * Still waiting after aggregation: report waiting once (exactly one per stretch of waiting).
   * One sub-agent firing 4 parallel WebSearches, four chains queuing in the same millisecond, four queued events each reported once
   * `waiting(slot)` - in a measured sample, 26 of 80 wait records were such same-second same-text duplicates. The sub-agent phase did not change,
   * so the event should not fire again: swallowed when field-identical to the last reported waiting info; reported anew only after an intervening executing.
   */
  const reportWaiting = (info: AskWaitInfo): void => {
    if (anyExecuting()) return;
    executing = false;
    if (reportedWait !== undefined && sameWait(reportedWait, info)) return;
    reportedWait = info;
    handlers.onWaiting(info);
  };
  const reportExecuting = (): void => {
    reportedWait = undefined;
    if (executing) return;
    executing = true;
    handlers.onExecuting();
  };
  const setWaiting = (key: string, phase: "queued" | "backoff", wait: AskWaitInfo): void => {
    waitSeq += 1;
    chains.set(key, { phase, wait, waitSeq });
    reportWaiting(wait);
  };
  /** A chain ended: when no chain is executing while some still wait, the sub-agent truly enters waiting now - reported with the newest waiting info. */
  const endChain = (key: string): void => {
    if (!chains.delete(key) || anyExecuting()) return;
    let latest: Chain | undefined;
    for (const chain of chains.values()) {
      if (chain.wait !== undefined && (latest === undefined || chain.waitSeq > latest.waitSeq)) latest = chain;
    }
    if (latest?.wait !== undefined) reportWaiting(latest.wait);
  };

  // The admission port is a narrow wrapper of the governor port: fast path = tryAdmit, queue = admit (waiting(slot)
  // is reported by the runner queued event, no longer emitted here). acquire still tries the fast path first, for callers that do not walk tryAcquire.
  const governed: ModelRequestAdmission | undefined =
    port === undefined
      ? undefined
      : {
          tryAcquire: ({ model }) => port.tryAdmit(runId, workflowConcurrencyKey(model)),
          acquire: async ({ model, signal }) => {
            const key = workflowConcurrencyKey(model);
            return (
              port.tryAdmit(runId, key) ??
              (await port.admit(runId, key, signal ?? new AbortController().signal))
            );
          },
        };
  // This-run own ceiling wraps one more layer **above the shared cap** (the two bounds division: see
  // docs/dynamic-workflow/concurrency.md "Two bounds on a run"). The sub-agent fact the gate needs -
  // whether a tool is running right now - comes from the tool observation face in the same object, so the two readers share one account.
  const admission =
    seat === undefined
      ? governed
      : seat.gate.wrap(seat.key, { toolsInFlight: () => toolActivity.inFlight() }, governed);

  return {
    admission,
    reset: () => {
      chains.clear();
      executing = false;
      reportedWait = undefined;
      turnsResolved = 0;
      toolActivity.reset();
    },
    toolCounts: () => toolActivity.counts(),
    lastTool: () => toolActivity.lastTool(),
    noteTurnResolved: () => {
      turnsResolved++;
      const lastTool = toolActivity.lastTool();
      return {
        turn: turnsResolved,
        toolCalls: toolActivity.counts().toolCalls,
        ...(lastTool === undefined ? {} : { lastTool }),
      };
    },
    observe: (runtime, sessionId) => {
      toolActivity.observe(runtime, sessionId);
      if (typeof (runtime as Partial<AgentRuntime>).subscribeEvents !== "function") return;
      unsubscribeEvents = runtime.subscribeEvents({
        onSessionEvent: (event: SessionEvent) => {
          if (event.type !== SessionEventType.ModelNetworkStatus || event.sessionId !== sessionId) return;
          const status = event.payload as ModelNetworkStatusEvent;
          const key = chainKey(status);
          switch (status.type) {
            case "model_request_queued":
              setWaiting(key, "queued", { cause: "slot" });
              return;
            case "model_request_admitted":
            case "model_request_started":
              chains.set(key, { phase: "executing", waitSeq: chains.get(key)?.waitSeq ?? 0 });
              reportExecuting();
              return;
            case "model_retry_scheduled": {
              if (NON_FAILURE_RETRY_REASONS.has(status.reason)) return;
              handlers.onRetryScheduled?.(status.reason);
              setWaiting(key, "backoff", {
                cause: "backoff",
                reason: status.reason,
                attempt: status.nextAttempt,
                delayMs: status.delayMs,
                ...(status.retryAfterMs === undefined ? {} : { retryAfterMs: status.retryAfterMs }),
              });
              return;
            }
            case "model_request_completed":
              handlers.onRequestCompleted?.();
              endChain(key);
              return;
            case "model_request_failed":
              // A retryable:true failed is followed by a retry_scheduled - that one changes the phase.
              if (!status.retryable) endChain(key);
              return;
            default:
              return;
          }
        },
      });
    },
    unsubscribe: () => {
      toolActivity.unsubscribe();
      unsubscribeEvents?.();
      unsubscribeEvents = undefined;
    },
  };
}

function sameWait(a: AskWaitInfo, b: AskWaitInfo): boolean {
  return (
    a.cause === b.cause &&
    a.reason === b.reason &&
    a.attempt === b.attempt &&
    a.delayMs === b.delayMs &&
    a.retryAfterMs === b.retryAfterMs
  );
}

function chainKey(status: ModelNetworkStatusEvent): string {
  const parts = [status.querySource, status.queryId, status.toolCallId].map((part) =>
    part === undefined ? "" : String(part),
  );
  return parts.some((part) => part.length > 0) ? parts.join("|") : status.requestId;
}

// ---- run-level stall clock ----

/** How long without one successful model request before notifying the main agent once (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Terminal states"). */
export const WORKFLOW_STALL_NOTIFY_AFTER_MS = 20 * 60_000;

/** The clock and timers (injectable; tests use fake time). */
export interface WorkflowClock {
  now?: () => number;
  /** Returns a cancel function. */
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

interface RunStallClockOptions extends WorkflowClock {
  /** Defaults to {@link WORKFLOW_STALL_NOTIFY_AFTER_MS}. */
  afterMs?: number;
  onStalled: (info: RunStallInfo) => void;
}

/**
 * The stall observation of one run: all actors (turn-side and tool-side requests as one) share one table.
 *   - `noteSuccess`: any `model_request_completed` -> zero, disarm the alarm, clear the reason counts; this stretch ends;
 *   - `noteRetryScheduled`: one `model_retry_scheduled` -> count the reason; if this stretch is not armed yet, arm the alarm to
 *     "last success + afterMs";
 *   - The alarm rings: >= afterMs since the last success AND at least one retry scheduled in this stretch -> `onStalled` exactly once (one per stall
 *     stretch), not re-armed until the next success;
 *   - `noteCap`: a governor fan-out cap change - the notification carries the current cap along (the most recently fanned-out value; absent when none seen).
 * Pure observation, no decisions; `dispose` disarms the alarm after the run settles.
 */
export interface RunStallClock {
  noteSuccess(): void;
  noteRetryScheduled(reason: string): void;
  noteCap(cap: number): void;
  dispose(): void;
}

export function createRunStallClock(options: RunStallClockOptions): RunStallClock {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? defaultSchedule;
  const afterMs = options.afterMs ?? WORKFLOW_STALL_NOTIFY_AFTER_MS;
  let lastSuccessAt = now();
  let notified = false;
  let cancelTimer: (() => void) | undefined;
  let cap: number | undefined;
  const reasons = new Map<string, number>();
  let disposed = false;

  const dominantReason = (): string | undefined => {
    let best: string | undefined;
    let bestCount = 0;
    for (const [reason, count] of reasons) {
      if (count > bestCount) {
        best = reason;
        bestCount = count;
      }
    }
    return best;
  };
  const fire = (): void => {
    cancelTimer = undefined;
    if (disposed || notified) return;
    const sinceMs = now() - lastSuccessAt;
    if (sinceMs < afterMs) {
      // Clock drift / a non-monotonic injected clock: wait once more by the remaining amount, instead of dropping this stretch.
      cancelTimer = schedule(fire, afterMs - sinceMs);
      return;
    }
    if (reasons.size === 0) return;
    notified = true;
    const reason = dominantReason();
    options.onStalled({
      sinceMs,
      ...(reason === undefined ? {} : { reason }),
      ...(cap === undefined ? {} : { cap }),
    });
  };

  return {
    noteSuccess: () => {
      if (disposed) return;
      lastSuccessAt = now();
      notified = false;
      reasons.clear();
      cancelTimer?.();
      cancelTimer = undefined;
    },
    noteRetryScheduled: (reason) => {
      if (disposed || notified) return;
      reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
      if (cancelTimer !== undefined) return;
      cancelTimer = schedule(fire, Math.max(0, afterMs - (now() - lastSuccessAt)));
    },
    noteCap: (next) => {
      cap = next;
    },
    dispose: () => {
      disposed = true;
      cancelTimer?.();
      cancelTimer = undefined;
    },
  };
}

const defaultSchedule = (callback: () => void, delayMs: number): (() => void) => {
  const timer = setTimeout(callback, delayMs);
  // Never let a stall-waiting timer pin the process down: when the run ends and the process wants to exit, it should have no vote.
  if (typeof timer === "object" && timer !== null && "unref" in timer) timer.unref();
  return () => clearTimeout(timer);
};
