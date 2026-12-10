// The query entry for context composition: returns the valid request composition when the model matches, otherwise previews for the queried model.
// Spec: apps/spark-cli/docs/design/v2/model/context-composition.md section 3.3.
import { traceContextToLogContext } from "../deps.js";
import type { ModelSelection, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { createRuntimeModel } from "../methods/runtime-model.js";
import { toContextCompositionCategories, type ContextCompositionBreakdown } from "./classifier.js";
import { previewContextComposition } from "./preview.js";
import {
  compositionModelOf,
  recordedRequestComposition,
  type ContextCompositionMeasurement,
} from "./state.js";

export interface ContextCompositionQuery {
  /** The full model selection; the session's current model when omitted.*/
  modelSelection?: ModelSelection;
  traceContext?: TraceContext;
}

/** Public method: query the composition. Returns the valid request composition when the model matches, otherwise previews for the queried model.*/
export async function getContextComposition(
  this: AgentRuntimeInternal,
  input: ContextCompositionQuery = {},
): Promise<ContextCompositionMeasurement | null> {
  if (this.shuttingDown) return null;
  const selection = input.modelSelection ?? this.getSessionModelSelection();
  // The draft has no model chosen and the query gave none: there is no request to preview.
  if (!selection) return null;
  const request = recordedRequestComposition(this);
  if (
    request &&
    !request.superseded &&
    request.model.providerId === selection.providerId &&
    request.model.modelId === selection.modelId
  ) {
    return buildContextCompositionMeasurement({
      phase: "request",
      measuredAt: request.measuredAt,
      model: request.model,
      breakdown: request.breakdown,
      providerInputTokens: request.providerInputTokens,
      providerContextTokens: request.providerContextTokens,
    });
  }
  const model = createRuntimeModel(this, { selection });
  const traceContext = input.traceContext ?? this.rootTraceContext;
  const breakdown = await previewContextComposition(this, { model, traceContext });
  this.logger?.debug("Context composition previewed", {
    ...traceContextToLogContext(traceContext),
    event: "context_composition.previewed",
    module: "core.runtime",
    modelId: String(model.modelId),
    providerId: String(model.providerId),
  });
  return buildContextCompositionMeasurement({
    phase: "draft-preview",
    measuredAt: this.now().getTime(),
    model: compositionModelOf(model),
    breakdown,
  });
}

export function buildContextCompositionMeasurement(input: {
  phase: ContextCompositionMeasurement["phase"];
  measuredAt: number;
  model: ContextCompositionMeasurement["model"];
  breakdown: ContextCompositionBreakdown;
  providerInputTokens?: number;
  providerContextTokens?: number;
}): ContextCompositionMeasurement {
  const categories = toContextCompositionCategories(input.breakdown);
  const estimatedTokens = categories.reduce((sum, category) => sum + category.tokens, 0);
  const contextWindow = input.model.contextWindow;
  return {
    phase: input.phase,
    measuredAt: input.measuredAt,
    model: input.model,
    tokenMethod: "estimated",
    estimatedTokens,
    ...(input.phase === "request" && input.providerInputTokens !== undefined
      ? { providerInputTokens: input.providerInputTokens }
      : {}),
    ...(input.phase === "request" && input.providerContextTokens !== undefined
      ? { providerContextTokens: input.providerContextTokens }
      : {}),
    freeTokens: contextWindow === null ? null : Math.max(0, contextWindow - estimatedTokens),
    categories,
  };
}
