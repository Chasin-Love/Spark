import {
  SessionEventType,
  STREAM_RECOVERY_DISCARDED_ERROR_NAME,
  STREAM_RECOVERY_DISCARDED_FINISH,
  TurnMachineImpl,
} from "../deps.js";
import type { MessageId, Model, ToolCallId, TraceContext } from "../deps.js";
import { createStreamRecoveryAnchorId, createStreamingToolAttemptId } from "../helpers/index.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  ADMISSION_BUSY_AUTO_RETRY_EXHAUSTED_MESSAGE,
  ADMISSION_BUSY_MAIN_TURN_RETRY_DELAYS_MS,
  ADMISSION_BUSY_PROVIDER_CODES,
  asRecord,
  getAdmissionBusyRetryDelayMs,
  isAdmissionBusyFailure,
  stringValue,
  walkErrorRecords,
} from "./busy-retry-policy.js";
import { recordModelHistoryRound, type RegularTurnLoopState } from "./turn-loop-state.js";

// Past the adapter retry boundary, an SSE stall can only be reopened from a safe anchor by core recovery;
// recovering only once would make consecutive brief jitters fail outright, far from the user expectation of the model-default 10 retries.
const STREAM_RECOVERY_MAX_RETRIES = 10;
const PREVIOUS_MESSAGE_ANCHOR_SUFFIX = "previous-message-anchor";
export const START_PLAN_BUSY_AUTO_RETRY_EXHAUSTED_MESSAGE = ADMISSION_BUSY_AUTO_RETRY_EXHAUSTED_MESSAGE;
const TRANSIENT_ERROR_CODES = new Set([
  "model_request_timeout",
  "model_rate_limited",
  "model_server_error",
  "model_network_error",
  "MODEL_REQUEST_TIMEOUT",
  "MODEL_RATE_LIMITED",
  "MODEL_SERVER_ERROR",
  "MODEL_NETWORK_ERROR",
]);
const TRANSIENT_ERROR_REASONS = new Set([
  "stream_idle_timeout",
  "rate_limited",
  "server_error",
  "network_error",
  "timeout",
]);

interface StreamRecoveryAttempt {
  maxRetries: number;
  retryNumber: number;
}

export function hasStreamRecoveryBudget(state: RegularTurnLoopState): boolean {
  return state.streamRecoveryRetryCount < STREAM_RECOVERY_MAX_RETRIES;
}

export function isStartPlanBusyStreamRecoveryFailure(error: unknown): boolean {
  return isAdmissionBusyFailure(error);
}

export function createStartPlanBusyAutoRetryExhaustedError(error: unknown): Error {
  const providerCode = findStartPlanBusyProviderCode(error) ?? "3010";
  const exhaustedError = new Error(START_PLAN_BUSY_AUTO_RETRY_EXHAUSTED_MESSAGE, {
    cause: error instanceof Error ? error : undefined,
  }) as Error & {
    code?: string;
    context?: Record<string, unknown>;
  };
  exhaustedError.name = "StartPlanBusyAutoRetryExhaustedError";
  exhaustedError.code = "model_rate_limited";
  exhaustedError.context = {
    providerCode,
    reason: "rate_limited",
    retryable: false,
    startPlanBusyAutoRetryExhausted: true,
  };
  return exhaustedError;
}

export function beginStreamRecoveryAttempt(state: RegularTurnLoopState): StreamRecoveryAttempt {
  state.streamRecoveryRetryCount += 1;
  return {
    retryNumber: state.streamRecoveryRetryCount,
    maxRetries: STREAM_RECOVERY_MAX_RETRIES,
  };
}

export function beginStartPlanBusyAdmissionRetryAttempt(
  state: RegularTurnLoopState,
): StreamRecoveryAttempt {
  state.streamRecoveryRetryCount += 1;
  return {
    retryNumber: state.streamRecoveryRetryCount,
    maxRetries: ADMISSION_BUSY_MAIN_TURN_RETRY_DELAYS_MS.length,
  };
}

export function getStartPlanBusyAdmissionRetryDelayMs(input: {
  error: unknown;
  providerId: string;
  state: RegularTurnLoopState;
  turnNumber: number;
}): number | undefined {
  return getAdmissionBusyRetryDelayMs(input);
}

export async function emitStreamRecoveryStarted(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: { assistantMessageId: MessageId; failedRequestId?: string; traceContext: TraceContext },
  error: unknown,
  recoveryAttempt: StreamRecoveryAttempt,
): Promise<void> {
  const payload = {
    attemptId: createStreamingToolAttemptId(options.assistantMessageId),
    assistantMessageId: options.assistantMessageId,
    failureKind: classifyStreamRecoveryFailure(error),
    message: error instanceof Error ? error.message : String(error),
    retryNumber: recoveryAttempt.retryNumber,
    maxRetries: recoveryAttempt.maxRetries,
    ...(options.failedRequestId ? { failedRequestId: options.failedRequestId } : {}),
  };
  const event = runtime.createEvent(
    SessionEventType.StreamRecoveryStarted,
    payload,
    options.traceContext,
  );
  await runtime.appendEvent(event, options.traceContext);
  state.events.push(event);
}

export async function emitStreamRecoveryRetryEvents(
  runtime: AgentRuntimeInternal,
  state: RegularTurnLoopState,
  options: { assistantMessageId: MessageId; failedRequestId?: string; traceContext: TraceContext },
  recovery: StreamRecoveryAttempt & {
    discardedReasoningBytes: number;
    discardedTextBytes: number;
    reason: "latest_committed_tool_result" | "no_tool_committed";
    toolCallIds: ToolCallId[];
  },
): Promise<void> {
  const latestToolCallId = recovery.toolCallIds.at(-1);
  const anchorId = latestToolCallId
    ? createStreamRecoveryAnchorId(options.assistantMessageId, latestToolCallId)
    : createPreviousMessageRecoveryAnchorId(options.assistantMessageId);
  const recoveryEvents = [
    runtime.createEvent(
      SessionEventType.StreamRecoveryAnchorSelected,
      {
        attemptId: createStreamingToolAttemptId(options.assistantMessageId),
        anchorId,
        reason: recovery.reason,
        committedToolCallIds: recovery.toolCallIds,
      },
      options.traceContext,
    ),
    runtime.createEvent(
      SessionEventType.StreamRecoveryTailDiscarded,
      {
        attemptId: createStreamingToolAttemptId(options.assistantMessageId),
        anchorId,
        assistantMessageId: options.assistantMessageId,
        discardedReasoningBytes: recovery.discardedReasoningBytes,
        discardedTextBytes: recovery.discardedTextBytes,
        discardedToolCallIds: [],
      },
      options.traceContext,
    ),
    runtime.createEvent(
      SessionEventType.StreamRecoveryRetryStarted,
      {
        attemptId: createStreamingToolAttemptId(options.assistantMessageId),
        anchorId,
        retryNumber: recovery.retryNumber,
        maxRetries: recovery.maxRetries,
        streamMode: "sse",
        ...(options.failedRequestId ? { failedRequestId: options.failedRequestId } : {}),
      },
      options.traceContext,
    ),
  ];
  for (const event of recoveryEvents) {
    await runtime.appendEvent(event, options.traceContext);
    state.events.push(event);
  }
  // After SSE has already emitted some events, the next request is a new model request re-initiated by
  // core recovery and does not appear as adapter attempt=2; the source requestId must be attached explicitly to the
  // next model_request_started, so the user can confirm that recovery request B really went out after old request A timed out.
  state.pendingStreamRecoveryRequest = {
    attemptId: createStreamingToolAttemptId(options.assistantMessageId),
    anchorId,
    maxRetries: recovery.maxRetries,
    retryNumber: recovery.retryNumber,
    ...(options.failedRequestId ? { recoveredFromRequestId: options.failedRequestId } : {}),
  };
}

export async function recoverPartialAssistantOutputFailure(input: {
  abortController: AbortController;
  assistantCreatedAt: number;
  discardedReasoningBytes: number;
  discardedTextBytes: number;
  error: unknown;
  options: {
    assistantMessageId: MessageId;
    failedRequestId?: string;
    model: Model;
    traceContext: TraceContext;
  };
  runtime: AgentRuntimeInternal;
  state: RegularTurnLoopState;
  turnAbortListener: () => void;
}): Promise<boolean> {
  if (
    input.discardedReasoningBytes + input.discardedTextBytes <= 0 ||
    !isRetryableStreamRecoveryFailure(input.error)
  ) {
    return false;
  }

  // reasoning_delta crosses the adapter retry boundary for real-time display, but old Core counted only the body,
  // so a thinking-stream break before the body failed outright. With no tool, body and thinking both belong to the uncommitted assistant tail,
  // and the stream must be reopened uniformly from the previous provider-safe anchor; new output must not be spliced onto the failed message.
  input.abortController.abort();
  const recoveryAttempt = beginStreamRecoveryAttempt(input.state);
  await emitStreamRecoveryStarted(
    input.runtime,
    input.state,
    input.options,
    input.error,
    recoveryAttempt,
  );
  await input.runtime.persistAssistantMessage(
    input.options.assistantMessageId,
    input.state.currentUserMessageId,
    input.assistantCreatedAt,
    {
      completed: Date.now(),
      error: {
        name: STREAM_RECOVERY_DISCARDED_ERROR_NAME,
        data: {
          message: "Partial assistant output was discarded before a streaming retry.",
          retryNumber: recoveryAttempt.retryNumber,
        },
      },
      finish: STREAM_RECOVERY_DISCARDED_FINISH,
    },
    input.options.traceContext,
    input.options.model,
  );
  input.state.modelResponse = "";
  input.state.modelStepCount += 1;
  recordModelHistoryRound(input.state);
  input.state.turnMachine = new TurnMachineImpl(input.state.turnMachine.receiveModelResponse(""));
  input.state.turnMachine = new TurnMachineImpl(input.state.turnMachine.aggregateResults());
  await emitStreamRecoveryRetryEvents(input.runtime, input.state, input.options, {
    ...recoveryAttempt,
    discardedReasoningBytes: input.discardedReasoningBytes,
    discardedTextBytes: input.discardedTextBytes,
    reason: "no_tool_committed",
    toolCallIds: [],
  });
  input.state.turnAbortSignal.removeEventListener("abort", input.turnAbortListener);
  return true;
}

function createPreviousMessageRecoveryAnchorId(assistantMessageId: MessageId): string {
  return `${assistantMessageId}:${PREVIOUS_MESSAGE_ANCHOR_SUFFIX}`;
}

function findStartPlanBusyProviderCode(error: unknown): string | undefined {
  for (const record of walkErrorRecords(error)) {
    const context = asRecord(record.context);
    const candidates = [
      stringValue(record.providerCode),
      stringValue(context?.providerCode),
      stringValue(record.code),
      stringValue(context?.code),
    ].filter((code): code is string => code !== undefined);
    const providerCode = candidates.find((code) => ADMISSION_BUSY_PROVIDER_CODES.has(code));
    if (providerCode) {
      return providerCode;
    }
  }
  return undefined;
}

function isRetryableStreamRecoveryFailure(error: unknown): boolean {
  for (const record of walkErrorRecords(error)) {
    if (record.retryable === true) return true;
    const context = asRecord(record.context);
    if (context?.retryable === true) return true;
    const code = stringValue(record.code) ?? stringValue(context?.code);
    if (code && TRANSIENT_ERROR_CODES.has(code)) return true;
    const reason = stringValue(record.reason) ?? stringValue(context?.reason);
    if (reason && TRANSIENT_ERROR_REASONS.has(reason)) return true;
    const name = stringValue(record.name);
    if (name === "ModelStreamIdleTimeoutError") return true;
    const message = stringValue(record.message);
    if (message && isTransientMessage(message)) return true;
  }
  return false;
}

function classifyStreamRecoveryFailure(
  error: unknown,
): "provider_timeout" | "provider_network_error" | "provider_stream_error" | "unknown" {
  for (const record of walkErrorRecords(error)) {
    const context = asRecord(record.context);
    const reason = stringValue(record.reason) ?? stringValue(context?.reason);
    const code = stringValue(record.code) ?? stringValue(context?.code);
    const name = stringValue(record.name);
    const message = stringValue(record.message);
    if (
      reason === "stream_idle_timeout" ||
      code === "model_request_timeout" ||
      code === "MODEL_REQUEST_TIMEOUT" ||
      name === "ModelStreamIdleTimeoutError" ||
      (message !== undefined && /\btimeout|timed out|stalled\b/i.test(message))
    ) {
      return "provider_timeout";
    }
    if (
      reason === "network_error" ||
      code === "model_network_error" ||
      code === "MODEL_NETWORK_ERROR" ||
      (message !== undefined && /\bECONNRESET|EPIPE|ETIMEDOUT\b/i.test(message))
    ) {
      return "provider_network_error";
    }
  }
  return error instanceof Error ? "provider_stream_error" : "unknown";
}

function isTransientMessage(message: string): boolean {
  return /\b(stream idle|stream stalled|timeout|timed out|ECONNRESET|EPIPE|ETIMEDOUT)\b/i.test(
    message,
  );
}



