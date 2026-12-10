# Tool Inline Diff

> **Current status**: the V4 tool row renders through `ToolCallBlocks`, and the chat inline diff uses a lightweight highlighted preview;
> the full Diff Viewer still keeps the full diff rendering capability.

## Background

File-modifying tools in the chat area used to show only parameters and raw output, so the user had to open the code viewer to see the actual diff.

This round ships a minimal version first:

- Only handle `edit` / `patch`-type tools that can generate a patch preview
- Render the unified diff inline directly inside the tool card
- Use a lightweight, asynchronously highlighted unified diff, avoiding a large Shadow DOM mounted on the chat main thread
- Keep the "View Diff" button as the fallback entry

## Current implementation

The entry points are in `packages/ui/src/ToolCallBlocks/renderers/edit.tsx` and
`packages/ui/src/ToolCallBlocks/renderers/EditInlineDiffContent.tsx`：

- `getToolCallCodePreview()` decides whether the current tool can generate a `patch` preview
- For `edit` tools like `opencode`, the standard `diff` block in `raw.content` is parsed first
- A normal tool call first renders as a compact collapsed row of "status + tool title + optional summary", with raw content collapsed by default
- The running state uses shimmer status text; the finished state shows the expand arrow on the right only after hover / focus
- When `patch` is hit, the expanded content uses `HighlightedLightweightDiffPreview`; parameters and raw JSON output are not shown additionally
- The "View Diff" button is still kept, but appears only after the user opens the corresponding tool call

## Known boundaries

- It currently consumes the structured file summary, the patch preview and the old snapshot/provider compatibility data together; compatibility inference still belongs only to the UI display layer
- Only unified diff is supported, not side-by-side
- Only handles the patch / before-after structures the current `codeViewer` can already recognize
- The tool call summary is currently derived only from the `input` string / `command` / `path` / `prompt`, not yet covering more tool-specific fields

## Possible extensions

- Add the diff structured types to `@spark/shared`
- Unify parsing of the Spark standard `toolContent` in the services layer
- Add side-by-side diff and location follow-along
