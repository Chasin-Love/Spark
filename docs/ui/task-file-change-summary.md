# Task File Change Summary

## Goal

When a task ends, summarize the file changes involved in the task under the task title and the task entry, while keeping the turn information needed for a later rollback feature.

## Data Flow

1. The agent runtime file writes keep recording only the raw `fileChanges`
   - the session file tracker is at `packages/services/src/session/fileChangeTracker.ts`
   - each write records `beforeContent` / `afterContent` into the session file change tracker

2. The task summary is aggregated dynamically when the task list is read
   - aggregation implementation: `packages/services/src/session/taskChangeSummary.ts`
   - injection point: `packages/services/src/session/forgeTaskService.ts`
   - the summary field hangs on `ForgeTaskMeta.changeSummary`

3. The UI only consumes the summary and does not scan full snapshots directly
   - formatting implementation: `packages/ui/src/lib/taskChangeSummary.ts`
   - task list: `packages/ui/src/TaskList.tsx`
   - top title: `packages/ui/src/App.tsx`

## Summary Structure

- `fileCount`: the number of unique files involved in the task
- `added` / `removed`: the total line counts aggregated by the final result of the task
- `files[]`
  - `path`
  - `added` / `removed`
  - `writeCount`
  - `lastTurnIndex`

## Rollback Reserve

- Real rollback still depends only on `fileChanges`
- `changeSummary.files[].lastTurnIndex` is only a quick UI positioning entry
- If "roll back the whole task" or "roll back a single file" is built later, reuse the rewind/truncate capability of the session file change tracker directly

## v4 Per-Turn File Summary and File Undo Plan

v4 conversation does not reuse the old `session/previewFileRewind` / `session/applyFileRewind` entry points; per-turn file summary and undo go through the v4 projection and command/query boundary. The product semantics are fixed to "only undo workspace file modifications": after a successful undo it does not delete, truncate or rewrite chat history, it only marks the file state of the corresponding turn as undone.

### State and Event Chain

```text
Write/Edit and other file tools
  -> core writes the workspace checkpoint artifact
  -> SessionEvent.CheckpointCreated(snapshotRef/diffRef/messageId/targetMessageId/toolMessageId)
  -> synchronously writes the existing session_entry(runtime/workspace_checkpoint), and the checkpoint event is rebuilt on cold restore
  -> v4 ProductProjection attributes it to the turnHeader by stable messageId/turnId
  -> TurnHeader.fileChanges = { files, additions, deletions }
  -> the UI shows the file summary at the tail of that turn

The user clicks undo files
  -> previewFileRewind(turn/message target)
  -> core previewWorkspaceFileRewind does the hash safety check
  -> the UI popup lists safe / unsafe / ignored files
  -> applyFileRewind
  -> core applyWorkspaceFileRewind writes back or deletes files
  -> SessionEvent.RewindTriggered(scope=workspace, reason=file_summary_rewind)
  -> synchronously writes the existing session_entry(runtime/workspace_file_rewind), and the undo event is rebuilt on cold restore
  -> v4 ProductProjection marks the files of that turn as undone and does not trigger row.removed
```

### Projection Boundary

- `turnHeader.fileChanges` carries only a lightweight summary: file count, total added lines, total deleted lines, and the undo state needed later; do not put full patches or before/after content into the replayable snapshot.
- File details, readonly diff patches, and the preview safe/unsafe list are queried from host/core on demand; the checkpoint artifact is read only when the panel expands or undo is clicked.
- The event store of `CheckpointCreated` is the runtime in-memory ledger; the checkpoint payload must also be written into the existing
  `session_entry`, and on child/main runtime cold restore the event is rebuilt before preview/apply runs. That persistence reuses the existing table,
  no new database table or migration is added; the artifact is still the only large-object source of before/after content.
- The workspace-only `RewindTriggered` is also written into the existing `session_entry`; otherwise closing details or restarting would re-project an undone
  turn as active. When a detached child cold resume produces a new raw event epoch, the gateway raw cursor is reset with
  `SessionResumed`, but the transport sequence keeps increasing monotonically.
- When the same file is changed multiple times in the same turn, the summary is computed from the turn's first before to the final after; intermediate checkpoints are only for a safe undo order and are not counted in the displayed line counts again.
- Attribution and undo targets prefer stable `messageId` / `turnId` / checkpoint id; `turnIndex` can only be a legacy-data compatibility fallback and cannot be the primary positioning of the new protocol.
- `CheckpointCreated(scope=workspace|both)` can contribute to the file summary; if core judges a shell/bash checkpoint as ignored, the undo preview only shows it as ignored and it is not a safely writable file.

### Undo Boundary

- File undo is allowed only when the session is idle; in active states such as running, compacting, permission/elicitation, the entry is disabled or the command is rejected, to avoid racing a tool loop that is writing files. This session lock is expressed by `availability.rewindFiles`; the row-level `canRewindFiles` only expresses whether that turn can be undone.
- When disabled because of the session lock, the file summary 「撤销」 (Undo) button and the undo dialog 「撤销文件」 (Undo files) button show the same fixed text on hover: the session is running or has pending requests, and can be undone after completion. The text does not vary by reason. If the lock is added after the dialog opens, the 「撤销文件」 (Undo files) button is disabled in sync and no command is sent; it becomes available again when the lock is released. Other disable reasons (already undone, runtime not ready, readonly pane, a file in preview that cannot be safely undone) do not show this hint. When the edit-message 「与文件一起重置」 (Reset with files) button is disabled by the same lock, the same text is used. A phone touch screen has no hover and only shows the disabled state.
- In the preview stage, if any file has external modifications, a missing checkpoint, an unreadable checkpoint or an unsupported patch, the confirm button is disabled; apply does not do partial write-back.
- After a successful apply the conversation rows stay unchanged, only the file summary panel of the corresponding turn shows the undone state, and the diff review entry may be kept.
- Subagent file undo is gated only by the child projection `canRewindFiles` and `availability.rewindFiles`; whether the parent task is still running adds no
  parent-level guard. Modifications of the same file by the parent task or an external process keep being judged unsafe by the existing hash preview.
- The right-side child details keep the conversation readonly and expose preview/apply only as an explicit workspace capability; this must not
  open composer, edit/retry/fork/stop or permission/elicitation responses.
- When a detached live child has no direct bootstrap record, the first preview may cold resume the persisted
  child record, but must not start a new turn; later apply still uses `childSessionId` as the command session.
- apply only restores the real workspace and marks the target child turn as undone; it does not rewrite parent Agent rows, directories, the parent task
  aggregate or any chat history.
- Desktop `desktop-continuous` updates the summary and undo state through live deltas; mobile `/remote` `web-remote-replayable` recovers through the same host projection/snapshot, and session/task/stream/file state is not pushed down into the relay or the main process.
- A remote workspace must carry `workspaceIdentity` / `remoteSessionId` through the bridge, snapshot, undo target and cache keys; identity isolation uses `workspaceKey = workspaceIdentity?.trim() || workspacePath`.

### UI Shape

- The per-turn file summary shows at the tail of the assistant workspace of that turn, in the format `N files changed +A -D`; mobile keeps the same information with tighter buttons and file rows.
- Expanded, it shows the relative path of each file and its `+/-` line count, not the write/modify count; clicking a file row or Review opens the code viewer diff.
- The write/modify count is shown only in the file undo pre-check dialog, to explain the boundary of the undo operation, not as summary row information.
- The undo button first opens the preview dialog; the dialog distinguishes safe, unsafe and ignored files, and the unsafe reason must be visible.
- The phone remote keeps hiding the "open with App" dropdown and keeps only the in-app diff review and file undo capability.

## In-Message Change Summary Interaction

- The change summary in a message expands only to the file list by default; expanding an inline diff inside a single file row is no longer supported
- Click, Enter and Space on a single file row behave the same as the row's `Review` button: open the diff preview in the right-side code viewer
- The `Review` button keeps the text entry without an icon, to avoid duplicate visual emphasis with the whole-row click entry
- The file row keeps the ordinary open-file entry; the phone remote keeps hiding the "open with App" dropdown and keeps only the in-app preview capability
- The diff preview source keeps preferring the readonly patch; without a patch it uses the before/after snapshot of this turn's checkpoint

## Additional Fix

- `task_error` now also persists this turn's `fileChanges`
- so failed tasks can also show the file summary, and the data needed for a later rollback is not lost
