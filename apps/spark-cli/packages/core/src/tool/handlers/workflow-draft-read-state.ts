// ============================================================
// An inline draft is recorded as "a file the model wrote" (docs/dynamic-workflow/launch.md "Script files" ->
// 「An inline draft counts as written by the model」）
// ============================================================
// Edit / Write reject files the session has not read (FILE_NOT_READ): the model cannot change bytes it never saw. An inline draft is exactly
// such an established file - its bytes are the `script` input of the call that produced it. Without this record, the NOTE-required
// first `Edit` necessarily fails, and the remedy is `Read`-ing the whole twenty-thousand-token script the model itself just wrote - precisely the cost
// the draft file exists to save.
//
// **Called only by the inline branch**: a saved copy (with a metadata block the model never saw), a new draft reusing a predecessor script (which may
// come from another session or from before a compaction), and drafts written by hub direct launch or a GUI settings revision are not bytes the model wrote this time;
// recording them would vouch for content the model never read.
//
// Like the draft itself, **best-effort**: if stat fails, nothing is recorded, and the model's first Edit falls back to the old "Read first" path.

import { createReadFileStateMetadataFromEntry } from "../read-file-state-metadata.js";
import { normalizeReadFileStateMtimeMs, setReadFileStateEntry } from "../read-file-state.js";
import type { ReadFileStateEntry, ToolExecutionContext } from "../types.js";

export type WorkflowDraftAuthoringTool = "CreateWorkflow" | "AmendWorkflow" | "FillWorkflowHole";

const CRLF_PATTERN = /\r\n/gu;
const LF = "\n";

export async function recordAuthoredWorkflowDraft(
  context: ToolExecutionContext,
  draft: { path: string; source: string; toolName: WorkflowDraftAuthoringTool },
): Promise<void> {
  const { fileSystemPort, readFileState } = context;
  if (readFileState === undefined || fileSystemPort === undefined) return;

  let revision: { id: string; mtimeMs?: number; sizeBytes?: number } | undefined;
  try {
    // Reads the same port as the stale check after Edit / Write, so the revision criterion stays consistent. stat happens after the write:
    // the recorded mtime is no earlier than the draft's true mtime, and any later external change advances the mtime and judges stale.
    const info = await fileSystemPort.stat(
      { path: draft.path, trace: context.traceContext },
      { signal: context.abortSignal },
    );
    revision = info.revision;
  } catch {
    return;
  }
  if (revision === undefined) return;

  const entry: ReadFileStateEntry = {
    path: draft.path,
    // The port's returned text is normalized to LF (FileSystemReadTextResult.content); the snapshot follows the same criterion.
    content: draft.source.replace(CRLF_PATTERN, LF),
    offset: undefined,
    limit: undefined,
    isPartialView: false,
    readAt: new Date(),
    sourceTool: draft.toolName,
    revisionId: revision.id,
    mtimeMs: normalizeReadFileStateMtimeMs(revision.mtimeMs),
    sizeBytes: revision.sizeBytes ?? Buffer.byteLength(draft.source, "utf8"),
  };
  setReadFileStateEntry(readFileState, entry);

  // resume restores read-state only from tool part metadata (read-file-state-hydrator.ts) and does not land this record;
  // after a session restore the same bug would return as-is.
  const metadata = createReadFileStateMetadataFromEntry({
    completedAt: entry.readAt,
    entry,
    toolName: draft.toolName,
  });
  if (metadata !== undefined) context.recordReadFileStateMetadata?.(metadata);
}
