import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import type { NodeSparkBuiltinProviderConfigSource } from "./zcode-builtin-provider-config-source.js";
import type { SparkBuiltinDownloadResult } from "./zcode-builtin-download.js";

const HOUR_MS = 60 * 60 * 1_000;
// The timer checks every 60 seconds and lands slightly before expiry; without tolerance, a 1-minute config degrades into refreshing every 2 minutes.
const DUE_TOLERANCE_MS = 5_000;
// Skip the CDN when the delivered URL is unchanged, but still fallback re-download on the original hourly rhythm so an in-place overwritten URL doesn't go stale.
const RELEASE_REDOWNLOAD_INTERVAL_MS = HOUR_MS;

export type SparkBuiltinRefreshResult =
  | "updated"
  | "unchanged"
  | "stale"
  | "missing"
  | "skipped"
  | "disposed";

export interface SparkBuiltinFetchReleaseOptions {
  /** When the first-hop delivered URL equals it, the downloader skips the CDN. */
  readonly reuseUrl?: string;
}

export interface SparkBuiltinRemoteSynchronizerOptions {
  readonly source: NodeSparkBuiltinProviderConfigSource;
  readonly controlFilePath: string;
  readonly resolveEndpointKey: () => string | Promise<string>;
  readonly fetchRelease: (
    endpointKey: string,
    signal: AbortSignal,
    options: SparkBuiltinFetchReleaseOptions,
  ) => Promise<SparkBuiltinDownloadResult>;
  readonly onRefreshResult?: (event: SparkBuiltinRefreshEvent) => void;
  readonly now?: () => number;
  readonly leaseDurationMs?: number;
  readonly failureBaseDelayMs?: number;
  readonly failureMaxDelayMs?: number;
}

export interface SparkBuiltinRefreshEvent {
  readonly result: SparkBuiltinRefreshResult;
  readonly reason?: "lease-held" | "not-due" | "endpoint-changed" | "release-url-unchanged";
  readonly revision?: number;
}

interface RefreshControl {
  readonly schemaVersion: 1;
  readonly endpointKey: string;
  readonly leaseId?: string;
  readonly leaseUntil: number;
  readonly nextEligibleAt: number;
  readonly failureCount: number;
  /** The last successful CDN URL and time; when absent the next round downloads on demand and it plays no part in revision decisions. */
  readonly releaseUrl?: string;
  readonly releaseDownloadedAt?: number;
}

type ReleaseRecord = Pick<RefreshControl, "releaseUrl" | "releaseDownloadedAt">;

/** On success, release undefined keeps the last download record, while null means the server revoked the URL. */
type LeaseOutcome =
  | {
      readonly kind: "success";
      readonly startedAt: number;
      readonly intervalMs: number;
      readonly release?: { readonly url: string; readonly downloadedAt: number } | null;
    }
  | { readonly kind: "failure" }
  | { readonly kind: "cancelled" };

/** The Environment-shared control file merges multi-process refreshes; no file lock is held during network IO. */
export class SparkBuiltinRemoteSynchronizer {
  readonly #options: SparkBuiltinRemoteSynchronizerOptions;
  readonly #now: () => number;
  #inFlight: {
    readonly promise: Promise<SparkBuiltinRefreshResult>;
    readonly force: boolean;
  } | null = null;
  #queuedForce: Promise<SparkBuiltinRefreshResult> | null = null;
  #disposed = false;
  #abortController: AbortController | null = null;

  constructor(options: SparkBuiltinRemoteSynchronizerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  refresh(options: { readonly force?: boolean } = {}): Promise<SparkBuiltinRefreshResult> {
    if (this.#disposed) return Promise.resolve("disposed");
    const force = options.force === true;
    const inFlight = this.#inFlight;
    if (inFlight && (!force || inFlight.force)) return inFlight.promise;
    if (inFlight) {
      // Bug root cause: force used to reuse an in-flight normal refresh; a normal refresh may reuse the URL and skip the CDN,
      // so a manual refresh never actually re-downloaded. Now it waits for it to finish and then forces one refresh, shared by concurrent forces.
      const runQueued = () => {
        this.#queuedForce = null;
        return this.refresh({ force: true });
      };
      this.#queuedForce ??= inFlight.promise.then(runQueued, runQueued);
      return this.#queuedForce;
    }
    const controller = new AbortController();
    this.#abortController = controller;
    const promise = this.#refresh(force, controller.signal).finally(() => {
      if (this.#inFlight?.promise === promise) {
        this.#inFlight = null;
        this.#abortController = null;
      }
    });
    this.#inFlight = { promise, force };
    return promise;
  }

  dispose(): void {
    this.#disposed = true;
    this.#abortController?.abort();
  }

  async #refresh(force: boolean, signal: AbortSignal): Promise<SparkBuiltinRefreshResult> {
    const endpointKey = (await this.#options.resolveEndpointKey()).trim();
    if (this.#disposed) return "disposed";
    if (!endpointKey) throw new Error("The remote Built-in Endpoint cannot be empty");
    const leaseId = randomUUID();
    const acquired = await withFileLock(this.#options.controlFilePath, async () => {
      const now = this.#now();
      const current = await readControl(this.#options.controlFilePath);
      const sameEndpoint = current.endpointKey === endpointKey;
      if (sameEndpoint && current.leaseUntil > now) return "lease-held" as const;
      if (!force && sameEndpoint && current.nextEligibleAt - DUE_TOLERANCE_MS > now)
        return "not-due" as const;
      const release = sameEndpoint ? releaseRecord(current) : {};
      await writeControl(this.#options.controlFilePath, {
        schemaVersion: 1,
        endpointKey,
        leaseId,
        leaseUntil: now + (this.#options.leaseDurationMs ?? 30_000),
        nextEligibleAt: sameEndpoint ? current.nextEligibleAt : 0,
        failureCount: sameEndpoint ? current.failureCount : 0,
        ...release,
      });
      // A manual force is for troubleshooting and immediate effect; it must truly re-download from the CDN.
      // Bug root cause: the fallback re-download had no tolerance, while the round start and last download times come from the same timer phase;
      // a round expiring slightly before the hour still reused the URL and slipped another hour. Both expiry checks use the same tolerance.
      const reusable =
        !force &&
        release.releaseUrl !== undefined &&
        release.releaseDownloadedAt !== undefined &&
        release.releaseDownloadedAt + RELEASE_REDOWNLOAD_INTERVAL_MS - DUE_TOLERANCE_MS > now;
      return { startedAt: now, reuseUrl: reusable ? release.releaseUrl : undefined };
    });
    if (typeof acquired === "string") {
      this.#report({ result: "skipped", reason: acquired });
      return "skipped";
    }

    try {
      signal.throwIfAborted();
      const fetched = await this.#options.fetchRelease(
        endpointKey,
        signal,
        acquired.reuseUrl ? { reuseUrl: acquired.reuseUrl } : {},
      );
      if (this.#disposed) {
        await this.#finishLease(endpointKey, leaseId, { kind: "cancelled" });
        return "disposed";
      }
      const currentEndpointKey = (await this.#options.resolveEndpointKey()).trim();
      signal.throwIfAborted();
      const success = { kind: "success", startedAt: acquired.startedAt } as const;
      if (currentEndpointKey !== endpointKey) {
        await this.#finishLease(endpointKey, leaseId, {
          ...success,
          intervalMs: fetched.refreshIntervalMs,
        });
        this.#report({ result: "skipped", reason: "endpoint-changed" });
        return "skipped";
      }
      if (fetched.kind === "not-modified") {
        await this.#finishLease(endpointKey, leaseId, {
          ...success,
          intervalMs: fetched.refreshIntervalMs,
        });
        this.#report({ result: "unchanged", reason: "release-url-unchanged" });
        return "unchanged";
      }
      if (fetched.kind === "missing") {
        await this.#finishLease(endpointKey, leaseId, {
          ...success,
          intervalMs: fetched.refreshIntervalMs,
          release: null,
        });
        this.#report({ result: "missing" });
        return "missing";
      }
      const result = await this.#options.source.applyRemoteRelease(fetched.release);
      await this.#finishLease(endpointKey, leaseId, {
        ...success,
        intervalMs: fetched.refreshIntervalMs,
        release: { url: fetched.url, downloadedAt: acquired.startedAt },
      });
      this.#report({ result, revision: fetched.release.revision });
      return result;
    } catch (error) {
      await this.#finishLease(endpointKey, leaseId, {
        kind: this.#disposed ? "cancelled" : "failure",
      });
      if (this.#disposed) return "disposed";
      throw error;
    }
  }

  #report(event: SparkBuiltinRefreshEvent): void {
    if (this.#disposed) return;
    try {
      this.#options.onRefreshResult?.(event);
    } catch {
      /* The log must not turn a successful apply into a download failure. */
    }
  }

  async #finishLease(endpointKey: string, leaseId: string, outcome: LeaseOutcome): Promise<void> {
    await withFileLock(this.#options.controlFilePath, async () => {
      const current = await readControl(this.#options.controlFilePath);
      if (current.endpointKey !== endpointKey || current.leaseId !== leaseId) return;
      const now = this.#now();
      const failureCount =
        outcome.kind === "cancelled"
          ? current.failureCount
          : outcome.kind === "success"
            ? 0
            : current.failureCount + 1;
      // Success times from the round start so the next round lands on the same check phase; failure still backs off exponentially by minutes from the end time.
      const nextEligibleAt =
        outcome.kind === "success"
          ? outcome.startedAt + outcome.intervalMs
          : outcome.kind === "cancelled"
            ? now
            : now +
              Math.min(
                (this.#options.failureBaseDelayMs ?? 60_000) * 2 ** Math.max(0, failureCount - 1),
                this.#options.failureMaxDelayMs ?? HOUR_MS,
              );
      const release =
        outcome.kind === "success" && outcome.release !== undefined
          ? outcome.release
            ? { releaseUrl: outcome.release.url, releaseDownloadedAt: outcome.release.downloadedAt }
            : {}
          : releaseRecord(current);
      await writeControl(this.#options.controlFilePath, {
        schemaVersion: 1,
        endpointKey,
        leaseUntil: 0,
        nextEligibleAt,
        failureCount,
        ...release,
      });
    });
  }
}

function releaseRecord(control: RefreshControl): ReleaseRecord {
  return control.releaseUrl !== undefined && control.releaseDownloadedAt !== undefined
    ? { releaseUrl: control.releaseUrl, releaseDownloadedAt: control.releaseDownloadedAt }
    : {};
}

async function readControl(filePath: string): Promise<RefreshControl> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return emptyControl();
    throw error;
  }
  try {
    const input = JSON.parse(raw) as unknown;
    return isRefreshControl(input) ? input : emptyControl();
  } catch {
    // The control file is not business truth; corrupt content left by a crashed process is rebuilt under the lock and must not block refresh forever.
    return emptyControl();
  }
}

function emptyControl(): RefreshControl {
  return { schemaVersion: 1, endpointKey: "", leaseUntil: 0, nextEligibleAt: 0, failureCount: 0 };
}

function writeControl(filePath: string, control: RefreshControl): Promise<void> {
  return atomicWritePrivateTextFile(filePath, JSON.stringify(control, null, 2));
}

function isRefreshControl(input: unknown): input is RefreshControl {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
  const value = input as Record<string, unknown>;
  return (
    value.schemaVersion === 1 &&
    typeof value.endpointKey === "string" &&
    (value.leaseId === undefined || typeof value.leaseId === "string") &&
    typeof value.leaseUntil === "number" &&
    typeof value.nextEligibleAt === "number" &&
    Number.isInteger(value.failureCount) &&
    (value.failureCount as number) >= 0 &&
    (value.releaseUrl === undefined || typeof value.releaseUrl === "string") &&
    (value.releaseDownloadedAt === undefined || typeof value.releaseDownloadedAt === "number")
  );
}

function isFileNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}
