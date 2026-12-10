# Remove the "running terminals" panel design

Date: 2026-06-03
Status: implemented; this document is kept as a historical design record

> The current V4 session UI has removed the old `ChatView`, `ChatViewSupplementPanels`, and
> `LongRunningToolCallPanel` components. The filenames and call chains below only describe the deletion plan of that time and cannot be used as a reference for the current
> UI structure; for the current session entry see `packages/ui/src/v4/SessionPane.tsx`.

## Background

The spark app currently has logic: when a bash/shell tool call runs longer than a threshold (30 seconds), a "N terminals running" panel (`LongRunningToolCallPanel`) appears in the chat auxiliary panel area, listing long-running shell commands with a "force end task" button. The display is decided purely by the difference between the tool's `startedAt` and the current time.

Requirement: delete this tool-time-based "running terminals" panel.

## Scope

**Only delete the terminal panel itself.** The adjacent "thinking shimmer suppression" logic that reused the same 30-second threshold was kept at the time, and thinking animation behavior stays exactly the same.

Later change: from 2026-06-16, ChatLoading's tool-overlay logic no longer reuses the 30-second threshold; it switched to `hasCurrentTurnForegroundActiveToolCalls()`, which only looks at the current turn's active foreground tools. Once the next turn's message arrives, the new turn's state takes over loading visibility.

### Key distinction

The three functions in `packages/ui/src/lib/longRunningToolCalls.ts` belong to two features:

- `collectLongRunningToolCalls()` → drives the **terminal panel** (deletion target)
- `hasActiveToolCalls()` / `hasCurrentTurnForegroundActiveToolCalls()` → drive **thinking shimmer suppression + the panelNow clock** (kept)

The `panelNow` clock chain (`hasActiveToolCalls` → `hasRunningToolCalls` → per-second `setPanelNow` in `useChatViewEffects`) must be kept. This change only removes the panel and leaves the clock alone.

## Change list

### 1. Delete the whole file
- `packages/ui/src/LongRunningToolCallPanel.tsx`

### 2. `packages/ui/src/ChatView/ChatViewSupplementPanels.tsx`
- Delete the `LongRunningToolCallPanel` import
- Delete the `isTaskRunning ? <LongRunningToolCallPanel … /> : null` render block and its corresponding comment above
- Clean up the props that become unused as a result: `displayedMessages`, `closeTask`
- `taskId` is still used by the `QueuedPromptList` condition, so keep it

### 3. `packages/ui/src/ChatView.tsx` (call site, around line 653)
- Remove the `displayedMessages` and `closeTask` props passed to `ChatViewSupplementPanels`
- The `hasActiveToolCalls` / `hasRunningToolCalls` / `panelNow` chain stays unchanged (the shimmer still needs it)

### 4. `packages/ui/src/ChatView/useChatViewDisplayFlags.ts`
- Delete the `collectLongRunningToolCalls` import and the `hasVisibleLongRunningPanel` memo
- Change `shouldShowSupplementPanels` to `planLength > 0 || queuedPromptsLength > 0`
- Remove `hasVisibleLongRunningPanel` from the returned object (the source no longer has consumers)
- Keep the ChatLoading tool blocker import and its usage (later replaced by `hasCurrentTurnForegroundActiveToolCalls`)

### 5. `packages/ui/src/lib/longRunningToolCalls.ts`
- Delete the `collectLongRunningToolCalls` function and the `LongRunningToolCall` interface
- Keep `hasActiveToolCalls`, the ChatLoading tool blocker, and `LONG_RUNNING_TOOL_CALL_THRESHOLD_MS`
- Do not rename the file (renaming would touch many imports for little value)

### 6. `packages/shared/src/test-ids.ts`
- Delete `TID_CHAT_LONG_RUNNING_PANEL` and `TID_CHAT_LONG_RUNNING_STOP_BUTTON`

### 7. i18n
en-US.ts / zh-CN.ts delete the 5 panel-specific keys:
- `chat.longRunning.title`
- `chat.longRunning.description`
- `chat.longRunning.stop`
- `chat.longRunning.elapsedSeconds`
- `chat.longRunning.elapsedMinutesSeconds`

**Keep** `chat.longRunning.collapse` / `chat.longRunning.expand` -- `TodoPanel.tsx:144` still reuses these two keys.

### 8. Tests
- `packages/ui/test/chatViewSupplementPanels.test.ts`: both cases are panel-visibility assertions, and with the panel removed there is no independently testable behavior → delete the whole file
- `packages/ui/test/longRunningToolCalls.test.ts`: delete the `collectLongRunningToolCalls` cases, keep the `hasActiveToolCalls` / ChatLoading tool blocker cases

## Verification

- Run the ui package typecheck and confirm no dangling references (especially `hasVisibleLongRunningPanel`, the deleted props, and the deleted test-ids)
- Run the remaining `longRunningToolCalls.test.ts` and confirm the shimmer helper cases pass
- Manual test: thinking shimmer animation, the Todo panel, and queued-prompt behavior unchanged; long-running bash no longer pops up the terminal panel

## Notes

- Do not delete debug logs the user added themselves
- `chatLoadingDebug` has no corresponding source file (only a dist leftover), so no change is needed
- The shared worktree has concurrent writers: commit only the files involved this time by pathspec
