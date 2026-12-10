import { z } from "zod";
import {
  resolveClientConfigRefreshIntervalMs,
  resolveOptionalSparkAuthorization,
  type SparkJwtTokenResolver,
} from "@spark/shared";
import { decodeSparkBuiltinRelease, type SparkBuiltinRelease } from "./forge-builtin-release.js";

const clientConfigSchema = z
  .object({
    code: z.literal(0),
    data: z
      .object({
        configs: z
          .object({
            builtin_provider_config_json: z
              .string()
              .url()
              .refine((value) => {
                const url = new URL(value);
                // Intranet and test deployments also serve HTTP config URLs; protocol admission does not differ by product environment.
                return (
                  (url.protocol === "https:" || url.protocol === "http:") &&
                  !url.username &&
                  !url.password
                );
              })
              .optional(),
          })
          .passthrough(),
      })
      .passthrough(),
  })
  .passthrough();

export interface SparkBuiltinDownloadOptions {
  readonly endpointOrigin: string;
  readonly appVersion: string;
  readonly platform: string;
  readonly request: (url: string | URL, init: RequestInit) => Promise<Response>;
  readonly signal?: AbortSignal;
  readonly resolveForgeJwtToken?: SparkJwtTokenResolver;
  /** When the first-hop delivered URL equals it, skip the CDN request; the caller decides when a fallback re-download is needed. */
  readonly reuseUrl?: string;
}

/** Every result carries the first-hop delivered refresh interval so the synchronizer can schedule the next round. */
export type SparkBuiltinDownloadResult =
  | {
      readonly kind: "release";
      readonly release: SparkBuiltinRelease;
      readonly url: string;
      readonly refreshIntervalMs: number;
    }
  | { readonly kind: "not-modified"; readonly url: string; readonly refreshIntervalMs: number }
  | { readonly kind: "missing"; readonly refreshIntervalMs: number };

/** Download boundary shared by App/CLI. The total budget covers both request bodies and does not rely on ApiClient's response-header timeout. */
export async function downloadSparkBuiltinRelease(
  options: SparkBuiltinDownloadOptions,
): Promise<SparkBuiltinDownloadResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 20_000);
  timer.unref?.();
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  let stage = "client-config";
  try {
    const url = new URL("/api/v1/client/configs", options.endpointOrigin);
    url.searchParams.set("app_version", options.appVersion);
    url.searchParams.set("platform", options.platform);
    const authorization = await resolveOptionalSparkAuthorization(options.resolveForgeJwtToken);
    const payload = clientConfigSchema.parse(await readJson(url, authorization));
    // Interval and URL validate independently: a bad interval only falls back to the default and must not fail the whole Built-in refresh.
    const refreshIntervalMs = resolveClientConfigRefreshIntervalMs(payload.data.configs);
    const downloadUrl = payload.data.configs.builtin_provider_config_json;
    if (downloadUrl === undefined) return { kind: "missing", refreshIntervalMs };
    if (downloadUrl === options.reuseUrl) {
      return { kind: "not-modified", url: downloadUrl, refreshIntervalMs };
    }
    stage = "cdn";
    const release = decodeSparkBuiltinRelease(await readJson(new URL(downloadUrl)));
    return { kind: "release", release, url: downloadUrl, refreshIntervalMs };
  } catch (error) {
    // Never hand URLs with queries, response bodies or Schema inputs (may hold credentials) to upper-layer logs.
    const reason = signal.aborted
      ? timedOut
        ? "timeout"
        : "cancelled"
      : error instanceof DownloadBoundaryError
        ? error.message
        : error instanceof z.ZodError
          ? `invalid schema at ${error.issues[0]?.path.join(".") || "root"} (${error.issues[0]?.code})`
          : "invalid response";
    throw new Error(`Spark Built-in ${stage}: ${reason}`);
  } finally {
    clearTimeout(timer);
  }

  async function readJson(url: URL, authorization?: string | null): Promise<unknown> {
    signal.throwIfAborted();
    // Only the first-hop config request takes the optional login header; CDN calls omit it to avoid leaking the JWT to the resource origin.
    const response = await abortable(
      options
        .request(url, {
          method: "GET",
          signal,
          credentials: "omit",
          redirect: "error",
          ...(authorization ? { headers: { Authorization: authorization } } : {}),
        })
        .then((value) => {
          if (signal.aborted) {
            void value.body?.cancel().catch(() => {});
            signal.throwIfAborted();
          }
          return value;
        }),
      signal,
    );
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new DownloadBoundaryError(`HTTP ${response.status}`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new DownloadBoundaryError("empty body");
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const part = await abortable(reader.read(), signal);
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 10_000_000) throw new DownloadBoundaryError("body limit exceeded");
        chunks.push(decoder.decode(part.value, { stream: true }));
      }
      chunks.push(decoder.decode());
      signal.throwIfAborted();
      return JSON.parse(chunks.join("")) as unknown;
    } catch (error) {
      // cancel must not become a new unbounded wait; after releasing the reader the underlying request is still cancelled by the same signal.
      void reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
}

class DownloadBoundaryError extends Error {}

function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
