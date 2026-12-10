# Code Comment Viewer

The code view panel supports adding local comments on line-level ranges, as the interaction entry for the later conversation-context capability.

## Interaction Scope

- Hovering the line-number gutter shows the add-comment button.
- On desktop, hover / focus of the add-comment button shows a light tooltip to its right, noting click or drag support; mobile does not rely on hover, and a tap still goes straight to comment input.
- Clicking the button comments on a single line; press and drag across other lines to select a continuous range.
- After releasing the drag, the comment input opens below the range's last line; the comment text may be empty, and submitting directly uses only the code range as session context.
- After submitting, the comment preview shows below the range's last line; deleting the preview does not modify the source file.
- Submitted comments show as an aggregate chip at the top of the chat input, shaped like a normal attachment.
- Removing the comment chip from the chat input also clears the local preview in the code viewer.
- Comments can be added from other projects' code viewers into the current conversation; the attachment keeps the source `workspacePath` / `workspaceIdentity` and full file path.
- After closing a file tab, reopening the same workspace + file path restores not-yet-submitted/removed comment previews from the renderer's preview store.

## Implementation Boundaries

- The current stage completes in-viewer interaction, local preview, and comment attachment display at the composer top and in user messages.
- Comments are never written to the source file.
- Comment previews live only in the current renderer lifecycle; refreshing the window or restarting the app does not restore them.
- When sending a prompt, context is assembled by reusing the structured prompt utility in `codeCommentContext`; cross-project comments use the source workspace info for preview cleanup, not the current composer's workspace to filter add events.
- The add-comment button keeps using `@pierre/diffs`' built-in gutter utility and `onGutterUtilityClick`; the tooltip is enhanced only via unsafeCSS inside the Shadow DOM plus `title` / `aria-label`, without switching to a custom `renderGutterUtility`, so multi-line drag selection is not broken.

## Layout Notes

Normal code lines use the parent grid's line-number and code columns. The comment input/preview must stay fixed in the visible area during horizontal scrolling, so it uses a sticky inner grid; the inner grid's content column start aligns by reading the real code cell's left boundary in the parent grid, avoiding misalignment when line-number widths change.
