# Composer edit mode

Editing the last message and queued messages both reuse the bottom composer (product rules: [composer-edit-mode.md](../../../../docs/ui/composer-edit-mode.md)).
This module owns only the initiating renderer's edit state: edit target, edit scope, and the status bar; no new authoritative data source.

- **Single owner**: invalidation reads only CLI projections (\`row.actions.canEdit\`, queue item, \`queueItem.editLock\`); the queue freeze lock is the CLI's call,
  and this module only sends \`lockQueueItemEdit\` / \`releaseQueueItemEdit\`; submission is routed by SessionPane to \`editUserQuery\` / \`editQueueItem\`.
- **edit scope**: entering edit mode generates a new scope (\`createComposerEditScopeId\`), and edit contents live only in memory; the original draft scope is never rewritten,
  and leaving edit mode switches back to the original scope and restores the draft; on successful submit the original draft takes on the edit state's model and mode (Plan excluded), composed by \`useDraftConfigControl\` in the same render.
- **Apply to other queued messages**: after an edit submission is admitted, \`useQueueConfigApplyPrompt\` derives candidates and changed fields from the current projection
  (\`planQueueConfigApply\`), prompting only on the initiating side; on confirm it recomputes and runs \`applyQueueItemsConfig\` concurrently.
- **Timing**: a queued message waits for the lock ACK before entering edit mode; switching away from the task before the ACK releases the lock immediately. After refresh, a lock in the projection belonging to this editor (\`editorId\`,
  sessionStorage) with no local edit state is released immediately, with no timeout. Edit mode exits only after the composer settles (attachment adopt).
- **Multi-device**: edit state does not enter snapshot/relay; other devices only see \`editLock\`.
