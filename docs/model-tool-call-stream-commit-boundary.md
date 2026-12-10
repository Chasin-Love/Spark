# Model Tool Call Streaming Commit Boundary

## Background

Model providers split tool arguments into multiple deltas. An argument prefix that has not finished may already be valid JSON,
for example receiving `{}` first and still appending fields afterwards. So "currently parseable by `JSON.parse`" only describes syntax state,
and cannot be the basis for considering a tool call complete or executing it.

Currently pinned dependencies are `ai@6.0.193`, `@ai-sdk/anthropic@3.0.81`,
`@ai-sdk/openai@3.0.65` and `@ai-sdk/openai-compatible@2.0.60`. On the plain
agent-tool path reachable in Spark today, the provider adapter enqueues
`tool-input-end` and the final `tool-call` in order inside the same local transform / flush; the two become adjacent local events in the AI SDK full stream,
with no further read of the provider network stream in between.

Each provider's completion timing is still adapted by the AI SDK:

- Anthropic Messages：`content_block_stop`；
- OpenAI Responses: tool output item / arguments done;
- OpenAI-compatible Chat Completions：response stream `flush()`。

## Behavior Spec

Spark no longer synthesizes an executable call from deltas. In a plain main request, the relationship among streaming display, retry buffering and final execution input is:

```text
Provider SSE
    │
    ▼
AI SDK
    ├─ tool-input-start / delta / end
    └─ final tool-call(input)
                    │
                    ▼
Spark retry-safe buffer
    ├─ start / delta / end ───────────────→ display only, waiting for the final call
    │
    └─ final tool-call
            │
            ├─ strictly normalize the final input
            └─ flush start / delta / end / tool_call once
                                          │
                                          ▼
                                    Core scheduling and execution
```

- Do not synthesize `tool_input_end` or `tool_call` just because the accumulated arguments parse with `JSON.parse` for the first time.
- In a plain main request, `tool-input-start`, `tool-input-delta` and `tool-input-end` are a retry-safe prelude before the final
  call; deltas are only for display, never the source of final execution arguments.
- A call that already has `tool-input-start` keeps the existing end gate: when `tool-input-end` is missing,
  the final call cannot stand in for the end event and is not published or cached.
- Execution arguments come only from the AI SDK final `tool-call.input`. This preserves provider initial arguments that appear only in the final input and never in
  deltas.
- After the final `tool-call` arrives, the Adapter strictly normalizes once and flushes the previously buffered events as the existing retry boundary.
- When a network failure happens before the final call, keep using the existing Adapter retry: drop the current attempt's display prefix,
  never guess arguments from deltas.
- An atomic `tool-call` without start/delta is treated directly as a final call.
- Duplicate final calls with the same id are published only once.
- `tool-input-start.providerExecuted` is only kept as existing metadata compatibility: when the final call provides it explicitly the final wins;
  when the final omits it, the start value is backfilled; this adds no new commit, retry or execution semantics.
- For strict normalization of malformed/null and the `{}` recovery rule see
  [Model Tool Call Validation](./model-tool-call-validation.md)。

In the current SDK, end/call are adjacent events produced by the same local transform; Spark consumes this pair within the same attempt,
and keeps using the existing Adapter retry, Core recovery and Compact strategies.

## Multi-provider Timing

```text
Anthropic content_block_stop ──────┐
OpenAI Responses item done ────────┼─→ AI SDK tool-input-end
OpenAI-compatible stream flush ────┘             │
                                                 └─→ final tool-call
                                                          │
                                                          ▼
                                              Spark strictly normalizes and publishes
```

Anthropic and OpenAI Responses keep their own per-call completion timing. The OpenAI-compatible Chat Completions
protocol has no standard per-call done; the current adapter ends still-accumulating tool arguments when the response stream flushes.
Spark uniformly consumes AI SDK events and no longer designs its own provider capability checks or inspects `finish_reason` / `[DONE]`.

Compact keeps using the existing raw provider boundary to decide SSE/fallback retry boundaries and does not adopt the plain main request's
prelude classification; but it likewise never synthesizes a call from deltas and executes only with the final `tool-call.input`. Core
stream recovery, provider-executed ownership and request cancellation behavior are unchanged.

## Acceptance Criteria

- No `tool_call` is generated when an argument prefix first becomes parseable.
- When a retryable network error happens after `start/delta` and before the final call, the Adapter can start the next attempt.
- When streaming input has started but `tool-input-end` is missing, no `tool_call` is published.
- When the final call immediately follows `tool-input-end`, it is published once in `start/delta/end/tool_call` order.
- Even when a delta is already parseable JSON containing only partial fields, the published input must come completely from the final
  `tool-call.input`, preserving provider initial input that exists only in the final call.
- Malformed/null input in the final call does not interrupt the model request; the exact recovery behavior is covered by the validation spec.
- Atomic final calls use the same normalization path.
- Plain requests and Compact no longer synthesize calls early on "first JSON parseable"; other Compact behavior stays as-is.
