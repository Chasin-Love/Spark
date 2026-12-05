// ============================================================
// The protocol vocabulary of user-facing artifacts
// ============================================================
// Note on terms:
// The artifact in this module is **output the script publishes for the user to see through `artifact.*`**: a file, a piece of markdown,
// or a preset dashboard fed by the `report` stream. It is **not the same thing** as `serializeWorkflowArtifact` in the same directory's `workflow-artifact.ts` (singular):
// that artifact is the engine's internal name for the "script's top-level return value"
// (`RunSettlement.artifact`), and is for the **model** to see. The two file names differ by only an s, so when reading code distinguish by
// this comment, and do not go by the file name.
//
// This module holds only the schemas + the parameter/result shapes of the three v4 queries. The **summary** element on the state key
// (`workflowRuns[].artifacts`) also lives here rather than in workflow-runs.ts: it shares with the three queries
// the enum of `kind` and the trimming rule "no spec, no bytes, no items", and splitting them in two places would sooner or later drift.
//
// Layering: bytes never enter any schema (except the base64 of `workflowRunArtifactRead`, one chunk at a time).
// The authority is in the journal: `workflowRuns.artifacts` is only a "did it change" signal.

import { z } from "zod";

import { PROTOCOL_V4_LIMITS, v4ColdResumeWorkspaceSchema } from "./core.js";

/**
 * The member kinds of user-facing artifacts, = the six members of the facade `artifact.*`.
 *
 * Two families: content members (`file` / `markdown`) have bytes and version history; preset dashboards
 * (`chart` / `table` / `metrics` / `board`) have no bytes, and each of their points is a tagged
 * `report` journal row (a dashboard is a projection of the journal).
 *
 * A closed enum. Adding a value is **breaking** skew (an old read side rejects the whole frame), at the same level as `workflowRuns[].status`.
 */
export const workflowRunArtifactKindSchema = z.enum([
  "file",
  "markdown",
  "chart",
  "table",
  "metrics",
  "board",
]);
export type WorkflowRunArtifactKind = z.infer<typeof workflowRunArtifactKindSchema>;

/** The display upper bounds of artifact fields. The numbers are the contract; the engine-side limits of the same name are in `ARTIFACT_CAPS`. */
export const WORKFLOW_ARTIFACT_LIMITS = {
  maxIdLength: 64,
  maxTitleLength: 120,
  maxDescriptionLength: 500,
  /** At most 16 versions per id (`ARTIFACT_CAPS.maxVersionsPerArtifact`). */
  maxVersions: 16,
  /** The upper bound of entries in one page of `workflowRunArtifactData`; the clamp of `limit` is on the gateway side. */
  maxItemsPerPage: 500,
  /** The default number of entries per page (the gateway uses it when the caller does not pass limit). */
  defaultItemsPerPage: 200,
  /**
   * The byte upper bound of one page of `workflowRunArtifactData` (counted in serialized bytes in storage), passed by the gateway to the storage layer.
   * Takes a quarter of the protocol single-frame limit (16 MiB): the entry count bound alone cannot hold bytes: 500 entries x 32 KiB already reaches
   * the single-frame limit, so a page might not be sendable at all. A page carries at least one entry, so the single-entry limit (`REPORT_CAPS`)
   * must be far below the single-frame limit.
   */
  maxPageBytes: PROTOCOL_V4_LIMITS.logicalFrameAssemblyMaxBytes / 4,
  /** The maximum number of field paths named at once by `workflowRunArtifactData` (a dashboard's spec does not need this many). */
  maxFieldsPerRequest: 32,
  /** The maximum length of one field path. */
  maxFieldPathLength: 256,
  /**
   * The serialized byte upper bound of one field value. A value over it comes back as a shortened string (the first 1,000 characters plus an ellipsis):
   * charts use only numbers, and the cells of tables and dashboards only display short text anyway.
   */
  maxFieldValueBytes: 4096,
} as const;

/**
 * Takes a value from a report item by dotted path: "timing.after", "rounds.0.ms" (docs/execution-engine.md
 * 「Reading the journal」）。
 *
 * This is a **contract on the protocol**, not just a renderer utility function: when a dashboard fetches data the CLI extracts the
 * field inside SQLite by the same rules (dwf-journal-fields.ts in adapters), and the value the renderer gets must be word for word the same as what it extracts
 * from the whole item by itself. Rules: split by `.`; when the current value is an array, the segment is used as an index by `Number(segment)` (only a non-negative integer
 * within bounds counts); for an object it is taken by key; when it cannot go further (null, scalar, out of bounds, missing key) it gives `undefined`.
 */
export function readWorkflowArtifactField(item: unknown, path: string): unknown {
  let cursor: unknown = item;
  for (const segment of path.split(".")) {
    if (cursor === null || cursor === undefined) return undefined;
    if (Array.isArray(cursor)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= cursor.length) return undefined;
      cursor = cursor[index];
      continue;
    }
    if (typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

/**
 * The **metadata** of one artifact version (the zod mirror of `ArtifactVersionRecord` on the journal `dwf_node.result_json`).
 * Bytes are not here: `uri` points to the tool-artifact store, and fetching bytes goes through
 * `workflowRunArtifactRead`。
 *
 * `publishedAt` **required**: the driver always writes `Date.now()` on every record (the engine
 * has no clock of its own, so the pure package-side TS type stays optional). It is required here so that "a version has no time" goes red at the protocol
 * boundary, rather than letting the UI's version stepper get an undefined to sort.
 */
export const workflowRunArtifactVersionSchema = z
  .object({
    version: z.number().int().positive().max(WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    title: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxTitleLength).optional(),
    description: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxDescriptionLength).optional(),
    contentType: z.string().min(1).max(128).optional(),
    /** The byte count of this version in the store (only content members have it). */
    bytes: z.number().int().nonnegative().optional(),
    /** The store's `zcode-artifact://...`; **for the CLI side only**, neither the model nor the renderer can read it. */
    uri: z.string().min(1).max(512).optional(),
    /** The original path relative to the workspace (only `file` has it); the card's "show in workspace" locates by it. */
    sourcePath: z.string().min(1).max(1024).optional(),
    /** The spec of a preset dashboard (canonical). Its shape is interpreted by the UI's four renderers each on its own; the protocol does not restate it. */
    spec: z.unknown().optional(),
    /** Publish time (epoch ms). */
    publishedAt: z.number().int().nonnegative(),
    /** This version belongs to the run's deliverable; stamped by the engine, sticky by id. */
    primary: z.literal(true).optional(),
  })
  .strict();
export type WorkflowRunArtifactVersion = z.infer<typeof workflowRunArtifactVersionSchema>;

/**
 * **All** versions of one artifact + the count of tagged reports feeding it. The element of the `workflowRunArtifacts` query,
 * and also the durable read for cold recovery and the hub detail.
 *
 * The top-level `title` / `description` / `contentType` / `sourcePath` / `spec` take the values of the **latest version**:
 * readers who only care about "what it is now" need not dig through `versions` themselves. Same shape as
 * `DynamicWorkflowRunArtifact` in contracts (that side is the TS mirror, this side is the on-wire validation).
 */
export const workflowRunArtifactSchema = z
  .object({
    id: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxIdLength),
    kind: workflowRunArtifactKindSchema,
    title: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxTitleLength).optional(),
    description: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxDescriptionLength).optional(),
    contentType: z.string().min(1).max(128).optional(),
    sourcePath: z.string().min(1).max(1024).optional(),
    spec: z.unknown().optional(),
    /** The latest version number (= the version of the last item of `versions`). */
    version: z.number().int().positive().max(WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    /** Versions in ascending order. Failed publishes are **not** here: a failed row does not claim an id / kind / version. */
    versions: z.array(workflowRunArtifactVersionSchema).max(WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    /** The number of `report` entries tagged with this id (the data volume of a preset dashboard; always 0 for a content artifact). */
    itemCount: z.number().int().nonnegative(),
    /** The run's deliverable (at most one); the manifest leads with it. */
    primary: z.literal(true).optional(),
  })
  .strict();
export type WorkflowRunArtifact = z.infer<typeof workflowRunArtifactSchema>;

/**
 * The element of `workflowRuns[].artifacts`: **carries only the metadata of the latest version**.
 *
 * Deliberately carries no `versions` / `spec` / `sourcePath` / `uri`, much less bytes or entries: this is a high-frequency state key,
 * and its readers only need to know "which artifacts exist, which version they are at now, whether they changed". To see the content, the two queries
 * (`workflowRunArtifacts` for the full metadata, `workflowRunArtifactData` for dashboard entries,
 * `workflowRunArtifactRead` for bytes) are pulled on demand: the authority is always the journal.
 *
 * The job of `itemCount` here is as a **refresh signal**: when a dashboard hook sees it change it takes data incrementally with `afterSequence`.
 * Putting the raw values of tagged reports into this high-frequency state key would move, in every frame, as many bytes as the entries of a run have.
 */
export const workflowRunArtifactSummarySchema = z
  .object({
    id: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxIdLength),
    kind: workflowRunArtifactKindSchema,
    title: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxTitleLength).optional(),
    version: z.number().int().positive().max(WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    contentType: z.string().min(1).max(128).optional(),
    bytes: z.number().int().nonnegative().optional(),
    itemCount: z.number().int().nonnegative().optional(),
    /** The run's deliverable (at most one). The UI orders and picks the form by it; absence means it is not. */
    primary: z.literal(true).optional(),
  })
  .strict();
export type WorkflowRunArtifactSummary = z.infer<typeof workflowRunArtifactSummarySchema>;

// -- v4 query 1: workflowRunArtifacts (the artifact manifest) --
// Same family as workflowRunEvents: read-only, stateless, safe to resend on timeout, deliberately not a v4 command.
// Likewise **does not carry** atSeq / atLogEpoch: it reads the journal, which has nothing to do with the conversation log, so there is no staleness to guard against
// (for the full argument see the comment after the workflowRunEvents result schema in transport.ts).
// A new method is naturally skew-safe: an old desktop simply never calls it.
export const v4ConversationWorkflowRunArtifactsParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
  })
  .strict();
export type V4ConversationWorkflowRunArtifactsParams = z.infer<
  typeof v4ConversationWorkflowRunArtifactsParamsSchema
>;

export const v4ConversationWorkflowRunArtifactsResultSchema = z
  .object({
    /** In order of first appearance (= the ordinal of that id's first artifact row in the journal). */
    artifacts: z.array(workflowRunArtifactSchema),
  })
  .strict();
export type V4ConversationWorkflowRunArtifactsResult = z.infer<
  typeof v4ConversationWorkflowRunArtifactsResultSchema
>;

// -- v4 query 2: workflowRunArtifactData (the data-fetching surface of preset dashboards) --
// Deliberately **does not reuse** workflowRunEvents: that would need to walk the whole journal to filter out the entries of one id.
// cursor = journal sequence (the same cursor semantics as the event log; `afterSequence` is strictly greater).
export const v4ConversationWorkflowRunArtifactDataParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    artifactId: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxIdLength),
    /** Only take entries whose sequence is strictly greater than this value; when omitted, start from the beginning. */
    afterSequence: z.number().int().nonnegative().optional(),
    /** Default 200, clamped to [1, 500]: both are enforced on the gateway side (the storage layer must not invent a page size, nor clamp again). */
    limit: z.number().int().positive().max(WORKFLOW_ARTIFACT_LIMITS.maxItemsPerPage).optional(),
    /**
     * Take only these field paths (the rules of {@link readWorkflowArtifactField}), rather than the whole item: a dashboard reads only
     * the fields named in its spec, and a 1 MiB item should not be moved whole into the renderer for a single number. When given, each entry of the result
     * carries `fields` and not `item`. Default = the whole item (the shape for old renderers).
     *
     * Skew: the strict schema of an old CLI does not recognize this key and rejects the whole request; the renderer falls back to retrying without it.
     */
    fields: z
      .array(z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxFieldPathLength))
      .min(1)
      .max(WORKFLOW_ARTIFACT_LIMITS.maxFieldsPerRequest)
      .optional(),
  })
  .strict();
export type V4ConversationWorkflowRunArtifactDataParams = z.infer<
  typeof v4ConversationWorkflowRunArtifactDataParamsSchema
>;

export const v4ConversationWorkflowRunArtifactDataResultSchema = z
  .object({
    items: z.array(
      z
        .object({
          /** The journal sequence: passed back as `afterSequence` it is the cursor of the next page. */
          sequence: z.number().int().nonnegative(),
          /** The report site that produced the entry (such as `report#1`). */
          siteId: z.string().min(1).max(64),
          ordinal: z.number().int().nonnegative(),
          /**
           * The raw value of the entry, **with no preview serialization**: a dashboard's pure functions take data by field path
           * (`ChartSpec.x.field` looks like "timing.after"), and given a piece of pretty JSON text there is no way to take it.
           * One entry is bounded by `REPORT_CAPS.maxItemSerializedBytes` on the write side, and one page by
           * `WORKFLOW_ARTIFACT_LIMITS.maxPageBytes`. Absent when the request carries `fields`.
           */
          item: z.unknown(),
          /**
           * When the request carries `fields`: path -> value. A path that cannot be walked is not in the table (= `undefined`); a value over
           * `maxFieldValueBytes` is a shortened string.
           */
          fields: z.record(z.string(), z.unknown()).optional(),
        })
        .strict(),
    ),
    /** Entries remain after this page (a page may close early on the entry-count or byte upper bound; decided by the storage layer). */
    hasMore: z.boolean(),
  })
  .strict();
export type V4ConversationWorkflowRunArtifactDataResult = z.infer<
  typeof v4ConversationWorkflowRunArtifactDataResultSchema
>;

// -- v4 query 3: workflowRunArtifactRead (the bytes of content artifacts) --
// **Word for word like `v4AttachmentRead*`**: one chunk of <= 512 KiB (PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
// the same constant, not minted anew), so the existing proof that host->CLI is <= 1 MiB per request carries over as is.
//
// Deliberately does not reuse attachmentRead itself: it authorizes by the user row of a conversation, and an artifact is not attached to any message
// row. The authorization chain is on the CLI side: sessionId must be the parentSessionId of that run AND
// (artifactId, version) has a completed row in the journal => only then take the uri on the row and read from the store.
// Any id passed by the renderer **never** becomes a path directly: the same discipline as attachmentRead.
export const v4ConversationWorkflowRunArtifactReadParamsSchema = z
  .object({
    workspace: v4ColdResumeWorkspaceSchema,
    sessionId: z.string().min(1),
    runId: z.string().min(1),
    artifactId: z.string().min(1).max(WORKFLOW_ARTIFACT_LIMITS.maxIdLength),
    version: z.number().int().positive().max(WORKFLOW_ARTIFACT_LIMITS.maxVersions),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes),
  })
  .strict();
export type V4ConversationWorkflowRunArtifactReadParams = z.infer<
  typeof v4ConversationWorkflowRunArtifactReadParamsSchema
>;

export const v4ConversationWorkflowRunArtifactReadResultSchema = z
  .object({
    /** base64 (no data: prefix); <= attachmentChunkMaxBytes after decoding. */
    dataBase64: z.string(),
    /**
     * The contentType of this version, taking the value on the journal record (computed by the driver from the extension table, and overridable by `opts.contentType`)
     * : that is the **exact match** contract by which the UI dispatches renderers. Deliberately not like attachmentRead in pinning
     * mediaType to image/video/pdf: the legal types of an artifact are the driver's 17-entry extension table
     * plus `application/octet-stream`, and pinning would make markdown and office files unreadable altogether.
     */
    mediaType: z.string().min(1).max(128),
    /** The total byte count of this version (<= ARTIFACT_CAPS.maxFileBytes = attachmentMaxBytes). */
    totalBytes: z.number().int().nonnegative().max(PROTOCOL_V4_LIMITS.attachmentMaxBytes),
    /** The offset of the next chunk; null when this chunk reached the end. */
    nextOffset: z.number().int().positive().nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    const decodedBytes = decodedBase64ByteLength(value.dataBase64);
    if (decodedBytes === null) {
      context.addIssue({ code: "custom", message: "invalid base64", path: ["dataBase64"] });
      return;
    }
    if (decodedBytes > PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes) {
      context.addIssue({
        code: "too_big",
        maximum: PROTOCOL_V4_LIMITS.attachmentChunkMaxBytes,
        origin: "string",
        inclusive: true,
        message: "workflow artifact read chunk exceeds decoded byte limit",
        path: ["dataBase64"],
      });
    }
    if (value.nextOffset !== null && value.nextOffset > value.totalBytes) {
      context.addIssue({
        code: "custom",
        message: "nextOffset exceeds totalBytes",
        path: ["nextOffset"],
      });
    }
  });
export type V4ConversationWorkflowRunArtifactReadResult = z.infer<
  typeof v4ConversationWorkflowRunArtifactReadResultSchema
>;

/**
 * The decoded byte count of a base64 string; returns null on illegal input.
 *
 * Word for word the same as the private helper of the same name in transport.ts, rather than exporting that one over: that file does not export it,
 * and importing it would form a cycle: transport.ts -> snapshot.ts -> workflow-runs.ts -> this module. Ten lines of pure arithmetic
 * copied once are cheaper than opening a new public module for it: if the two places drift, the superRefine tests on both sides go red.
 */
function decodedBase64ByteLength(value: string): number | null {
  if (value.length === 0) return 0;
  if (value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}
