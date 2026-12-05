import { ReadOutputSchema } from "@spark/contracts";
import { findLatestReadFileState, hashReadFileStateContent } from "./read-file-state.js";
import type { ReadFileStateEntry, ReadFileStateMap } from "./types.js";

export const READ_FILE_STATE_METADATA_SCHEMA_VERSION = 1;
// `CreateWorkflow` / `AmendWorkflow` / `FillWorkflowHole`: the bytes of the inline draft (or fill file) are exactly that call's
// `script` input, recorded as a full view the same way as Write (handlers/workflow-draft-read-state.ts).
export type PersistedReadFileStateTool =
  | "Read"
  | "Write"
  | "Edit"
  | "CreateWorkflow"
  | "AmendWorkflow"
  | "FillWorkflowHole";

export interface PersistedReadFileStateMetadata {
  schemaVersion: typeof READ_FILE_STATE_METADATA_SCHEMA_VERSION;
  tool: PersistedReadFileStateTool;
  path: string;
  /**
   * The sha256 of the live record's body; the snapshot does not store the body itself.
   * Fix reason: it used to store the full body, so every Edit stored a whole modified copy of the file, and opening a long session read and
   * parsed every part, filling the JS heap. After recovery the body serves only to judge 'is the content the same', and a hash suffices
   * (17-read-file-state-resume.md 'snapshots store no body').
   */
  contentSha256: string;
  offset?: number;
  limit?: number;
  isPartialView: boolean;
  readAtMs: number;
  revisionId: string;
  mtimeMs: number;
  sizeBytes: number;
  /**
   * The sequence number the executor took when snapshotting the tool record (in the same synchronous step as the live-state write), i.e. the live write order;
   * compared only within the same assistant. Old records lack this field.
   */
  snapshotIndex?: number;
}

/** The snapshot read on cold recovery or rewind: a new snapshot has only contentSha256; a pre-upgrade old snapshot has only the body content - not migrated, still compared by body.*/
export type RestorableReadFileStateMetadata = Omit<
  PersistedReadFileStateMetadata,
  "contentSha256"
> &
  ({ content: string; contentSha256?: undefined } | { content?: undefined; contentSha256: string });

export function createReadFileStateMetadata(input: {
  completedAt: Date;
  output: unknown;
  readFileState?: ReadFileStateMap;
  toolInput: unknown;
  toolName: string;
}): PersistedReadFileStateMetadata | undefined {
  if (input.toolName !== "Read") return undefined;

  const parsedOutput = ReadOutputSchema.safeParse(input.output);
  if (!parsedOutput.success) return undefined;
  const output = parsedOutput.data;
  // Only results that truly read content record a snapshot; file_unchanged does not (see handlers/read.ts).
  if (output.type !== "text") return undefined;

  const toolInput = asRecord(input.toolInput);
  const offset = toolInput ? numberField(toolInput, "offset") : undefined;
  const limit = toolInput ? numberField(toolInput, "limit") : undefined;
  const latest = findLatestReadFileState(input.readFileState, output.filePath);
  // Only one per file; recorded only when it is this request's view, so another view never enters this request's metadata.
  const entry =
    latest && (latest.offset ?? 1) === (offset ?? 1) && latest.limit === limit ? latest : undefined;
  return createReadFileStateMetadataFromEntry({
    completedAt: input.completedAt,
    entry,
    toolName: "Read",
  });
}

export function createReadFileStateMetadataFromEntry(input: {
  completedAt: Date;
  entry?: ReadFileStateEntry;
  toolName: PersistedReadFileStateTool;
}): PersistedReadFileStateMetadata | undefined {
  const entry = input.entry;
  if (!entry) return undefined;
  if (entry.mtimeMs === undefined || entry.sizeBytes === undefined || !entry.revisionId) {
    // The resume stale guard must restore the file timestamp and the adapter revision;
    // a historical file state missing freshness metadata must not masquerade as read, or stale writes would get through.
    return undefined;
  }
  // Snapshots come only from freshly written live records that carry a body; hash-only records rebuilt on cold recovery or rewind never generate snapshots again.
  if (entry.content === undefined) return undefined;

  return {
    schemaVersion: READ_FILE_STATE_METADATA_SCHEMA_VERSION,
    tool: input.toolName,
    path: entry.path,
    contentSha256: hashReadFileStateContent(entry.content),
    ...(entry.offset === undefined ? {} : { offset: entry.offset }),
    ...(entry.limit === undefined ? {} : { limit: entry.limit }),
    isPartialView: entry.isPartialView,
    readAtMs: input.completedAt.getTime(),
    revisionId: entry.revisionId,
    mtimeMs: entry.mtimeMs,
    sizeBytes: entry.sizeBytes,
  };
}

export function parseReadFileStateMetadata(
  metadata: unknown,
): RestorableReadFileStateMetadata | undefined {
  const record = asRecord(metadata);
  if (!record) return undefined;
  const readState = asRecord(record.readFileState);
  if (!readState) return undefined;

  if (readState.schemaVersion !== READ_FILE_STATE_METADATA_SCHEMA_VERSION) return undefined;
  const tool = stringField(readState, "tool");
  if (!isPersistedReadFileStateTool(tool)) return undefined;

  const path = stringField(readState, "path");
  // New and old snapshots are told apart by field, without bumping schemaVersion: an old version's recovery demands content, and skips a hash-only snapshot it reads.
  const contentSha256 = stringField(readState, "contentSha256");
  const content = stringField(readState, "content");
  const body = contentSha256 ? { contentSha256 } : content === undefined ? undefined : { content };
  const readAtMs = numberField(readState, "readAtMs");
  const isPartialView = booleanField(readState, "isPartialView");
  const revisionId = stringField(readState, "revisionId");
  const mtimeMs = numberField(readState, "mtimeMs");
  const sizeBytes = numberField(readState, "sizeBytes");
  if (
    !path ||
    body === undefined ||
    readAtMs === undefined ||
    isPartialView === undefined ||
    !revisionId ||
    mtimeMs === undefined ||
    sizeBytes === undefined
  ) {
    return undefined;
  }
  const offset = numberField(readState, "offset");
  const limit = numberField(readState, "limit");
  const snapshotIndex = numberField(readState, "snapshotIndex");

  return {
    schemaVersion: READ_FILE_STATE_METADATA_SCHEMA_VERSION,
    tool,
    path,
    ...body,
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    isPartialView,
    readAtMs,
    revisionId,
    mtimeMs,
    sizeBytes,
    ...(snapshotIndex === undefined ? {} : { snapshotIndex }),
  };
}

function isPersistedReadFileStateTool(value: unknown): value is PersistedReadFileStateTool {
  return (
    value === "Read" ||
    value === "Write" ||
    value === "Edit" ||
    value === "CreateWorkflow" ||
    value === "AmendWorkflow" ||
    value === "FillWorkflowHole"
  );
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" ? value : undefined;
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function booleanField(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  return typeof value === "boolean" ? value : undefined;
}
