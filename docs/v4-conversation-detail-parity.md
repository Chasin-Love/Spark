# v4 Conversation Detail Parity

This note records the z-code-2 detail regressions v4 conversation rendering must fill after the refactor. Scope is limited to the renderer /
adapter layer; protocol, runtime, host process, relay, and session stream semantics are unchanged.

## P0 behavior contract

### Tool failure errors visible

Before a v4 `ToolCallRow` enters the legacy `ToolCallBlock` rendering, enough failure information must be preserved:

```text
ToolCallRow(status=error)
  -> toolCallRowToLegacyNode
  -> TaskChatToolCall(status=failed, error=可读错误)
  -> getToolCallErrorText
  -> ToolCallBlock / ToolOutput(error)
```

Error text normalization priority:

1. `row.error.message`
2. a fully wrapped `<tool_use_error>...</tool_use_error>` inside `row.output.text`
3. non-empty `row.output.text`
4. `row.error.code`

At the same time keep `rawOutput`, `status=failed`, `v4Status`, and on the legacy `raw` the
`output.truncated` reference, so later tool rendering or diagnostics do not lose the root cause again. `cancelled` must not be shown
as a failure error.

### File link right-side details

Local file links in assistant markdown keep the old z-code-2 host routing:

```text
MessageResponse file link
  -> onOpenFileLink
  -> WorkspaceShellLayout.handleOpenMarkdownFileLink
      file      -> PreviewPane code viewer
      directory -> WorkspaceFileTree reveal
```

The v4 prop chain must reach every row renderer from the shell: `V4ChatPane` /
`V4WorkspaceChatArea` -> `SessionPane` -> `ConversationRowRenderContext` ->
`AssistantTextRowView` / `AssistantPreviewCards`. `MessageResponse` still owns the hover
underline, context menu, and `Open With`; v4 does not reimplement the visual styling.

### Windows local file reveal

The right-click "Explorer" entry reaches main through the existing platform/preload IPC; a local file calls
`shell.showItemInFolder(path)` exactly once (opens the containing folder and selects the file), no longer running
`explorer.exe /select` and then re-opening based on the exit code. Explorer may have delegated the open request yet exit with a non-zero code,
so that exit code must not be treated as grounds to open again. A success return only means the reveal request was issued, not that the system window is shown.
Windows directories still use `shell.openPath`; the macOS Finder, WSL UNC branches, and phone remote control keep their original behavior.
Acceptance: CJK and space-containing file paths issue exactly one reveal request and start no Explorer child process; after a right-click on a real Windows machine,
only the target folder window appears with the file selected, and no extra desktop window appears.

Automated regression: `openInEditor.test.ts` checks for no child-process call;
`test/e2e/workspace/files/manual-review/pending/windows-file-reveal.test.ts` checks the real preload/main IPC
to shell call count (Windows only, mocked shell, does not prove real window count).

## P1 audit list

The following details come from the z-code-2 comparison; this round only registers them, they are not implemented in P0:

- The Assistant Preview Card's file target preview priority still needs its own audit, so a directory card cannot bypass the shell `stat` routing.
- The legacy low-noise tool diagnostics can help investigate "task ended but the tool still shows running".
- The foreground active tool call's suppression of the thinking shimmer needs confirmation of v4 equivalence.
- Phone `/remote` has no hover; assistant action visibility needs its own audit.
- v4 `output.truncated.ref`'s full tool output loading entry is still not filled in.
- `ToolOutput`'s `Error` / `Result` headings are still English text and need later i18n convergence.

## Verification scope

This round first uses UI unit tests to prove the projection and callback chain:

- `v4ToolCallRowAdapter.test.ts` covers output-only error, tagged error, code fallback, and non-failure states.
- `toolCallBlocks.test.ts` covers the adapted failed node showing the error body in the tool card.
- v4 row / session wiring unit tests cover the file/code/browser open callbacks reaching `MessageResponse` and the tool row.

A formal WDIO E2E can later add a `VDP` group, using replay fixtures to build a failed tool row and a markdown
local file link, asserting the right-side pane / file tree really opens.
