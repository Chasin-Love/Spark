# Spark CLI Compact Implementation Plan v2

## Document Scope

This document is the implementation plan of `docs/design/v2/compact/README.md`. Compact semantics follow the README, and the implementation form follows Spark's layering, event storage and cross-platform constraints.

Related documents:

- `docs/design/v2/compact/README.md`
- `docs/design/v2/compact/compact-phase-memory-plan.md`

The goal is not to build a "big summary function" first, but to first make compact an observable boundary in the session state machine: with a trigger, events, a summary, post-compact context, and failure and recovery paths.

## Core Conclusions

### Fixed Order

The first version of Spark uses a fixed post-compact order:

```text
compact boundary
compact summary
messages to keep
attachments
hook results
```

This order is the most important invariant. Later resume, rewind, SDK stream, TUI projection and the provider context builder all understand compact from this order.

### Fixed Threshold Starting Point

The first version uses the following default values, to be adjusted later based on real token statistics:

| Name | Initial value | Purpose |
| --- | ---: | --- |
| summary output reserve | `min(modelMaxOutputTokens, max(21_000, contextWindow × 8%))` | Leaves room for the summary output and later requests, and is also the max_tokens of the summary request; for the current algorithm see [model request output limit policy](../../../../../../docs/model-request-output-tokens.md). |
| auto compact buffer | `13_000` | Auto compact does not wait until the window is full to trigger. |
| warning/error buffer | `20_000` | The context warning of the UI/SDK. |
| manual compact buffer | `3_000` | Blocking protection when auto compact is turned off. |
| max auto failures | `3` | Circuit breaker for auto compact failures. |
| prompt-too-long retries | `3` | When the compact request itself exceeds the window, drop old API rounds and retry. |
| streaming summary retries | `2` | Retry when the summary streaming request has no valid text. |

These thresholds do not declare an environment variable entry. Debug and ops overrides must go through the config file, a CLI/session override or test injection, to avoid spreading a temporary tuning path into a long-term environment variable contract.

### Fixed Boundary Policy

The only trustworthy sign of compact success is that the boundary was written, not "got a summary string". The boundary must contain:

- trigger：`manual`、`auto`、`partial`、`reactive`、`session_memory`
- pre-compact token estimate
- last summarized message id
- summarized message count
- preserved segment metadata
- compacted tool/schema state
- traceId、sessionId、turnId、spanId

If the boundary or the preserved segment relink is corrupted, recovery would rather load the full history conservatively and emit a warning than silently drop history.

## Mapping to Spark Layers

| Responsibility | Spark location | Notes |
| --- | --- | --- |
| `/compact` command entry | `packages/cli` / `packages/tui` | The `/compact [instructions]` command entry only parses user intent. |
| compact state machine | `packages/core/src/compact` | The compact state machine and business orchestration. |
| auto compact trigger | `packages/core/src/context` + `packages/core/src/compact` | Context budget policy and auto trigger. |
| summary prompt | `packages/core/src/compact` | The summary prompt template; the provider call still goes through the adapter. |
| microcompact | `packages/core/src/context` + `packages/adapters` | Tool result budget does local replacement first; provider cache edit comes later. |
| session memory compact | `packages/core/src/memory` + `packages/core/src/compact` | session memory is only a summary source and cannot bypass the boundary. |
| active chain and boundary lookup | `packages/contracts` + `packages/core/src/agent/message-history.ts` | Active chain, boundary lookup, post-compact chain construction. |
| session storage | `packages/adapters/src/storage` | Append-only message/part storage and resume/relink. |

Core does not read or write files directly, does not read `process.env`, and does not call the provider SDK directly. All external I/O is injected through contracts.

## Milestones

### M0: Contract Landing

Goal: first make compact an event/part that replay, resume, UI and SDK can recognize.

Output:

- `CompactBoundary` runtime schema。
- `CompactSummary` runtime schema。
- Stable enums `CompactTrigger`, `CompactStatus`, `CompactFailureReason`.
- The compact payload of session event / session part.
- The `buildPostCompactMessages(result)` pure function.
- The `getMessagesAfterCompactBoundary(messages)` pure function.
- The `annotateBoundaryWithPreservedSegment(boundary, segment)` pure function.

Tests:

- After the boundary the active chain contains only the summary, preserved messages, attachments and hook results.
- With multiple boundaries the latest boundary prevails.
- When the preserved segment is missing or corrupted, a conservative fallback is returned and a structured warning is produced.
- The schema rejects payloads with an unknown trigger, a missing traceId or a missing summarized anchor.

Acceptance:

- No provider, no CLI.
- Unit tests can prove that the compact boundary can already drive the session projection.

### M1: Manual `/compact` MVP

Goal: first build the minimal usable full compact. The user triggers it manually, a summary is generated, a boundary is written, and later turns use the compacted active context.

The first cut of manual compact currently only promises full compact, with no partial keep segment. The implementation must especially protect the persistence boundary: the summary message, text part and compaction part must be treated as one logical write unit; if the compaction part write fails, the already-written summary message must be deleted, to avoid resume treating a half summary as real history. The boundary must record `lastSummarizedMessageId` and write the same value into the `tail_start_id` of the compaction part, leaving an anchor for later rewind, partial compact and preserved segment relink.

Flow:

1. The CLI/TUI parses `/compact [instructions]`.
2. Core takes the active messages after the latest boundary.
3. If there are too few messages, return `Not enough messages to compact.`.
4. Run the `PreCompact` hook, merging the user instruction and the hook instruction.
5. Build a no-tools summary prompt.
6. Issue a single-round summary request through the provider adapter.
7. Per README "Summary Text Selection", select one text block, clean `<analysis>`, and keep only `<summary>`.
8. Generate the boundary and the compact summary.
9. Append post-compact attachments.
10. Write the session log / message part.
11. Run the `PostCompact` hook.
12. The TUI/SDK receives `compact.completed` and `compact_boundary`.

The first version of post-compact attachments includes:

- Recently read files: at most 5, total budget 50k tokens, at most 5k tokens per file.
- The current plan/todo state.
- A summary of invoked skills: 5k tokens per skill, total budget 25k tokens.
- The delta of deferred tools / MCP instructions / agent listing.
- The session start hook result.

Tests:

- A custom `/compact keep the test output` enters the summary prompt.
- The hook instruction is appended, with the user instruction first.
- When the summary reply carries a tool call, the tool is not executed; when the selected block has a summary (a paired `<summary>` or a line-initial `<summary>`) it is used to generate the summary. It fails when there is only a tool call, or only an opening remark (for example "Let me read the file first.") (auto retries within the same compaction).
- When the summary reply has multiple text blocks, the last block containing `<summary>` is used; when none contains it, the last block is used.
- After compact the next round's context builder no longer contains the old history.
- A compact failure does not write a half boundary.

Acceptance:

- Both non-interactive `--prompt` and the TUI can trigger manual compact.
- The transcript/UI can still show the old history, but the provider active context only sees the projection after the boundary.

### M2: Auto compact

Goal: before each provider request, automatically judge whether compact is needed.

The current second stage first implements the policy and circuit breaker inside the core runtime, and does not read environment variables directly. The CLI/bootstrap is later responsible for parsing `FORGE_` environment variables and user config into `AgentRuntimeConfig.compact`. An auto compact failure should not make the current user turn fail; it only increments the consecutive failure count, and after `maxConsecutiveFailures` is reached it skips later automatic attempts until one successful compact resets the count.

Policy:

```text
effectiveWindow = contextWindowForModel - min(modelMaxOutputTokens, max(21_000, contextWindowForModel × 8%))
autoThreshold = effectiveWindow - 13_000
shouldCompact = activeTokenEstimate >= autoThreshold
```

Skip conditions:

- The user config turns off compact.
- The user config turns off auto compact.
- `querySource` is `compact`, `session_memory`, the summary agent, or a subagent internal compaction path.
- The current session's consecutive auto compact failure count reaches 3.
- History is not enough to compress: the entry judges by all stored entries (at least 2 rounds, at least one assistant), the same as the entry of reactive compact;
  replies deleted by the request projection still count as history. When the entry is not enough it skips directly and writes no compact timeline. After passing the entry, compact keeps the last round,
  judges once more on the rest only, and writes a Skipped timeline when not enough; history of normal replies works the same way.

Tests:

- Tokens over the threshold trigger auto compact.
- Below the threshold it does not trigger.
- The compact request itself does not recursively auto compact.
- The breaker trips after 3 failures, and later turns no longer burn the provider repeatedly.
- After a success the consecutive failures reset to zero.

Acceptance:

- `compact.started`, `compact.completed` and `compact.failed` all carry pre/post token, threshold and willRetriggerNextTurn.
- When auto compact fails the current turn can keep using the original messages, unless the provider later really returns a context overflow.

### M3: Prompt-too-long and Overflow Fallback

Goal: handle the two situations most likely to get the user stuck.

The main session is not responsible for trimming its own history. It only recognizes provider context overflow,
hands the recovery action to compact, and retries the current model step after compact succeeds. This way
the active context trimming, summary generation, boundary persistence and resume/replay semantics
are all closed inside the compact module, avoiding the main session and compact each maintaining a drop policy.

The first kind: the compact request itself is prompt-too-long. Truncate by head and retry:

- Group by API round from old to new.
- Drop old groups according to the token gap returned by the provider.
- When the token gap cannot be parsed, drop the oldest 20% of groups.
- Ensure the remaining messages do not start with assistant, inserting a meta user marker if necessary.
- Retry at most 3 times; if the 3rd still fails, compact returns a non-auto-retryable
  `model_context_exceeded`, which must not be amplified into 3x3 by the outer auto compact retry.
- The current implementation first covers the text message path: when the compact summary provider call throws or returns prompt-too-long text, the runtime cuts off the oldest round and rebuilds the compact request, and appends an independent `model_request` event for each attempt.
- Truncation only affects the input the summary model sees; after compact succeeds a standard full compact boundary is still created and the active context is replaced with the summary message.
- If it is still PTL after 3 times, manual compact exposes `model_context_exceeded`, and auto/reactive compact keep following the existing failure degradation policy.

The second kind: the main request is already prompt-too-long:

- Only do overflow detection, and do not delete messages inside the main session.
- Call reactive compact: `CompactTrigger.Reactive`, `CompactReason.ProviderOverflow`.
- After reactive compact succeeds, replay this round's provider request.
- Only if it still fails is the context overflow thrown as a user-visible error.
- The entry judges whether history is enough to compress by all stored entries (at least 2 rounds, at least one assistant), the same as the entry of auto compact.
  Replies deleted by the request projection (no tool call, only thinking or whitespace) still count as history; when the entry is not enough it skips directly and writes no compact timeline.
  After passing the entry, compact keeps the last round, judges once more on the rest only, writes a Skipped timeline when not enough, and then throws the overflow error.
- The scope of the reactive retry guard is the current model-step retry chain: after reactive compact succeeds the guard stays used,
  and if the in-place retry still overflows the context it directly throws `model_context_exceeded`, to avoid infinite retry; only after the complete sibling tool result batch of the same
  product turn is all terminal, persisted and the guide drain is done does it enter the next
  model step and reopen one reactive compact.
- no-tool stream recovery、Start Plan admission retry、Stop hook continuation、compact skipped/failed、
  A partial or aborted tool batch does not constitute a guard reset boundary.
- Only a successful compact that actually writes a compact boundary updates the fast-refill tracker; a healthy no-op
  `skipped` does not reset `toolTurnsSinceCompact` and does not count toward consecutive fast refills.
- auto/reactive compact share the fast-refill tracking of the current product turn: after each successful compact, complete
  tool batches are counted from 0; if the context reaches the compact/overflow condition again within fewer than 3 tool turns three times in a row, the breaker trips at the
  3rd refill, no next compact is started, and an actionable `model_context_exceeded` is exposed. A refill after at least 3 tool
  turns resets the consecutive fast-refill count to zero.
- The fast-refill breaker and the existing compact consecutive-failure breaker are independent of each other; the former lives only in the current product turn, and the latter keeps working by the
  session-level failure count.
- reactive compact reuses the full compact boundary event, `CompactBoundary.trigger = reactive`, and keeps writing the summary message + compaction part, so resume, fork and rewind can all recover from the same compact boundary.
- reactive compact respects `compact.enabled === false`; when disabled it directly exposes the provider context overflow and does no implicit state rewrite.
- If reactive compact itself fails, the current turn exposes the original context overflow, and the compact failure only goes into logs and does not pollute the active provider history.

Tests:

- After the compact summary request hits PTL it drops the old round and retries.
- When the retry still fails the user gets an actionable error.
- After the main request hits PTL, a successful compact continues the original turn.
- When the in-place reactive retry of the same model-step overflows again, a second compact is not started.
- When a later model step after a complete tool result batch overflows again, a second reactive compact is allowed.
- Three consecutive fast refills trip the breaker; a refill after 3 tool turns resets the streak.
- When media/document is too large it is first replaced with `[image]`, `[document]` and then summarized.

Acceptance:

- The user does not get stuck in a dead end because "the summary request is also too long".
- All PTL retries have trace/span and dropped message statistics.

### M4: Tool Result Budget and Local Microcompact

Goal: do not treat full compact as the only way to relieve pressure. Trim tool results first, then summarize history.

The first stage does a provider-neutral local message projection:

- Large tool output goes into artifact/storage.
- The provider context keeps only a summary, hash, artifact ref and a truncation note.
- For old tool results already in active history, replace them before the request with a stable placeholder, for example `[Old tool result content cleared by microcompact]`.
- The original tool part, transcript, artifact and checkpoint are not deleted; microcompact is a provider-visible projection, not a full compact boundary.
- Read/Bash/Grep/Glob/Edit/Write/WebFetch/WebSearch are covered first; `WebSearch` has a local tool result budget, and the sources and content of the internal provider-native `web_search` side request are folded into the ordinary tool result.

The subset already landed in the current first stage: each tool contract declares a `resultBudget`; the tool executor truncates by `maxModelBytes` or writes to an artifact before entering the provider-visible context, and the `ToolCallResult` event carries `truncated`, `originalBytes`, `returnedBytes`, `budgetStrategy` and `artifactPath`; what the runtime injects into the model is the budgeted `modelContent`; the runtime runs the provider-neutral local microcompact projection before every model request.

This batch lands local microcompact:

- `time_based`: in the main/root session, when more than the default 60 minutes have passed since the latest assistant completion, clear old compactable tool results, keeping at least the latest 1 and by default the latest 5.
- `token_pressure`: when the active context exceeds the local microcompact threshold, clear old compactable tool results; the threshold should be lower than the full auto compact threshold, to avoid triggering the summary too early.
- The `microcompact_boundary` event records trigger, strategy, pre/post token estimate, tokensSaved, clearedToolCallIds, keptToolCallIds, traceId and turnId.
- After a successful local microcompact the provider-visible messages of the in-memory `messageHistory` are replaced, but the provider usage baseline of the latest assistant is kept (the latest usage is found by a reverse scan), which is a deliberately accepted approximation. The session store keeps the original tool parts, and after resume they are projected again by policy.

Later, do provider cache edit/reference:

- Enabled only when the provider adapter declares support.
- Emit `microcompact_boundary` or an equivalent event only after the cache deletion succeeds.
- Local messages are not disguised as already deleted on the server.

Tests:

- An over-budget tool result is not fed directly back into the model context.
- The artifact ref can be traced to the full output.
- Local microcompact clears old tool results but keeps the tool_call/tool_result pairing.
- microcompact does not create a full compact boundary.
- When the provider does not support cache edit it automatically degrades to a local projection.

Acceptance:

- Large output does not directly push the next round into auto compact.
- The UI can still open the full tool output.
- After resume it does not rely on the microcompact event to trim history; it can be projected again before the next request.

### M5: Partial Compact and Rewind Integration

Goal: once the message selector / rewind basics are stable, build partial compact.

Two directions are supported:

- `from`: summarize the messages after the pivot, keeping the earlier context.
- `up_to`: summarize the messages before the pivot, keeping the newer context.

Key invariants:

- A tool_use/tool_result pair must not be split.
- The thinking/tool blocks of the same assistant message id must not be split.
- The `up_to` direction must remove old compact boundaries and old compact summaries from the kept segment, so a backward scan does not hit an old boundary.
- The boundary must record the preserved segment relink information.

Tests:

- The message order is stable in both directions.
- When the pivot falls in the middle of a tool pair, the keep/summarize range is extended automatically.
- After partial compact rewind shows only the legal range.
- When relink succeeds the active chain after resume is consistent.
- When relink fails the full history is loaded conservatively and a warning is emitted.

Acceptance:

- The UI clearly marks the risk of checkpoints from before compact.
- After compact it only promises rewind to after the boundary.

### M6: Session memory compact

Goal: make session memory an optional acceleration path, not another compact system.

Trigger conditions:

- Only tried when there is no user-defined summary instruction.
- Wait for the memory extraction in progress.
- Return `null` when the session memory file does not exist, is an empty template, or lastSummarizedMessageId cannot be found.
- Keep recent context by default: min 10k tokens, at least 5 text messages, max 40k tokens.
- When it still exceeds the threshold after compression, return `null` and fall back to traditional compact.

Tests:

- When session memory is available the summary provider is not called.
- When session memory is unavailable it safely falls back to traditional compact.
- memory compact still produces the same boundary/summary/post-context.
- lastSummarizedMessageId is reset after compact succeeds.

Acceptance:

- For the caller, the return structure of session memory compact and traditional compact is exactly the same.

### M7: UX, SDK and Observability Completion

Goal: make compact not only able to run, but also understandable to users, the SDK and later agents.

Events:

- `compact.started`
- `compact.progress`
- `compact.boundary.created`
- `compact.summary.created`
- `compact.completed`
- `compact.failed`

Persisted trace:

- The compact lifecycle must additionally write one synthetic timeline message. It is not a provider-visible summary and not a tool call; it only serves the transcript, TUI, Spark app-server replay and recovery diagnostics.
- The timeline message uses a `compaction` part, but `timelineStatus` means `started` / `completed` / `failed` / `interrupted`, and only a compaction part carrying `compactBoundary` can serve as an active-chain truncation boundary.
- At the start of compact, first write the timeline message + the `compact_started` event; after the summary and boundary are written successfully, update the same timeline message to `completed` and write the `compact_completed` event.
- When the process is interrupted during the summary request, the next `resumeFromStore()` that scans a timeline part with no terminal state should mark it `interrupted`. If a boundary of the same operation already exists, it is restored to `completed`.
- The Spark app-server adds no main-path notification. bootstrap projects the compact lifecycle as `agent_message_chunk + messageId + _meta["forge.timeline"]`, the client renders it as a separator after recognizing the meta, and a generic Spark protocol client shows fallback text.

Metrics:

- trigger、querySource、traceId、sessionId、turnId。
- preCompactTokenCount。
- compaction input/output/cache tokens。
- truePostCompactTokenCount。
- autoCompactThreshold。
- willRetriggerNextTurn。
- summarized/kept/attachment message counts。
- failure reason、retry count、circuit breaker state。

User prompts:

- Manual compact succeeds: `Compacted`, with the summary shown when verbose, otherwise only a hint on how to open the full summary.
- Auto compact: TUI spinner/status, SDK `status=compacting`.
- Failure: manual compact gives a clear error; auto compact records silently by default, to avoid interrupting the current work.

Tests:

- The SDK stream can receive the compact boundary.
- The TUI can render the compact boundary.
- The CLI non-interactive transcript writes the compact part.
- Logs do not leak the full old transcript, and debug mode can trace through the artifact ref.

## Not in the First Batch

These capabilities come later; do not stuff them into the first batch:

- context collapse。
- The provider cache edit version of microcompact.
- session memory compact。
- partial compact。
- An independent subagent compact policy.
- Cross-session long-term memory merging.
- A complex UI message selector.

The first batch only does: contracts, manual full compact, auto compact, PTL retry, basic tool result budget, provider-neutral local microcompact.

## Recommended PR Split

1. `compact contracts and projection`
   - Schema, event, active chain, post-compact builder, tests.
2. `manual compact command`
   - `/compact`, summary prompt, provider adapter call, post-compact write, tests.
3. `auto compact policy`
   - Token threshold, recursion guard, failure circuit breaker, telemetry, tests.
4. `compact overflow fallback`
   - PTL retry, media stripping, minimal reactive compact path, tests.
5. `tool result budget`
   - Artifact-ization of large output, context projection, UI references, tests.

## Verification Checklist

Each implementation PR should run at least:

- `npm run lint`
- `npm test`

Key unit tests must cover:

- The active chain starts after the last boundary.
- A successful compact writes the boundary and summary.
- A failed compact does not write half state.
- Auto compact threshold, disabling config, recursion guard, circuit breaker.
- prompt-too-long retry。
- After resume the trimmed history is not loaded.
- Preserved segment relink success/failure.
- Tool output over budget does not directly enter the model context.

## Risks and Constraints

- Summary is a lossy operation; the prompt must force keeping the user's explicit constraints, file paths, error fixes, current work and next steps.
- UI scrollback and the provider active context must be layered, and users must not be led to believe the old history is still visible verbatim.
- The provider request, hook and session write of Compact must all inherit the same traceId.
- Compact must not swallow errors at low layers; only auto compact may degrade a failure to "continue this round, record a consecutive failure".
- Core must not depend directly on the file system, the provider SDK, `process.env` or the shell.
- All configuration and environment variables must use the `FORGE_` prefix.
