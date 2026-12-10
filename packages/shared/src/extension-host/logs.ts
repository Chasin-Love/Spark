import { z } from "zod";

// The extension log console (docs/plugins/extension-host.md section 16.8). The only owner of the buffer is Main's supervisor:
// Main pushes appended entries to the Window Host in batches by event loop, and the Window Host only forwards them to the Renderer.
// The snapshot is requested by the Window Host from Main (see control.ts for control messages).

/** The maximum number of entries kept by the Main buffer and the Renderer view. */
export const EXTENSION_LOG_BUFFER_LIMIT = 2000;
/** The limit of each message (UTF-8 bytes, including the truncation marker). The log file still gets the full content. */
export const EXTENSION_LOG_MESSAGE_MAX_BYTES = 4096;
export const EXTENSION_LOG_TRUNCATED_MARKER = "…[truncated]";

export const EXTENSION_LOG_LEVELS = ["info", "warn", "error"] as const;
export type ExtensionLogLevel = (typeof EXTENSION_LOG_LEVELS)[number];

export const extensionLogEntrySchema = z.strictObject({
  /** Increases from 1 within the lifetime of Main. */
  seq: z.number().int().positive(),
  /** The time Main received it (milliseconds). */
  ts: z.number().int().nonnegative(),
  level: z.enum(EXTENSION_LOG_LEVELS),
  /** The extension process generation this line belongs to; for supervisor lines, the generation it describes. */
  gen: z.number().int().nonnegative(),
  /** Only the extension's ctx.log and uncaught errors attributed to a plugin carry the plugin id; lines from the extension process and the supervisor have none. */
  pluginId: z.string().min(1).optional(),
  /** Does not include the `[extension-host] gen=N [pluginId]` prefix in the log file. */
  message: z.string(),
});
export type ExtensionLogEntry = z.infer<typeof extensionLogEntrySchema>;

export const getExtensionLogsInputSchema = z.strictObject({
  /** Only entries after this seq; when omitted, the whole buffer. */
  sinceSeq: z.number().int().nonnegative().optional(),
});
export type GetExtensionLogsInput = z.infer<typeof getExtensionLogsInputSchema>;

export const extensionLogsSnapshotSchema = z.strictObject({
  entries: z.array(extensionLogEntrySchema),
  /** Main's current last seq (0 when the buffer is empty). The receiver treats it as authoritative, and entries pushed out of the buffer are not refilled. */
  lastSeq: z.number().int().nonnegative(),
});
export type ExtensionLogsSnapshot = z.infer<typeof extensionLogsSnapshotSchema>;

function utf8Bytes(codePoint: number): number {
  if (codePoint < 0x80) return 1;
  if (codePoint < 0x800) return 2;
  // A lone surrogate counts as U+FFFD (3 bytes).
  if (codePoint < 0x10000) return 3;
  return 4;
}

/** The UTF-8 byte count of the truncation marker itself (the ellipsis character takes 3 bytes). */
const TRUNCATED_MARKER_BYTES = 3 + "[truncated]".length;

/**
 * When over the limit, truncates by UTF-8 bytes (without splitting a character) and appends the truncation marker; the result does not exceed maxBytes.
 * A pure function, reachable from the Renderer: it does not use Node's Buffer.
 */
export function truncateExtensionLogMessage(
  message: string,
  maxBytes: number = EXTENSION_LOG_MESSAGE_MAX_BYTES,
): string {
  // Each UTF-16 code unit takes at most 3 bytes: a short message needs no per-character calculation.
  if (message.length * 3 <= maxBytes) return message;
  const budget = maxBytes - TRUNCATED_MARKER_BYTES;
  let bytes = 0;
  let cut = -1;
  for (let index = 0; index < message.length; ) {
    const codePoint = message.codePointAt(index) ?? 0;
    bytes += utf8Bytes(codePoint);
    // Remember the last position where the marker fits; truncate there only when the whole entry really exceeds the limit.
    if (cut < 0 && bytes > budget) cut = index;
    if (bytes > maxBytes) return `${message.slice(0, cut)}${EXTENSION_LOG_TRUNCATED_MARKER}`;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return message;
}
