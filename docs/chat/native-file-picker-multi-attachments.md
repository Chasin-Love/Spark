# Native file picker multi-attachment spec

## Background

The chat input attachment model already supports multiple attachments, and the Web file input and drag-drop entries can add several files at once; but the desktop native file picker only returns a single local path through `selectFile()`, so clicking the attachment button adds only one file each time.

## Goal

- The desktop chat input's native file picker supports selecting multiple files at once.
- Keep the existing attachment cap `MAX_CHAT_ATTACHMENTS = 8`, preserving the existing truncation and notice behavior when remaining slots are exceeded.
- Keep `selectFile()`'s single-file semantics for single-file pick scenarios like SSH private keys.
- Web, mobile remote and drag-drop attachment entries are unchanged.

## Approach

- The platform layer gains `selectFiles(): Promise<string[]>`, expressing only "select multiple local absolute paths accessible to the agent".
- The Desktop main process adds the matching IPC handler; Electron `showOpenDialog` uses `["openFile", "multiSelections"]`, returning an empty array on cancel.
- The Desktop preload / renderer platform exposes `selectFiles()`.
- The chat input prefers `selectFiles()` when `canSelectFilePath` is true; if an old host lacks the method, it falls back to `selectFile()`.
- Each returned path reuses the existing `createChatComposerPathAttachment` and `addPreparedAttachments`, avoiding a new attachment model.

## Non-Goals

- No change to single-file/single-directory pickers like the remote connection form, private key selection or directory selection.
- No change to the Web `<input type="file" multiple>` or drag-drop attachment parsing logic.
- No increase to the attachment count cap.
