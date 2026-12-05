# Image preview editing

Original image bytes are read-only; transform and annotation history are held solely by the current preview, and closing or switching images with modifications requires confirmation first, destroyed only after explicit discard or successful add.
Save captures the focused Composer receiver, then exports a natural-size PNG async; after the receiver releases its scope, old receivers must be rejected.
\`registerImageComposerTarget\` is registered by the Composer's attachment hook, with the existing \`addAttachmentFiles\` still the only enqueue path.
The editor holds no upload queue, sends no messages, and calls no main process. Zoom, selection, and annotation all work in natural pixel coordinates.
Image editing offers no eraser; the save button sits in its own area below the toolbar, keeping spacing on both desktop and phone.
After release, the first-arriving \`lostpointercapture(buttons=0)\` and \`pointerup\` share a one-time commit path; a real cancel and losing capture while held still drop the draft.
Details: [spec](../../../../docs/ui/shared-image-preview-dialog.md).

## Preview entry and platform actions

This module also owns the image file reference read hook, the reference button, original download, and clipboard copy.
These entries stay for now at the original \`hooks\`, \`lib\`, and \`v4\` paths, registered by the policy's exact roots; other UI in those directories is not taken over.
The shared dialog still owns gallery display; user message body composition belongs to \`conversation-user-input-presentation\`.

- \`useImageFilePreview\` reads images only through the current ServiceProvider's fileService, never building a Host itself.
  Workspace, remote session, target path, or service changes, and closing the preview, all invalidate old requests.
- \`copyPreviewImage\` and \`imagePreviewDownload\` are display-layer browser operations, not pure domain computation.
  Original-image copy and download exclude unsaved annotations; reads have a size cap, and copies are bound by browser clipboard and CORS permissions.
- Platform capability types come from \`shared\`; open-with reuses \`ui-file-menu\`'s public entry.
  A local copy counts only by the platform-returned actual save path; a Web download start produces no local path.
- Gallery, download, and file reference do not change task/session, the upload queue, or continuous/replayable boundaries.

\`onNavigationGuardChange\` registers the leave-request entry with the gallery; dirty, pending-leave action, export, and original-add busy states are held by the editor. The gallery only relays close/switch intents. Background shortcuts are disabled during confirmation; leaving is refused during export/original-add, and failures keep the content.
