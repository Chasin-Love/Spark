# Message-Level Rewind Entry Removed

## Current State

The message-level "rewind" entry in the message card footer is removed and no longer shows below user or assistant messages. V4 has no conversation cascade rewind command.

This removal targets the chat message-level cascade rewind entry and does not affect the file-change-summary-based "revert / reapply" capability in `MessageChangeSummaryPanel`. The file-level entry still switches an assistant turn's workspace file state.

## Background

The entry was first introduced by these commits:

| commit | author | time | title |
| --- | --- | --- | --- |
| `a9e3ace78` | — | `2026-06-24 18:20:03 +0800` | `feat(ui): support message-level rewind with preview confirmation` |

The same feature later had several fix commits, e.g. `ab1a92254`, `daed7eb81`, `51889364a`, `fc764779b`. Current product semantics decided to remove the UI entry first, so users do not confuse "message history rewind + file rewind" with the single-turn file switching in the file summary.

## Constraints

- V4 `ConversationRowView` provides no conversation rewind action.
- The standalone `session/rewind` / `session/rewindCascade` are deleted from the protocol and call chains.
- Editing a historical query uses `editUserQuery`; retry uses `retryTurn`.
- File state rewind uses `applyFileRewind`, which does not implicitly truncate chat history.

## Verification Focus

- Message actions keep only the copy, edit, retry, fork and other actions the current row projection allows.
- The file change summary panel still triggers file-level revert / reapply with its original semantics.
- Mobile remote adds no replayable rewind entry.
