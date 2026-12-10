# Web remote-control snapshot byte budget

## Goals

When phone Web remote control opens a task with large history, the first screen must not block on full snapshot transfer and JSON parsing because of one oversized assistant message. The current implementation enables the snapshot byte budget only in the Web remote-control scenario; desktop keeps full recovery.

## Implementation

- The UI remote-control first-screen request carries `messageLimit=10` and `byteBudget=200KB`.
- The UI remote-control first screen no longer carries `toolLimit`. Tool calls keep their full entry count; only bloated fields get response-state byte-budget trimming, avoiding breaking the original order of assistant parts/tools.
- The server first trims tail history by message count, then computes the response JSON size.
- If the size still exceeds the budget, it trims assistant messages' `content` / `thought`, tool calls' `input` / `output` / `raw`, and `beforeContent` / `afterContent` in `fileChanges`.
- `bodyRefs` carries the field name, the full body hash, the full byte count, the preview byte count and a re-fetchable `refId`.
- After a tool call is trimmed, `snapshotRefs` is returned on the tool object; after a file change is trimmed, `contentRefs` is returned on the file snapshot.
- `toolSlice` / `getTaskSnapshotToolCallsSlice()` remain service capabilities, but the current phone remote-control first screen never actively slices by tool count.
- Trimming `raw` keeps relational metadata like `toolCallId`, `kind`, `title`, `status`, `_meta.claudeCode.toolName`, `_meta.claudeCode.parentToolUseId` and small `backgroundAgent`, avoiding breaking historical tool blocks' IDs and parent-child relationships.
- When the phone sees `bodyRefs`, it shows "当前只显示预览" (only a preview is shown) and offers a "查看完整消息" (view full message) button.
- On click it calls `getTaskSnapshotBody({ refId })` to re-fetch the full body, replacing the preview in the local store after the hash check passes.

## Current thresholds

- The whole remote-control first-screen snapshot target budget: `200KB`. This is a response-state soft budget: the server trims the most bloat-prone fields first; if the remaining structural metadata itself exceeds the budget, it never keeps deleting structural fields to force it under budget.
- assistant `content` / `thought`: preview capped at `min(32KB, max(2KB, floor(byteBudget / 3)))`.
- tool `input`: trimmed to a `256B` preview beyond `1KB`.
- tool `output`: trimmed to a `512B` preview beyond `4KB`.
- tool `raw`: trimmed to a `256B` serialized preview beyond `2KB`, keeping the necessary relational metadata.
- fileChanges `beforeContent` / `afterContent`: trimmed to a `4KB` preview beyond `8KB`.

## Data integrity

- Trimming happens only in the response-state snapshot, never written back to the local session JSON.
- `refId` uses the persisted message's original index, not the trimmed array index, avoiding re-fetching the wrong message under `messageLimit`.
- If the hash mismatches or the body does not exist, the UI keeps the preview state and allows retry.
- Transient assistant messages not yet persisted mid-run never get `bodyRefs`, avoiding un-fetchable references.
- `getTaskSnapshotRef({ refId })` re-reads the local task JSON and, after hash verification, returns the full value of the tool field or file content, guaranteeing trimming never changes persisted data integrity.
- If tool-count slicing is ever re-enabled, `getTaskSnapshotToolCallsSlice({ taskId, messageIndex, startToolIndex, limit })` returns slices by the original tool index range; the current main path relies on field-level trimming, not tool pagination backfill.

## Interaction constraints

- In preview state, the copy button hints "加载完整消息后复制" (load the full message before copying), so preview text is never mistaken for the full body.
- Old history's "load earlier messages" and a single large message's "view full message" are two independent chains: the former tops up message count, the latter a single body. Tool call count is currently not trimmed on the first screen, so there is no standalone "view more tool calls" main path.
