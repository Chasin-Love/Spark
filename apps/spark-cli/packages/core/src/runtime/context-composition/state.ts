// Each runtime's context composition state: the latest request's composition and its change listeners. The query entry is in query.ts.
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md sections 3.3-3.4.
//
// The revision number does not live here: its sole owner is bootstrap's ContextCompositionRevisionTracker.
// The runtime calls listeners synchronously only at change points; merging and counting belong to the tracker.
// This file does not depend on the preview (preview.ts -> context-refresh.ts -> this file), avoiding an import cycle.
import {
  getModelUsageContextTokens,
  getModelUsageInputWindowTokens,
  type ModelUsage,
} from "@spark/contracts";
import type { ContextComposition } from "@spark/shared/forge-protocol-v4";
import { traceContextToLogContext } from "../deps.js";
import type { Model } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ContextCompositionBreakdown } from "./classifier.js";

/** The query result minus sessionId and revision (both filled in by bootstrap).*/
export type ContextCompositionMeasurement = Omit<ContextComposition, "sessionId" | "revision">;

export interface RecordedRequestComposition {
  model: ContextCompositionMeasurement["model"];
  measuredAt: number;
  breakdown: ContextCompositionBreakdown;
  providerInputTokens?: number;
  /** The same value as the input box's usage ring (spec section 3.2).*/
  providerContextTokens?: number;
  /**
   * A compact, tool change, prefix rebuild or model switch happened since: the next request's composition necessarily differs,
   * and returning this one would mislead, so the query switches to preview until the next request computes a breakdown.
   */
  superseded: boolean;
}

/** The change reason, matching the trigger events of spec section 3.4.*/
export type ContextCompositionChangeReason =
  | "request"
  | "request_usage"
  | "compact"
  | "tools"
  | "context_prefix"
  | "model";

export type ContextCompositionChangeListener = (change: {
  reason: ContextCompositionChangeReason;
}) => void;

interface RuntimeContextCompositionState {
  listeners: Set<ContextCompositionChangeListener>;
  request?: RecordedRequestComposition;
}

// Hung on the runtime instance the way turn-model.ts does, without growing AgentRuntime's fields (agent-runtime.ts already exceeds 800 lines).
const states = new WeakMap<AgentRuntimeInternal, RuntimeContextCompositionState>();

/** The latest request composition; undefined when none. Read-only: changes go only through this file's record/supersede.*/
export function recordedRequestComposition(
  runtime: AgentRuntimeInternal,
): Readonly<RecordedRequestComposition> | undefined {
  return stateOf(runtime).request;
}

function stateOf(runtime: AgentRuntimeInternal): RuntimeContextCompositionState {
  let state = states.get(runtime);
  if (!state) {
    state = { listeners: new Set() };
    states.set(runtime, state);
  }
  return state;
}

function notifyListeners(
  runtime: AgentRuntimeInternal,
  reason: ContextCompositionChangeReason,
): void {
  for (const listener of stateOf(runtime).listeners) {
    try {
      listener({ reason });
    } catch (error) {
      // Listeners are an observation side channel only; their failure must not interrupt a model request, compact or model switch.
      runtime.logger?.warn("Context composition listener failed", {
        ...traceContextToLogContext(runtime.rootTraceContext),
        error: error instanceof Error ? error.message : String(error),
        event: "context_composition.listener.failed",
        module: "core.runtime",
        reason,
      });
    }
  }
}

/** Public method: subscribe to composition changes; returns the unsubscribe function.*/
export function subscribeContextCompositionChanged(
  this: AgentRuntimeInternal,
  listener: ContextCompositionChangeListener,
): () => void {
  const { listeners } = stateOf(this);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Public method: state outside the session changed in a way that affects composition (model switch). The latest request composition is voided and notified.*/
export function markContextCompositionChanged(this: AgentRuntimeInternal): void {
  supersedeContextComposition(this, "model");
}

/** Compact done, tool cache invalidated, prefix rebuilt: the latest request composition is voided and notified.*/
export function supersedeContextComposition(
  runtime: AgentRuntimeInternal,
  reason: Exclude<ContextCompositionChangeReason, "request" | "request_usage">,
): void {
  const request = stateOf(runtime).request;
  if (request) request.superseded = true;
  notifyListeners(runtime, reason);
}

/** The request's breakdown computed: recorded as the latest request composition and notified.*/
export function recordRequestContextComposition(
  runtime: AgentRuntimeInternal,
  input: { model: Model; breakdown: ContextCompositionBreakdown },
): void {
  stateOf(runtime).request = {
    model: compositionModelOf(input.model),
    measuredAt: runtime.now().getTime(),
    breakdown: input.breakdown,
    superseded: false,
  };
  notifyListeners(runtime, "request");
}

/** Request finished, provider usage arrived: fills in providerInputTokens and providerContextTokens and notifies.*/
export function recordRequestContextCompositionUsage(
  runtime: AgentRuntimeInternal,
  breakdown: ContextCompositionBreakdown,
  usage: ModelUsage | undefined,
): void {
  const request = stateOf(runtime).request;
  const providerInputTokens = getModelUsageInputWindowTokens(usage);
  // Accepts only the same breakdown: paired by object identity, so usage never attaches to a later request.
  if (!request || request.breakdown !== breakdown || providerInputTokens === undefined) return;
  request.providerInputTokens = providerInputTokens;
  // The ring (product-projection's usedTokens) calls the same function on the same usage; input + output is not recomputed here,
  // so the two sides never disagree over differing criteria (user feedback: plugin and App showed inconsistent context usage).
  const providerContextTokens = getModelUsageContextTokens(usage);
  if (providerContextTokens !== undefined) request.providerContextTokens = providerContextTokens;
  notifyListeners(runtime, "request_usage");
}

export function compositionModelOf(model: Model): ContextCompositionMeasurement["model"] {
  const contextWindow = model.properties.contextWindow;
  return {
    providerId: String(model.providerId),
    modelId: String(model.modelId),
    contextWindow:
      typeof contextWindow === "number" && Number.isInteger(contextWindow) && contextWindow > 0
        ? contextWindow
        : null,
  };
}
