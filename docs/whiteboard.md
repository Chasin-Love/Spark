# Whiteboard

The right shared pane adds a `Whiteboard` tab, using the same side pane tabs as Browser, Review and Treemapping.

## Behavior

- New whiteboards are isolated by current workspace; the workspace key uses `workspaceIdentity?.trim() || workspacePath`.
- Default names follow the current language, e.g. `画板 1` / `Whiteboard 1`, never repeating within one workspace.
- Whiteboard content is saved as stroke data with tool, color, width and points; closing the tab does not delete the whiteboard.
- The chat input's `@` panel shows the current workspace's whiteboards. Only when the user picks one are the current strokes exported as a PNG and added to the composer as a regular `image` attachment.
- The whiteboard pane toolbar offers an "添加到对话区" ("Add to conversation") button; clicking exports the current whiteboard as a PNG into the current chat input's attachment area. The button only fires a UI event; the real export, attachment limit check, draft and focus restore stay with the composer.

## Boundary

- The whiteboard is a UI-layer capability; it adds no Agent runtime, relay, main process or server-side state.
- Image sending reuses the existing `ForgePromptAttachment.kind === "image"` path; when the Agent does not support images, the existing error handling applies.
- Both Web remote control and desktop use the same composer attachment path; the desktop continuous and web remote replayable task stream boundary is unchanged.
