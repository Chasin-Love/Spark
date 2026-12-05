// Complete deletion of project data (docs/superpowers/specs/2026-10-24-project-management.md "Complete data deletion").
// The CLI is not project-aware: the Host passes session IDs and directories, and the CLI handles only the database rows and cli/* files it wrote itself.
// Size counts only files really deleted on disk; files do not shrink after database rows are deleted, and are not counted.
import { z } from "zod";

const directorySchema = z
  .object({ workspacePath: z.string().min(1), workspaceIdentity: z.string().min(1).optional() })
  .strict();
const bytesSchema = z.number().int().nonnegative();

export const v4SessionDataParamsSchema = z
  .object({ sessionIds: z.array(z.string().min(1)), directories: z.array(directorySchema) })
  .strict();
export type V4SessionDataParams = z.infer<typeof v4SessionDataParamsSchema>;

const sessionBytesSchema = z.object({ sessionId: z.string().min(1), bytes: bytesSchema }).strict();
const memoryBytesSchema = z
  .object({ workspacePath: z.string().min(1), bytes: bytesSchema })
  .strict();

/** The session size includes the files of its attached descendant sessions (subagent / workflow / side Q&A). */
export const v4SessionDataMeasureResultSchema = z
  .object({ sessions: z.array(sessionBytesSchema), memory: z.array(memoryBytesSchema) })
  .strict();
export type V4SessionDataMeasureResult = z.infer<typeof v4SessionDataMeasureResultSchema>;

/**
 * A running session is kept (running); a session whose attachments are still referenced by a session not deleted this time is kept (referenced);
 * a session whose file deletion failed does not have its row deleted, and is recorded in failed, so a retry can still find it.
 */
export const v4SessionDataPurgeResultSchema = z
  .object({
    deleted: z.array(sessionBytesSchema),
    kept: z.array(
      z
        .object({ sessionId: z.string().min(1), reason: z.enum(["running", "referenced"]) })
        .strict(),
    ),
    failed: z.array(
      z
        .object({
          sessionId: z.string().min(1).optional(),
          workspacePath: z.string().min(1).optional(),
          code: z.string().min(1),
        })
        .strict(),
    ),
    memory: z.array(memoryBytesSchema),
  })
  .strict();
export type V4SessionDataPurgeResult = z.infer<typeof v4SessionDataPurgeResultSchema>;

/** Archive permanent deletion: the CLI handles only a single root and its owned tree, and accepts no directory-level deletion parameters. */
export const v4SessionDeletionParamsSchema = z
  .object({
    sessionId: z.string().regex(/^[A-Za-z0-9_-]+$/),
    workspace: directorySchema,
  })
  .strict();
export type V4SessionDeletionParams = z.infer<typeof v4SessionDeletionParamsSchema>;
export const v4SessionDeletionPreviewSchema = z
  .object({
    sessionId: z.string(),
    revision: z.string(),
    sessionIds: z.array(z.string()),
    forks: z.array(z.object({ sessionId: z.string(), title: z.string() }).strict()),
    retainedArtifacts: z.array(
      z
        .object({
          sessionId: z.string(),
          artifactId: z.string(),
          fileName: z.string(),
          referrers: z.array(z.object({ sessionId: z.string(), title: z.string() }).strict()),
        })
        .strict(),
    ),
    deletedFiles: z.number().int().nonnegative(),
    blockedReason: z
      .enum(["running", "in-use", "not-found", "not-archived", "unavailable", "changed"])
      .optional(),
    incomplete: z.boolean(),
    completed: z.boolean(),
  })
  .strict();
export type V4SessionDeletionPreview = z.infer<typeof v4SessionDeletionPreviewSchema>;
/** The maximum number of roots pre-checked per RPC; the UI uses 20 items per batch, leaving headroom while keeping a single synchronous scan from growing unboundedly. */
export const V4_SESSION_DELETION_PREVIEW_BATCH_MAX = 100;
/**
 * Batch pre-check: the CLI does only one reference scan for the whole batch, avoiding item-by-item full-table scans blocking the event loop.
 * Results return the pre-check or an error code item by item in items order, and a single item failing does not affect other items in the same batch.
 */
export const v4SessionDeletionPreviewBatchParamsSchema = z
  .object({
    items: z.array(v4SessionDeletionParamsSchema).min(1).max(V4_SESSION_DELETION_PREVIEW_BATCH_MAX),
  })
  .strict();
export type V4SessionDeletionPreviewBatchParams = z.infer<
  typeof v4SessionDeletionPreviewBatchParamsSchema
>;
export const v4SessionDeletionPreviewBatchItemSchema = z.union([
  z.object({ preview: v4SessionDeletionPreviewSchema }).strict(),
  z.object({ error: z.object({ code: z.string().min(1) }).strict() }).strict(),
]);
export type V4SessionDeletionPreviewBatchItem = z.infer<
  typeof v4SessionDeletionPreviewBatchItemSchema
>;
export const v4SessionDeletionPreviewBatchResultSchema = z
  .object({ results: z.array(v4SessionDeletionPreviewBatchItemSchema) })
  .strict();
export type V4SessionDeletionPreviewBatchResult = z.infer<
  typeof v4SessionDeletionPreviewBatchResultSchema
>;
export const v4SessionDeletionExecuteParamsSchema = v4SessionDeletionParamsSchema
  .extend({
    revision: z.string().min(1),
    operationId: z.string().min(1),
  })
  .strict();
export type V4SessionDeletionExecuteParams = z.infer<typeof v4SessionDeletionExecuteParamsSchema>;
export const v4SessionDeletionResultSchema = z
  .object({
    sessionId: z.string(),
    status: z.enum(["deleted", "blocked", "incomplete"]),
    sessionIds: z.array(z.string()),
    retainedArtifacts: z.number().int().nonnegative(),
    reason: z.string().optional(),
  })
  .strict();
export type V4SessionDeletionResult = z.infer<typeof v4SessionDeletionResultSchema>;

/** Spark: restore soft-deleted sessions (Recently deleted screen). Only clears the soft-delete mark. */
export const v4SessionRestoreParamsSchema = z
  .object({ sessionIds: z.array(z.string().min(1)).min(1).max(200) })
  .strict();
export type V4SessionRestoreParams = z.infer<typeof v4SessionRestoreParamsSchema>;
export const v4SessionRestoreResultSchema = z
  .object({ restored: z.array(z.string().min(1)), notFound: z.array(z.string().min(1)) })
  .strict();
export type V4SessionRestoreResult = z.infer<typeof v4SessionRestoreResultSchema>;
