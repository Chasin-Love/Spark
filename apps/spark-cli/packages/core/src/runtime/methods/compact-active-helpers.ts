import {
  COMPACT_PROMPT_TOO_LONG_USER_MESSAGE,
  CoreErrorType,
  createCoreError,
  formatCompactSummary,
  hasCompactSummaryBlock,
  selectCompactSummaryText,
  traceContextToLogContext,
} from "../deps.js";
import type {
  CompactTimelinePayload,
  CompactTrigger,
  SessionEvent,
  SessionEventType,
  TraceContext,
} from "../deps.js";
import {
  createModelContextExceededFinishError,
  isContextExceededFinishReason,
  readRawFinishReason,
} from "../helpers/index.js";
import type { RuntimeModelTextResult } from "../types.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { isOutputTokenLimitFinishReason } from "./turn-output-token-continuation.js";

export function createCompactPromptTooLongError(options: {
  attempt: number;
  cause?: unknown;
  preCompactTokenCount: number;
}): Error {
  return createCoreError(
    CoreErrorType.ModelContextExceeded,
    COMPACT_PROMPT_TOO_LONG_USER_MESSAGE,
    {
      cause: options.cause instanceof Error ? options.cause : undefined,
      context: {
        compactPromptTooLongAttempts: options.attempt,
        preCompactTokenCount: options.preCompactTokenCount,
      },
      recoverable: true,
      // Fix reason: compact internally already retries old-turn truncation up to 3 times;
      // when the window is still exceeded at the end, the auto compact outer retry must not amplify that into 3x3.
      retryable: false,
    },
  );
}

export function createCompactContextExceededFinishError(
  result: RuntimeModelTextResult,
): Error | undefined {
  const rawFinishReason = readRawFinishReason(result.providerMetadata);
  if (
    !isContextExceededFinishReason(result.finishReason, rawFinishReason) &&
    !isCompactEmptyLengthFinish(result)
  ) {
    return undefined;
  }

  return createModelContextExceededFinishError({
    finishReason: result.finishReason,
    rawFinishReason,
  });
}

function isCompactEmptyLengthFinish(result: RuntimeModelTextResult): boolean {
  // A GLM/Z.AI compact may finish with length + empty text, which really means there is no summary to save;
  // only on the compact path is it classified as over-window pressure, reusing the existing prompt-too-long input-reduction retry.
  return result.finishReason.trim().toLowerCase() === "length" && result.text.trim().length === 0;
}

/**
 * A summary that succeeds but ends at the output cap is logged as warn, and still persisted by the original logic.
 * Fix reason: a length finish with body text used to count as ordinary success, persisting the unclosed <summary> verbatim with no log at all,
 * findable online only by packet capture. The verdict matches Output-limit Continue (normalized length or raw max_tokens etc.).
 */
export function warnCompactSummaryOutputLimit(
  runtime: AgentRuntimeInternal,
  result: RuntimeModelTextResult,
  context: { maxOutputTokens: number; traceContext: TraceContext; trigger: CompactTrigger },
): void {
  const rawFinishReason = readRawFinishReason(result.providerMetadata);
  if (!isOutputTokenLimitFinishReason(result.finishReason, rawFinishReason)) return;

  runtime.logger?.warn("Compact summary hit the output limit; the summary may be truncated", {
    ...traceContextToLogContext(context.traceContext),
    event: "compact.summary.output_limit",
    finishReason: result.finishReason,
    module: "core.runtime",
    // Log redaction matches tokens by key name; these counts are not credentials, so token-free key names let production judge whether the budget suffices.
    outputBudget: {
      limit: context.maxOutputTokens,
      output: result.usage.outputTokens,
      reasoning: result.usage.reasoningTokens,
    },
    rawFinishReason,
    textLength: result.text.length,
    trigger: context.trigger,
  });
}

export async function persistCompactTimelineEvent(
  runtime: AgentRuntimeInternal,
  type: SessionEventType,
  payload: CompactTimelinePayload,
  traceContext: TraceContext,
  events: SessionEvent[],
): Promise<void> {
  await runtime.persistCompactTimeline(payload, traceContext);
  const event = runtime.createEvent(type, payload, traceContext);
  await runtime.appendEvent(event, traceContext);
  events.push(event);
}

/**
 * Tool calls in the summary reply are not executed; the summary is generated from the selected text blocks, and fails (retryably) when no usable text exists.
 * Fix reason: any tool call in the reply used to fail the whole run; manual compact errored, reactive hit the over-window error again,
 * and summary text already in the reply was discarded. Rules: docs/design/v2/compact/README.md 'Selecting the summary text'.
 */
export function formatCompactSummaryOrThrow(
  runtime: AgentRuntimeInternal,
  result: RuntimeModelTextResult,
  traceContext?: TraceContext,
): string {
  const compactToolCalls = runtime.extractToolCallsFromResult(result);
  if (compactToolCalls.length > 0) {
    runtime.logger?.info("Compact summary reply called tools; ignoring them", {
      ...(traceContext ? traceContextToLogContext(traceContext) : {}),
      event: "compact.summary.tool_calls_ignored",
      module: "core.runtime",
      toolNames: compactToolCalls.map((toolCall) => toolCall.name),
    });
  }

  const text = selectCompactSummaryText(result);
  // When tool calls are present, a selected block without a summary is not used (e.g. a preamble before calling tools); it fails as no-summary.
  const usable = compactToolCalls.length === 0 || hasCompactSummaryBlock(text);
  const summary = usable ? formatCompactSummary(text) : "";
  if (!summary) {
    throw createCoreError(CoreErrorType.ModelError, "Failed to generate compact summary", {
      recoverable: true,
      retryable: true,
    });
  }
  return summary;
}
