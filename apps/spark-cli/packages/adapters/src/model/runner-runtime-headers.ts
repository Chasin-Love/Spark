import {
  SPARK_PROVIDER_CONFIG_NETWORK_ERROR,
  SPARK_PROVIDER_PROJECT_TOKEN_NETWORK_ERROR,
  type RequestVerificationReason,
} from "@spark/shared";
import type { ModelRequestAuth } from "@spark/contracts";
import { ModelErrorCode, ModelProtocolError } from "@spark/contracts";
import type { AiSdkModelTextRequest, ResolvedAiSdkModel } from "./runner-runtime.js";

export class RuntimeHeadersRefreshError extends Error {
  readonly retryable: boolean;
  /** A request-validation config read failure has dedicated retry copy; a project Token transport failure shows as a normal network error.*/
  readonly configNetwork: boolean;
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "RuntimeHeadersRefreshError";
    // Only the Host's structured classification is trusted; legacy copy may also come from an invalid config and must not widen retries by text.
    const code =
      typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
    this.configNetwork = code === SPARK_PROVIDER_CONFIG_NETWORK_ERROR;
    // Bug cause (ZCT-2122890271808978944 etc.): a project Token disconnect/timeout used to have no structured code,
    // and a cold-cache re-auth failure ended the whole turn directly. The Host now marks these two transport failures with -32033, merged into the same network_error budget.
    this.retryable = this.configNetwork || code === SPARK_PROVIDER_PROJECT_TOKEN_NETWORK_ERROR;
  }
}

export async function resolveModelForAttempt(input: {
  attempt: number;
  reason?: RequestVerificationReason;
  request: AiSdkModelTextRequest;
  resolveModel: (requestAuth?: ModelRequestAuth) => ResolvedAiSdkModel;
}): Promise<ResolvedAiSdkModel> {
  const signal = input.request.abortSignal;
  signal?.throwIfAborted();
  const boundModel = input.resolveModel();
  if (!input.request.refreshRuntimeHeadersBeforeAttempt) return boundModel;
  try {
    const refreshResult = await waitForHeaders(
      () =>
        input.request.refreshRuntimeHeadersBeforeAttempt!({
          attempt: input.attempt,
          reason: input.reason ?? "model-request",
          abortSignal: signal,
          providerId: String(boundModel.providerId),
          modelId: String(boundModel.modelId),
          traceContext: input.request.traceContext,
        }),
      signal,
    );
    signal?.throwIfAborted();
    if (!refreshResult.headersApplied || !refreshResult.requestAuth) {
      throw new Error("Provider request auth was not returned before model request attempt.");
    }
    // The current binding projects full auth material onto private requests, writing no shared Registry and reselecting no model.
    return input.resolveModel(refreshResult.requestAuth);
  } catch (error) {
    if (signal?.aborted) throw error;
    // A missing execution-scope credential already has a stable error code; it must not be swallowed by the headers-waiting generic wrapper.
    if (
      error instanceof ModelProtocolError &&
      error.code === ModelErrorCode.ModelRequestAuthMissing
    )
      throw error;
    throw new RuntimeHeadersRefreshError(error);
  }
}

async function waitForHeaders<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return run();
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return run();
      })
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
