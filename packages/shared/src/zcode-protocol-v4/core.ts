// Spark Protocol v4: draft of the data model (not frozen; schema finalization is subject to the golden tests).
// Discipline of this package: only schema types + pure functions, and any runtime/IO/transport logic is forbidden.
import { z } from "zod";
import { VIDEO_INPUT_MAX_BYTES } from "../zcode-media-policy.js";
import { zcodeWorkspaceRefSchema } from "../zcode-protocol-legacy-types.js";

/** The V4 physical wire protocol version; the projection snapshot continues to use protocolVersion=1 independently. */
export const V4_WIRE_PROTOCOL_VERSION = 3 as const;

/** V3 row target: the display row and the stable entity must be committed as a pair and validated by the same authoritative projection. */
export const conversationRowTargetSchema = z
  .object({
    rowId: z.number().int().nonnegative(),
    entityId: z.string().trim().min(1),
  })
  .strict();
export type ConversationRowTarget = z.infer<typeof conversationRowTargetSchema>;

// Clock rule: Unix ms, always the CLI clock; clients are forbidden from subtracting the local clock from the protocol Timestamp.
export const timestampSchema = z.number();
export type Timestamp = z.infer<typeof timestampSchema>;

// delivery profile: a parameter table that exists only in the CLI flush pipeline; profile variables must not appear in client code.
export const streamablePathSchema = z.enum(["text", "inputText", "output.text", "summaryText"]);
export type StreamablePath = z.infer<typeof streamablePathSchema>;

export interface DeliveryProfile {
  desktopOnlyRows: boolean;
  flushWindowMs: number;
  streamPaths: Record<StreamablePath, boolean>;
  streamOutputCapBytes: number;
  toolProgress: boolean;
}

export const DELIVERY_PROFILES = {
  continuous: {
    desktopOnlyRows: true,
    flushWindowMs: 30,
    streamPaths: {
      text: true,
      inputText: true,
      "output.text": true,
      summaryText: true,
    },
    streamOutputCapBytes: 262144,
    toolProgress: false,
  },
  replayable: {
    desktopOnlyRows: false,
    flushWindowMs: 150,
    streamPaths: {
      text: true,
      inputText: false,
      "output.text": false,
      summaryText: false,
    },
    streamOutputCapBytes: 0,
    toolProgress: true,
  },
} as const satisfies Record<string, DeliveryProfile>;

export type DeliveryProfileName = keyof typeof DELIVERY_PROFILES;

// Constants and limits (initial values, tuned by measurement).
export const PROTOCOL_V4_LIMITS = {
  maxFrameBytes: 1024 * 1024,
  logicalFrameAssemblyMaxBytes: 16 * 1024 * 1024,
  logicalFrameAssemblyMaxFragments: 1024,
  logicalFrameAssemblyMaxConcurrent: 32,
  logicalFrameAssemblyMaxStagedBytes: 32 * 1024 * 1024,
  logicalFrameAssemblyTimeoutMs: 30_000,
  transportEnvelopeIdMaxChars: 256,
  subscriberBufferMaxOps: 500,
  subscriberBufferMaxBytes: 1024 * 1024,
  eventRetentionPerSession: 2000,
  snapshotTailWindowRows: 60,
  rowsRangeMaxLimit: 200,
  toolOutputFinalHeadBytes: 32 * 1024,
  toolOutputFinalTailBytes: 32 * 1024,
  goalVerificationsRetained: 20,
  pendingCommandsDisplayMax: 32,
  commandPendingTtlMs: 24 * 60 * 60 * 1000,
  idempotencyTablePerSession: 512,
  conversationQueryTimeoutMs: 10_000,
  attachmentMaxBytes: 20 * 1024 * 1024,
  attachmentChunkMaxBytes: 512 * 1024,
  attachmentPreviewMaxBytes: VIDEO_INPUT_MAX_BYTES,
  // The metadata-only stat in the share selection phase once reused attachmentPreviewMaxBytes
  // (30MiB) as the totalBytes upper bound, so an attachment over that value threw an error at schema validation,
  // and the "over capacity" classification, which should have been a definite block, was instead downgraded to deferred and silently dropped the content.
  // A stat does not carry bytes, and needs only an upper bound large enough to express a real file size.
  attachmentStatMaxBytes: 2 * 1024 * 1024 * 1024,
  attachmentPreviewMaxChunks: VIDEO_INPUT_MAX_BYTES / (512 * 1024),
  attachmentReadCacheMaxBytes: VIDEO_INPUT_MAX_BYTES,
  attachmentReadCacheTtlMs: 30_000,
  attachmentUploadMaxChunks: 64,
  attachmentUploadMaxConcurrent: 16,
  attachmentUploadMaxStagedBytes: 64 * 1024 * 1024,
  attachmentUploadTtlMs: 5 * 60_000,
  attachmentUnreferencedTtlMs: 24 * 60 * 60 * 1000,
} as const;

/**
 * The optional `workspace` on V4 queries and command envelopes that trigger cold recovery (docs/git/worktree.md Sec. 9.3).
 * Injected only by the Host as trusted according to the current attachment; the renderer does not pass it; CLI cold recovery uses it only to determine the session identity.
 * When absent, the CLI rebuilds the identity from the stored cwd: the key of a managed worktree session becomes the worktree path,
 * and later reverse requests are rejected by the Host as "not belonging to this CLI", so the task cannot be opened or sent.
 */
export const v4ColdResumeWorkspaceSchema = zcodeWorkspaceRefSchema.optional();
