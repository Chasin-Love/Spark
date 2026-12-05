// Session orchestration of desktop actively pulling phone logs (mobile-log-pull-request/response):
// one pull = multiple shard requests under the same requestId; each shard's reply is first handed to onShard for persistence,
// and the next shard goes out only after persistence completes (natural backpressure - desktop never hoards the full logs in memory).
// When the phone does not support it: replying app-error(requestId, unsupported-action) or success:false(reason=unsupported-action)
// fails immediately; replying nothing at all (old versions ignore unknown messages) is caught by the per-shard timeout.
// This module does not depend on manager internals: the send function and owner are injected by the caller, easy to unit-test.

import { randomUUID } from "node:crypto";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import {
  WEB_REMOTE_CONTROL_MOBILE_LOG_LIMITS,
  webRemoteControlMobileLogCompressedEntriesSchema,
  type WebRemoteControlAppErrorPayload,
  type WebRemoteControlMobileLogEntry,
  type WebRemoteControlMobileLogLevel,
  type WebRemoteControlMobileLogPullRequestPayload,
  type WebRemoteControlMobileLogPullResponsePayload,
} from "@spark/shared";

const gunzipAsync = promisify(gunzip);

/** The per-shard reply timeout: the phone reads a local file and compresses, so leave ample headroom. */
export const MOBILE_LOG_PULL_SHARD_TIMEOUT_MS = 30_000;
/** The max shard count of one pull (guards against a phone cursor infinite loop). */
export const MOBILE_LOG_PULL_MAX_SHARDS = 5_000;

export interface MobileLogPullQuery {
  sinceTs?: number;
  untilTs?: number;
  minLevel?: WebRemoteControlMobileLogLevel;
  keyword?: string;
  maxEntries?: number;
}

export interface MobileLogPullShard {
  entries: WebRemoteControlMobileLogEntry[];
  sources: string[];
  compressed: boolean;
}

export interface MobileLogPullSummary {
  requestId: string;
  entryCount: number;
  totalMatched: number;
  shardCount: number;
  compressedShardCount: number;
  truncated: boolean;
  sources: string[];
}

export type MobileLogPullErrorCode =
  | "not-paired"
  | "busy"
  | "unsupported"
  | "timeout"
  | "disconnected"
  | "mobile-error"
  | "invalid-shard";

export class MobileLogPullError extends Error {
  constructor(
    readonly code: MobileLogPullErrorCode,
    message: string,
    /** The count persisted before failure (the exporter uses it to decide whether to keep the partial file). */
    readonly entryCount = 0,
  ) {
    super(message);
    this.name = "MobileLogPullError";
  }
}

/** gzip shard decoding: base64 -> gunzip (bounded decompressed bytes) -> JSON array -> per-item schema validation. */
export async function decodeCompressedMobileLogShard(
  data: string,
  expectedCount: number,
): Promise<WebRemoteControlMobileLogEntry[]> {
  const raw = await gunzipAsync(Buffer.from(data, "base64"), {
    maxOutputLength: WEB_REMOTE_CONTROL_MOBILE_LOG_LIMITS.maxDecompressedShardBytes,
  });
  const parsed = webRemoteControlMobileLogCompressedEntriesSchema.safeParse(
    JSON.parse(raw.toString("utf8")),
  );
  if (!parsed.success) throw new Error("compressed shard entries failed schema validation");
  if (parsed.data.length !== expectedCount) {
    throw new Error(
      `compressed shard entryCount mismatch: declared ${expectedCount}, got ${parsed.data.length}`,
    );
  }
  return parsed.data;
}

interface PullSession {
  owner: object;
  requestId: string;
  baseRequest: Omit<WebRemoteControlMobileLogPullRequestPayload, "cursor">;
  send: (payload: WebRemoteControlMobileLogPullRequestPayload) => void;
  onShard: (shard: MobileLogPullShard) => Promise<void>;
  resolve: (summary: MobileLogPullSummary) => void;
  reject: (error: MobileLogPullError) => void;
  timer?: ReturnType<typeof setTimeout>;
  /** true = still processing the previous shard (decompress/persist); same-requestId replies arriving meanwhile are dropped as duplicates. */
  processing: boolean;
  entryCount: number;
  shardCount: number;
  compressedShardCount: number;
  truncated: boolean;
  sources: string[];
}

export interface MobileLogPullCoordinatorOptions {
  shardTimeoutMs?: number;
  maxShards?: number;
  createRequestId?: () => string;
}

export function createMobileLogPullCoordinator(options: MobileLogPullCoordinatorOptions = {}) {
  const shardTimeoutMs = options.shardTimeoutMs ?? MOBILE_LOG_PULL_SHARD_TIMEOUT_MS;
  const maxShards = options.maxShards ?? MOBILE_LOG_PULL_MAX_SHARDS;
  const createRequestId = options.createRequestId ?? (() => `mobile-log-pull-${randomUUID()}`);
  const sessions = new Map<string, PullSession>();

  function finish(
    session: PullSession,
    outcome: { error: MobileLogPullError } | { totalMatched: number },
  ): void {
    if (sessions.get(session.requestId) !== session) return;
    clearTimeout(session.timer);
    sessions.delete(session.requestId);
    if ("error" in outcome) {
      session.reject(
        new MobileLogPullError(outcome.error.code, outcome.error.message, session.entryCount),
      );
      return;
    }
    session.resolve({
      requestId: session.requestId,
      entryCount: session.entryCount,
      totalMatched: outcome.totalMatched,
      shardCount: session.shardCount,
      compressedShardCount: session.compressedShardCount,
      truncated: session.truncated,
      sources: session.sources,
    });
  }

  function fail(session: PullSession, code: MobileLogPullErrorCode, message: string): void {
    finish(session, { error: new MobileLogPullError(code, message) });
  }

  function sendShardRequest(session: PullSession, cursor?: string): void {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => {
      fail(
        session,
        "timeout",
        `mobile did not answer within ${Math.round(shardTimeoutMs / 1000)}s`,
      );
    }, shardTimeoutMs);
    session.send(
      cursor === undefined ? { ...session.baseRequest } : { ...session.baseRequest, cursor },
    );
  }

  async function processShard(
    session: PullSession,
    payload: Extract<WebRemoteControlMobileLogPullResponsePayload, { success: true }>,
  ): Promise<void> {
    let entries: WebRemoteControlMobileLogEntry[];
    const compressed = "encoding" in payload;
    try {
      entries = compressed
        ? await decodeCompressedMobileLogShard(payload.data, payload.entryCount)
        : payload.entries;
    } catch (error) {
      fail(session, "invalid-shard", error instanceof Error ? error.message : String(error));
      return;
    }
    if (sessions.get(session.requestId) !== session) return;
    session.shardCount += 1;
    if (compressed) session.compressedShardCount += 1;
    session.sources = payload.sources;
    if (payload.truncated) session.truncated = true;
    try {
      await session.onShard({ entries, sources: payload.sources, compressed });
    } catch (error) {
      fail(
        session,
        "invalid-shard",
        `write shard failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    session.entryCount += entries.length;
    if (sessions.get(session.requestId) !== session) return;
    session.processing = false;
    if (payload.hasMore && payload.cursor !== undefined) {
      if (session.shardCount >= maxShards) {
        // Defense: stop here when the phone cursor does not converge; mark the result truncated instead of pulling forever.
        session.truncated = true;
        finish(session, { totalMatched: payload.totalMatched });
        return;
      }
      sendShardRequest(session, payload.cursor);
      return;
    }
    finish(session, { totalMatched: payload.totalMatched });
  }

  return {
    /** Start a pull; one owner allows only one pull session at a time. */
    start(input: {
      owner: object;
      query: MobileLogPullQuery;
      send: (payload: WebRemoteControlMobileLogPullRequestPayload) => void;
      onShard: (shard: MobileLogPullShard) => Promise<void>;
    }): Promise<MobileLogPullSummary> {
      for (const session of sessions.values()) {
        if (session.owner === input.owner) {
          return Promise.reject(
            new MobileLogPullError("busy", "a mobile log pull is already running"),
          );
        }
      }
      const requestId = createRequestId();
      const { query } = input;
      return new Promise<MobileLogPullSummary>((resolve, reject) => {
        const session: PullSession = {
          owner: input.owner,
          requestId,
          baseRequest: {
            zcode_type: "mobile-log-pull-request",
            requestId,
            ...(query.sinceTs !== undefined ? { sinceTs: query.sinceTs } : {}),
            ...(query.untilTs !== undefined ? { untilTs: query.untilTs } : {}),
            ...(query.minLevel !== undefined ? { minLevel: query.minLevel } : {}),
            ...(query.keyword !== undefined ? { keyword: query.keyword } : {}),
            ...(query.maxEntries !== undefined ? { maxEntries: query.maxEntries } : {}),
            acceptEncodings: ["gzip"],
          },
          send: input.send,
          onShard: input.onShard,
          resolve,
          reject,
          processing: false,
          entryCount: 0,
          shardCount: 0,
          compressedShardCount: 0,
          truncated: false,
          sources: [],
        };
        sessions.set(requestId, session);
        sendShardRequest(session);
      });
    },

    /** Handle a phone reply; returns whether it belongs to an in-flight pull. */
    handleResponse(payload: WebRemoteControlMobileLogPullResponsePayload): boolean {
      const session = sessions.get(payload.requestId);
      if (!session) return false; // A shard arriving late after timeout/cancel: drop it.
      if (session.processing) return true; // A duplicate reply: drop it, without disturbing shard order.
      clearTimeout(session.timer);
      if (!payload.success) {
        fail(
          session,
          payload.reason === "unsupported-action" ? "unsupported" : "mobile-error",
          payload.error,
        );
        return true;
      }
      session.processing = true;
      void processShard(session, payload);
      return true;
    },

    /** Handle the phone replying app-error to a pull request (e.g. unsupported-action for an unknown message); returns whether consumed. */
    handleAppError(payload: WebRemoteControlAppErrorPayload): boolean {
      const session = payload.requestId ? sessions.get(payload.requestId) : undefined;
      if (!session) return false;
      fail(
        session,
        payload.reason === "unsupported-action" ? "unsupported" : "mobile-error",
        payload.error,
      );
      return true;
    },

    /** Terminate this owner's in-flight pull when the connection stops/fails. */
    cancelOwner(owner: object, message: string): void {
      for (const session of sessions.values()) {
        if (session.owner === owner) {
          fail(session, "disconnected", message);
        }
      }
    },
  };
}

export type MobileLogPullCoordinator = ReturnType<typeof createMobileLogPullCoordinator>;
