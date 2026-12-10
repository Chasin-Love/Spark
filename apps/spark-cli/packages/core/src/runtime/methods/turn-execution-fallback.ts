import { committedToolSearchDelivery } from "./turn-output-token-continuation.js";
import {
  STREAM_RECOVERY_DISCARDED_ERROR_NAME,
  STREAM_RECOVERY_DISCARDED_FINISH,
  ModelErrorCode,
  SessionEventType,
  TurnMachineImpl,
  traceContextToLogContext,
} from "../deps.js";
import type { MessageId, Model, TraceContext } from "../deps.js";
import type { ModelSelection } from "@spark/contracts";
import { isModelContextExceededError, projectExecutionErrorPayload } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { ModelExecutionContext } from "../types.js";
import { rebuildContextPrefix } from "./context-refresh.js";
import { recordModelHistoryRound, type RegularTurnLoopState } from "./turn-loop-state.js";
import { createTurnModel, sameModelSelection } from "./turn-model.js";

type SelectionFallbackDeclaration = NonNullable<ModelExecutionContext["selectionFallback"]>;

export interface ExecutionSelectionFallbackMatch {
  reason: SelectionFallbackDeclaration["rules"][number]["reason"];
  providerErrorCode?: string;
  statusCode?: number;
}

export interface ExecutionSelectionCreationFallbackMatch {
  reason: "highspeed_selection_unavailable";
}

export type ExecutionFallbackCandidateSource = "declared_target" | "session_selection";

export interface ExecutionFallbackCandidate {
  source: ExecutionFallbackCandidateSource;
  selection: ModelSelection;
}

export interface ExecutionSelectionFallbackResult {
  applied: boolean;
  settledAcceptedTools: boolean;
}

/**
 * Pure matching: when the execution-scoped Selection cannot resolve before the request goes out, fall back to the declared target and continue the turn.
 * Bug root cause: request-phase fallback used to observe only adapter attribution; a Provider/Model vanishing from the Registry fails earlier, at
 * createTurnModel, and never reaches that boundary. Only explicit Registry resolution errors are accepted here; config or request-construction errors must not be swallowed.
 */
export function matchExecutionSelectionCreationFallback(input: {
  error: unknown;
  selection: ModelSelection | undefined;
  selectionFallback: ModelExecutionContext["selectionFallback"];
  selectionScope: ModelExecutionContext["selectionScope"] | undefined;
}): ExecutionSelectionCreationFallbackMatch | undefined {
  const fallback = input.selectionFallback;
  if (input.selectionScope !== "execution" || !input.selection || !fallback) return undefined;
  if (input.selection.providerId !== fallback.providerId) return undefined;
  const code =
    typeof input.error === "object" && input.error !== null && "code" in input.error
      ? (input.error as { code?: unknown }).code
      : undefined;
  if (code !== ModelErrorCode.ProviderNotFound && code !== ModelErrorCode.ModelNotFound) {
    return undefined;
  }
  return { reason: "highspeed_selection_unavailable" };
}

/**
 * Pure resolution: fallback target candidates in priority order (docs/highspeed/highspeed-card-spec.md section 2.2).
 * - First the initiator's declared `target` (the committed choice when the card was drawn, i.e. the session's original model), then the runtime session-resident Selection.
 *   Bug root cause: the fallback target once relied only on the session-resident Selection, which lives only in runtime memory - when cold recovery lands in the window where the Registry
 *   just became ready but account entitlements are unresolved, validation fails and nothing binds, later accelerated turns never bind either, a 3402 degradation is silently skipped, and
 *   the whole turn errors out. The initiator knows the original model when it draws the card, so once it declares the target there is no more betting on runtime state.
 * - A candidate must not be this turn's execution provider itself: falling back to the same failed endpoint only fails again.
 * - Two identical candidates keep only one, so the same target's modeling failure is not recorded twice.
 */
export function resolveExecutionFallbackCandidates(input: {
  declaredTarget: ModelSelection | undefined;
  executionProviderId: string;
  sessionSelection: ModelSelection | undefined;
}): ExecutionFallbackCandidate[] {
  const candidates: ExecutionFallbackCandidate[] = [];
  const seen = new Set<string>();
  const push = (
    source: ExecutionFallbackCandidateSource,
    selection: ModelSelection | undefined,
  ) => {
    if (!selection || selection.providerId === input.executionProviderId) return;
    const key = `${selection.providerId}/${selection.modelId}$${selection.options?.reasoningLevel ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ source, selection });
  };
  push("declared_target", input.declaredTarget);
  push("session_selection", input.sessionSelection);
  return candidates;
}

/**
 * Pure matching: whether this model request's failure hits the execution Selection's fallback declaration (docs/highspeed/highspeed-card-spec.md section 2.2).
 * - Look only at whether the model provider this turn's step actually used is the declared provider; the failure must be explicitly attributed to that provider/network boundary.
 * - User cancellation and context over-window take no part in fallback: cancellation settles as cancellation, and over-window goes to reactive compact (falling back to the same model and window would only overflow again).
 * - Rules match in declaration order; a rule without providerErrorCode matches any upstream request failure; core does not interpret provider error codes on its own,
 *   and does not hardcode by provider id prefix, model name or error wording.
 */
export function matchExecutionSelectionFallback(input: {
  error: unknown;
  executionProviderId: string;
  selectionFallback: ModelExecutionContext["selectionFallback"];
  turnAborted: boolean;
}): ExecutionSelectionFallbackMatch | undefined {
  const fallback = input.selectionFallback;
  if (!fallback || input.turnAborted) return undefined;
  if (input.executionProviderId !== fallback.providerId) return undefined;
  if (isModelContextExceededError(input.error)) return undefined;
  const attribution = projectExecutionErrorPayload(input.error).attribution;
  // Bug root cause: the no-error-code fallback rule once also accepted unattributed exceptions, so a stream-event persistence failure was misjudged as a provider
  // request failure and triggered a second model request. Only failures the adapter explicitly attributes to this turn's provider/network boundary may fall back.
  if (
    (attribution?.source !== "provider" && attribution?.source !== "network") ||
    attribution.providerId !== fallback.providerId
  ) {
    return undefined;
  }
  const providerErrorCode = attribution.providerErrorCode;
  const rule = fallback.rules.find(
    (candidate) =>
      candidate.providerErrorCode === undefined ||
      candidate.providerErrorCode === providerErrorCode,
  );
  if (!rule) return undefined;
  return {
    reason: rule.reason,
    ...(providerErrorCode !== undefined ? { providerErrorCode } : {}),
    ...(attribution?.statusCode !== undefined ? { statusCode: attribution.statusCode } : {}),
  };
}

/**
 * Fall back to the original model and continue the turn: keep the committed history, replace the model only for later requests, and fall back only once.
 * Even with nowhere to fall back to, return the accepted tools' settlement facts first, so the caller keeps the original error termination without a duplicate abandon.
 */
export async function applyExecutionSelectionFallback(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  input: {
    assistantCreatedAt: number;
    assistantMessageId: MessageId;
    error: unknown;
    executionModel: Model;
    match: ExecutionSelectionFallbackMatch;
    modelTraceContext: TraceContext;
    streamingToolCoordinator: {
      settleForModelFallback(assistantCreatedAt: number): Promise<boolean>;
    };
  },
): Promise<ExecutionSelectionFallbackResult> {
  const executionModelSelection = {
    providerId: input.executionModel.providerId,
    modelId: input.executionModel.modelId,
  };
  const executionProviderId = String(executionModelSelection.providerId);
  const declaredTarget = state.selectionFallback?.target;
  // Later input may have updated the Session; an old accelerated turn may only read the plain selection pinned at startup.
  const sessionSelection = state.highspeedFallbackSelection;
  // The fallback request uses the user's own regular auth, so it no longer carries this execution's requestDependencies, and the retry budget returns to the default tier.
  const candidates = resolveExecutionFallbackCandidates({
    declaredTarget,
    executionProviderId,
    sessionSelection,
  });
  const skippedCandidates: Array<{
    source: ExecutionFallbackCandidateSource;
    providerId: string;
    modelId: string;
    error: string;
  }> = [];
  let resolved: { candidate: ExecutionFallbackCandidate; model: Model } | undefined;
  for (const candidate of candidates) {
    try {
      // When the target is unresolvable in the current Registry (e.g. the provider is unpublished), modeling throws: skip to the next candidate;
      // a modeling error must not replace the real acceleration-failure cause.
      resolved = { candidate, model: createTurnModel(runtime, { selection: candidate.selection }) };
      break;
    } catch (error) {
      skippedCandidates.push({
        source: candidate.source,
        providerId: candidate.selection.providerId,
        modelId: candidate.selection.modelId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const failureAttribution = {
    ...(input.match.statusCode !== undefined ? { statusCode: input.match.statusCode } : {}),
    ...(input.match.providerErrorCode !== undefined
      ? { providerErrorCode: input.match.providerErrorCode }
      : {}),
    errorMessage: input.error instanceof Error ? input.error.message : String(input.error),
  };
  // Bug root cause: the old implementation put tool settlement after target resolution succeeded; with no target, the caller also forbade same-model recovery,
  // so only abandon ran, losing the real result and leaving durable ToolParts stuck at pending/running. Whether to close accepted tools
  // and whether the model can keep being requested are two decisions, and the coordinator must commit live/durable/cold history uniformly first.
  const settledAcceptedTools = await input.streamingToolCoordinator.settleForModelFallback(
    input.assistantCreatedAt,
  );
  if (!resolved) {
    // With nowhere to fall back, the turn can only fail with the real error, but a trace must be left: this branch used to be completely silent - the user saw only the whole-turn-failed banner,
    // and the logs could not tell 'no degradation' from 'the original model failed again after degradation'.
    runtime.logger?.warn(
      "Execution model request failed but no fallback target could be resolved",
      {
        ...traceContextToLogContext(input.modelTraceContext),
        event: "model.execution_selection.fallback_unavailable",
        module: "core.runtime",
        status: "failed",
        reason: input.match.reason,
        fromProviderId: executionProviderId,
        fromModelId: String(executionModelSelection.modelId),
        hasDeclaredTarget: declaredTarget !== undefined,
        hasSessionSelection: sessionSelection !== undefined,
        skippedCandidates,
        ...failureAttribution,
      },
    );
    // There is no fallback event for the Renderer to retract the card, and the whole-turn error's code is a provider error code; recording 'attributed, with nowhere to fall back'
    // on this turn's state lets TurnError attribution publish from it (spec section 2.2: failure retracts the card).
    state.highspeedFallbackUnavailable = true;
    return { applied: false, settledAcceptedTools };
  }
  const fallbackSelection = resolved.candidate.selection;
  const fallbackModel = resolved.model;
  // A degradation would mask the acceleration endpoint's real fault (e.g. a 401 from a missing Coding Plan header), so an attributed warn is left for regressions
  // to find in the logs; only attribution fields are recorded, never auth material or request bodies.
  runtime.logger?.warn("Execution model request failed; falling back to the original model", {
    ...traceContextToLogContext(input.modelTraceContext),
    event: "model.execution_selection.fallback",
    module: "core.runtime",
    status: "completed",
    reason: input.match.reason,
    fromProviderId: executionProviderId,
    fromModelId: String(executionModelSelection.modelId),
    toProviderId: fallbackSelection.providerId,
    toModelId: fallbackSelection.modelId,
    toSource: resolved.candidate.source,
    ...(skippedCandidates.length > 0 ? { skippedCandidates } : {}),
    ...failureAttribution,
  });
  await runtime.persistAssistantMessage(
    input.assistantMessageId,
    state.userMessageId,
    input.assistantCreatedAt,
    {
      completed: Date.now(),
      toolSearchDelivery: committedToolSearchDelivery(state.turnRequestState),
      // Bug root cause: writing only completed would let a process exit before the fallback answer persists, and cold recovery would misjudge it as a success.
      // Reuses the uniform discarded contract: the attempt is voided but the whole user request still awaits a later assistant.
      error: {
        name: STREAM_RECOVERY_DISCARDED_ERROR_NAME,
        data: {
          message:
            "Execution-model output was discarded before continuing with the fallback model.",
        },
      },
      finish: STREAM_RECOVERY_DISCARDED_FINISH,
    },
    input.modelTraceContext,
    input.executionModel,
  );
  const fallbackEvent = runtime.createEvent(
    SessionEventType.TurnExecutionModelFallback,
    {
      ...(state.inputId ? { inputId: state.inputId } : {}),
      reason: input.match.reason,
      fromModelSelection: executionModelSelection,
      toModelSelection: {
        providerId: fallbackSelection.providerId,
        modelId: fallbackSelection.modelId,
      },
    },
    state.turnTraceContext,
  );
  await runtime.appendEvent(fallbackEvent, state.turnTraceContext);
  state.events.push(fallbackEvent);
  // Fix reason: the Context Prefix's Harness wording is generated for the request model's mid-conversation system capability;
  // swapping only state.model would leave the fallback request carrying the execution model's wording, inconsistent with the actual reminder channel.
  const selectionChanged = !sameModelSelection(state.model, fallbackModel);
  state.model = fallbackModel;
  if (selectionChanged) {
    state.turnRequestState.entries = rebuildContextPrefix(runtime, {
      model: fallbackModel,
      turnRequestEntries: state.turnRequestState.entries,
    });
  }
  // Degrade only once: if the plain model after fallback fails again, the whole turn must fail with the real error.
  state.selectionFallback = undefined;
  if (!settledAcceptedTools) {
    state.modelResponse = "";
    state.modelStepCount += 1;
    recordModelHistoryRound(state);
    state.turnMachine = new TurnMachineImpl(state.turnMachine.receiveModelResponse(""));
    state.turnMachine = new TurnMachineImpl(state.turnMachine.aggregateResults());
  }
  return { applied: true, settledAcceptedTools };
}
