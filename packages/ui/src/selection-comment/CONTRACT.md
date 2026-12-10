# Selection annotations

One annotation = one selected original passage + an optional comment. This module provides the annotation input/edit popover, numbered body markers, and the shared numbered bubble;
the caller (\`v4/ConversationSelectionTooltip.tsx\`) freezes the selected original, text anchor, and popover position, and the comment goes to the model along the same conversation reference's
\`comment\`.

Invariants:

- The popover does not follow \`useTextSelection\`'s selection state: focusing the input collapses the body selection and fires keyup/selectionchange, and following would close it on the first typed character.
- Comment is optional: adding an empty comment = original only; clearing the comment while editing = back to original only, without deleting the annotation. Deletion is only triggered by edit mode's "Delete annotation" or the list trash, with a 6-second undo.
- Saved values are trimmed; Enter during IME composition does not save, Shift+Enter inserts a newline, Esc/cancel/click-outside is the caller's close.
- When \`onSave\` returns false (annotation count or total length full), the popover stays open with the input kept, and the caller shows the localized reason via \`error\`.
- Body markers draw the Range recovered from read-only text anchors on the message layer overlay, not changing row components; when recovery fails (row unmounted, text changed) nothing is drawn. Number = composer list position.
- Entry capability is decided by \`useSelectionCommentSupport\`: "Annotate" and edit entries show only when the current workspace's CLI declares \`conversationQuoteComment\` in \`runtime/capabilities\`; query failure, old Host, or unimplemented remote all hide it.
- It holds no reference scope or drafts; dedupe, count caps, rewind pruning, undo restore, and sent records belong to \`lib/conversationSelectionReference.ts\`.

Depends on \`ui\`'s buttons, toast, i18n, and selection popover positioning hook. Behavior basis: [Selection annotations](../../../../docs/ui/conversation-selection-side-chat.md).
