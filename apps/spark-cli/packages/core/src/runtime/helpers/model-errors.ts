import { requestVerificationDiagnostics } from "@spark/shared";
import { CoreErrorType, ModelErrorCode, createCoreError, isCoreError } from "../deps.js";
import type { ModelUsage } from "../deps.js";
import { isPlainRecord, stringProperty } from "./data.js";
import {
  createCoreErrorFromProviderBusinessLike,
  findProviderBusinessFailureInMetadata,
} from "./provider-business-error.js";

export function readRawFinishReason(
  providerMetadata: Record<string, unknown> | undefined,
): string | undefined {
  if (!providerMetadata) return undefined;
  const direct = providerMetadata.rawFinishReason;
  return typeof direct === "string" ? direct : undefined;
}

export function isContextExceededFinishReason(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
): boolean {
  return (
    isModelContextExceededMarker(finishReason) || isModelContextExceededMarker(rawFinishReason)
  );
}

// GLM (MaaS) output-side safety review terminates the stream with a non-standard sensitive; the AI SDK only recognizes content-filter.
const CONTENT_FILTER_FINISH_REASONS = new Set(["content-filter", "content_filter", "sensitive"]);

function isContentFilterFinishReason(reason: string | undefined): boolean {
  return reason !== undefined && CONTENT_FILTER_FINISH_REASONS.has(reason.trim().toLowerCase());
}

/** No body, no tool calls, and the provider ended on content filtering; thinking content and usage do not affect the verdict.*/
export function isContentFilteredEmptyModelResult(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
  responseLength: number,
  toolCallCount: number,
): boolean {
  return (
    responseLength === 0 &&
    toolCallCount === 0 &&
    (isContentFilterFinishReason(finishReason) || isContentFilterFinishReason(rawFinishReason))
  );
}

export function createContentFilteredModelResultError(input: {
  finishReason: string | undefined;
  model?: { modelId: string; providerId: string };
  rawFinishReason: string | undefined;
}) {
  // Resending the same context would be intercepted the same way; it must not land as suspicious empty (retryable), or recovery retries would run for nothing.
  return createCoreError(
    CoreErrorType.ModelError,
    "Model output was blocked by the provider's content safety filter.",
    {
      context: {
        finishReason: input.finishReason,
        ...(input.model
          ? { modelId: input.model.modelId, providerId: input.model.providerId }
          : {}),
        rawFinishReason: input.rawFinishReason,
        reason: "content_filter",
        source: "provider",
      },
      recoverable: true,
      retryable: false,
    },
  );
}

export function createModelContextExceededFinishError(input: {
  finishReason: string | undefined;
  rawFinishReason: string | undefined;
}) {
  return createCoreError(
    CoreErrorType.ModelContextExceeded,
    "Model request exceeded the provider context window.",
    {
      context: {
        finishReason: input.finishReason,
        rawFinishReason: input.rawFinishReason,
      },
      recoverable: true,
      retryable: true,
    },
  );
}

export function createCompactRapidRefillError(input: {
  consecutiveRapidRefills: number;
  maxConsecutiveRapidRefills: number;
  toolTurnThreshold: number;
  toolTurnsSinceCompact: number;
}) {
  return createCoreError(
    CoreErrorType.ModelContextExceeded,
    `Autocompact stopped because the context refilled within fewer than ${input.toolTurnThreshold} tool turns after compaction ${input.maxConsecutiveRapidRefills} times in a row. A file or tool output may be too large. Read it in smaller chunks, or start a new session.`,
    {
      context: {
        consecutiveRapidRefills: input.consecutiveRapidRefills,
        maxConsecutiveRapidRefills: input.maxConsecutiveRapidRefills,
        reason: "compact_rapid_refill_breaker",
        toolTurnsSinceCompact: input.toolTurnsSinceCompact,
        toolTurnThreshold: input.toolTurnThreshold,
      },
      recoverable: true,
      retryable: true,
    },
  );
}

export function isSuspiciousEmptyModelResult(
  finishReason: string | undefined,
  responseLength: number,
  toolCallCount: number,
  usage?: ModelUsage,
): boolean {
  return (
    responseLength === 0 &&
    toolCallCount === 0 &&
    isNonStopFinish(finishReason) &&
    isZeroUsage(usage)
  );
}

const SUSPICIOUS_EMPTY_MODEL_RESULT_MESSAGE =
  "Model returned no text, no tool calls, and no usage before completing the turn.";

export function createSuspiciousEmptyModelResultError(
  finishReason: string | undefined,
  rawFinishReason: string | undefined,
  model?: { modelId: string; providerId: string },
) {
  return createCoreError(CoreErrorType.ModelError, SUSPICIOUS_EMPTY_MODEL_RESULT_MESSAGE, {
    context: {
      finishReason,
      ...(model ? { modelId: model.modelId, providerId: model.providerId } : {}),
      rawFinishReason,
      // UI/turn-errors needs to recognize the empty completion to show the Chinese copy and the Coding Plan recovery action.
      // An empty response cannot carry only a display marker, or monitoring cannot aggregate it structurally with provider/SSE-class failures.
      reason: "empty_model_response",
      source: "provider",
      suspiciousEmpty: true,
    },
    recoverable: true,
    retryable: true,
  });
}

/** Empty-stream terminal-state diagnostics: for core/adapters logs and UI error attribution cross-checking.*/
export function buildSuspiciousEmptyDiagnostics(
  input: {
    finishReason: string | undefined;
    providerMetadata: Record<string, unknown> | undefined;
    rawFinishReason: string | undefined;
    outboundHeaderKeys?: string[];
  } & Record<string, unknown>,
): Record<string, unknown> {
  const businessFailure = findProviderBusinessFailureInMetadata(input.providerMetadata);
  return {
    finishReason: input.finishReason ?? null,
    rawFinishReason: input.rawFinishReason ?? null,
    outboundHeaderKeys: input.outboundHeaderKeys ?? [],
    ...requestVerificationDiagnostics(input),
    providerMetadataKeys: input.providerMetadata
      ? Object.keys(input.providerMetadata).slice(0, 20)
      : [],
    providerBusinessCodeFromMetadata: businessFailure?.providerCode ?? null,
    providerBusinessMessageFromMetadata: businessFailure?.message ?? null,
    responseBodySummaryFromMetadata: businessFailure?.responseBodySummary ?? null,
  };
}

export function finalizeSuspiciousEmptyModelResult(input: {
  finishReason: string | undefined;
  model: { modelId: string; providerId: string };
  providerMetadata: Record<string, unknown> | undefined;
  rawFinishReason: string | undefined;
}): void {
  const providerBusinessError = tryCreateProviderBusinessModelErrorFromMetadata(
    input.providerMetadata,
    input.model,
  );
  if (providerBusinessError) {
    throw providerBusinessError;
  }

  throw createSuspiciousEmptyModelResultError(
    input.finishReason,
    input.rawFinishReason,
    input.model,
  );
}

export function tryCreateProviderBusinessModelErrorFromMetadata(
  providerMetadata: Record<string, unknown> | undefined,
  model?: { modelId: string; providerId: string },
): ReturnType<typeof createCoreError> | undefined {
  const failure = findProviderBusinessFailureInMetadata(providerMetadata);
  if (!failure) {
    return undefined;
  }

  // The adapter occasionally persists a zcode-plan business error as an empty finish + zero usage, and core would throw suspicious empty first.
  // Recover providerCode (e.g. 3007) from providerMetadata before the anomaly guard, so the UI can hit the business-error copy.
  return createCoreError(CoreErrorType.ModelError, failure.message, {
    context: {
      ...(model ? { modelId: model.modelId, providerId: model.providerId } : {}),
      ...(failure.providerCode ? { providerCode: failure.providerCode } : {}),
      source: "provider",
      ...(failure.responseBodySummary ? { responseBodySummary: failure.responseBodySummary } : {}),
    },
    recoverable: true,
    retryable: false,
  });
}

function isNonStopFinish(finishReason?: string): boolean {
  const normalized = finishReason?.trim().toLowerCase();
  return normalized !== "stop" && normalized !== "tool-calls" && normalized !== "tool_calls";
}

function isZeroUsage(usage?: ModelUsage): boolean {
  if (!usage) return true;
  const total =
    usage.totalTokens ??
    (usage.inputTokens ?? 0) +
      (usage.outputTokens ?? 0) +
      (usage.cacheReadTokens ?? 0) +
      (usage.cacheWriteTokens ?? 0) +
      (usage.reasoningTokens ?? 0);
  return total === 0;
}

export function normalizeStreamError(error: unknown): Error {
  const providerBusinessError = createCoreErrorFromProviderBusinessLike(error);
  if (providerBusinessError) {
    return providerBusinessError;
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error(
    typeof error === "string" ? error : (JSON.stringify(error) ?? "Model stream failed"),
  );
}

const MODEL_CONTEXT_EXCEEDED_MARKERS = new Set<string>([
  CoreErrorType.ModelContextExceeded,
  ModelErrorCode.ModelContextExceeded,
  "context_exceeded",
  "context_length_exceeded",
  "context_window_exceeded",
  "model_context_window_exceeded",
  "prompt_too_long",
]);

const MODEL_MEDIA_TOO_LARGE_MARKERS = new Set<string>([
  "media_too_large",
  "media_payload_too_large",
  "image_too_large",
  "document_too_large",
]);

export function isModelContextExceededError(error: unknown): boolean {
  let current = error;
  const seen = new WeakSet<object>();

  for (let depth = 0; depth <= 6; depth += 1) {
    if (current === undefined || current === null) return false;
    if (typeof current !== "object") return false;
    if (seen.has(current)) return false;
    seen.add(current);

    if (isCoreError(current) && current.type === CoreErrorType.ModelContextExceeded) {
      return true;
    }

    const record = current as Record<string, unknown>;
    if (
      isModelContextExceededMarker(stringProperty(record, "type")) ||
      isModelContextExceededMarker(stringProperty(record, "code")) ||
      isModelContextExceededMarker(stringProperty(record, "reason")) ||
      isModelContextExceededMarker(stringProperty(record, "stopReason")) ||
      isModelContextExceededMessage(stringProperty(record, "message"))
    ) {
      return true;
    }

    const context = isPlainRecord(record.context) ? record.context : undefined;
    if (
      context &&
      (isModelContextExceededMarker(stringProperty(context, "type")) ||
        isModelContextExceededMarker(stringProperty(context, "code")) ||
        isModelContextExceededMarker(stringProperty(context, "reason")))
    ) {
      return true;
    }

    current = record.cause ?? record.lastError ?? record.error;
  }

  return false;
}

export function isModelContextExceededMarker(value: string | undefined): boolean {
  return value !== undefined && MODEL_CONTEXT_EXCEEDED_MARKERS.has(value.trim().toLowerCase());
}

export function isModelMediaTooLargeError(error: unknown): boolean {
  let current = error;
  const seen = new WeakSet<object>();

  for (let depth = 0; depth <= 6; depth += 1) {
    if (current === undefined || current === null) return false;
    if (typeof current !== "object") return false;
    if (seen.has(current)) return false;
    seen.add(current);

    const record = current as Record<string, unknown>;
    if (
      isModelMediaTooLargeMarker(stringProperty(record, "type")) ||
      isModelMediaTooLargeMarker(stringProperty(record, "code")) ||
      isModelMediaTooLargeMarker(stringProperty(record, "reason")) ||
      isModelMediaTooLargeMessage(stringProperty(record, "message"))
    ) {
      return true;
    }

    const context = isPlainRecord(record.context) ? record.context : undefined;
    if (
      context &&
      (isModelMediaTooLargeMarker(stringProperty(context, "type")) ||
        isModelMediaTooLargeMarker(stringProperty(context, "code")) ||
        isModelMediaTooLargeMarker(stringProperty(context, "reason")))
    ) {
      return true;
    }

    current = record.cause ?? record.lastError ?? record.error;
  }

  return false;
}

function isModelMediaTooLargeMarker(value: string | undefined): boolean {
  return value !== undefined && MODEL_MEDIA_TOO_LARGE_MARKERS.has(value.trim().toLowerCase());
}

function isModelContextExceededMessage(value: string | undefined): boolean {
  const message = value?.trim().toLowerCase();
  if (!message) return false;
  return (
    (message.includes("context") && message.includes("exceed")) ||
    (message.includes("context") && message.includes("too long")) ||
    (message.includes("prompt") && message.includes("too long")) ||
    // Ollama: "the prompt is longer than the context length currently available to the model".
    message.includes("longer than the context length")
  );
}

function isModelMediaTooLargeMessage(value: string | undefined): boolean {
  const message = value?.trim().toLowerCase();
  if (!message) return false;
  return (
    (message.includes("media") || message.includes("image") || message.includes("document")) &&
    (message.includes("too large") || message.includes("exceed"))
  );
}
