# provider-tool-rounds

Server-executed built-in tools (GLM's `analyze_image`, `webReader` and so on) make one model response contain multiple rounds.
This module cuts the response into rounds by server tool, sends tool cards to the UI, persists in stream order, and generates replay entries.
For the spec see `apps/spark-cli/docs/design/v2/model/anthropic-stream-compat.md` "Provider built-in tool multi-round replay".

```text
runModelTextRequest: tool_call(providerExecuted) → close the current reasoning/text into one round
                     → persistProviderToolRoundContent（reasoning/text part）
                     → startProviderToolCard（Scheduled → Started）
                     provider_tool_result → finishProviderToolCard（tool part + Result）
Commit (success / cancel): createProviderToolRoundEntries → each round is assistant(text, tool_use) + tool(result), placed before the last round
Cold recovery: session-history-hydrator re-cuts rounds by isProviderExecutedToolPartMetadata
```

Invariants:

- Server-executed calls are only displayed, persisted and replayed, and do not enter local tool scheduling (relying on the `providerExecuted` filter in turn-model-step / streaming-tool-coordinator).
- The body and thinking of each round belong only to that round, are not joined with other rounds, and are not moved to the front.
- A round that still has no result when the stream ends, fails or is cancelled is closed as interrupted by settleUnfinishedProviderToolCards: the card gets a Result final state,
  the error-state tool part is persisted, and replay gives tool_use + an error result (consistent with local tool interruption), leaving no dangling card or call without a result.
- Server calls already cut into rounds do not take part in final-state judgment (continuation, over-window, fileChanges), and the empty-result check still counts as having content;
  provider calls not cut into rounds (web_search and so on) are still handled as complete tool calls.
- A discarded assistant message (StreamRecoveryDiscarded) has its body, thinking and server-round parts removed on cold recovery (they were persisted early in the stream),
  keeping the local tool calls and results settled before the rollback.
- Only the streaming path is handled; non-streaming (modelStreaming=off, which no official entry uses) does not cut rounds.
- Persist order is stream order, and a tool part must carry `metadata.providerExecuted: true`; cold recovery and live replay must produce the same request.
- Runtime assistant entries split from the same persisted assistant share `compactGroupKey` (set by both live commit and cold recovery):
  compact groups by assistant start to choose the kept range, and the persistence boundary is counted by database messages, so the group counts must match, otherwise cold recovery brings back rounds that already went into the summary.
  The key is the persisted assistant message id (live it comes from the round's `messageId`, cold recovery takes `message.info.id`, and both are the same);
  the tool call id cannot be used: it only guarantees pairing within a single response, and two adjacent responses may reuse the same id and be merged into one group.
- A response with rounds does not carry `tokens` (live and cold recovery agree): server usage is the total over multiple rounds, and as an estimate anchor it would overestimate by about double;
  the estimate falls back to the previous real anchor plus the local increment.
- Cards are shown through `mcp_tool`, and `display.unavailable` is not set.

Behavior regression: `apps/spark-cli/packages/core/tests/provider-tool-rounds/` (contract),
`apps/spark-cli/packages/adapters/tests/provider-builtin-tool-rounds.test.ts` (real stream fixture, end to end).
