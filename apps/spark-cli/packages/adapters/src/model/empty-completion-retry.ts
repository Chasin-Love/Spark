import { ModelErrorCode, ModelFailureReason, ModelRetryReason } from "@spark/contracts";
import type { Logger, ModelRequestAdmission, ModelStatusSink } from "@spark/contracts";
import type { ClassifiedModelFailure } from "./failure-classifier.js";
import type { AttemptAdmission } from "./request-admission.js";
import {
  calculateRetryDelay,
  logRetryDelayDecision,
  retryDelayWithAdmissionCooldown,
  sleep,
} from "./runner-retry.js";
import { publishModelStatus, type ModelStatusContext } from "./runner-status.js";
import type { ResolvedAiSdkModelRetryOptions } from "./retry-policy.js";

export const EMPTY_COMPLETION_MAX_RETRIES = 1;
export const EMPTY_COMPLETION_MESSAGE =
  "Model returned no text, no tool calls, and no usage before completing the turn.";

export function createEmptyCompletionFailure(): ClassifiedModelFailure {
  return {
    code: ModelErrorCode.InvalidModelResponse,
    message: EMPTY_COMPLETION_MESSAGE,
    reason: ModelFailureReason.Unknown,
    retryReason: ModelRetryReason.ServerError,
    retryable: true,
  };
}

export function canRetryEmptyCompletion(input: {
  abortSignal?: AbortSignal;
  attempt: number;
  maxAttempts: number;
  retryCount: number;
}): boolean {
  return (
    !input.abortSignal?.aborted &&
    input.retryCount < EMPTY_COMPLETION_MAX_RETRIES &&
    input.attempt < input.maxAttempts
  );
}

export async function scheduleEmptyCompletionRetry(input: {
  abortSignal?: AbortSignal;
  /** This attempt's admission ticket: returned before backoff (idempotent, with the outer finally as the usual backstop).*/
  admission?: AttemptAdmission;
  attempt: number;
  completedAt: number;
  errorPhase: "response" | "stream";
  logger?: Logger;
  /** The request's admission port: reads retry cooldown (only the main agent's observer implements it; other ports read 0).*/
  modelRequestAdmission?: ModelRequestAdmission;
  requestHeaders: Record<string, string>;
  requestStatusSink?: ModelStatusSink;
  responseHeaders: Record<string, string>;
  retry: ResolvedAiSdkModelRetryOptions;
  retryBudgetAttempt: number;
  startedAt: number;
  statusContext: ModelStatusContext;
  statusSink?: ModelStatusSink;
  streamOutputCommitted?: boolean;
}): Promise<void> {
  const failure = createEmptyCompletionFailure();
  await publishModelStatus(
    {
      ...input.statusContext,
      attempt: input.attempt,
      durationMs: input.completedAt - input.startedAt,
      errorCode: failure.code,
      errorPhase: input.errorPhase,
      message: failure.message,
      reason: failure.reason,
      requestHeaderCount: Object.keys(input.requestHeaders).length,
      requestHeaders: input.requestHeaders,
      responseHeaderCount: Object.keys(input.responseHeaders).length,
      responseHeaders: input.responseHeaders,
      retryable: true,
      ...(input.streamOutputCommitted !== undefined
        ? { streamOutputCommitted: input.streamOutputCommitted }
        : {}),
      timestamp: new Date(input.completedAt).toISOString(),
      type: "model_request_failed",
    },
    {
      logger: input.logger,
      requestStatusSink: input.requestStatusSink,
      statusSink: input.statusSink,
    },
  );

  // Same rule as other normal retries: the wait takes max(local backoff, the admission port's remaining cooldown), with positive jitter when the cooldown stretches the wait.
  // Only the main agent's observer reports a cooldown; sub-agent / workflow ports read 0, so the wait stays local backoff.
  const { admissionCooldownMs, backoffMs, delayMs } = retryDelayWithAdmissionCooldown({
    admission: input.modelRequestAdmission,
    backoffMs: calculateRetryDelay(input.retry, input.retryBudgetAttempt),
    jitter: input.retry.jitter,
    statusContext: input.statusContext,
  });
  logRetryDelayDecision({
    admissionCooldownMs,
    attempt: input.attempt,
    backoffMs,
    canRetry: true,
    delayMs,
    failure,
    logger: input.logger,
    responseHeaders: input.responseHeaders,
    statusContext: input.statusContext,
  });
  await publishModelStatus(
    {
      ...input.statusContext,
      attempt: input.attempt,
      delayMs,
      errorCode: failure.code,
      message: failure.message,
      nextAttempt: input.attempt + 1,
      reason: failure.retryReason,
      requestHeaderCount: Object.keys(input.requestHeaders).length,
      requestHeaders: input.requestHeaders,
      responseHeaderCount: Object.keys(input.responseHeaders).length,
      responseHeaders: input.responseHeaders,
      retryAfterMs: failure.retryAfterMs,
      timestamp: new Date().toISOString(),
      type: "model_retry_scheduled",
    },
    {
      logger: input.logger,
      requestStatusSink: input.requestStatusSink,
      statusSink: input.statusSink,
    },
  );
  // No ticket is held during backoff (consistent with other retries); the slot goes to others, and the retry re-admits.
  //
  // These two status events are NOT re-delivered to the ticket: the governor keeps this attempt's signal as-is, still release-means-\`ended\` (an empty response is not a concurrency
  // signal). Re-delivery would turn \`retry_scheduled{server_error}\` into \`failedTransient\`, clearing the success streak
  // and changing the workflow cap's growth; here only the return moves before the sleep.
  input.admission?.release();
  await sleep(delayMs, input.abortSignal);
}
