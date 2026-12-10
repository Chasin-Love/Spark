import {
  buildSparkEndpointUrls,
  clientConfigReadOptionsSchema,
  parseClientConfigResponse,
  resolveOptionalSparkAuthorization,
  type ApiClient,
  type ClientConfigResponse,
  type ClientConfigSnapshot,
  type SparkJwtTokenResolver,
} from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type { IClientConfigService } from "./clientConfig.js";

const REQUEST_TIMEOUT_MS = 15_000;
// When an expired snapshot is still usable, wait for the refresh at most this long; a hung interface must not leave entries such as draft judgment and the plugin store stuck forever.
const STALE_READ_WAIT_MS = 3_000;
// The retry interval after a refresh failure when a snapshot exists; during an interface outage each context requests at most once a minute.
const FAILURE_RETRY_MS = 60_000;

const log = createServiceLogger("client-config");

interface RequestContext {
  endpointOrigin: string;
  appVersion: string;
  platform: string;
}

interface CacheEntry {
  snapshot?: ClientConfigSnapshot;
  /** The snapshot is regarded as fresh before this time; the duration takes the refresh interval issued in the response. */
  freshUntil: number;
  /** When a refresh fails with a snapshot present, return the old snapshot directly before this time, without sending requests. */
  retryAfter: number;
  pending?: Promise<ClientConfigSnapshot>;
  /** Log warn only on entering the failure state, and a persistent failure does not flood the log. */
  failing: boolean;
}

/** Returns only the trimmed config; different request identities do not share snapshots or in-flight requests. */
export function createClientConfigService(dependencies: {
  apiClient: ApiClient;
  resolveRequestContext: () => RequestContext | Promise<RequestContext>;
  resolveForgeJwtToken?: SparkJwtTokenResolver;
}): IClientConfigService {
  const entries = new Map<string, CacheEntry>();

  async function fetchResponse(
    url: URL,
    authorization: string | null,
  ): Promise<ClientConfigResponse> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Public client config request timed out"));
      }, REQUEST_TIMEOUT_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([
        (async () => {
          const response = await dependencies.apiClient.request(url, {
            method: "GET",
            ...(authorization ? { headers: { Authorization: authorization } } : {}),
            credentials: "omit",
            redirect: "error",
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`Public client config HTTP ${response.status}`);
          // The endpoint in settings may change between two awaits; the response of the new address must not be cached under the old address.
          if (response.url && response.url !== url.toString()) {
            throw new Error("Public client config request context changed");
          }
          return parseClientConfigResponse(await response.json());
        })(),
        timedOut,
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  function refresh(
    entry: CacheEntry,
    url: URL,
    authorization: string | null,
  ): Promise<ClientConfigSnapshot> {
    const pending = fetchResponse(url, authorization)
      .then(
        ({ snapshot, refreshIntervalMs }) => {
          entry.snapshot = snapshot;
          entry.freshUntil = Date.now() + refreshIntervalMs;
          entry.retryAfter = 0;
          if (entry.failing) {
            entry.failing = false;
            log.info(undefined, "The public client config refresh recovered", { refreshIntervalMs });
          }
          return snapshot;
        },
        (error: unknown) => {
          if (entry.snapshot) entry.retryAfter = Date.now() + FAILURE_RETRY_MS;
          const detail = {
            error: error instanceof Error ? error.message : String(error),
            hasSnapshot: Boolean(entry.snapshot),
          };
          if (error instanceof Error && error.message.includes("vendor endpoints are off")) {
            log.debug(undefined, "The public client config refresh skipped (vendor off)", detail);
          } else if (entry.failing) log.debug(undefined, "The public client config refresh still fails", detail);
          else {
            entry.failing = true;
            log.warn(undefined, "The public client config refresh failed, keeping the old snapshot if there is one", detail);
          }
          throw error;
        },
      )
      .finally(() => {
        if (entry.pending === pending) entry.pending = undefined;
      });
    entry.pending = pending;
    return pending;
  }

  return {
    async getSnapshot(options = {}) {
      const { forceRefresh } = clientConfigReadOptionsSchema.parse(options);
      const context = await dependencies.resolveRequestContext();
      const authorization = await resolveOptionalSparkAuthorization(
        dependencies.resolveForgeJwtToken,
      );
      const url = new URL(
        "/api/v1/client/configs",
        buildSparkEndpointUrls(context.endpointOrigin).origin,
      );
      url.searchParams.set("app_version", context.appVersion);
      url.searchParams.set("platform", context.platform);
      // After login, account switch or logout, the config response of the previous identity must not continue to be reused.
      const key = JSON.stringify([url.toString(), authorization]);
      const now = Date.now();
      // An identity switch adds cache entries; clean expired entries of other contexts, to avoid old JWTs and snapshots lingering long.
      // The current context's old snapshot is kept as a failure fallback; in-flight entries are kept, to avoid duplicate requests from concurrent reads of the same identity.
      for (const [cacheKey, cached] of entries) {
        if (cacheKey !== key && !cached.pending && cached.freshUntil <= now)
          entries.delete(cacheKey);
      }
      const entry = entries.get(key) ?? { freshUntil: 0, retryAfter: 0, failing: false };
      entries.set(key, entry);
      const stale = entry.snapshot;
      if (!forceRefresh && stale && (entry.freshUntil > now || entry.retryAfter > now)) {
        return structuredClone(stale);
      }
      const request = entry.pending ?? refresh(entry, url, authorization);
      if (forceRefresh || !stale) return structuredClone(await request);
      // Bug cause: the old implementation deleted the snapshot on expiry, so once the interface went down all reads were rejected, and business could only fall back to defaults.
      // An expired snapshot waits for the refresh only briefly; on timeout or failure the old snapshot is returned, and the request continues in the background and writes back to its own context.
      const refreshed = await settleWithin(request, STALE_READ_WAIT_MS);
      return structuredClone(refreshed ?? entry.snapshot ?? stale);
    },
  };
}

/** Gets the result within the time limit; on timeout or failure returns null, without canceling the original request. */
function settleWithin<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
