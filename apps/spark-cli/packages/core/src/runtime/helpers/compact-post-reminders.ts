import { join, resolve } from "node:path";
import { traceContextToLogContext, type TraceContext } from "@spark/contracts";
import type { ReadFileStateEntry, ReadFileStateMap } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  systemReminderAttachmentEntry,
  type RuntimeAttachmentEntry,
  type RuntimeMessageEntry,
} from "../../agent/message-history.js";
import { normalizedInstructionSources } from "../../context/sections/request-user-context.js";
import { estimateTokens } from "../../context/utils.js";
import { MEMORY_INDEX_FILE_NAME } from "../../memory/index-content.js";
import {
  formatReadTextToolResult,
  readFileForCompactRestore,
  type PostCompactFileRead,
} from "../../tool/handlers/read.js";
import { READ_FILE_UNCHANGED_STUB } from "../../tool/handlers/read-text.js";
import {
  createReadFileStatePathKey,
  requestedPathField,
  setReadFileStateEntry,
} from "../../tool/read-file-state.js";
import { resolveApprovedPlanFilePath } from "./plan-file-continuity.js";

export type { PostCompactFileRead } from "../../tool/handlers/read.js";

const POST_COMPACT_MAX_FILES = 5;
const POST_COMPACT_MAX_FILE_TOKENS = 5_000;
const POST_COMPACT_MAX_TOTAL_TOKENS = 50_000;
const POST_COMPACT_RESTORE_SOURCE_TOOLS = new Set(["Read", "Write", "Edit"]);
const SKIPPED_FILE_READ: PostCompactFileRead = { type: "skipped" };

export interface PostCompactFileRestore {
  /** compaction attachment: backfilled file contents or reference hints, in selection order.*/
  entries: RuntimeMessageEntry[];
  /** Records written into the live table after compaction persists successfully, in selection order (newest first).*/
  readFileStateEntries: ReadFileStateEntry[];
}

/**
 * compaction backfill files: pick files newest to oldest, re-reading their current on-disk content.
 * Rules: docs/design/v2/rewind-compact.md 'File restoration'.
 */
export async function buildPostCompactFileRestore(input: {
  excludedPaths?: readonly string[];
  maxFileTokens?: number;
  maxFiles?: number;
  maxTotalTokens?: number;
  preservedEntries?: readonly RuntimeMessageEntry[];
  /** Take all candidates at once (normalized paths plus the tool inputs' original spellings), and return the read results in the same order.*/
  readFiles: (
    filePaths: readonly string[],
    requestedPaths: readonly (string | undefined)[],
  ) => Promise<PostCompactFileRead[]>;
  readFileState?: ReadFileStateMap;
  /** A relative-path Read in the preserved segment resolves by it, consistent with the Read tool.*/
  workingDirectory?: string;
}): Promise<PostCompactFileRestore> {
  const maxFileTokens = input.maxFileTokens ?? POST_COMPACT_MAX_FILE_TOKENS;
  const maxTotalTokens = input.maxTotalTokens ?? POST_COMPACT_MAX_TOTAL_TOKENS;
  const excludedKeys = new Set(
    [
      ...(input.excludedPaths ?? []),
      ...collectPreservedReadFilePaths(input.preservedEntries ?? [], input.workingDirectory),
    ].map((filePath) => createReadFileStatePathKey(filePath)),
  );
  // Select first, then read: a file whose read fails or is skipped still takes a slot.
  const candidates = Array.from(input.readFileState?.values() ?? [])
    .filter((entry) => entry.sourceTool && POST_COMPACT_RESTORE_SOURCE_TOOLS.has(entry.sourceTool))
    .filter((entry) => !shouldSkipPostCompactReadStatePath(entry.path))
    .filter((entry) => !excludedKeys.has(createReadFileStatePathKey(entry.path)))
    .sort((left, right) => restoreRecency(right) - restoreRecency(left))
    .slice(0, input.maxFiles ?? POST_COMPACT_MAX_FILES);
  const restore: PostCompactFileRestore = { entries: [], readFileStateEntries: [] };
  if (candidates.length === 0) return restore;
  const reads = await input.readFiles(
    candidates.map((entry) => entry.path),
    candidates.map((entry) => entry.requestedPath),
  );

  let totalTokens = 0;
  candidates.forEach((candidate, index) => {
    const restored = toRestoredFile(candidate.path, reads[index]!, maxFileTokens);
    if (!restored) return;
    const tokens = restored.entries.reduce((sum, entry) => sum + estimateTokens(entry.content), 0);
    // A file over the total cap is dropped, with no hint placed and no record written; smaller files after it can still fit.
    if (totalTokens + tokens > maxTotalTokens) return;
    totalTokens += tokens;
    restore.entries.push(...restored.entries);
    // The written-back record keeps the original spelling, so the next compaction judges deny by it again.
    if (restored.readFileStateEntry) {
      restore.readFileStateEntries.push({
        ...restored.readFileStateEntry,
        ...requestedPathField(candidate.requestedPath, restored.readFileStateEntry.path),
      });
    }
  });
  return restore;
}

/** Runtime backfill: exclude the plan file, instruction files in the context prefix and MEMORY.md, and skip files denied read permission.*/
export function restorePostCompactFiles(
  runtime: AgentRuntimeInternal,
  input: {
    abortSignal?: AbortSignal;
    preservedEntries: readonly RuntimeMessageEntry[];
    traceContext: TraceContext;
  },
): Promise<PostCompactFileRestore> {
  const instructions = runtime.contextSourceSnapshot?.userInstructions;
  return buildPostCompactFileRestore({
    excludedPaths: [
      resolveApprovedPlanFilePath({
        sessionId: runtime.sessionId,
        workspaceRoot: runtime.workspaceRoot,
      }),
      ...(runtime.memoryRoot ? [join(runtime.memoryRoot, MEMORY_INDEX_FILE_NAME)] : []),
      ...(instructions
        ? normalizedInstructionSources(instructions).map((source) => source.filePath)
        : []),
    ],
    preservedEntries: input.preservedEntries,
    readFiles: (filePaths, requestedPaths) =>
      readPostCompactFiles(runtime, filePaths, requestedPaths, input),
    readFileState: runtime.readFileState,
    workingDirectory: runtime.workingDirectory,
  });
}

/**
 * Called after persistence succeeds: clear in place the same Map the executor shares, then write the backfilled records.
 * Map order is recent-write order, so write oldest to newest, leaving the newest file last, consistent with other writers.
 */
export function replaceReadFileStateAfterCompact(
  readFileState: ReadFileStateMap,
  entries: readonly ReadFileStateEntry[],
): void {
  readFileState.clear();
  for (const entry of [...entries].reverse()) setReadFileStateEntry(readFileState, entry);
}

async function readPostCompactFiles(
  runtime: AgentRuntimeInternal,
  filePaths: readonly string[],
  requestedPaths: readonly (string | undefined)[],
  input: { abortSignal?: AbortSignal; traceContext: TraceContext },
): Promise<PostCompactFileRead[]> {
  const fileSystemPort = runtime.fileSystemPort;
  if (!fileSystemPort) return filePaths.map(() => SKIPPED_FILE_READ);
  let denied: boolean[];
  try {
    // Only deny is skipped; ask rules are read as usual without popping a confirmation. When rule loading fails, none are read.
    // Fix reason: rules match on the original string, so judging only by the normalized absolute path let a relative spelling's
    // deny rule like `Read(.env)` fail to block a backfill, and a file the model was denied with the same spelling would be backfilled. Judge once by the original spelling and once by the normalized path,
    // and skip when either hits deny.
    const forms = filePaths.map((filePath, index) => {
      const requestedPath = requestedPaths[index];
      return requestedPath === undefined ? [filePath] : [filePath, requestedPath];
    });
    const verdicts = await runtime.executor.areReadsDeniedWithoutPrompt(
      forms.flat(),
      input.traceContext,
    );
    let cursor = 0;
    denied = forms.map((paths) => {
      const hit = verdicts.slice(cursor, cursor + paths.length).includes(true);
      cursor += paths.length;
      return hit;
    });
  } catch (error) {
    if (input.abortSignal?.aborted) throw error;
    logSkippedFileRestore(runtime, input.traceContext, error);
    return filePaths.map(() => SKIPPED_FILE_READ);
  }
  return Promise.all(
    filePaths.map(async (filePath, index) => {
      if (denied[index]) {
        runtime.logger?.info("Post-compact file restore skipped a denied file", {
          ...traceContextToLogContext(input.traceContext),
          event: "compact.file_restore.denied",
          filePath,
          module: "core.runtime",
          status: "completed",
        });
        return SKIPPED_FILE_READ;
      }
      try {
        return await readFileForCompactRestore({
          abortSignal: input.abortSignal,
          filePath,
          fileSystemPort,
          trace: input.traceContext,
          workingDirectory: runtime.workingDirectory,
          workspaceRoot: runtime.workspaceRoot,
        });
      } catch (error) {
        // On cancellation the whole compact is cancelled; other read failures only skip that file, which still takes a slot.
        if (input.abortSignal?.aborted) throw error;
        logSkippedFileRestore(runtime, input.traceContext, error, filePath);
        return SKIPPED_FILE_READ;
      }
    }),
  );
}

function logSkippedFileRestore(
  runtime: AgentRuntimeInternal,
  traceContext: TraceContext,
  error: unknown,
  filePath?: string,
): void {
  runtime.logger?.warn("Post-compact file restore skipped a file", {
    ...traceContextToLogContext(traceContext),
    // The thrown value is not necessarily an object (it can be null); reading code must not fail the whole compaction.
    errorCode: (error as { code?: unknown } | null)?.code,
    event: "compact.file_restore.skipped",
    filePath,
    module: "core.runtime",
    status: "failed",
  });
}

// The body is two entries (call explanation, result) with source resume_referenced_session_context, on the user side; the reference hint is one,
// with source compact_file_reference, projected like the other compaction attachments (docs/design/v2/rewind-compact.md 'File restoration').
// Fix reason: the body used to be one `\n`-joined system attachment lumped with the Agent list etc.; the backfill the model saw differed in shape from a read-file result.
function toRestoredFile(
  filePath: string,
  read: PostCompactFileRead,
  maxFileTokens: number,
): { entries: RuntimeAttachmentEntry[]; readFileStateEntry?: ReadFileStateEntry } | undefined {
  if (read.type === "skipped") return undefined;
  if (read.type === "too_large") return { entries: [compactFileReferenceEntry(filePath)] };
  if (read.output.truncatedByTokenCap || estimateTokens(read.output.content) > maxFileTokens) {
    // The model sees only the reference hint, recorded as a partial view: a later Read returns the body, and Edit / Write require a complete read first.
    return {
      entries: [compactFileReferenceEntry(filePath)],
      readFileStateEntry: { ...read.readFileStateEntry, isPartialView: true },
    };
  }
  return {
    entries: [
      systemReminderAttachmentEntry(
        "resume_referenced_session_context",
        `Called the Read tool with the following input: ${JSON.stringify({ file_path: filePath })}`,
      ),
      systemReminderAttachmentEntry(
        "resume_referenced_session_context",
        `Result of calling the Read tool:\n${formatReadTextToolResult(read.output)}`,
      ),
    ],
    readFileStateEntry: read.readFileStateEntry,
  };
}

// Records written by this process sort by file mtime; cold-recovered records sort by read time. Read time is used when mtime is missing.
function restoreRecency(entry: ReadFileStateEntry): number {
  if (entry.restoredFromSession) return entry.readAt.getTime();
  return entry.mtimeMs ?? entry.readAt.getTime();
}

function compactFileReferenceEntry(filePath: string): RuntimeAttachmentEntry {
  return systemReminderAttachmentEntry(
    "compact_file_reference",
    `Note: ${filePath} was read before the last conversation was summarized, but the contents are too large to include. Use Read tool if you need to access it.`,
  );
}

// A file Read in the preserved segment is already in context and not backfilled; a Read returning file_unchanged only points at an already-summarized old result and does not count.
function collectPreservedReadFilePaths(
  entries: readonly RuntimeMessageEntry[],
  workingDirectory: string | undefined,
): string[] {
  const unchangedToolCallIds = new Set<string>();
  for (const entry of entries) {
    if (!("message" in entry) || entry.message.role !== "tool") continue;
    const { content, toolCallId } = entry.message;
    if (toolCallId && content === READ_FILE_UNCHANGED_STUB) unchangedToolCallIds.add(toolCallId);
  }
  const paths: string[] = [];
  for (const entry of entries) {
    if (!("message" in entry)) continue;
    if (entry.message.role !== "assistant" || !entry.message.toolCalls) continue;
    for (const toolCall of entry.message.toolCalls) {
      if (toolCall.name !== "Read" || unchangedToolCallIds.has(toolCall.id)) continue;
      const filePath = readToolCallFilePath(toolCall.input);
      // Fix reason: read-state records use the resolved absolute path, so an unresolved relative-path Read could not be excluded.
      if (filePath) paths.push(workingDirectory ? resolve(workingDirectory, filePath) : filePath);
    }
  }
  return paths;
}

function readToolCallFilePath(input: unknown): string | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const filePath = (input as { file_path?: unknown }).file_path;
  return typeof filePath === "string" && filePath.length > 0 ? filePath : undefined;
}

function shouldSkipPostCompactReadStatePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return (
    normalized.includes("/.codex/memories/") ||
    normalized.includes("/docs/superpowers/plans/") ||
    normalized.includes("/.git/")
  );
}
