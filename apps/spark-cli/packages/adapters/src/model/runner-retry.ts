import {
  ModelErrorCode,
  ModelFailureReason,
  type Logger,
  type ModelRequestAdmission,
} from "@spark/contracts";
import { isProviderBusinessError } from "./model-execution.js";
import { findProviderBusinessError, type ClassifiedModelFailure } from "./failure-classifier.js";
import { readMappedAiSdkProviderBusinessError } from "./failure-ai-sdk-provider-error.js";
import { unwrapRetryError } from "./failure-inspection.js";
import { readAdmissionRetryCooldownMs } from "./request-admission.js";
import {
  AiSdkModelAdapterError,
  ModelErrorSource,
  type ModelErrorSource as ModelErrorSourceType,
} from "./errors.js";
import { retryWaitJitterSpreadMs, type ResolvedAiSdkModelRetryOptions } from "./retry-policy.js";
import { modelStatusContextToLogContext, type ModelStatusContext } from "./runner-status.js";
import { modelFailureAttributionFields } from "./runner-telemetry.js";

const MAX_REASONABLE_RETRY_AFTER_MS = 5 * 60_000;
const RELIABLE_ATTRIBUTION_CONTEXT_KEYS = [
  "errorPhase",
  "exceptionKind",
  "providerCode",
  "providerRequestId",
  "reason",
  "responseBodySummary",
  "responseStatus",
  "retryable",
  "source",
  "statusCode",
] as const;

export class TerminalStreamChunkError extends Error {
  constructor(readonly adapterError: AiSdkModelAdapterError) {
    super(adapterError.message);
    this.name = "TerminalStreamChunkError";
    // The stream-termination wrapper copies only message, losing the underlying network cause; cause is exposed without changing copy or retry policy.
    this.cause = adapterError.cause ?? adapterError;
  }
}

export function calculateRetryDelay(
  retry: ResolvedAiSdkModelRetryOptions,
  attempt: number,
  retryAfterMs?: number,
): number {
  const uncapped = retry.baseDelayMs * retry.backoffFactor ** Math.max(0, attempt - 1);
  const capped = Math.min(uncapped, retry.maxDelayMs);
  // Providers return retry-after values from tens of seconds to minutes;
  // the old 60s cap would degrade a legitimate rate-limit wait into a short local backoff.
  if (isReasonableRetryAfterMs(retryAfterMs, uncapped)) {
    // A batch of requests rate-limited at the same moment gets the same retry-after: without jitter they would wake in the same millisecond and hit the
    // rate limit together again (the 2026-10 production 1302 storm). Jitter only adds delay, never earlier than the provider-required time.
    // The jitter band (at most 20%, no more than 5 seconds) is at retryWaitJitterSpreadMs.
    if (!retry.jitter) return retryAfterMs;
    return retryAfterMs + Math.round(Math.random() * retryWaitJitterSpreadMs(retryAfterMs));
  }

  if (!retry.jitter || capped === 0) {
    return capped;
  }

  return Math.round(capped * (0.5 + Math.random() * 0.5));
}

/**
 * The retry wait takes \`max(local backoff, remaining cooldown reported by the admission port)\`; the cooldown part is capped at {@link MAX_REASONABLE_RETRY_AFTER_MS},
 * and local backoff itself is unaffected (cooldown can only lengthen the wait, never shorten it).
 *
 * The main agent is an observer: its first request neither queues nor reads cooldown (the user's own conversation does not queue behind workflows), but a retry sent during the cooldown
 * on the usual 2s, 4s... schedule is almost certainly another 1302, wasting retry counts (2026-11 production: in 3.17.x, 94% of "10 retries exhausted"
 * segments came from the main loop). The cooldown comes from the Retry-After other requests in the same provider/model bucket (other sessions, subagents, workflows, tool-side requests)
 * received, or the backoff they computed themselves when Retry-After is absent (docs/dynamic-workflow/concurrency.md
 * 「Cooldown and idle reset」）。
 */
export function applyAdmissionRetryCooldown(backoffMs: number, cooldownMs: number): number {
  if (!(cooldownMs > 0)) return backoffMs;
  return Math.max(backoffMs, Math.min(cooldownMs, MAX_REASONABLE_RETRY_AFTER_MS));
}

/**
 * The final wait for a normal retry (not off-peak queueing): local backoff plus the admission port's remaining cooldown. Shared by the three retry points (generate, the stream
 * outer layer, and the in-stream SSE error chunk); the cooldown is read by this request's model identity (the same key as admission).
 *
 * When the cooldown stretched the wait (with \`retry.jitter\` on), a segment of positive jitter is added after it, at the same band as Retry-After
 * ({@link retryWaitJitterSpreadMs}): requests waiting on the same cooldown (multiple main sessions, the main agent's sidecar)
 * would otherwise wake in the same millisecond and hit the rate limit together again. Jitter only adds delay, never earlier than the cooldown; the total wait still stays within 5 minutes.
 * When the cooldown did not stretch the wait, the wait is local backoff itself (which already has its own jitter), with nothing added.
 */
export function retryDelayWithAdmissionCooldown(input: {
  admission?: ModelRequestAdmission;
  backoffMs: number;
  jitter: boolean;
  statusContext: Pick<ModelStatusContext, "modelId" | "providerId">;
}): { admissionCooldownMs: number; backoffMs: number; delayMs: number } {
  const admissionCooldownMs = readAdmissionRetryCooldownMs(input.admission, {
    providerId: String(input.statusContext.providerId),
    modelId: String(input.statusContext.modelId),
  });
  const waitMs = applyAdmissionRetryCooldown(input.backoffMs, admissionCooldownMs);
  const delayMs =
    input.jitter && waitMs > input.backoffMs
      ? Math.min(
          waitMs + Math.round(Math.random() * retryWaitJitterSpreadMs(waitMs)),
          MAX_REASONABLE_RETRY_AFTER_MS,
        )
      : waitMs;
  return { admissionCooldownMs, backoffMs: input.backoffMs, delayMs };
}

export async function sleep(delayMs: number, abortSignal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    if (abortSignal?.aborted) {
      throw createAbortError(abortSignal);
    }
    return;
  }

  await new Promise<void>((resolve, reject) => {
    if (abortSignal?.aborted) {
      reject(createAbortError(abortSignal));
      return;
    }

    const timeout = setTimeout(resolve, delayMs);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(createAbortError(abortSignal));
    };
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function logRetryDelayDecision(input: {
  /** The remaining cooldown reported by the admission port (only an observer reports it); not recorded when 0 or absent.*/
  admissionCooldownMs?: number;
  attempt: number;
  /** Local backoff before cooldown is added; recorded only when cooldown was added, to tell "backing off" from "waiting on cooldown" apart.*/
  backoffMs?: number;
  canRetry: boolean;
  delayMs?: number;
  failure: ClassifiedModelFailure;
  logger?: Logger;
  responseHeaders: Record<string, string>;
  statusContext: ModelStatusContext;
}): void {
  // retry-after can break at any layer: header retention, error normalization, or delay computation;
  // the safe header summary and final wait time are recorded here centrally, so they can be located directly after a repro.
  const cooldownApplied = input.admissionCooldownMs !== undefined && input.admissionCooldownMs > 0;
  input.logger?.warn("Model retry delay decision inspected", {
    ...modelStatusContextToLogContext(input.statusContext, input.attempt),
    ...(cooldownApplied
      ? { admissionCooldownMs: input.admissionCooldownMs, backoffMs: input.backoffMs }
      : {}),
    canRetry: input.canRetry,
    delayMs: input.delayMs,
    event: "model.retry.delay.resolved",
    nextAttempt: input.canRetry ? input.attempt + 1 : undefined,
    reason: input.failure.reason,
    retryAfterHeader: readHeader(input.responseHeaders, "retry-after"),
    retryAfterMs: input.failure.retryAfterMs,
    retryAfterMsHeader: readHeader(input.responseHeaders, "retry-after-ms"),
    retryAfterSource: retryAfterSource(input.failure.retryAfterMs, input.responseHeaders),
    retryReason: input.failure.retryReason,
    status: input.canRetry ? "waiting" : "failed",
    statusCode: input.failure.statusCode,
    xShouldRetryHeader: readHeader(input.responseHeaders, "x-should-retry"),
  });
}

export function toAdapterError(
  error: unknown,
  failure: ClassifiedModelFailure,
  statusContext: ModelStatusContext,
  attempt: number,
  additionalContext?: Record<string, unknown>,
): AiSdkModelAdapterError {
  const unwrapped = unwrapRetryError(error);
  const providerBusinessError =
    findProviderBusinessError(unwrapped) ?? readMappedAiSdkProviderBusinessError(unwrapped);
  const normalizedContext = {
    attempt,
    maxAttempts: statusContext.maxAttempts,
    modelId: statusContext.modelId,
    ...modelFailureAttributionFields(unwrapped, failure, additionalContext?.errorPhase),
    ...providerBusinessErrorContext(providerBusinessError),
    providerId: statusContext.providerId,
    // Once the error leaves the adapter, the actual protocol and transport can no longer be derived back; safe facts are kept at the normalization boundary.
    providerKind: statusContext.providerKind,
    reason: failure.reason,
    requestId: statusContext.requestId,
    retryable: failure.retryable,
    // Retry-After lives only inside the classification result and is lost once it leaves the adapter; the workflow's quota-stop notification
    // needs it to compute resetAt, so it is carried out with the normalization context.
    ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
    source: modelFailureSource(providerBusinessError ?? error, failure, additionalContext),
    statusCode: failure.statusCode,
    traceId: statusContext.traceId,
    transport: statusContext.transport,
  };

  if (error instanceof AiSdkModelAdapterError) {
    // An existing adapter error's causal attribution may come from reliable evidence closer to the failure scene;
    // rewrapping it and overriding with the runner's coarse classification would change attribution and error identity. Here only missing attribution and current-request facts are filled in.
    return error.enrichContext({
      ...error.context,
      ...normalizedContext,
      ...additionalContext,
      ...existingReliableAttributionContext(error.context),
    });
  }

  return new AiSdkModelAdapterError(failure.code, failure.message, {
    cause: error,
    context: {
      ...normalizedContext,
      ...additionalContext,
    },
  });
}

function existingReliableAttributionContext(
  context: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (!context) return {};

  return Object.fromEntries(
    RELIABLE_ATTRIBUTION_CONTEXT_KEYS.flatMap((key) =>
      context[key] === undefined ? [] : [[key, context[key]]],
    ),
  );
}

function modelFailureSource(
  error: unknown,
  failure: ClassifiedModelFailure,
  additionalContext?: Record<string, unknown>,
): ModelErrorSourceType {
  const reason = failure.reason;
  if (reason === ModelFailureReason.Cancelled) return ModelErrorSource.Runtime;
  if (
    reason === ModelFailureReason.NetworkError ||
    reason === ModelFailureReason.ProxyError ||
    reason === ModelFailureReason.StaleConnection ||
    reason === ModelFailureReason.StreamIdleTimeout ||
    reason === ModelFailureReason.Timeout ||
    reason === ModelFailureReason.TlsError
  ) {
    return ModelErrorSource.Network;
  }

  if (failure.statusCode !== undefined || isProviderBusinessError(error)) {
    return ModelErrorSource.Provider;
  }

  if (failure.code === ModelErrorCode.InvalidModelResponse) {
    return ModelErrorSource.Provider;
  }

  // After the SSE is created and the response body entered, even without a status/code from the provider,
  // there is already a clear upstream-boundary fact; judging only by status/provider error would misclassify such unknown failures as runtime.
  if (
    additionalContext?.streamFailurePhase === "response_body" ||
    additionalContext?.errorPhase === "response" ||
    additionalContext?.errorPhase === "stream" ||
    additionalContext?.errorPhase === "parse"
  ) {
    return ModelErrorSource.Provider;
  }

  // invalid_request/unknown covers both pre-request local config validation and provider response failures;
  // attributing by reason alone would blame errors that never sent a network request on the provider. Without upstream evidence, it is attributed to runtime.
  if (
    reason === ModelFailureReason.InvalidRequest ||
    reason === ModelFailureReason.ProviderNotConfigured ||
    reason === ModelFailureReason.Unknown
  ) {
    return ModelErrorSource.Runtime;
  }

  return ModelErrorSource.Provider;
}

function isReasonableRetryAfterMs(
  value: number | undefined,
  exponentialDelayMs: number,
): value is number {
  return (
    value !== undefined &&
    Number.isFinite(value) &&
    value >= 0 &&
    (value <= MAX_REASONABLE_RETRY_AFTER_MS || value < exponentialDelayMs)
  );
}

function retryAfterSource(
  retryAfterMs: number | undefined,
  headers: Record<string, string>,
): string {
  const xShouldRetry = readHeader(headers, "x-should-retry")?.trim().toLowerCase();
  if (xShouldRetry === "false" || xShouldRetry === "0") {
    return "blocked_by_x_should_retry";
  }
  if (retryAfterMs !== undefined) {
    return "provider_header";
  }
  if (readHeader(headers, "retry-after-ms") !== undefined || readHeader(headers, "retry-after")) {
    return "header_unparsed_or_ignored";
  }
  return "missing";
}

function readHeader(headers: Record<string, string>, name: string): string | undefined {
  const normalizedName = name.toLowerCase();
  return Object.entries(headers).find(([key]) => key.toLowerCase() === normalizedName)?.[1];
}

function createAbortError(abortSignal?: AbortSignal): Error {
  const reason = abortSignal?.reason;
  if (reason instanceof Error) {
    return reason;
  }
  const error = new Error("The model request was cancelled.");
  error.name = "AbortError";
  return error;
}

function providerBusinessErrorContext(error: unknown): Record<string, unknown> | undefined {
  if (!isProviderBusinessError(error)) {
    return undefined;
  }

  return {
    providerCode: error.providerCode,
    providerRequestId: error.providerRequestId,
    responseBodySummary: error.responseBodySummary,
    responseStatus: error.responseStatus,
  };
}
