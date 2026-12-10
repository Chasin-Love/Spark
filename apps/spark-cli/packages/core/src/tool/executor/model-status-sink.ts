import {
  SessionEventType,
  getCurrentModelInvocationContext,
  type Model,
  type ModelNetworkStatusEvent,
  type ModelStatusSink,
} from "@spark/contracts";
import { withModelInvocationContext } from "../../runtime/methods/runtime-model.js";
import type { ToolExecutionContext } from "../types.js";

/**
 * The default status exit for a model request inside a tool.
 *
 * `statusSink` cannot be each call site's own responsibility - WebSearch remembered to set it, WebFetch did not handle it.
 * A request with no sink still passes the admission gate and still queues, but the queued / admitted / 429 events the runner emits have nowhere to go:
 * the executor's deadline does not know to pause (measured: 18 WebFetch calls waited 20-45 s in the queue and were then cancelled on the
 * 60 s timeout, with `queuedMs: 0` in the error), and the driver cannot see that this subagent is waiting.
 * Same treatment as the admission port: the default is bound at the **boundary** rather than relying on call sites to remember - the
 * `context.model` the executor hands to the handler is wrapped first, supplying the session event exit when the call site set no sink; if the call site set its own, it is kept as-is.
 */
export function createToolModelStatusSink(
  context: Pick<ToolExecutionContext, "emitEvent" | "sessionId" | "turnId" | "traceId">,
): ModelStatusSink | undefined {
  if (!context.emitEvent) return undefined;

  return {
    publish: async (statusEvent: ModelNetworkStatusEvent) => {
      await context.emitEvent?.({
        id: crypto.randomUUID() as never,
        sessionId: context.sessionId,
        turnId: context.turnId,
        type: SessionEventType.ModelNetworkStatus,
        timestamp: new Date(),
        traceId: context.traceId,
        sequenceNumber: 0,
        payload: statusEvent,
      });
    },
  };
}

/** Supply the default exit when the call site did not set `statusSink`; keep it if set (the default does not override the call layer).*/
export function withDefaultToolModelStatusSink(
  model: Model | undefined,
  sink: ModelStatusSink | undefined,
): Model | undefined {
  if (model === undefined || sink === undefined) return model;
  return withModelInvocationContext(model, () =>
    getCurrentModelInvocationContext()?.statusSink === undefined ? { statusSink: sink } : {},
  );
}
