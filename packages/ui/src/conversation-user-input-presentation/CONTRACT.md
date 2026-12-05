# User message body composition

The module exposes the existing \`v4/ConversationUserInputBubble.tsx\` entry, composing user body, channel mentions, attachment hints, and footnotes into one display bubble.
Formal messages and prepare state reuse the same component; the caller holds message, attachments, and row state, and the component builds no copies and does not send or enqueue.

\`contract.ts\` derives input types from the actual component, avoiding another handwritten props drift. The image file preview context is passed only to body rendering; its read and invalidation rules are owned by \`image-preview-editor\`.
With no body and no footnote, no bubble is shown. Row states like loading and queued are displayed by the outer message row.

It depends on \`ui\`'s existing body components, \`shared\`'s channel message types, and the image preview module's public context types.
It does not change the desktop continuous or phone replayable chain, nor touch runtime or persistence.

Behavior basis: [Shared image preview spec](../../../../docs/ui/shared-image-preview-dialog.md).
