# Spark CLI Compact Design v2

## Document Scope

This document records the candidate design of Spark v2 compact. The current document is an `L1 Candidate Contract`: it makes clear the domain boundary, state changes, external contract and risks of compact, but does not fix the final TypeScript interface, the database table structure or the full set of event fields.

For the implementation split see [plan.md](./plan.md).

For the incremental refactoring plan of compact phase semantics and the memory read/write path see [compact-phase-memory-plan.md](./compact-phase-memory-plan.md).

The goal of Compact is not simply to reduce the messages visible in the UI, but to switch the model-visible context from "full history" to "breakpoint + summary + necessary recovery context" without losing the continuity of the current task. So it must be designed together with session, message chain, tool result, memory, hooks, rewind, file checkpoint, resume and trace.

---

## 1. How It Works Internally

### 1.1 Core Concepts

Spark v2 should treat compact as a structured event in the session state machine, not as a utility function that directly changes an array.

Core objects:

- `CompactBoundary`: the context breakpoint, indicating that the history before the boundary has been covered by a summary.
- `CompactSummary`: the model-visible compressed summary, carrying the user intent, file changes, error fixes and current task state before the boundary.
- `PostCompactContext`: the active context that continues to be sent to the model after compact.
- `PreservedSegment`: the original message range kept in a partial compact or session-memory compact.
- `CompactMetadata`: records the trigger, pre-compression tokens, the number of summarized messages, the preserved range, the summary source and trace information.

The standard post-compact order is:

```text
compact boundary
compact summary
messages to keep
attachments
hook results
```

Spark keeps this order semantics: declare the boundary first, then give the summary, then follow with the preserved original messages and recovery context. This way session replay, resume, UI projection and provider requests can all understand compact with the same breakpoint model.

### 1.2 Trigger Paths

Compact needs at least three kinds of trigger paths.

Auto compact: judged before each model request from the active context token estimate. The policy reserves a buffer for the summary output and later requests, and does not wait until the window is truly full to compact. Spark should make the threshold policy a configurable policy, for example `effectiveContextWindow - reservedOutputTokens - compactBufferTokens`, and record the threshold source.

Manual compact: the user actively compresses the current context through a command. Manual compact may carry summary instructions but cannot bypass permission, hook, trace and the persistence flow.

Partial compact: the user chooses "summarize from here" or "summarize up to here" in a UI such as rewind/message selector. This is not an ordinary rewind, but replaces one segment of history with a summary while keeping another segment of original messages.

Recursion protection is required before triggering. When compact itself calls the model to generate a summary it must not trigger compact again; forked queries such as session memory, the summary agent and subagents should also avoid compressing each other, based on `querySource` or the execution context.

#### 1.2.1 Local Token Estimation Contract

Provider usage is the authoritative source of context occupancy; when there is no usage anchor or messages were added after the anchor,
the local character estimate uniformly reuses `ESTIMATED_TOKEN_CHAR_DIVISOR = 3` and rounds up.

The message estimate covers text content, reasoning, and for each assistant tool call
`name + JSON.stringify(input ?? {})`. The tool call id is not counted; the tool result is already counted by the message content.
An abnormal tool input that cannot be JSON-serialized is counted as `{}` in the local estimate only, to avoid the budget helper path interrupting
compact or preflight; this degradation does not change the tool execution and persistence contract.

### 1.3 Execution Flow

The internal flow of one full compact should be:

1. Take the active messages after the latest compact boundary from the current session projection.
2. Run lightweight compression or budget trimming, such as tool result budget, microcompact and snip.
3. Judge whether the compact policy is met; a manual compact goes straight to execution.
4. Run the `PreCompact` hook, which may append a controlled summary instruction or block compact.
5. Build the summary prompt. The summary prompt requires text-only output; when the reply still carries tool calls, handle it per "Summary text selection" below.
6. Call the provider to generate the summary, and normalize failures such as prompt-too-long, network interruption and no text output.
7. Create the `CompactBoundary` and `CompactSummary`.
8. Generate the post-compact recovery context, such as recent files, plan state, loaded skills, agent state, MCP/tool declarations and session start hook results.
9. Write to the session event store and refresh the UI projection.
10. Run the `PostCompact` hook, record telemetry and clear invalidated caches.

The business core only expresses these state transitions and intents. Model requests, file reads, session storage, hook child processes, network and logging must all be done through adapters.

#### Summary Text Selection

- The summary request runs only one round. Tool calls in the reply are not executed and do not enter the history; the runtime records an info log (`compact.summary.tool_calls_ignored`, with the tool names) and then continues with the text.
- When the reply has multiple text blocks, the last text block containing `<summary>` is selected; when none contains it, the last text block is selected. An empty text block also counts as a text block. Streaming results and the non-streaming fallback use the same rule; when the result has no block information, the whole text is used.
- Only the selected block is cleaned: the first `<analysis>…</analysis>` is removed, and the first `<summary>…</summary>` is replaced with `Summary:\n<content>`. When `<summary>` is split across two text blocks, only the block containing the opening tag is used, and this block has no closing tag, so the tag is kept as is.
- When the reply carries tool calls, the selected block must contain a summary: either a paired `<summary>…</summary>`, or a line starting with `<summary>` (judged after removing the first `<analysis>…</analysis>`). When there is none it is treated as empty after cleaning. Reason: the model often says a sentence first (for example "Let me read the file first.") and then calls a tool; that sentence is not a summary, and accepting it would replace the whole history with one sentence. A reply with no tool calls is not subject to this check.
- When it is empty after cleaning (including when the reply has no text block and only tool calls), compaction fails, with the error `Failed to generate compact summary` (retryable). Auto tries at most 3 times within one compaction; manual compaction and reactive try only once.

### 1.4 Summary Content Requirements

The compact summary should stably cover this information:

- The user's explicit requests and constraints.
- Key decisions made, option tradeoffs and current assumptions.
- Files, code locations, interfaces and data structures involved.
- Errors that occurred, failure causes, fixes and user feedback.
- Where the current task has got to and what should follow next.
- Unfinished todos and paths that should not be tried again.
- Environment, permission, mode and tool state useful to later agents.

The summary prompt may ask the model to write an internal analysis block first, but what enters the post-compact context must be the cleaned summary. Spark should not push the summary agent's draft back into the main context.

### 1.5 Boundary Between Microcompact and Full Compact

Microcompact only handles local context pressure and should not be equated with full compact.

Optional strategies:

- provider-neutral local microcompact: clears the provider-visible content of old tool results, keeping only the placeholder, original size, tool id and a traceable artifact/session reference; it does not modify the original transcript, tool part or workspace checkpoint.
- time-based local microcompact: after a long idle, if the provider cache is expected to have expired, old tool results can be cleared proactively, reducing the rewrite cost of the next request.
- pressure-based local microcompact: when the active context exceeds the microcompact threshold but has not reached the full compact threshold, clear old tool results first, to avoid generating a lossy summary too early.
- provider-specific cached microcompact: cache edit/reference is used to delete old tool results from the server-side cache only when the provider adapter explicitly declares support; it is an optional optimization, not Spark's main path.

Microcompact should not create a full `CompactBoundary` unless it really changes the recoverable message chain. It needs its own event type or metadata, so resume/rewind do not misread it as a history break.

Local microcompact is an active-context projection before the request. It can replace the
provider-visible tool result content in the current memory, but cannot delete the original tool part in the session store;
after resume it can be projected again by the same policy. On success it should write an event equivalent to `microcompact_boundary`,
recording trigger, strategy, pre/post token estimate, cleared tool call ids, kept tool
call ids and traceId. This event serves only observation and UI, and does not take part in full compact active-chain truncation.

### 1.6 Session memory compact

If Spark introduces session memory, it should be treated as one summary source of compact, not as a way around the compact mechanism.

In the flow, session memory compact can be tried first:

- Wait for the memory extraction in progress to finish.
- Verify the session memory file is not an empty template.
- Compute the messages already covered by memory from `lastSummarizedMessageId`.
- Keep recent messages, to avoid being left with only the summary and losing the working state.
- If it still exceeds the threshold after compression, fall back to the traditional summary compact.

This path must still produce the same `CompactBoundary`, `CompactSummary` and post-compact projection.

### 1.7 Persistence and Recovery

Compact must enter the append-only session log. It cannot only change the in-memory array, otherwise resume, continue, the SDK and background tasks will see different histories.

Persistence requirements:

- `CompactBoundary` is the logical breakpoint of the message chain.
- Messages before the boundary should be covered by the summary in the active chain.
- If a segment of original messages is kept after compact, a `PreservedSegment` must be recorded, used at replay to reattach the preserved segment after the summary or boundary.
- Session metadata, title, tag, mode, worktree state and so on from before compact must not be lost because history was trimmed.
- Replay should build the post-compact chain first; only when the relink metadata is corrupted does it fall to the conservative fallback.

When relink fails, choose not to prune, to avoid making history unrecoverable because the boundary metadata is corrupted. When this conservative principle is adopted a structured warning must be emitted, and the anomaly filed under the same `traceId`.

### 1.8 Cleanup and Cache Invalidation

After Compact these states usually need to be cleared or rebuilt:

- The read file cache and file content state.
- nested memory / instruction cache。
- system prompt section cache。
- The microcompact tool id state.
- The short-term cache of the permission classifier.
- The baseline of the provider prompt cache break detector.
- Context collapse or other context projection state.
- session message cache。

The cleanup logic must distinguish the main thread from subagents. A subagent compact must not clear module-level state shared by the main thread.

---

## 2. External Requirements and Possible Side Effects

### 2.1 Behavior Commitments to Users

Externally, Spark should describe compact as:

```text
Clear old conversation history, but keep a context summary that work can continue from.
```

Users need to be able to understand three things:

- After compact the model mainly relies on the summary, not on the verbatim old history.
- After compact the UI can keep showing the history, but showing the history does not mean the model can still see it.
- After compact the available range of rewind, resume and file checkpoint may change.

A manual compact should allow the user to provide extra summary requirements, for example "keep the test output, file paths and failure causes". These requirements should enter the `PreCompact` instruction merge flow and be recorded in the compact metadata.

### 2.2 Event Requirements for the SDK / TUI / CLI

Compact must emit structured events externally, not just output a piece of text. Core is the source of truth of the compact lifecycle and must not write TUI/Spark app-server copy into events ahead of time; it only publishes machine-readable fields such as `status`, `trigger`, `phase`, `compactReason`, `display`, token statistics, boundary/summary id and failure reason.

At least needed:

- `compact.started`
- `compact.progress`
- `compact.boundary.created`
- `compact.summary.created`
- `compact.completed`
- `compact.failed`

An event should include trigger, sessionId, turnId, traceId, pre/post token estimate, summary source, whether an original message range was kept, failure reason and whether it is retryable.

SDK consumers need to be able to identify the compact boundary. TUI consumers need to be able to mark visually "compression happened here". The CLI non-interactive mode needs to write the compact result into the transcript and return a machine-parsable status.

The display rules of the compact timeline belong to the client projection:

- The TUI renders the divider text and status line from its own copy registry according to `status + trigger + display`.
- The Spark app-server transport generates timeline metadata from the same structure, for clients to recognize the synthetic timeline; if an external compatible protocol requires a plain text fallback, that text can only be generated at the transport/client layer and cannot come from the core payload.
- The session store may keep the `timelineText` written by old versions for compatibility with historical data, but newly written compact timeline parts no longer persist rendered copy.
- At replay the structured fields are used first to restore the timeline; only when old history lacks structured fields is reading the legacy `timelineText` allowed as a fallback.

### 2.3 Requirements for Configuration and Permissions

Spark's own configuration and environment variables must use the `ZCODE_` prefix.

Suggested config items:

- `autoCompactEnabled`: whether to enable auto compact.
- `compact.maxSummaryOutputTokens`: the summary output budget.
- `compact.bufferTokens`: the auto compact trigger buffer.
- `compact.maxConsecutiveFailures`: the circuit-breaker count for auto compact failures.
- `compact.preserveRecentTokens`: the amount of recent context kept by session memory compact or partial compact.

Debug and ops overrides do not declare an environment variable entry; prefer the config file, a CLI/session override or test injection. Adding a `ZCODE_` environment variable must first complete the spec, making clear the purpose, priority, error behavior and test coverage.

On permissions, compact itself is usually not a dangerous operation, but it triggers provider requests, hook execution, session writes and possibly file reads to restore attachments. So its side-effect scope includes at least `network`, `workspace`, `session-storage` and `user-visible-state`.

### 2.4 Impact on Rewind

Compact has a direct impact on rewind.

Conversation rewind depends on selectable user messages and the current active message chain. After a full compact the user messages from before compact are usually no longer in the active chain; even if the UI still keeps scrollback, the model context and the message selector should follow the projection after the latest boundary.

File rewind depends on the file history snapshot corresponding to a user message UUID. If the anchor message of a snapshot has been pruned by compact, this checkpoint may not be recoverable from the active chain after resume. Spark needs a clear policy:

- Whether file checkpoints from before compact keep appearing in the UI.
- If shown, whether they can only restore files and not the conversation.
- If not shown, whether to provide an explanation that "the historical checkpoint has been covered by compact".
- Whether partial compact should migrate checkpoint metadata onto the boundary or summary.

Default suggestion: after compact, only promise rewind to messages after the compact boundary. Checkpoints from before compact can be kept as an advanced recovery capability, but must be labeled as risky and must not pretend to be a full conversation rewind.

### 2.5 Impact on Resume / Continue

Resume should restore the post-compact active chain, not the full old history. Otherwise compact takes effect in the current process but not after restart, causing token blowup and inconsistent behavior.

Therefore:

- Session replay must identify the last `CompactBoundary`.
- History before the boundary does not enter the active provider context by default.
- The summary and preserved segment must be enough to resume the current task.
- If preserved segment relink fails, the full history may be loaded conservatively, but a warning must be recorded and a second compact or a user prompt triggered as soon as possible.

### 2.6 Side Effects on Model Behavior

The main benefit of Compact is reducing token pressure, but the side effects are information loss and semantic drift.

Possible problems:

- The summary omits a user constraint, and a later agent violates the old constraint.
- The summary writes an unfinished task as finished.
- File paths, code snippets and error causes are over-summarized.
- After old tool results are cleared by microcompact, the model cannot re-check the original output.
- The summary introduces facts that do not exist, making later implementation go astray.
- After compact the prompt cache is invalidated, and the cost and latency of the next request rise.

Mitigation requirements:

- The summary prompt must stress the user's explicit requests, file paths, error fixes and current work.
- The compact result should keep the transcript path or artifact reference, so the agent can proactively look up old history.
- Key tool results should go into artifact/storage, not rely on the summary alone.
- The first round after compact should be observable, including token, cache, summary size and whether compact triggers again immediately.

### 2.7 Side Effects on Hooks, Memory, Skills and Tools

Compact refreshes part of the context state, so it affects surrounding features.

Hooks: `PreCompact` can modify the summary instruction or block compact, and `PostCompact` can do notification and audit. A hook failure should not corrupt the session log, and there must be a structured error and a user-visible hint.

Memory: compact makes old messages leave the active chain. Memory extraction needs to know which messages are already covered by the summary, otherwise it will summarize repeatedly or miss some.

Skills: the key content of invoked skills needs to be re-injected after compact, or kept with a lighter invoked-skill attachment. All skill content cannot be resent without bound on every compact.

Tools: deferred tool schema, MCP instructions, agent listing and so on cannot rely only on the old history; after compact they must be redeclared by the
model request tools or an explicit delta attachment, otherwise the model loses the tool context.

### 2.8 Requirements for Observation and Testing

Compact must be diagnosable.

Observation covers at least:

- Trigger source: auto, manual, partial, reactive, session-memory.
- Token estimates before and after compact.
- Summary input tokens, output tokens, cache read/create tokens.
- Number of summarized messages, number of kept messages, number of restored attachments.
- Whether compact is consecutive or exceeds the threshold again right after compact.
- Failure reason, retry count, whether the circuit breaker was triggered.
- Consistency between the compact boundary and replay/relink.

Tests cover at least:

- Auto threshold triggering and the disabling config.
- Manual compact custom instructions.
- Retry when the summary request is prompt-too-long during compact.
- Fallback when session memory is available and unavailable.
- Message order in both directions of partial compact.
- After compact rewind only sees the legal range.
- After compact resume does not load the trimmed history.
- Preserved segment relink success and failure fallback.
- Subagent compact does not clear the main thread's shared state.

### 2.9 Design Principles

Compact is a lossy operation, but it should not be an unobservable one.

The basic principles of Spark v2:

- A lossy boundary must explicitly enter the session log.
- Any compact result that crosses processes, recovery or the SDK must have a runtime schema.
- The UI-displayed history and the provider active context must be layered and must not be confused.
- Rewind capability must declare its range explicitly based on the active chain and checkpoint metadata.
- A compact failure bubbles up by default to a layer able to handle it; it is caught only when recoverable, retryable or degradable.
- All compact subtasks must inherit the same `traceId`.
