# Summary file-rewind safety precheck

## Background

The file-change button in a message summary undoes this round's file modifications. The old path called workspace rewind directly,
relying only on the checkpoint's `beforeContent` for the write-back, unable to confirm whether the file had already been changed by another process when the user clicked.
When the same file is modified by multiple tools in the same round, the checkpoints must also be replayed one by one in reverse creation order,
never written back once with only the final aggregated diff.

## Goals

- Clicking the summary's file-rewind button opens a confirmation dialog first.
- The dialog shows per file which files can be safely rewound and which cannot.
- File modifications produced by bash/shell-type tools do not participate in summary file rewind and do not appear in the rewindable list.
- When one file was modified by multiple non-bash tools, the rewind must replay the checkpoints one by one in reverse order.
- The precheck must run again before applying; if any unsafe file exists, no file is written this time.
- Both desktop and mobile remote control reuse the current session host, creating no separate runtime.

## Non-goals

- No "re-apply". The current checkpoint artifact only reliably keeps the pre-change content and cannot safely restore the post-change content.
- No partial rewind. P0 is all-or-nothing: the confirm button is disabled when any unsafe file exists.
- Do not infer write-back content from the UI's `fileChanges.snapshots` or tool results; the real precheck and write-back are done by the agent runtime.

## Boundary with editUserQuery combined reset

- The summary's `applyFileRewind` stays workspace-only; it may show ignored shell files and rewind the remaining safe files.
- `editUserQuery(workspaceMode=rewind)` from the edit state's "conversation + file reset" requires a full rollback of the target turn: unsafe, ignored shell,
  unsupported, or no safe checkpoint all return structured blocked, writing no files, trimming no conversation, and sending no model request.
- The combined mode must re-precheck, write files, and commit the branch cut within the same Agent command; the UI must not chain two CAS commands.
- Multi-file writes use a compensation journal; when branch/admission fails before the commit point, restore the pre-command file contents and the old branch metadata.

## Protocol

Two new Spark Protocol session methods:

- `session/previewFileRewind`
- `session/applyFileRewind`

Parameters reuse the session history target:

```ts
{
  sessionId: string;
  target: SparkSessionHistoryTarget;
  expectedRevision?: number;
}
```

preview returns file-level results:

```ts
{
  sessionId: string;
  target: SparkSessionHistoryTarget;
  canApply: boolean;
  safeFiles: Array<{
    path: string;
    action: "restore" | "delete";
    operationCount: number;
    toolNames: string[];
  }>;
  unsafeFiles: Array<{
    path: string;
    reason:
      | "external_modified"
      | "checkpoint_missing"
      | "checkpoint_unreadable"
      | "unsupported_checkpoint"
      | "file_read_failed";
    operationCount: number;
    toolNames: string[];
  }>;
  ignoredFiles: Array<{
    path: string;
    reason: "bash_ignored";
    operationCount: number;
    toolNames: string[];
  }>;
}
```

`applyFileRewind` returns the re-prechecked preview, whether it was applied, and the post-apply snapshot.

## Runtime algorithm

1. Locate the checkpoint owner by target. A checkpoint is owned by this round's user message;
   when the UI passes an assistant message, the protocol layer first normalizes to the parent user message, then falls back to matching a raw assistant step under the same parent.
   A `turn` target likewise resolves to the corresponding round's user message.
2. Read the workspace/both checkpoints for that owner. If a round has multiple checkpoints, keep them in creation order.
3. Read all checkpoint artifacts; files involved in a checkpoint that fails to read are marked unsafe.
4. Ignore bash/shell/terminal-type artifacts.
5. Build the operation sequence for non-bash artifacts, checking in reverse checkpoint creation order.
6. A file's current content must equal that checkpoint's after content before it may be written back to the before content.
   The after content preferably comes from the artifact's explicit field; old artifacts can be rebuilt from `beforeContent + structuredPatch`.
7. The precheck phase only simulates the write-back and does not touch the disk. The apply phase reruns the same precheck; when `canApply=false`, no file is written.
8. The apply write-back likewise runs step by step in reverse checkpoint order, guaranteeing restoration to the state before this round began when multiple tools modified the same file.

## UI behavior

- The button in the summary header only opens the dialog.
- The dialog shows rewindable files; the not-safely-rewindable section shows only when an unsafe file exists. Each file row shows the path, action, and number of tools/operations involved.
- With an unsafe file, the confirm button is disabled with a hint that those files need manual handling first.
- After a successful apply, refresh the session snapshot; the summary's `fileState` updates to `reverted`.

## Remote-control boundary

This capability is a session command and does not change task realtime transport semantics. Desktop keeps the
`desktop-continuous` main link; mobile remote control calls the same session host through the shared-host attachment,
then restores the UI from the replayable snapshot, without spreading the replayable runtime-recovery logic to desktop.
