# User Message Row (current facts)

The V4 user row renders as plain text/attachments and offers copy plus a real inline edit. Editing submits
`editUserQuery { target: { rowId, entityId }, newText, attachments, workspaceMode }`, and the envelope also carries
`baseRevision/baseLogEpoch`, ruled by the CLI through the projection authority `actions.canEdit`. The editor always offers "Cancel / file-reset icon /
Send": the middle action uses the `FileClock` icon, the same size as the send button with the outline color kept, and hover/focus shows
"reset together with files".
In the disabled state, the hover trigger wrapping the icon button takes pointer events and shows the specific disabled reason, while the actual button stays disabled.
A plain send uses `workspaceMode=preserve`; a combined reset uses `workspaceMode=rewind`, and on conflict it shows the file list and allows
falling back to preserve. Canceling an edit only restores the local editing state.

Retry is not on the user row; it belongs to the assistant turn action and sends `retryTurn`.
