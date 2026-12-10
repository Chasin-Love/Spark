import type {
  MessageId,
  MessagePart,
  MessageWithParts,
  ToolPart,
} from "@spark/contracts";
import {
  parseReadFileStateMetadata,
  type PersistedReadFileStateTool,
  type RestorableReadFileStateMetadata,
} from "../tool/read-file-state-metadata.js";
import { READ_FILE_UNCHANGED_STUB } from "../tool/handlers/read-text.js";
import {
  normalizeReadFileStateMtimeMs,
  requestedPathField,
  setReadFileStateEntry,
} from "../tool/read-file-state.js";
import type { ReadFileStateMap } from "../tool/types.js";
import { activeSessionMessages } from "./session-history-hydrator.js";

export interface ReadFileStateHydrationResult {
  restoredCount: number;
  skippedUnreadableEditCount: number;
}

type CompletedToolPart = ToolPart & {
  state: ToolPart["state"] & {
    output: unknown;
    status: "completed";
  };
};

export async function hydrateReadFileStateFromSession(input: {
  branchCutAfterMessageId?: MessageId;
  messages: MessageWithParts[];
  /**
   * resume passes true: a restored record carries restoredFromSession, and compaction restores by read time.
   * rewind rebuilds within the same process and does not pass it, sorting by mtime like a live record.
   */
  markRestoredFromSession?: boolean;
  readFileState: ReadFileStateMap;
  /** rewind passes true: keep the records the context wrote at session start; resume rewrites them through context initialization.*/
  retainContextSeeds?: boolean;
  rewindCreatedMessageId?: MessageId;
  rewindKeptMessageIds?: readonly MessageId[];
  rewindTargetMessageId?: MessageId;
  workingDirectory: string;
  workspaceRoot: string;
}): Promise<ReadFileStateHydrationResult> {
  // Fix reason: clearing the whole table on rewind would lose MEMORY.md's context record, and rewind does not reload the
  // context, so a later Write MEMORY.md reported unread. When the rolled-back part read or wrote it, the record was already overwritten by a tool record, and is cleared as usual.
  for (const [key, entry] of input.readFileState) {
    if (!(input.retainContextSeeds && entry.seededFromContext)) input.readFileState.delete(key);
  }
  const activeMessages = activeSessionMessages(input.messages, {
    branchCutAfterMessageId: input.branchCutAfterMessageId,
    includeCompactPreservedSegment: false,
    rewindCreatedMessageId: input.rewindCreatedMessageId,
    rewindKeptMessageIds: input.rewindKeptMessageIds,
    rewindTargetMessageId: input.rewindTargetMessageId,
  });

  const result: ReadFileStateHydrationResult = {
    restoredCount: 0,
    skippedUnreadableEditCount: 0,
  };

  for (const message of activeMessages) {
    if (message.info.role !== "assistant") continue;

    for (const snapshot of inSnapshotOrder(dedupeParts(message.parts))) {
      if (restoreSnapshot(input.readFileState, snapshot, input.markRestoredFromSession)) {
        result.restoredCount++;
      }
    }
  }

  return result;
}

// A range Read is restored the same as same-runtime: overwrite in live's update order, keeping the latest view for each file.
// Fix reason: when only the full Read was restored, "full -> range -> restart -> full" would hit the old full view and return
// Wasted call, while live returns the body; the same stretch of history gave different results before and after a restart.
// Write / Edit and inline drafts (bytes the model wrote by hand) restore only the full snapshot persisted at success: resume must not read
// the current disk to "complete" the state, otherwise a manual external save would be mistakenly certified as read by the agent.
function restoreSnapshot(
  readFileState: ReadFileStateMap,
  { requestedPath, snapshot }: RestorableSnapshot,
  markRestoredFromSession: boolean | undefined,
): boolean {
  const fullWindow = isHistoricalFullReadWindow(snapshot);
  if (snapshot.tool !== "Read" && !fullWindow) return false;
  // A new snapshot has only the body hash, while an old snapshot from before the upgrade carries the body; both are carried into the live record as-is, and for the pre-write comparison see readFileStateContentMatches.
  const body =
    snapshot.content === undefined
      ? { contentSha256: snapshot.contentSha256 }
      : { content: snapshot.content };
  setReadState(readFileState, snapshot.path, body, {
    isPartialView: snapshot.isPartialView,
    ...requestedPathField(requestedPath, snapshot.path),
    ...(fullWindow ? {} : { offset: snapshot.offset, limit: snapshot.limit }),
    mtimeMs: normalizeReadFileStateMtimeMs(snapshot.mtimeMs),
    readAt: new Date(snapshot.readAtMs),
    ...(markRestoredFromSession ? { restoredFromSession: true as const } : {}),
    revisionId: snapshot.revisionId,
    sizeBytes: snapshot.sizeBytes,
    sourceTool: snapshot.tool,
  });
  return true;
}

function setReadState(
  readFileState: ReadFileStateMap,
  filePath: string,
  body: { content: string } | { contentSha256: string },
  metadata: {
    isPartialView?: boolean;
    limit?: number;
    mtimeMs?: number;
    offset?: number;
    readAt: Date;
    requestedPath?: string;
    restoredFromSession?: true;
    revisionId?: string;
    sizeBytes: number;
    sourceTool?: PersistedReadFileStateTool;
  },
): void {
  setReadFileStateEntry(readFileState, {
    path: filePath,
    ...(metadata.requestedPath === undefined ? {} : { requestedPath: metadata.requestedPath }),
    ...body,
    offset: metadata.offset,
    limit: metadata.limit,
    isPartialView: metadata.isPartialView ?? false,
    readAt: metadata.readAt,
    sourceTool: metadata.sourceTool,
    revisionId: metadata.revisionId,
    mtimeMs: metadata.mtimeMs,
    sizeBytes: metadata.sizeBytes,
    ...(metadata.restoredFromSession ? { restoredFromSession: true } : {}),
  });
}

interface HistoricalReadWindow {
  limit?: number;
  offset?: number;
}

function isHistoricalFullReadWindow({ offset, limit }: HistoricalReadWindow): boolean {
  return (offset ?? 1) <= 1 && limit === undefined;
}

function dedupeParts(parts: MessagePart[]): MessagePart[] {
  const byId = new Map<string, MessagePart>();
  for (const part of parts) {
    byId.set(part.id, part);
  }
  return [...byId.values()];
}

/**
 * Snapshots within the same assistant are sorted by `snapshotIndex`, which is the order in which live wrote the read state.
 *
 * Fix reason: parts are written to disk in declaration order before the tool starts and updated in place on completion; the order tool results return is also not the write order.
 * After a parallel full Read and a write, live ends with the full view, but replaying in part order leaves the range view, and after a restart the same full
 * Read returns the body instead of file_unchanged. If one snapshot lacks `snapshotIndex` (old data), the original part order is kept.
 *
 * Only structured snapshots on a completed tool part and recorded by the same-named tool are recognized. resume does not restore from the provider-visible cat-n text;
 * only a snapshot carrying mtimeMs / revisionId / sizeBytes can support the later stale guard.
 *
 * Fix reason: in old data a Read that returned file_unchanged also stored a snapshot (a copy of the latest record at the time). Replaying by it would change the read
 * time to this call's time; and when the earlier real read is not in the active history, it would even restore a view whose original text the model cannot see.
 * Skip such results and restore from the earlier real read.
 */
function inSnapshotOrder(parts: MessagePart[]): RestorableSnapshot[] {
  const snapshots = parts.flatMap((part) => {
    if (!isCompletedToolPart(part)) return [];
    if (part.tool === "Read" && part.state.output === READ_FILE_UNCHANGED_STUB) return [];
    const snapshot = parseReadFileStateMetadata(part.state.metadata);
    return snapshot?.tool === part.tool ? [{ requestedPath: inputFilePath(part), snapshot }] : [];
  });
  if (snapshots.some(({ snapshot }) => snapshot.snapshotIndex === undefined)) return snapshots;
  return snapshots.toSorted(
    (left, right) => (left.snapshot.snapshotIndex ?? 0) - (right.snapshot.snapshotIndex ?? 0),
  );
}

interface RestorableSnapshot {
  snapshot: RestorableReadFileStateMetadata;
  /** The original spelling of `file_path` in the tool input; compaction restore judges deny once more by it.*/
  requestedPath?: string;
}

// Fix reason: the original spelling used to persist with the snapshot, records written before this field appeared do not have it, and after an upgrade a cold restore's compaction restore
// judged deny only by the normalized path, so rules written with relative paths could not block it. The tool part has always stored the input, so take it from there, the same for old and new records.
function inputFilePath(part: CompletedToolPart): string | undefined {
  const filePath = part.state.input.file_path;
  return typeof filePath === "string" ? filePath : undefined;
}

function isCompletedToolPart(part: MessagePart): part is CompletedToolPart {
  return part.type === "tool" && part.state.status === "completed" && "output" in part.state;
}
