import {
  ApiError,
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  isInertEndpointOrigin,
  normalizeSparkEndpointOrigin,
  rewriteSparkEndpointUrl,
  type ApiClient,
  type ApiRequestInit,
} from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { buildSparkSourceHeaders } from "../sourceHeaders.js";
import { withRequestIdHeader } from "./requestIdHeaders.js";

const log = createServiceLogger("node-api-client");

interface NodeApiClientOptions {
  fetchImpl?: typeof fetch;
  /** Returns only a refresh closure that has verified the currently associated business request; calling it must not replay the original business request. */
  resolveAssociatedCredentialRefresh?: (
    input: string | URL,
    headers: Headers,
  ) => Promise<(() => Promise<void>) | null>;
  onForgeJwtInvalid?: (input: string | URL, headers: Headers) => void;
  isForgeJwtRequest?: (input: string | URL, headers: Headers) => boolean | Promise<boolean>;
  isBusinessUnauthorizedRequest?: (
    input: string | URL,
    headers: Headers,
  ) => boolean | Promise<boolean>;
  businessUnauthorizedObservationTimeoutMs?: number;
  resolveBusinessCredentialValidationRequest?: (
    input: string | URL,
    headers: Headers,
  ) => Promise<{ url: string; authorization: string; emptyBodyMeansInvalid: boolean } | null>;
  resolveSparkEndpointOrigin?: () => Promise<string> | string;
  /** The live UI language in host memory; read synchronously, and when not injected or empty, X-Client-Language falls back to the process Intl locale. */
  resolveClientLanguage?: () => string | undefined;
}

const DEFAULT_BUSINESS_UNAUTHORIZED_OBSERVATION_TIMEOUT_MS = 1000;
const MAX_BUSINESS_UNAUTHORIZED_OBSERVATION_BYTES = 64 * 1024;

function waitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
    const cleanup = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
    if (signal.aborted) {
      cleanup();
      abort();
    }
  });
}

function readChunkWithinTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<{ done: boolean; value?: Uint8Array } | null> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  return waitWithAbort(Promise.race([reader.read(), timeout]), signal)
    .catch(() => null)
    .finally(() => clearTimeout(timer));
}

function resolveMethod(init?: ApiRequestInit): string {
  return (init?.method ?? "GET").toUpperCase();
}

function resolveUrl(input: string | URL): string {
  return typeof input === "string" ? input : input.toString();
}

async function readBusinessAuthenticationResponse(
  response: Response,
  timeoutMs: number,
  signal?: AbortSignal | null,
): Promise<"unauthorized" | "empty" | null> {
  // Business interfaces wrap login expiry in HTTP 200, so status alone cannot be relied on; read a replica so the caller's body is not stolen.
  // A continuous SSE has no complete JSON body, and the observer must not wait for the stream to end or introduce recovery semantics.
  if (response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream"))
    return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    if (signal?.aborted) return null;
    const body = response.clone().body;
    if (!body) return "empty";
    reader = body.getReader();
    const decoder = new TextDecoder();
    const deadline = Date.now() + timeoutMs;
    let bytes = 0;
    let text = "";
    while (true) {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) return null;
      const result = await readChunkWithinTimeout(reader, remainingMs, signal);
      if (!result) return null;
      if (result.done) break;
      if (!result.value) return null;
      bytes += result.value.byteLength;
      if (bytes > MAX_BUSINESS_UNAUTHORIZED_OBSERVATION_BYTES) return null;
      text += decoder.decode(result.value, { stream: true });
    }
    text += decoder.decode();
    if (bytes === 0) return "empty";
    const payload: unknown = JSON.parse(text);
    return typeof payload === "object" &&
      payload !== null &&
      "code" in payload &&
      payload.code === 401
      ? "unauthorized"
      : null;
  } catch {
    // An empty body/HTML/corrupted JSON proves only that the request was abnormal, and the login state must not be cleared on that basis.
    return null;
  } finally {
    // The observation replica is best-effort; on timeout, over-limit or parse failure cancel promptly, and it must not hold the connection.
    if (reader) void reader.cancel().catch(() => undefined);
  }
}

function readHeaderKeys(headers: RequestInit["headers"] | undefined): string[] {
  if (!headers) {
    return [];
  }
  return [...new Headers(headers).keys()].sort();
}

function isRequestForEndpoint(input: string | URL, endpointOrigin: string): boolean {
  try {
    return new URL(resolveUrl(input)).origin === normalizeSparkEndpointOrigin(endpointOrigin);
  } catch {
    return false;
  }
}

function withSparkEndpointHeaders(
  headers: RequestInit["headers"] | undefined,
  endpointOrigin: string,
  clientLanguage: string | undefined,
): RequestInit["headers"] {
  const next = new Headers(buildSparkSourceHeaders({ clientLanguage }));
  if (headers) {
    new Headers(headers).forEach((value, key) => {
      next.set(key, value);
    });
  }

  if (next.get("HTTP-Referer") === DEFAULT_SPARK_ENDPOINT_ORIGIN) {
    next.set("HTTP-Referer", endpointOrigin);
  }
  return next;
}

function resolveRequestHeaders(
  requestInput: string | URL,
  headers: RequestInit["headers"] | undefined,
  endpointOrigin: string,
  clientLanguage: string | undefined,
): RequestInit["headers"] | undefined {
  if (!isRequestForEndpoint(requestInput, endpointOrigin)) {
    return headers;
  }

  // Spark backend requests used to have the source header added manually on only some business paths.
  // Now inject uniformly at the ApiClient exit by endpoint origin, to avoid chains such as OAuth/config/billing/snapshot being missed.
  return withSparkEndpointHeaders(headers, endpointOrigin, clientLanguage);
}

export class NodeApiClient implements ApiClient {
  private readonly fetchImpl?: typeof fetch;
  private readonly resolveAssociatedCredentialRefresh?: NodeApiClientOptions["resolveAssociatedCredentialRefresh"];
  private readonly resolveSparkEndpointOrigin?: () => Promise<string> | string;
  private readonly resolveClientLanguage?: NodeApiClientOptions["resolveClientLanguage"];
  private readonly onForgeJwtInvalid?: (input: string | URL, headers: Headers) => void;
  private readonly isForgeJwtRequest?: NodeApiClientOptions["isForgeJwtRequest"];
  private readonly isBusinessUnauthorizedRequest?: NodeApiClientOptions["isBusinessUnauthorizedRequest"];
  private readonly businessUnauthorizedObservationTimeoutMs: number;
  private readonly resolveBusinessCredentialValidationRequest?: NodeApiClientOptions["resolveBusinessCredentialValidationRequest"];
  private readonly businessValidations = new Map<
    string,
    {
      promise: Promise<boolean>;
      controller: AbortController;
      subscribers: number;
    }
  >();

  constructor(options: NodeApiClientOptions = {}) {
    this.fetchImpl = options.fetchImpl;
    this.resolveAssociatedCredentialRefresh = options.resolveAssociatedCredentialRefresh;
    this.onForgeJwtInvalid = options.onForgeJwtInvalid;
    this.isForgeJwtRequest = options.isForgeJwtRequest;
    this.isBusinessUnauthorizedRequest = options.isBusinessUnauthorizedRequest;
    this.resolveBusinessCredentialValidationRequest =
      options.resolveBusinessCredentialValidationRequest;
    this.businessUnauthorizedObservationTimeoutMs =
      options.businessUnauthorizedObservationTimeoutMs ??
      DEFAULT_BUSINESS_UNAUTHORIZED_OBSERVATION_TIMEOUT_MS;
    this.resolveSparkEndpointOrigin = options.resolveSparkEndpointOrigin;
    this.resolveClientLanguage = options.resolveClientLanguage;
  }

  private async confirmBusinessCredentialInvalid(
    input: string | URL,
    headers: Headers,
    response: Response,
    evidence: "unauthorized" | "empty" | null,
    signal?: AbortSignal | null,
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    const check = await this.resolveBusinessCredentialValidationRequest?.(input, headers);
    if (!check || signal?.aborted) return false;
    const requestUrl = new URL(input),
      identityUrl = new URL(check.url);
    if (requestUrl.origin === identityUrl.origin && requestUrl.pathname === identityUrl.pathname)
      return response.status === 200 && evidence === "empty" && check.emptyBodyMeansInvalid;
    const key = JSON.stringify([check.url, check.authorization]);
    let entry = this.businessValidations.get(key);
    if (!entry) {
      const controller = new AbortController();
      const validationSignal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(this.businessUnauthorizedObservationTimeoutMs),
      ]);
      // An empty pricing/PAT response or an ordinary 403 must not log out directly. Reuse the transport to verify identity, without recursively triggering the observer.
      const validation = Promise.resolve()
        .then(async () => {
          try {
            const identity = await waitWithAbort(
              (this.fetchImpl ?? globalThis.fetch)(check.url, {
                method: "GET",
                redirect: "error",
                headers: withRequestIdHeader({
                  Authorization: check.authorization,
                  "Content-Type": "application/json",
                }),
                signal: validationSignal,
              }),
              validationSignal,
            );
            if (identity.status === 401) return true;
            if (identity.status !== 200 && identity.status !== 403) return false;
            const result = await readBusinessAuthenticationResponse(
              identity,
              this.businessUnauthorizedObservationTimeoutMs,
              validationSignal,
            );
            return (
              result === "unauthorized" ||
              (identity.status === 200 && result === "empty" && check.emptyBodyMeansInvalid)
            );
          } catch {
            // When verification is offline, times out or has an unclear format, only the login may be kept; a probe failure must not stand in for evidence of auth invalidation.
            return false;
          }
        })
        .finally(() => {
          if (this.businessValidations.get(key)?.promise === validation)
            this.businessValidations.delete(key);
        });
      entry = { promise: validation, controller, subscribers: 0 };
      this.businessValidations.set(key, entry);
    }
    entry.subscribers += 1;
    try {
      return await waitWithAbort(entry.promise, signal);
    } finally {
      // Verification used to wait independently, so after the original request was canceled it stayed pending and might log out; each subscriber now closes out independently,
      // and only when the last one leaves is the shared transport canceled, to avoid affecting concurrent requests still waiting.
      entry.subscribers -= 1;
      if (entry.subscribers === 0) {
        entry.controller.abort();
        if (this.businessValidations.get(key) === entry) this.businessValidations.delete(key);
      }
    }
  }

  async request(input: string | URL, init?: ApiRequestInit): Promise<Response> {
    const endpointOrigin = this.resolveSparkEndpointOrigin
      ? await this.resolveSparkEndpointOrigin()
      : undefined;
    const activeEndpointOrigin = endpointOrigin ?? DEFAULT_SPARK_ENDPOINT_ORIGIN;
    const requestInput = rewriteSparkEndpointUrl(input, activeEndpointOrigin);
    const url = resolveUrl(requestInput);
    // Spark: the vendor gate swaps vendor addresses for an inert loopback address. Nothing listens
    // there, and on Windows a refused connection can take seconds, so fail at once without a network call.
    if (isInertEndpointOrigin(new URL(url).origin)) {
      throw new Error("vendor endpoints are off; request not sent");
    }
    const method = resolveMethod(init);
    const timeoutMs = init?.timeoutMs;
    const controller = timeoutMs && timeoutMs > 0 ? new AbortController() : null;
    let didTimeout = false;
    const timer =
      controller && timeoutMs
        ? setTimeout(() => {
            didTimeout = true;
            controller.abort();
          }, timeoutMs)
        : null;

    try {
      const signal = controller
        ? init?.signal
          ? AbortSignal.any([init.signal, controller.signal])
          : controller.signal
        : init?.signal;
      if (signal?.aborted) {
        throw new DOMException("The operation was aborted.", "AbortError");
      }
      const fetchImpl = this.fetchImpl ?? globalThis.fetch;
      // X-Client-Language used to take the process Intl locale: when launched from the Dock with no LANG it fell back to en-US, and did not follow the UI language.
      // The host injects the live UI language in memory; read synchronously, with no I/O, and without changing the request's cancel and timeout semantics.
      const requestHeaders = withRequestIdHeader(
        resolveRequestHeaders(
          requestInput,
          init?.headers,
          activeEndpointOrigin,
          this.resolveClientLanguage?.(),
        ),
      );
      if (isRequestForEndpoint(requestInput, activeEndpointOrigin)) {
        // Debug note: only header keys are recorded here, so sensitive values such as Authorization / token do not hit the disk.
        log.debug(undefined, "forge endpoint request headers prepared", {
          headerKeys: readHeaderKeys(requestHeaders),
          method,
          url,
        });
      }
      const { authFailurePolicy, ...fetchInit } = init ?? {};
      let refreshAssociatedCredential: (() => Promise<void>) | null = null;
      if (authFailurePolicy !== "caller-handled" && this.resolveAssociatedCredentialRefresh) {
        try {
          // Capture ownership before the network; even the same token in another generation of login cannot take over the old request's refresh.
          refreshAssociatedCredential = await waitWithAbort(
            this.resolveAssociatedCredentialRefresh(requestInput, new Headers(requestHeaders)),
            signal,
          );
        } catch {
          if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
          log.debug(undefined, "associated OAuth request classification did not complete");
        }
      }
      const response = await fetchImpl(requestInput, {
        ...fetchInit,
        headers: requestHeaders,
        ...(signal ? { signal } : {}),
      });
      if (refreshAssociatedCredential && [200, 401, 403].includes(response.status)) {
        // Read-only response replica, associating in the background. It does not wait for the profile, and neither replays the payment/original request nor rewrites its error.
        const evidence =
          response.status === 401
            ? Promise.resolve("unauthorized" as const)
            : readBusinessAuthenticationResponse(
                response,
                this.businessUnauthorizedObservationTimeoutMs,
                signal,
              );
        void evidence
          .then(async (result) => {
            if (result === "unauthorized" && !signal?.aborted) {
              await refreshAssociatedCredential();
              log.info(undefined, "associated OAuth rejection recovery completed");
            }
          })
          .catch(() => {
            log.debug(undefined, "associated OAuth profile refresh did not complete");
          });
      }
      if (
        authFailurePolicy !== "caller-handled" &&
        [200, 401, 403].includes(response.status) &&
        this.onForgeJwtInvalid
      ) {
        try {
          await waitWithAbort(
            (async () => {
              const requestHeadersForObservation = new Headers(requestHeaders);
              const isCurrentSparkJwtRequest = await this.isForgeJwtRequest?.(
                requestInput,
                requestHeadersForObservation,
              );
              if (isCurrentSparkJwtRequest) {
                let invalid = response.status === 401;
                if (
                  !invalid &&
                  (await this.isBusinessUnauthorizedRequest?.(
                    requestInput,
                    requestHeadersForObservation,
                  ))
                ) {
                  const evidence = await readBusinessAuthenticationResponse(
                    response,
                    this.businessUnauthorizedObservationTimeoutMs,
                    signal,
                  );
                  invalid = evidence === "unauthorized";
                  if (
                    !invalid &&
                    (response.status === 403 || (response.status === 200 && evidence === "empty"))
                  )
                    invalid = await this.confirmBusinessCredentialInvalid(
                      requestInput,
                      requestHeadersForObservation,
                      response,
                      evidence,
                      signal,
                    );
                }
                if (invalid && !signal?.aborted)
                  this.onForgeJwtInvalid?.(requestInput, requestHeadersForObservation);
              }
            })(),
            signal,
          );
        } catch (error) {
          if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
          log.warn("forge jwt invalid response observation failed", { error });
        }
      }
      if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
      return response;
    } catch (error) {
      if (error instanceof ApiError) {
        throw error;
      }

      if (error instanceof DOMException && error.name === "AbortError") {
        throw new ApiError({
          message:
            didTimeout && timeoutMs ? `Request timed out after ${timeoutMs}ms` : error.message,
          url,
          method,
          cause: error,
        });
      }

      const message = error instanceof Error ? error.message : String(error);
      throw new ApiError({
        message,
        url,
        method,
        cause: error,
      });
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }
}

export function createNodeApiClient(options: NodeApiClientOptions = {}): ApiClient {
  return new NodeApiClient(options);
}
