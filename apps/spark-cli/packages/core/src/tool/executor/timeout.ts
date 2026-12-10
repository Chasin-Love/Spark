import {
  CoreErrorType,
  SessionEventType,
  createCoreError,
  isInputPreemptionAbortReason,
  type InputPreemptionHandling,
  type SessionEvent,
} from "@spark/contracts";
import type {
  InputPreemptionSlot,
  ToolExecutionContext,
  ToolEntry,
  ToolExecutionModelContext,
} from "../types.js";
import { isRecord } from "./utils.js";

/**
 * A pausable tool deadline.
 *
 * While a model request inside the tool queues before the process-level admission gate, the timer pauses, and resumes once the ticket is obtained, so the remaining time is conserved. The timeout guards against
 * "the provider hung", not "our own queue is long": otherwise, when the gate lowers the cap, WebSearch / WebFetch would be forced one by one
 * into 60 s timeouts, the model would search again, and the more throttled, the noisier (7 such cancels in the deep-research instance).
 * Multiple concurrent requests take the union (a counter); backoff sleep does not pause (that is the provider being slow); when `timeoutMs` is absent, only the
 * queueing time is accumulated and nothing is timed.
 */
export class ToolDeadline {
  private remainingMs: number | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private armedAt = 0;
  private pausedAt = 0;
  private pauseDepth = 0;
  private queuedTotalMs = 0;
  private onExpire: (() => void) | undefined;

  constructor(readonly timeoutMs: number | undefined) {
    this.remainingMs = timeoutMs;
  }

  start(onExpire: () => void): void {
    this.onExpire = onExpire;
    this.arm();
  }

  pause(): void {
    this.pauseDepth += 1;
    if (this.pauseDepth !== 1) return;
    this.pausedAt = Date.now();
    if (this.timer === undefined) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.remainingMs = Math.max(0, (this.remainingMs ?? 0) - (this.pausedAt - this.armedAt));
  }

  resume(): void {
    if (this.pauseDepth === 0) return;
    this.pauseDepth -= 1;
    if (this.pauseDepth !== 0) return;
    this.queuedTotalMs += Date.now() - this.pausedAt;
    this.arm();
  }

  clear(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.onExpire = undefined;
  }

  /** Accumulated queueing time (including the segment still paused); the timeout error's context carries it, to tell "slow" from "waiting".*/
  get queuedMs(): number {
    return this.queuedTotalMs + (this.pauseDepth > 0 ? Date.now() - this.pausedAt : 0);
  }

  private arm(): void {
    if (this.onExpire === undefined || this.remainingMs === undefined || this.pauseDepth > 0)
      return;
    this.armedAt = Date.now();
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.onExpire?.();
    }, this.remainingMs);
  }
}

/**
 * Read the two ends of the admission wait from this tool call's own model status events: `queued` pauses, `admitted` resumes.
 * Only events carrying this toolCallId count - the same emitEvent also carries the status of other tool calls.
 */
export function observeToolAdmissionClock(
  event: SessionEvent,
  toolCallId: string,
  deadline: ToolDeadline,
): void {
  if (event.type !== SessionEventType.ModelNetworkStatus) return;
  const payload = event.payload as { type?: unknown; toolCallId?: unknown } | undefined;
  if (payload?.toolCallId !== toolCallId) return;
  if (payload.type === "model_request_queued") deadline.pause();
  else if (payload.type === "model_request_admitted") deadline.resume();
}

export async function executeWithTimeout<TInput, TOutput>(
  handler: (input: TInput, context: ToolExecutionContext) => Promise<TOutput>,
  input: TInput,
  context: ToolExecutionContext,
  deadline: ToolDeadline,
  abortController: AbortController,
  entry: ToolEntry,
  /** This call's input preemption takeover point; only its register is placed on the context, and decide is called only here.*/
  inputPreemption?: InputPreemptionSlot,
): Promise<TOutput> {
  return new Promise((resolve, reject) => {
    if (context.abortSignal.aborted) {
      reject(
        createCoreError(
          CoreErrorType.ToolCancelled,
          entry.cancellation?.userVisibleMessage ?? "Tool execution cancelled",
        ),
      );
      return;
    }

    let settled = false;
    let timedOut = false;
    const cleanup = () => {
      deadline.clear();
      context.abortSignal.removeEventListener("abort", abortHandler);
    };
    const rejectOnce = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const resolveOnce = (result: TOutput) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    // A tool with no timeout still keeps the parent abort listener but creates no wall-clock timer (deadline.start is a no-op for an absent timeoutMs).
    const timeoutMs = deadline.timeoutMs;
    deadline.start(() => {
      timedOut = true;
      const error = createCoreError(
        CoreErrorType.ToolTimeout,
        `Tool execution timed out after ${timeoutMs}ms`,
        {
          context: {
            cancellation: entry.cancellation?.cleanup ?? "none",
            queuedMs: deadline.queuedMs,
            timeoutMs,
            toolName: entry.metadata.name,
          },
          recoverable: true,
        },
      );
      abortController.abort(error);
      rejectOnce(error);
    });

    const abortHandler = () => {
      if (timedOut) return;
      // On an immediate-send preemption, if the judgment function the tool registered says wait (the foreground Agent has moved to the background), cancellation is not decided here,
      // and we wait for the handler to return. The runner calls the same function in the same abort, so both sides get the same result;
      // with no registration, a cancel judgment, or any other stop reason, cancel immediately as before.
      if (
        isInputPreemptionAbortReason(context.abortSignal.reason) &&
        inputPreemption?.decide() === "wait"
      ) {
        return;
      }
      rejectOnce(
        createCoreError(
          CoreErrorType.ToolCancelled,
          entry.cancellation?.userVisibleMessage ?? "Tool execution cancelled",
          {
            context: {
              cancellation: entry.cancellation?.cleanup ?? "none",
              toolName: entry.metadata.name,
            },
            recoverable: true,
          },
        ),
      );
    };

    context.abortSignal.addEventListener("abort", abortHandler);

    handler(input, context)
      .then((result) => {
        resolveOnce(result);
      })
      .catch((error) => {
        rejectOnce(error);
      });
  });
}

/** Create the input preemption takeover point for one tool call; a judgment function registered later overrides an earlier one.*/
export function createInputPreemptionSlot(): InputPreemptionSlot {
  let registered: (() => InputPreemptionHandling) | undefined;
  return {
    register(decide) {
      registered = decide;
    },
    decide: () => registered?.() ?? "cancel",
  };
}

export function resolveTimeoutMs(
  entry: ToolEntry,
  input: unknown,
  defaultTimeoutMs: number,
  context?: ToolExecutionModelContext,
): number | undefined {
  const policy = entry.timeout;
  if (policy?.kind === "none") {
    return undefined;
  }

  const defaultMs = policy?.defaultMs ?? entry.metadata.timeoutMs ?? defaultTimeoutMs;
  const entryResolvedMs = entry.resolveTimeoutBudgetMs?.(input, context);
  const requestedMs =
    entryResolvedMs ??
    (policy?.allowCallOverride && isRecord(input) && typeof input.timeout_ms === "number"
      ? input.timeout_ms
      : policy?.allowCallOverride && isRecord(input) && typeof input.timeout === "number"
        ? input.timeout
        : defaultMs);
  const cappedMs = policy?.maxMs === undefined ? requestedMs : Math.min(requestedMs, policy.maxMs);
  const cleanupGraceMs = Math.max(0, Math.trunc(policy?.cleanupGraceMs ?? 0));
  return Math.max(1, Math.trunc(cappedMs)) + cleanupGraceMs;
}

export function linkAbortSignal(
  parentSignal: AbortSignal | undefined,
  childController: AbortController,
): () => void {
  if (!parentSignal) {
    return () => {};
  }

  const abortChild = () => {
    if (!childController.signal.aborted) {
      childController.abort(parentSignal.reason);
    }
  };

  if (parentSignal.aborted) {
    abortChild();
    return () => {};
  }

  parentSignal.addEventListener("abort", abortChild);
  return () => {
    parentSignal.removeEventListener("abort", abortChild);
  };
}
