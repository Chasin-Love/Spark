import { z } from "zod";

/**
 * The phone log channel (remote control app payload):
 * - `mobile-log`: the phone -> desktop real-time push of log fragments, which the desktop writes to disk by device/session;
 * - `mobile-log-pull-request` / `mobile-log-pull-response`: the desktop actively pulls the phone's local logs,
 *   continued in shards by cursor, with shards optionally gzip-compressed; the desktop exports them to a file.
 * For the spec and wire format see docs/web-remote-control/mobile-log-channel.md.
 * The schema is not strict: when a newer phone version carries more fields the desktop ignores them, keeping forward compatibility.
 */
export const WEB_REMOTE_CONTROL_MOBILE_LOG_LIMITS = {
  /** The entry count limit for a push frame / an uncompressed pull shard. */
  maxEventsPerFrame: 100,
  /** The entry count limit of a gzip shard after decompression. */
  maxEntriesPerCompressedShard: 2_000,
  /** The base64 text limit of a gzip shard (still under the 1 MiB physical frame including the relay envelope). */
  maxCompressedShardBase64Chars: 700_000,
  /** The byte limit of a gzip shard after decompression. */
  maxDecompressedShardBytes: 8 * 1024 * 1024,
  maxNameLength: 200,
  maxTagLength: 100,
  maxMessageLength: 4_000,
  maxCursorLength: 256,
  maxKeywordLength: 200,
  maxPullEntries: 1_000_000,
} as const;

const limits = WEB_REMOTE_CONTROL_MOBILE_LOG_LIMITS;

export const webRemoteControlMobileLogLevelSchema = z.enum(["debug", "info", "warn", "error"]);
export type WebRemoteControlMobileLogLevel = z.infer<typeof webRemoteControlMobileLogLevelSchema>;

/** A single log entry: push frames and pull shards share the same schema. */
export const webRemoteControlMobileLogEntrySchema = z.object({
  /** The phone-side event time (epoch milliseconds). */
  ts: z.number().int().positive(),
  level: webRemoteControlMobileLogLevelSchema,
  /** The structured event name (optional). */
  name: z.string().max(limits.maxNameLength).optional(),
  /** The log tag / module name (optional). */
  tag: z.string().max(limits.maxTagLength).optional(),
  /** The log body; truncated to the limit on the phone side, and not required to be a single line. */
  message: z.string().max(limits.maxMessageLength).optional(),
});
export type WebRemoteControlMobileLogEntry = z.infer<typeof webRemoteControlMobileLogEntrySchema>;

/** The phone's self-reported identity: the desktop uses it to separate directories/files; when absent it falls back to the device info in mobile-view-state. */
export const webRemoteControlMobileLogDeviceSchema = z.object({
  /** A stable device identifier (such as an install ID), used only as a directory name, and the desktop makes it filename-safe. */
  id: z.string().min(1).max(128),
  name: z.string().max(128).optional(),
  platform: z.string().max(32).optional(),
  appVersion: z.string().max(64).optional(),
});
export type WebRemoteControlMobileLogDevice = z.infer<typeof webRemoteControlMobileLogDeviceSchema>;

export const webRemoteControlMobileLogPayloadSchema = z.object({
  zcode_type: z.literal("mobile-log"),
  events: z.array(webRemoteControlMobileLogEntrySchema).min(1).max(limits.maxEventsPerFrame),
  device: webRemoteControlMobileLogDeviceSchema.optional(),
  /** The phone process/launch session identifier; logs of the same session land in the same set of files. */
  sessionId: z.string().min(1).max(128).optional(),
});
export type WebRemoteControlMobileLogPayload = z.infer<
  typeof webRemoteControlMobileLogPayloadSchema
>;

export const WEB_REMOTE_CONTROL_MOBILE_LOG_PULL_ENCODINGS = ["gzip"] as const;
export type WebRemoteControlMobileLogPullEncoding =
  (typeof WEB_REMOTE_CONTROL_MOBILE_LOG_PULL_ENCODINGS)[number];

export const webRemoteControlMobileLogPullRequestPayloadSchema = z.object({
  zcode_type: z.literal("mobile-log-pull-request"),
  requestId: z.string().min(1).max(128),
  /** The event time window (epoch milliseconds, closed interval); unlimited when absent. */
  sinceTs: z.number().int().positive().optional(),
  untilTs: z.number().int().positive().optional(),
  /** The level floor debug < info < warn < error; all when absent. */
  minLevel: webRemoteControlMobileLogLevelSchema.optional(),
  /** A case-insensitive substring filter on name/tag/message. */
  keyword: z.string().max(limits.maxKeywordLength).optional(),
  /** The entry count safety valve; when exceeded it keeps the new and drops the old, and marks truncated in the reply. */
  maxEntries: z.number().int().min(1).max(limits.maxPullEntries).optional(),
  /** The continuation cursor (opaque); not carried on the first shard. */
  cursor: z.string().min(1).max(limits.maxCursorLength).optional(),
  /** The shard compression formats the desktop can decode; the phone may ignore it and reply with an uncompressed shard. */
  acceptEncodings: z.array(z.enum(WEB_REMOTE_CONTROL_MOBILE_LOG_PULL_ENCODINGS)).max(4).optional(),
});
export type WebRemoteControlMobileLogPullRequestPayload = z.infer<
  typeof webRemoteControlMobileLogPullRequestPayloadSchema
>;

const pullShardMetaShape = {
  zcode_type: z.literal("mobile-log-pull-response"),
  requestId: z.string().min(1).max(128),
  success: z.literal(true),
  /** The total number of matches after filtering and before truncation. */
  totalMatched: z.number().int().nonnegative(),
  /** The cumulative number of entries returned, including this shard. */
  returnedCount: z.number().int().nonnegative(),
  hasMore: z.boolean(),
  /** Required when hasMore=true, and the desktop brings it back unchanged. */
  cursor: z.string().min(1).max(limits.maxCursorLength).optional(),
  truncated: z.boolean().optional(),
  /** The log sources covered this time (free strings, such as "memory-ring", "log-files"). */
  sources: z.array(z.string().min(1).max(64)).max(8),
} as const;

/** Success shard A: plaintext entries (<=100). */
export const webRemoteControlMobileLogPullPlainShardSchema = z.object({
  ...pullShardMetaShape,
  entries: z.array(webRemoteControlMobileLogEntrySchema).max(limits.maxEventsPerFrame),
});

/** Success shard B: base64 of gzip(UTF-8 JSON array<entry>); allowed only when the request declares acceptEncodings containing gzip. */
export const webRemoteControlMobileLogPullCompressedShardSchema = z.object({
  ...pullShardMetaShape,
  encoding: z.literal("gzip"),
  data: z.string().min(1).max(limits.maxCompressedShardBase64Chars),
  /** The entry count of this shard after decompression (used by the desktop for validation). */
  entryCount: z.number().int().nonnegative().max(limits.maxEntriesPerCompressedShard),
});

/** The JSON array of a gzip shard after decompression (used by the desktop for validation after decoding). */
export const webRemoteControlMobileLogCompressedEntriesSchema = z
  .array(webRemoteControlMobileLogEntrySchema)
  .max(limits.maxEntriesPerCompressedShard);

export const webRemoteControlMobileLogPullFailureSchema = z.object({
  zcode_type: z.literal("mobile-log-pull-response"),
  requestId: z.string().min(1).max(128),
  success: z.literal(false),
  /** A machine-readable reason: unsupported-action (not supported) / busy / unexpected-error, etc. */
  reason: z.string().max(64).optional(),
  error: z.string().max(2_000),
});

export type WebRemoteControlMobileLogPullPlainShard = z.infer<
  typeof webRemoteControlMobileLogPullPlainShardSchema
>;
export type WebRemoteControlMobileLogPullCompressedShard = z.infer<
  typeof webRemoteControlMobileLogPullCompressedShardSchema
>;
export type WebRemoteControlMobileLogPullResponsePayload =
  | WebRemoteControlMobileLogPullPlainShard
  | WebRemoteControlMobileLogPullCompressedShard
  | z.infer<typeof webRemoteControlMobileLogPullFailureSchema>;

/** The schema entering the app payload top-level union (order: compressed shard before plaintext, to avoid being swallowed by the lenient object). */
export const webRemoteControlMobileLogAppPayloadSchemas = [
  webRemoteControlMobileLogPayloadSchema,
  webRemoteControlMobileLogPullRequestPayloadSchema,
  webRemoteControlMobileLogPullCompressedShardSchema,
  webRemoteControlMobileLogPullPlainShardSchema,
  webRemoteControlMobileLogPullFailureSchema,
] as const;

export type WebRemoteControlMobileLogAppPayload =
  | WebRemoteControlMobileLogPayload
  | WebRemoteControlMobileLogPullRequestPayload
  | WebRemoteControlMobileLogPullResponsePayload;
