# Write Tool Markdown Preview

> **Current status**: V4 tool rows implement this preview through the unified `ToolCallBlocks` body component.

When `write` / `create` / `save` type tools show a file content preview in the card details, a target file with the `.md` extension renders directly as Markdown body; other text files keep using code block highlighting.

## Interaction rules

- The Markdown preview reuses the chat message `MessageResponse` rendering, supporting headings, lists, code blocks and links.
- Relative links pointing to files inside the workspace still open through the Code Viewer.
- The preview area keeps a fixed max height and scroll container, so long documents do not stretch the tool card.

## Implementation entries

- `packages/ui/src/ToolCallBlocks/ToolCallBody.tsx` 的 `InlineCodeContent`
- `packages/ui/src/lib/codeViewer.ts` 的 `inferCodeLanguage`
