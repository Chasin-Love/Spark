/**
 * The generic mechanism layer of single-feature gradual rollout: TTL cache, in-flight dedupe, 3s request timeout,
 * bounded awaitFirstDecision arbitration. The parsing layer (each feature's own resolveConfig) is injected by the caller.
 *
 * Why it was extracted: desktopContextPromptRollout and rendererActionTraceRollout share the same
 * /api/v1/client/configs side-channel request mechanism, differing only in parsing `data.configs.<key>`; duplicating
 * 170 lines of mechanism code would let the timeout/TTL semantics quietly diverge.
 *
 * Semantics contract (consistent with desktopContextPromptRollout; the CUA rollout's fail-close reuses the same semantics):
 * - Request failure/timeout/parse failure: keep the last snapshot (failing on the very first -> the initial snapshot, decided by defaultValue);
 * - Server success without this key delivered: treated as "not enabled", overwriting the old cache (the old enabled snapshot must not be kept).
 */
export interface SingleFeatureRolloutConfig {
  enabled: boolean;
  configVersion?: string;
}

export interface SingleFeatureRollout<T extends SingleFeatureRolloutConfig> {
  refresh(): Promise<T>;
  getSnapshot(): T;
  /**
   * Bounded wait for one rollout decision: race with the server request, falling back to the current snapshot on timeout.
   *
   * Design reason: the Host/Agent presentation surface freezes at process start (services/node.ts top-level
   * const + CLI --surface), while the rollout request is a side channel that does not block the Host. If the first Host fork
   * precedes the request's resolve, a successful result has no reachable effect path on the already-frozen Host/Agent. This method gives a "successful result"
   * a bounded effect path: the caller awaits it before the first Host fork, then lets the spawn flow
   * synchronously read the snapshot with the truth in hand. Itself stateless - the first-only latch is held by the caller (desktop main).
   */
  awaitFirstDecision(timeoutMs: number): Promise<T>;
}

export interface SingleFeatureRolloutLogger {
  info?: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

export const SINGLE_FEATURE_REQUEST_TIMEOUT_MS = 3_000;
export const SINGLE_FEATURE_CACHE_TTL_MS = 60 * 60 * 1_000;

export interface CreateSingleFeatureRolloutOptions<T extends SingleFeatureRolloutConfig> {
  /** Parse the /api/v1/client/configs response body; null means an invalid response (treated as failure, keeping the old snapshot). */
  resolveConfig: (payload: unknown) => T | null;
  /** The initial snapshot ({enabled:true} for a fail-open feature, {enabled:false} for fail-close). */
  defaultValue: T;
  /** The log prefix, e.g. "desktop-context-prompt" / "renderer-action-trace". */
  logTag: string;
  fetchConfig: (signal: AbortSignal) => Promise<unknown>;
  logger: SingleFeatureRolloutLogger;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

export function createSingleFeatureRollout<T extends SingleFeatureRolloutConfig>(
  options: CreateSingleFeatureRolloutOptions<T>,
): SingleFeatureRollout<T> {
  let snapshot: T = options.defaultValue;
  let snapshotExpiresAt = 0;
  let inFlight: Promise<T> | undefined;
  const timeoutMs = Math.max(options.timeoutMs ?? SINGLE_FEATURE_REQUEST_TIMEOUT_MS, 1);
  const cacheTtlMs = Math.max(options.cacheTtlMs ?? SINGLE_FEATURE_CACHE_TTL_MS, 1);

  const refresh = (): Promise<T> => {
    if (Date.now() < snapshotExpiresAt) {
      return Promise.resolve(snapshot);
    }
    if (inFlight) {
      return inFlight;
    }
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const request = (async () => {
      try {
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            controller.abort();
            reject(new Error(`${options.logTag} config timed out after ${timeoutMs}ms`));
          }, timeoutMs);
          timeout.unref?.();
        });
        const payload = await Promise.race([
          options.fetchConfig(controller.signal),
          timeoutPromise,
        ]);
        const next = options.resolveConfig(payload);
        if (!next) {
          throw new Error(`${options.logTag} config is invalid`);
        }
        snapshot = next;
        snapshotExpiresAt = Date.now() + cacheTtlMs;
        options.logger.info?.(`[${options.logTag}] config refreshed`, {
          enabled: next.enabled,
          configVersion: next.configVersion,
        });
        return snapshot;
      } catch (error) {
        // Spark: with vendor endpoints off the fetcher refuses on purpose. That is the normal state, not a
        // failure: remember the default decision for the cache TTL, log nothing, and do not retry on every refresh.
        if (error instanceof Error && error.message.includes("vendor endpoints are off")) {
          snapshotExpiresAt = Date.now() + cacheTtlMs;
          return snapshot;
        }
        // Rollout config is a side-channel capability: server errors or timeouts must not block the client; keep a successful result, fall back to default on first failure.
        options.logger.warn(`[${options.logTag}] config unavailable, using cached decision`, {
          error,
          enabled: snapshot.enabled,
        });
        return snapshot;
      } finally {
        if (timeout !== undefined) {
          clearTimeout(timeout);
        }
        controller.abort();
      }
    })();
    inFlight = request;
    void request.then(
      () => {
        if (inFlight === request) {
          inFlight = undefined;
        }
      },
      () => {
        if (inFlight === request) {
          inFlight = undefined;
        }
      },
    );
    return request;
  };

  return {
    refresh,
    getSnapshot: () => snapshot,
    awaitFirstDecision: (timeoutMs: number) => {
      // Races with refresh(): refresh already has TTL/inFlight dedupe + a 3s request timeout inside, and never rejects
      // (it returns the last snapshot on error); the outer timeout falls back to the current snapshot at the deadline. Both branches resolve,
      // guaranteeing the caller (the first Host fork path) is never blocked by a reject.
      const boundedTimeout = Math.max(timeoutMs, 1);
      const fallback = new Promise<T>((resolve) => {
        const timer = setTimeout(() => resolve(snapshot), boundedTimeout);
        // A side-channel timer must not prevent process exit (test/shutdown scenarios).
        timer.unref?.();
      });
      return Promise.race([refresh(), fallback]);
    },
  };
}
