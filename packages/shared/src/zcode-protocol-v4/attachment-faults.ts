// Structured error codes for attachment read/probe (the classification basis for share pre-check and publish).
//
// Share pre-check once used an `error.message` regex to tell "attachment does not exist / unauthorized / other" apart.
// Once the RPC layer wraps, localizes or replaces the message (for example a schema validation failure throws a ZodError), the classification fails at once
// and degrades a deterministic problem to deferred. The repo discipline (AGENTS.md "do not rely on error text for flow decisions")
// requires stable error codes, and this module is the single source of that contract.
//
// Transport path: an Error thrown on the CLI side carries a `code` field, and `toProtocolError` passes a string code
// through to JSON-RPC `error.data.code`; the client reads it back with readSparkAttachmentFaultCode.

export const SPARK_ATTACHMENT_FAULT_CODES = {
  /** The host has not implemented the stat capability. */
  statUnsupported: "fault.attachment.statUnsupported",
  /** The host has not implemented the read capability. */
  readUnsupported: "fault.attachment.readUnsupported",
  /** The path the ref points to exists but is not a regular file. */
  statNotFile: "fault.attachment.statNotFile",
  /** The target row/ref of share stat is not in the current session projection; authorization is refused. */
  shareStatNotAuthorized: "fault.attachment.shareStatNotAuthorized",
  /** The target row/ref of share read is not in the current session projection; authorization is refused. */
  shareReadNotAuthorized: "fault.attachment.shareReadNotAuthorized",
  /** The connection that share stat is on is not trusted. */
  shareStatConnectionUntrusted: "fault.attachment.shareStatConnectionUntrusted",
  /** The connection that share read is on is not trusted. */
  shareReadConnectionUntrusted: "fault.attachment.shareReadConnectionUntrusted",
  /** The attachment has disappeared from disk (a deterministic absence such as ENOENT). */
  shareStatNotFound: "fault.attachment.shareStatNotFound",
  /** The real size of the attachment exceeds the upper bound the stat protocol can express. */
  shareStatTooLarge: "fault.attachment.shareStatTooLarge",
  /** The attachment byte count exceeds the limit of the preview/read channel, and cannot be carried. */
  previewTooLarge: "fault.attachment.previewTooLarge",
  /** The read result is not a previewable media type. */
  previewNotMedia: "fault.attachment.previewNotMedia",
} as const;

export type SparkAttachmentFaultCode =
  (typeof SPARK_ATTACHMENT_FAULT_CODES)[keyof typeof SPARK_ATTACHMENT_FAULT_CODES];

const KNOWN_FAULT_CODES = new Set<string>(Object.values(SPARK_ATTACHMENT_FAULT_CODES));

export function isSparkAttachmentFaultCode(value: unknown): value is SparkAttachmentFaultCode {
  return typeof value === "string" && KNOWN_FAULT_CODES.has(value);
}

/**
 * An attachment error carrying a stable error code. `code` is a string, and `toProtocolError` puts it into
 * JSON-RPC `error.data.code`, so both same-process and cross-process can classify by code.
 */
export class SparkAttachmentFaultError extends Error {
  readonly code: SparkAttachmentFaultCode;

  constructor(code: SparkAttachmentFaultCode, options?: { cause?: unknown; message?: string }) {
    // message defaults to the fault code itself, so the text matching of old-version clients can still hit.
    super(
      options?.message ?? code,
      options?.cause === undefined ? undefined : { cause: options.cause },
    );
    this.name = "SparkAttachmentFaultError";
    this.code = code;
  }
}

/**
 * Read the attachment fault code out of any error:
 * - a SparkAttachmentFaultError thrown in the same process / an Error carrying code;
 * - `error.data.code` returned across JSON-RPC;
 * - a compatibility fallback when an old-version CLI has only message text (see the comment below).
 */
export function readSparkAttachmentFaultCode(error: unknown): SparkAttachmentFaultCode | undefined {
  if (!error || typeof error !== "object") return undefined;
  const candidate = error as { code?: unknown; data?: unknown };
  if (isSparkAttachmentFaultCode(candidate.code)) return candidate.code;
  if (candidate.data && typeof candidate.data === "object") {
    const data = candidate.data as { code?: unknown };
    if (isSparkAttachmentFaultCode(data.code)) return data.code;
  }
  // Compatibility fallback: the desktop may connect to an old zcode-cli that does not yet carry a structured code. Hits only when the message "as a whole equals"
  // some fault code, with no fuzzy matching, to avoid misjudging arbitrary wrapped text as a definite classification.
  if (error instanceof Error && isSparkAttachmentFaultCode(error.message)) return error.message;
  return undefined;
}
