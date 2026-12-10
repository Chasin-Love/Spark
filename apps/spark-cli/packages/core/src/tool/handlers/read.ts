// ============================================================
// Read Tool Handler
// ============================================================

import { productName } from "../../context/branding.js";
import { basename, dirname, extname } from "node:path";
import type {
  ReadFileStateEntry,
  ReadFileStateMap,
  ToolExecutionContext,
  ToolHandler,
  ToolEntry,
  ToolInputValidationResult,
} from "../types.js";
import {
  CoreErrorType,
  READ_DEFAULT_MAX_LINES,
  READ_MAX_FILE_SIZE_BYTES,
  ReadInputJsonSchema,
  ReadInputSchema,
  ReadOutputJsonSchema,
  ReadOutputSchema,
  createCoreError,
  getReadInputValidationFailure,
  isCoreError,
  isFileSystemPortError,
  type ReadInput,
  type ReadImageOutput,
  type ReadVideoOutput,
  type ModelMessageContent,
  type ReadOutput,
  type ReadTextOutput,
  type FileSystemPort,
  type FileSystemStatResult,
  type TraceContext,
} from "@spark/contracts";
import { levenshteinDistance } from "../levenshtein.js";
import { resolveWorkspacePath } from "../path-policy.js";
import {
  findLatestReadFileState,
  normalizeReadFileStateMtimeMs,
  requestedPathField,
  setReadFileStateEntry,
} from "../read-file-state.js";
import { createReadFileStateMetadata } from "../read-file-state-metadata.js";
import { inferImageMimeFromPath, readImageFile } from "./read-image.js";
import { inferVideoMimeFromPath } from "../../runtime/helpers/attachment-video.js";
import { readVideoFile } from "./read-video.js";
import {
  READ_FILE_UNCHANGED_STUB,
  READ_OUTPUT_TOO_MANY_TOKENS_CODE,
  formatReadBatchNotice,
  formatReadTextOutput,
  readTextFileForModel,
} from "./read-text.js";
import {
  formatReadPdfOutput,
  formatReadPdfPagesOutput,
  isPdfPath,
  READ_PDF_TOOL_TIMEOUT_MS,
  readPdfFile,
  resolveReadInputSchema,
  resolveReadProviderDescription,
  resolveReadTimeoutBudgetMs,
  supportsPdfForExecution,
} from "./read-pdf.js";

export { addReadLineNumbers } from "./read-text.js";

const READ_PROVIDER_DESCRIPTION = [
  "Reads a file from the local filesystem.",
  "",
  "- `file_path` must be an absolute path.",
  `- Reads up to ${READ_DEFAULT_MAX_LINES} lines by default.`,
  "- When you already know which part of the file you need, only read that part. This can be important for larger files.",
  "- Results are returned using cat -n format, with line numbers starting at 1",
  "- Reads images (PNG, JPG, …) and presents them visually.",
  `- Reads videos (MP4, MOV, WEBM, …) and presents them as video input (subject to ${productName()}'s video input limit).`,
  "- Reading a directory, a missing file, or an empty file returns an error or system reminder rather than content.",
  "- Do NOT re-read a file you just edited to verify — Edit/Write would have errored if the change failed, and the harness tracks file state for you.",
].join("\n");

const fallbackReadFileStates = new WeakMap<ToolExecutionContext, ReadFileStateMap>();

function formatReadModelContent(output: unknown): ModelMessageContent {
  const parsed = ReadOutputSchema.safeParse(output);
  if (!parsed.success) {
    return stringifyReadOutputFallback(output);
  }

  return formatReadOutput(parsed.data);
}

function formatReadOutput(output: ReadOutput): ModelMessageContent {
  switch (output.type) {
    case "text":
      return formatReadTextToolResult(output);
    case "file_unchanged":
      return READ_FILE_UNCHANGED_STUB;
    case "image":
      return formatReadImageOutput(output);
    case "video":
      return formatReadVideoOutput(output);
    case "pdf":
      return formatReadPdfOutput(output);
    case "parts":
      return formatReadPdfPagesOutput(output);
    case "notebook":
      return stringifyReadOutputFallback(output);
  }
}

/** A text Read's tool_result body; compaction backfills files in the same format.*/
export function formatReadTextToolResult(output: ReadTextOutput): string {
  // The partial-view hint is sent as an attachment after the tool batch; the tool_result contains only the line-numbered body.
  const { partialViewNotice: _notice, ...textOutput } = output;
  return formatReadTextOutput(textOutput);
}

function formatReadImageOutput(output: ReadImageOutput): ModelMessageContent {
  const imageBlock = {
    type: "image" as const,
    mediaType: output.mimeType,
    dataUrl: `data:${output.mimeType};base64,${output.base64}`,
    source: {
      id: "read-image",
      kind: "inline" as const,
      mimeType: output.mimeType,
      placeholder: "Read image",
      sizeBytes: output.originalSize,
    },
  };
  // Splicing the size hint into the tool result would make provider-visible content vary with whether scaling happened;
  // An image result keeps only the media block; dimensions stay in the structured output for UI and debugging.
  return [imageBlock];
}

// Isomorphic to images: the tool result keeps only the media block; OpenAI-family providers have it split
// by tool-result-media-projection into a trailing user part (the AI SDK tool result has no video part variant).
function formatReadVideoOutput(output: ReadVideoOutput): ModelMessageContent {
  const videoBlock = {
    type: "video" as const,
    mediaType: output.mimeType,
    dataUrl: `data:${output.mimeType};base64,${output.base64}`,
    source: {
      id: "read-video",
      kind: "inline" as const,
      mimeType: output.mimeType,
      placeholder: "Read video",
      sizeBytes: output.originalSize,
    },
  };
  return [videoBlock];
}

function stringifyReadOutputFallback(output: unknown): string {
  if (typeof output === "string") return output;
  return JSON.stringify(output) ?? "";
}

export const readHandler: ToolHandler = async (input, context) => {
  const parsed = ReadInputSchema.parse(input) as ReadInput;
  // Hook-rewritten input no longer passes validateInput, so the same precheck rejects it once more here.
  const invalid = validateReadInput(parsed);
  if (!invalid.result) return invalid;
  const { file_path, offset, limit, pages } = parsed;
  const fileSystemPort = context.fileSystemPort;

  if (!fileSystemPort) {
    throw createCoreError(
      CoreErrorType.ConfigurationError,
      "FileSystemPort is not configured for Read tool",
      {
        context: {
          toolCallId: context.toolCallId,
          toolName: "Read",
        },
        recoverable: false,
      },
    );
  }

  const filePath = resolveWorkspacePath({
    inputPath: file_path,
    operation: "read",
    workingDirectory: context.workingDirectory,
    workspaceRoot: context.workspaceRoot,
  });

  try {
    const imageMime = inferImageMimeFromPath(filePath);
    if (imageMime) {
      return await readImageFile(filePath, imageMime, context);
    }

    const videoMime = inferVideoMimeFromPath(filePath);
    if (videoMime) {
      return await readVideoFile(filePath, videoMime, context);
    }

    if (isPdfPath(filePath) && supportsPdfForExecution(context)) {
      return await readPdfFile({ filePath, pages }, context);
    }

    const trace = createReadTrace(context);
    const stat = await fileSystemPort.stat(
      { path: filePath, trace },
      { signal: context.abortSignal },
    );
    const readFileState = getReadFileState(context);
    const cacheOffset = normalizeCacheOffset(offset);
    const cached = findLatestReadFileState(readFileState, filePath);
    if (cached && isSameReadView(cached, cacheOffset, limit) && isCachedReadFresh(cached, stat)) {
      // Fix reason: this snapshot is only a copy of the then-latest record; replaying a cold restore from it would restore a view
      // no longer in active history (e.g. that real read was already compact-summarized). No live state is written, no snapshot recorded.
      return { type: "file_unchanged", filePath } satisfies ReadOutput;
    }

    let rangeReadRevision: FileSystemStatResult["revision"] | undefined;
    const output = await readTextFileForModel({
      abortSignal: context.abortSignal,
      filePath,
      fileSystemPort,
      limit,
      onRead: (read) => {
        rangeReadRevision = read.revision;
      },
      offset,
      trace,
    });
    updateReadFileState(readFileState, {
      output,
      path: filePath,
      requestedPath: file_path,
      stat,
      rangeReadRevision,
      offset,
      limit,
    });
    recordReadFileStateMetadata(context, {
      output,
      readFileState,
      toolInput: input,
    });
    return output;
  } catch (error) {
    if (isFileSystemPortError(error) && error.code === "not_found") {
      const message = await createMissingReadFileMessage(filePath, context);
      throw createCoreError(CoreErrorType.ToolExecutionFailed, message, {
        cause: error,
        context: {
          code: "read_file_not_found",
          filePath,
        },
        recoverable: true,
      });
    }
    if (isFileSystemPortError(error) && error.code === "too_large") {
      throw createCoreError(CoreErrorType.ToolExecutionFailed, error.message, {
        cause: error,
        context: {
          code: "read_file_too_large",
          filePath,
          maxBytes: READ_MAX_FILE_SIZE_BYTES,
        },
        recoverable: true,
      });
    }
    throw error;
  }
};

/**
 * The path and page-range precheck completes before the Hook and permissions; rules in 01-read.md.
 * Fix reason: the binary and device-file checks used to sit in ReadInputSchema's superRefine, with the handler throwing an
 * error.message tagged `<tool_use_error>`; Hook and permissions would run first, and the UI showed the error with the tags on.
 */
function validateReadInput(input: unknown): ToolInputValidationResult {
  const candidate = (input ?? {}) as { file_path?: unknown; pages?: unknown };
  if (typeof candidate.file_path !== "string") return { result: true };
  const failure = getReadInputValidationFailure(
    candidate.file_path,
    typeof candidate.pages === "string" ? candidate.pages : undefined,
  );
  return failure ? { result: false, ...failure } : { result: true };
}

function createReadTrace(context: ToolExecutionContext): TraceContext {
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: context.parentSpanId,
    sessionId: context.sessionId,
    turnId: context.turnId,
  } as unknown as TraceContext;
}

function getReadFileState(context: ToolExecutionContext): ReadFileStateMap {
  if (context.readFileState) return context.readFileState;
  const existing = fallbackReadFileStates.get(context);
  if (existing) return existing;
  const state: ReadFileStateMap = new Map();
  fallbackReadFileStates.set(context, state);
  return state;
}

function normalizeCacheOffset(offset: number | undefined): number {
  return offset === undefined ? 1 : offset;
}

// Deduplicates only by the file's latest view, and that view must have come from Read.
// Fix reason: after an Edit/Write the state was recorded under the full view's key; a Read hitting that key returned the Wasted-call stub,
// though the model never saw the written content; reading another range in between, then the whole file, would also hit the earlier full view.
function isSameReadView(
  entry: ReadFileStateEntry,
  offset: number,
  limit: number | undefined,
): boolean {
  return (
    (entry.sourceTool === undefined || entry.sourceTool === "Read") &&
    normalizeCacheOffset(entry.offset) === offset &&
    entry.limit === limit
  );
}

function isCachedReadFresh(entry: ReadFileStateEntry, stat: FileSystemStatResult): boolean {
  if (entry.isPartialView) return false;

  const mtimeMs = stat.revision?.mtimeMs ?? stat.mtimeMs;
  if (entry.mtimeMs !== undefined && mtimeMs !== undefined) {
    // The same policy as the pre-write freshness check: mtime compares whole milliseconds only.
    return (
      normalizeReadFileStateMtimeMs(entry.mtimeMs) === normalizeReadFileStateMtimeMs(mtimeMs) &&
      entry.sizeBytes === stat.sizeBytes
    );
  }

  const revisionId = stat.revision?.id;
  if (entry.revisionId && revisionId) return entry.revisionId === revisionId;

  return entry.sizeBytes !== undefined && entry.sizeBytes === stat.sizeBytes;
}

interface ReadTextFileStateInput {
  output: ReadTextOutput;
  path: string;
  requestedPath?: string;
  stat: FileSystemStatResult;
  rangeReadRevision?: FileSystemStatResult["revision"];
  offset?: number;
  limit?: number;
}

function updateReadFileState(state: ReadFileStateMap, input: ReadTextFileStateInput): void {
  setReadFileStateEntry(state, createReadTextFileStateEntry(input));
}

function createReadTextFileStateEntry(input: ReadTextFileStateInput): ReadFileStateEntry {
  const revision = input.stat.revision ?? input.rangeReadRevision;
  return {
    path: input.path,
    ...requestedPathField(input.requestedPath, input.path),
    content: input.output.content,
    offset: input.offset,
    limit: input.limit,
    // offset/limit is a range view, not equivalent to a partial view.
    // A partial view only means the tool truncated what the model saw; Write/Edit must reject such an incomplete view.
    isPartialView: input.output.truncatedByTokenCap === true,
    readAt: new Date(),
    sourceTool: "Read",
    revisionId: revision?.id,
    mtimeMs: normalizeReadFileStateMtimeMs(revision?.mtimeMs ?? input.stat.mtimeMs),
    sizeBytes: input.stat.sizeBytes,
  };
}

/** The result of one whole-file read when compaction backfills a file. */
export type PostCompactFileRead =
  | {
      type: "text";
      output: ReadTextOutput;
      /** The read-state record for this read; the caller writes it after the compaction persistence succeeds. */
      readFileStateEntry: ReadFileStateEntry;
    }
  /** Over Read's file-size or token cap: only a reference hint can be emitted. */
  | { type: "too_large" }
  /** Paths not backfilled: binaries and device files failing Read's precheck, plus images, videos, and PDFs. */
  | { type: "skipped" };

/**
 * Compaction backfill: reads the current on-disk content with Read's whole-file semantics (no offset / limit).
 * Does not go through the executor and writes no read state. The caller decides permissions; other read errors throw as-is.
 */
export async function readFileForCompactRestore(input: {
  abortSignal?: AbortSignal;
  filePath: string;
  fileSystemPort: FileSystemPort;
  trace?: TraceContext;
  workingDirectory: string;
  workspaceRoot: string;
}): Promise<PostCompactFileRead> {
  if (getReadInputValidationFailure(input.filePath)) return { type: "skipped" };
  const filePath = resolveWorkspacePath({
    inputPath: input.filePath,
    operation: "read",
    workingDirectory: input.workingDirectory,
    workspaceRoot: input.workspaceRoot,
  });
  if (inferImageMimeFromPath(filePath) || inferVideoMimeFromPath(filePath) || isPdfPath(filePath)) {
    return { type: "skipped" };
  }

  const { abortSignal, fileSystemPort, trace } = input;
  try {
    const stat = await fileSystemPort.stat({ path: filePath, trace }, { signal: abortSignal });
    let rangeReadRevision: FileSystemStatResult["revision"] | undefined;
    const output = await readTextFileForModel({
      abortSignal,
      filePath,
      fileSystemPort,
      onRead: (read) => {
        rangeReadRevision = read.revision;
      },
      trace,
    });
    return {
      type: "text",
      output,
      readFileStateEntry: createReadTextFileStateEntry({
        output,
        path: filePath,
        rangeReadRevision,
        stat,
      }),
    };
  } catch (error) {
    if (isFileSystemPortError(error) && error.code === "too_large") return { type: "too_large" };
    if (isCoreError(error) && error.context?.code === READ_OUTPUT_TOO_MANY_TOKENS_CODE) {
      return { type: "too_large" };
    }
    throw error;
  }
}

function recordReadFileStateMetadata(
  context: ToolExecutionContext,
  input: {
    output: ReadTextOutput;
    readFileState: ReadFileStateMap;
    toolInput: unknown;
  },
): void {
  if (!context.recordReadFileStateMetadata) return;
  const metadata = createReadFileStateMetadata({
    completedAt: new Date(),
    output: input.output,
    readFileState: input.readFileState,
    toolInput: input.toolInput,
    toolName: "Read",
  });
  if (metadata) context.recordReadFileStateMetadata(metadata);
}

async function createMissingReadFileMessage(
  filePath: string,
  context: ToolExecutionContext,
): Promise<string> {
  const suggestion = await findSimilarFilename(filePath, context);
  return [
    `File does not exist. Note: your current working directory is ${context.workingDirectory}.`,
    suggestion ? ` Did you mean ${suggestion}?` : "",
  ].join("");
}

async function findSimilarFilename(
  filePath: string,
  context: ToolExecutionContext,
): Promise<string | undefined> {
  const fileSystemPort = context.fileSystemPort;
  if (!fileSystemPort) return undefined;

  try {
    const parent = dirname(filePath);
    const targetName = basename(filePath);
    const targetStem = basename(filePath, extname(filePath));
    const listed = await fileSystemPort.listDirectory(
      { path: parent, trace: createReadTrace(context) },
      { signal: context.abortSignal },
    );
    const entries = listed.entries
      .filter((entry) => entry.kind === "file" || entry.kind === "symlink")
      .map((entry) => entry.name)
      .filter((name) => name !== targetName)
      .sort();

    const sameStem = entries.find((name) => basename(name, extname(name)) === targetStem);
    if (sameStem) return sameStem;

    return entries.find((name) => levenshteinDistance(name, targetName) <= 3);
  } catch {
    return undefined;
  }
}

export const readToolEntry: ToolEntry = {
  capability:
    "Read text files and supported images from the file-system adapter without modifying files",
  metadata: {
    name: "Read",
    description: READ_PROVIDER_DESCRIPTION,
    readOnly: true,
    destructive: false,
    concurrentSafe: true,
    timeoutMs: 30000,
    maxOutputBytes: READ_MAX_FILE_SIZE_BYTES,
    sideEffectScope: "none",
    riskLevel: "low",
    needsApproval: false,
  },
  handler: readHandler,
  validateInput: validateReadInput,
  resolveModelContract: (context) => ({
    description: resolveReadProviderDescription(READ_PROVIDER_DESCRIPTION, context),
    inputSchema: resolveReadInputSchema(context),
  }),
  resolveTimeoutBudgetMs: resolveReadTimeoutBudgetMs,
  formatModelContent: formatReadModelContent,
  formatBatchNotice: formatReadBatchNotice,
  inputSchema: ReadInputJsonSchema,
  outputSchema: ReadOutputJsonSchema,
  runtimeInputSchema: ReadInputSchema,
  runtimeOutputSchema: ReadOutputSchema,
  permission: {
    permission: "read",
    reason: "Read only inspects file content and has no external side effects",
    riskLevel: "low",
    sideEffectScope: "none",
    needsApproval: false,
    patternSources: ["path"],
    alwaysAllowPatternSources: ["path"],
    denyPriority: "beforeAsk",
  },
  resultBudget: {
    maxInlineBytes: READ_MAX_FILE_SIZE_BYTES,
    maxModelBytes: READ_MAX_FILE_SIZE_BYTES,
    strategy: "truncate",
    preview: {
      maxBytes: READ_MAX_FILE_SIZE_BYTES,
      direction: "head",
    },
  },
  timeout: {
    defaultMs: 30000,
    maxMs: READ_PDF_TOOL_TIMEOUT_MS,
    allowCallOverride: false,
  },
  cancellation: {
    supported: true,
    cleanup: "required",
    userVisibleMessage: "Read was cancelled before file content was returned",
  },
  trace: {
    required: true,
    propagateToAdapters: true,
    recordInput: "summary",
    recordOutput: "summary",
  },
};
