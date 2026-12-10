# Anthropic Stream Compatibility

Status: L1 Implemented

## Current implementation status

Implementation status as of 2026-10-27: the compatibility layer sits at the Anthropic provider fetch boundary.
`packages/adapters/src/model/model-execution.ts` wraps the provider fetch only when `provider.kind === "anthropic"`, as
`createAnthropicCompatFetch()`; `openai-compatible`, `openai`,
`gateway` and custom providers do not go through this compatibility layer.

Implemented:

- **Handling by response type**: a response whose `content-type` contains `event-stream` goes through the SSE transform;
  a non-streaming response of `application/json` / `+json` has its `content` array rewritten by the same rules; other responses are returned as is.
- **Provider built-in tools**: a `server_tool_use` the SDK does not recognize is rewritten into a provider-executed
  `mcp_tool_use`, and the bare `tool_result` paired with it is rewritten into `mcp_tool_result`; what upstream sends directly as
  `mcp_tool_use` / `mcp_tool_result` (new format) passes through as is, with `server_name` added when missing, and an
  `mcp_tool_result` with no paired call is dropped by `index`. In both formats, the markdown rendering copy that duplicates a structured block
  is removed once confirmed by structure, see "Provider built-in tool multi-turn replay" below.
- **Unpaired bare `tool_result`**: a bare `tool_result` with no matching server-side call is still a non-standard block, and by `index`
  the start, delta and stop frames are dropped (on the non-streaming path it is removed directly from `content`).
- **Pass-through**: legal text, `server_tool_use` the SDK recognizes, typed results such as `web_search_tool_result`,
  non-JSON SSE frames and `[DONE]` pass through as is. A thinking frame also passes through as is when the signature needs no completion;
  if the provider carries a non-empty `signature` only in the thinking block of `content_block_start`,
  the compatibility layer adds a standard `signature_delta` before the `content_block_stop` of the same index;
  if a native `signature_delta` has already appeared in the stream, it is not added again.
- **Non-streaming thinking**: a thinking block in a JSON response that has neither `signature` nor `redactedData`
  is deleted, to avoid the AI SDK rejecting the whole response by the native schema.
- **State isolation per message**: at `message_start`, the pending thinking signature, the block indexes to filter
  and the server tool pairing state are cleared, so that the unclosed state of the previous message does not pollute the next message.
- The wrapped SSE / JSON response removes the now-invalid `content-length` and `content-encoding`, to avoid
  response metadata and body being inconsistent after the rewrite.
- The Anthropic function tool projection explicitly turns off the AI SDK's eager input streaming by default,
  so that the request body carries no per-tool `eager_input_streaming` field. This field is a provider
  compatibility-sensitive capability; some Anthropic-compatible backends, protocol conversion proxies and gateway routes reject it as an
  unknown tool schema field; Spark currently adopts a stable-compatibility-first policy.

Test coverage is in `packages/adapters/tests/model-execution.test.ts` (unpaired bare `tool_result` filtering,
server tool rewriting and markdown copy removal, typed result retention, thinking start signature completion, native signature
delta dedup, non-streaming JSON rewriting, non-JSON SSE frame pass-through) and
`packages/adapters/tests/provider-builtin-tool-compat/` (the server tool rewrite contract).

## Provider built-in tool multi-turn replay

Implementation status as of 2026-10-26。

### Problem

The GLM server appends built-in tools (`analyze_image`, `webReader`
and so on) to the tool table at the start of a request, without the client knowing. When the model calls such a tool, the server executes it itself, splices the result into the next round and asks the model again,
and finally sends down the **multi-round results merged into one assistant message** (one set of `message_start` /
`message_stop`, with continuous block indexes, and usage is the total across rounds). The block order of a real stream:

```text
thinking -> text -> text("**🌐 ..." call header markdown) -> server_tool_use(analyze_image)
  -> text("**Output:** ..." result markdown) -> bare tool_result -> next round thinking/text/tool_use
```

From 2026-11 the server switched to sending the native blocks of the Anthropic MCP connector (new format): the call block carries `server_name`,
with `mcp_tool_use`, the result block is an `mcp_tool_result` (a list of text blocks + `is_error`), and the result summary moves after the result block.
The markdown rendering content is unchanged; non-streaming responses have no markdown rendering. When one response has multiple calls, all calls come first and
the results after, paired by id:

```text
text(「**🌐 …」) → mcp_tool_use(A) → [text(「**🌐 …」) → mcp_tool_use(B)]
  → mcp_tool_result(A) → text(「**Output:** …」) → [mcp_tool_result(B) → text(「**Output:** …」)]
  -> next round thinking/text/tool_use
```

Until the server fully switches to the new format, both formats may appear, and the compatibility layer handles both.

In the old implementation the AI SDK dropped the unknown-name `server_tool_use`, the compatibility layer dropped the bare `tool_result`,
and core then joined all text into one string and moved thinking to the front. In the next request only one markdown-carrying
body was left: the model could not see the structured call and result, but could see the text sample of "calling a tool",
then imitated that text in the body/thinking to pretend to call, fabricating results, and in severe cases thinking fell into a loop.

### Handling

- **Compatibility layer** (`provider-builtin-tool-compat/compat.ts`): rewrites the
  `server_tool_use` the SDK does not recognize into the AI SDK native `mcp_tool_use` (provider-executed), and rewrites the paired
  bare `tool_result` into `mcp_tool_result`; a bare `tool_result` that was not paired
  is still dropped as an "unpaired bare `tool_result`". The two markdown renderings next to the server tool that duplicate the structured block
  (the call header starting with `**🌐`, the result starting with a bold label) are removed together, and the UI shows the tool card instead.
  A result copy is removed only when it sits between the server call and its paired `tool_result` (buffer first, confirm on the next block),
  and a bold prefix alone does not delete; when the server lacks a paired result, the bold body right after the call is kept as is.
  The new-format `mcp_tool_use` / `mcp_tool_result` are SDK native blocks and are not rewritten, only the markdown copies are removed:
  the call header must start with `**🌐` and the next block must be the `mcp_tool_use`. The result summary must follow the paired `mcp_tool_result` right after,
  start with `**Output:**`, and be followed directly by the summary label of the paired call `**<tool name>_result_summary:**`
  (for example `**Output:**\n**analyze_image_result_summary:** ...`), confirmed when the whole block is complete; if it does not match it is let through at once.
  After the summary there is no structure block to confirm (the old format confirms by the paired `tool_result` behind it), and the model's body of the next round also appears right after the result,
  so looking only at the prefix would delete a whole model answer that starts with `**Output:**`; hence the tool-name label carried by the summary is used to confirm the identity.
  The real streams of the old format and the summaries in the server documentation examples are all this shape; if the label changes it only misses a deletion and never deletes by mistake.
  When the text right after a paired result starts with `**🌐`, it is treated as a call header: when the server omits the summary and the next call follows the result directly,
  this call header is removed all the same, consistent with the coverage of the old format.
  Pairing is by call id, valid within this message, shared by the old and new formats: a call rewritten from the old format can also pair with an upstream `mcp_tool_result`,
  and vice versa, so a legal result is not treated as unpaired when the server is half migrated.
  A non-streaming JSON response gets the same structural rewrite and the two guards below, and does not take part in core's multi-round splitting (see "Scope" below); a non-streaming
  response in the new format has no markdown rendering and no copy removal.
  The new format has two more guards that do not depend on the server obeying the protocol:
  - An `mcp_tool_use` missing `server_name` gets `forge-provider-builtin` added (the same value the old-format rewrite uses).
    On 2026-11-05 the server once omitted this field online, the AI SDK schema validation failed, the whole turn errored, and with the image left in history every later turn failed.
  - An `mcp_tool_result` with no paired call in this message has its start, delta and stop frames dropped by `index`.
    The AI SDK fetches the call record directly by id, and throws a `TypeError` when it cannot find one, failing the whole stream.
- **adapter**: converts the AI SDK's provider-executed `tool-result` / `tool-error` into
  `provider_tool_result` stream events.
- **core**: each time a provider-executed tool call is met, the preceding reasoning/text is collected into a "round",
  persisted in stream order (reasoning/text part -> tool part with `metadata.providerExecuted`),
  and the Scheduled -> Started -> Result tool events are emitted, which the UI shows as an MCP tool card.
  Each text segment within a round writes its own part; reasoning, text and server tool parts all carry `blockIndex`, and the counter is not reset when splitting rounds,
  Cold resume sorts by `blockIndex` before splitting rounds (see [Assistant content block order](./assistant-block-order.md)).
  Such calls do not enter local tool dispatch. They have been split into earlier rounds with results and are not the final call of this step, so continuation, window overflow and
  fileChanges do not count them (an exception to the complete-tool-call-first rule of `docs/model-request-output-tokens.md`),
  while the empty-result judgment still counts them as having content.
- **Interruption closing**: a server call that still has no result when the stream ends, fails or is cancelled is closed as interrupted: the card gets a Result final state,
  a tool part in error state is persisted, and replay is tool_use + an error result, consistent with local tool interruption semantics.
- **Replay (option A)**: each round is written as `assistant(text, tool_use)` + `user(tool_result)`,
  consistent with the server's internal multi-round splicing; the last round stays as before. Cold resume re-splits rounds by the
  `providerExecuted` mark of the tool part, and the replay result equals the live history. In an assistant message voided by stream-break retry / execution model fallback
  (`StreamRecoveryDiscarded`), the body, thinking and server rounds never enter live history, and cold resume
  removes them likewise (the parts of server rounds are persisted early during the stream); local tool calls and results already settled before the fallback are kept as before.
- **Alignment with compact**: the multiple runtime assistant entries split from one persisted assistant share `compactGroupKey`,
  and compact counts them as one group, consistent with the retention boundary that `selectPersistedCompactTail` computes by database message; otherwise, when compact
  keeps only the last round, cold resume would bring the server calls and results that already entered the summary back into the request.
  The key is the persisted assistant message id, with the same value live and on cold resume. The tool call id cannot be used: it only guarantees pairing of
  calls and results within a single response, and some implementations number every response from `call_1`, so two adjacent responses would merge into one group.
- **Not a context estimation anchor**: when the server executes built-in tools within one response, the usage it sends down is the total of its internal multi-round requests
  (real capture: a single request input of about 18k, while a response with one `analyze_image` reports about 37k), and does not represent the context of the next request.
  The assistant entry of such a response carries no `tokens`, live or on cold resume, and cold resume does not add an empty assistant with usage for it;
  compact's context estimation falls back to the last real anchor plus the local increment. Persisted usage is still saved as usual, and usage display and cache statistics are not affected.
- **Scope**: only the streaming path is handled. Non-streaming (`modelStreaming: "off"`, used by none of the desktop, TUI and CLI prompt) does not split rounds,
  and structured calls and results are filtered at commit time.

### Why replay uses option A

On 2026-10-26 two replays were compared against the real server; both returned 200 and the model could cite the recognition result in both,
but the internal restoration results in the server log differed:

- **A**: `assistant(text, tool_use)` + `user(tool_result)` was restored as
  `assistant(analyze_image)` -> `tool(result)` -> `assistant(Read)` -> `tool`,
  consistent with the server's own multi-round splicing, with the order correct.
- **B**: `[server_tool_use, tool_result, tool_use]` in the same assistant was restored as
  **one assistant issuing analyze_image and Read at the same time**, which became a parallel call and lost the
  order of "decide to read the file only after seeing the recognition result".

So only option A is kept.

Accepted trade-off: when one new-format response has multiple parallel calls, the server internally has one assistant issue these calls at the same time,
and option A replays them as sequential rounds (one round of `assistant(tool_use)` + `user(tool_result)` per call).
On 2026-11-06 the server confirmed it still accepts this replay, so no separate replay is made for parallel calls.

Test coverage: `packages/adapters/tests/model-execution.test.ts` (old-format streaming and non-streaming rewriting,
markdown copy removal, ordinary bold text retention); `packages/adapters/tests/provider-builtin-tool-compat/`
(the rewrite and copy-removal contract of both formats, including new-format parallel calls, adding `server_name`, dropping unpaired results, cross-format pairing);
`packages/adapters/tests/provider-builtin-tool-rounds.test.ts`
a sanitized real stream fixture goes through compat -> AI SDK -> Runtime, checking the next request, the persisted order,
tool card events and cold resume replay; the new format additionally covers missing `server_name`, parallel calls with `is_error`, and unpaired results.
The new-format fixture (`provider-builtin-analyze-image-mcp.sse`) was adapted from a real old-format stream per the
server documentation: the call block was changed to `mcp_tool_use`, the result to `mcp_tool_result` and moved before the result summary, with the other frames unchanged.

## Background

When Spark image input goes through an Anthropic-compatible provider, some backends expose provider internal tool results in the assistant
SSE. For example, an image analysis backend may first return
`server_tool_use`, then return a bare `tool_result` in the same assistant stream.

The Vercel AI SDK's `@ai-sdk/anthropic` validates
`content_block_start.content_block.type` with a runtime schema at the provider boundary. The Anthropic response stream allows
typed results such as `server_tool_use`, `web_search_tool_result` and `mcp_tool_result`,
but does not accept a bare `tool_result`. A bare `tool_result` normally belongs to the response, in the next user message, to a
client-side `tool_use`, and should not appear as an assistant stream content block.

## Compatibility strategy

Spark does not patch `@ai-sdk/anthropic` and does not change the Spark image input format. The compatibility logic converges at
the Anthropic provider fetch boundary of the model adapter:

- Handle SSE responses of `text/event-stream` and non-streaming responses of `application/json` / `+json`;
  other responses are returned as is.
- Apart from the server tool rewriting, the unpaired bare `tool_result` filtering and the thinking signature completion described below,
  keep the original content and order of legal SSE events.
- When `content_block_start.content_block.type === "thinking"` and its `signature` is
  a non-empty string, stash that signature by block `index`.
- If a native `content_block_delta.delta.type ===
"signature_delta"` appears later at the same index, clear the stashed signature at once and pass the native delta through as is; duplicate synthesis is forbidden.
- If a stashed signature still exists at the same index when `content_block_stop` arrives, synthesize, before the original stop frame,
  a standard `content_block_delta` whose delta is
  `{ type: "signature_delta", signature }`; then clear the stashed state of that index and pass
  the stop through as is. The synthesized frame is not moved ahead of the thinking delta, and the order of other frames is not changed.
- On meeting a `server_tool_use` whose name the SDK does not recognize, rewrite it as `mcp_tool_use` and remember its id;
  a bare `tool_result` paired with that id afterwards is rewritten as `mcp_tool_result`. These two kinds of blocks are the real call and result
  of a tool the provider already executed, and must be kept; core uses them to split rounds, display and replay.
- On meeting a bare `tool_result` with no paired server call, mark that `index` as a non-standard block and drop that
  frame, and drop the later `content_block_delta` and `content_block_stop` of the same `index` as well;
  clear the mark after the stop is received. Such a block is not rewritten into `mcp_tool_result`, `web_search_tool_result`
  or a text block, to avoid forging provider semantics.
- The server-rendered markdown copy is removed only after structural confirmation: the call header must sit right before the server call, and the result copy
  must sit between the server call and its paired `tool_result`; if it cannot be confirmed it is let through as is.
- On receiving `message_start`, clear the pending signature, the index to filter and the server tool pairing state; the state belongs only to the
  current assistant message and must not be inherited across messages.
- SSE frames that cannot be parsed as JSON and legal typed results must pass through as is.

This policy turns the real call and result of provider built-in tools into standard blocks the AI SDK can parse, strips non-standard blocks that cannot be attributed
and duplicate rendering copies, and lets later thinking/text keep entering the AI SDK. If the backend is fixed to a standard
Anthropic-compatible stream, this compatibility layer should not change behavior.

### Tool Input Streaming field policy

`@ai-sdk/anthropic` by default injects
`eager_input_streaming: true` on every function tool of a streaming Anthropic request. Spark's provider adapter must turn this injection off by default:

- When an ordinary client-side function tool is turned into an AI SDK tool, set
  `providerOptions.anthropic.eagerInputStreaming = false`。
- This provider option only affects the serialization of the Anthropic request body of the AI SDK, and does not enter
  Spark's `ModelToolContract`, the tool runtime schema, session events or the UI projection.
- Provider-native tools do not get this option appended; they are handled by their own provider-native contract.
- If fine-grained tool input streaming is re-enabled later, the provider capability
  contract must be added first, turned on by a provider/baseURL/model allowlist or explicit config, and tests must cover proxy-rejected fields,
  invalid partial JSON, max_tokens interruption and stream recovery.
- Even though Anthropic eager input streaming is not actively requested by default, the adapter must still be able to consume any
  `tool-input-start/delta/end` already returned by the provider, following
  the assembler rules of `streaming-tool-execution-and-recovery.md` to synthesize the unique
  `tool_call`. Whether the `eager_input_streaming` request field is sent is still decided by the provider
  capability gate.

## Observability and error boundary

The compatibility layer does not swallow HTTP errors, provider business errors or stream transport errors. It only rewrites specific content blocks in an SSE / JSON response that has already been
established successfully: rewriting server built-in tools into MCP blocks, removing unpaired
bare `tool_result` and duplicate rendering copies, or projecting the signature already present in a thinking start into a
standard signature delta the AI SDK can read; it does not generate, validate or modify signature content.
Upstream JSON business errors are still detected by the existing provider business error fetch.

## Test coverage

Tests need to cover:

- An unpaired bare `tool_result` block and the stop of the same index are filtered.
- A `server_tool_use` the SDK does not recognize and a paired bare `tool_result` are rewritten as `mcp_tool_use` /
  `mcp_tool_result`; the markdown copy is removed only after structural confirmation, and unconfirmed bold body text is kept.
- Ordinary text/thinking and `server_tool_use` events the SDK recognizes are kept.
- When a thinking signature appears only in `content_block_start`, one is synthesized, at the same index, before the
  `content_block_stop`, as a `signature_delta`, and the relative order of the original start, thinking delta
  and stop stays unchanged.
- When a native `signature_delta` already exists at the same index, none is synthesized, and the native signature and event order are kept as is.
- When an SSE frame spans transport chunks, with a CRLF frame separator and a missing blank line on the last frame, the
  unique signature event is still synthesized before stop, and the existing framing is kept.
- A new `message_start` clears the pending signature state of an unclosed block, and does not add the
  signature of the previous message to the next message.
- The empty-string `signature` and `redactedData` of a non-streaming JSON thinking are still treated as existing metadata,
  and are not wrongly deleted by the unsigned-thinking compatibility cleanup.
- Legal typed results, for example `web_search_tool_result`, are not wrongly deleted.
- A non-streaming JSON response gets the same structural rewrite; a response that is neither SSE nor JSON is not rewritten.
- Non-JSON SSE frames pass through as is.
- The Anthropic client-side function tool request options explicitly include
  `providerOptions.anthropic.eagerInputStreaming = false`, so that no
  `eager_input_streaming` request field is produced.
