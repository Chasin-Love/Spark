# V4 Session Find Highlight

This document records the product semantics and implementation boundaries of V4 conversation search highlighting. The capability covers two entries:

- The "conversation" (对话) scope in the task find box opened by `Cmd/Ctrl+F`.
- The temporary jump highlight after searching and picking a conversation result in Command Center.

## Product semantics

- The first version only searches `userInput.text` and `assistantText.text`; it does not search tool, reasoning, timeline marker or text inside collapsed areas.
- Matching is a case-insensitive plain text search with no regex; hits within one text node do not overlap.
- The V4 timeline uses virtual scrolling, and counts are based on the data indexes of loaded projected rows; the visual highlight only applies to the currently mounted DOM.
- Search automatically back-fills older history, at most up to the local window of `1200` projected rows. Beyond the cap, only the count over the currently loaded range updates, with no extra status copy shown.
- In split view only the focused pane consumes the Cmd/Ctrl+F search state and reports counts; a non-focused pane draws no highlight and does not overwrite the global count.
- While the session is `running` or `prewarming`, history back-fill does not start and results are not re-sorted live with streaming deltas; once the current turn settles, results are recomputed and the highlight restored.
- When background back-fill inserts more results ahead of the current hit, the current highlight stays anchored by `rowId + row kind + hit index within the row` and does not jump to another match.

## State chain

```text
Cmd/Ctrl+F
  -> App conversationFindQuery / activeIndex
  -> focused V4 SessionPane
  -> ConversationTimeline builds the data-level match index
  -> report count / rebased activeIndex
  -> virtualizer.scrollToIndex(unitIndex)
  -> mounted row DOM
  -> CSS Highlight base + active ranges
```

```text
Command Center result
  -> App searchResultHighlightRequest
  -> Shell filters by taskId + workspaceKey
  -> the target focused/primary V4 timeline
  -> snippet/query locates the match
  -> virtualizer scroll + temporary CSS Highlight
  -> cleaned up after 3000ms and onSearchResultHighlightDone(requestId)
```

## Implementation boundaries

- No new app/agent protocol; reuses the existing `rowsRange` / `loadOlder`.
- CSS uses `--color-find-highlight` and `--color-find-highlight-active`, adding no color tokens.
- When the CSS Highlight API is unavailable, keep the count and scroll capability without implementing a `<mark>` fallback.
- The Command Center jump highlight does not open the Cmd/Ctrl+F find box and does not write `conversationFindQuery`.

