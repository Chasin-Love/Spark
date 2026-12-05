# Streaming Tool Input Preview

## Background

Some models emit tool parameters as a streaming function call before the thinking or body ends. For example, `Write`
first produces `tool_input_start`, then keeps emitting `tool_input_delta`, and only finally yields the complete
`tool_call`. If the app/agent protocol only passes through body and reasoning deltas, the UI stays at "thinking",
and the file tool call suddenly appears after the model turn ends.

## Goal

- the agent exposes the tool call placeholder to the app as early as possible when the model parameter stream appears.
- the UI shows a pending tool card during the parameter stream, and uses the existing file-change card to show the file path and per-second sampled line count.
- Side-effect tools still only execute in the tool execution phase after the model turn ends; the parameter preview must not trigger file writes.
- the desktop `desktop-continuous` main chain stays realtime; web remote `web-remote-replayable`
  keeps replayable snapshot/event seq as the recovery boundary.

## Protocol

`@spark/protocol` gains the `model.streaming` session event. Currently only these
model streaming kinds are exposed to the app:

- `text_delta`
- `reasoning_delta`
- `tool_input_start`
- `tool_input_delta`
- `tool_input_end`
- `tool_call`

`tool_input_delta` is merged into larger text chunks at the agent runtime layer before entering the protocol,
avoiding hundreds of tiny stdio packets per second for a large-file `Write` parameter. The final tool execution result still follows the
tool execution phase events.

v4 sessions no longer expose this event group directly to the renderer, instead projecting it in the CLI `ProductProjection` into
`ToolCallRow`：

```text
model tool_input_*
  -> core ModelStreaming
  -> v4 ProductProjection
       row.appended(toolCall, inputStreaming)
       row.delta(inputText)           [Write/Edit at most once per second, except the first and final packets]
       row.upserted(input,inputText)  [recoverable in both continuous/replayable]
  -> UI v4 adapter
       buildZCodeStreamingToolInputPreview(inputText)
  -> ToolCallBlocks
       Write/Edit path, content and line count refresh at the same sampling point
```

delivery profile boundaries:

- `desktop-continuous` keeps `row.delta(inputText)`, for realtime tool-parameter preview in an active desktop session.
- `web-remote-replayable` filters `row.delta(inputText)`, recovering only through the final `row.upserted`
  or snapshot the complete `input` / `inputText`.
- Because replayable filters input stream deltas, every tool-input finalization event must be carried in the unfilterable
  `row.upserted` with the complete `inputText`, or phone remote-control recovery will lack the tool-input terminal state.

### Write/Edit One-Second Sampling

The accumulated parameters of `Write` / `Edit` trigger partial-JSON recovery, diff computation and React updates. When the model outputs fast,
materializing every delta has no readable benefit, so the desktop continuous file-tool preview uses deterministic
one-second sampling; other tools keep the existing incremental cadence.

```text
tool_input_start ───────────────> create the pending tool card immediately
first tool_input_delta ─────────> publish immediately, showing path/tool shape as early as possible
later delta (< 1000ms since last) ─> only append to the projection buffer
first delta reaching 1000ms ─────> merge the pending suffix, publish one row.delta
end / call / scheduled / cancel ─> flush immediately or finalize with the complete input
```

- The time budget uses `SessionEvent.timestamp`, not a renderer timer; the same event ledger produces the same projection in live and
  replay.
- The sampling unit is the whole file-tool preview: path, content, inline diff and `+N/-N` update at the same sampling point,
  not chasing separately.
- The first delta does not wait one second. Terminal boundaries like normal finalization, scheduling and cancel do not wait one second either, and must not lose an
  unpublished suffix.
- Sampling only reduces preview projection count, and does not change the tool-parameter ledger, permission checks or tool execution timing.
- The `+N` of a `Write` streaming preview is the logical line count of the currently recovered `content`; for `Edit` it is the
  line-level LCS result of `old_string` and the current partial `new_string`, so it may grow or shrink during streaming, and only the final
  completed file diff is the actual change fact.

## UI Projection

The legacy service adapter projects the tool-parameter events in `model.streaming` into the existing
`tool_call` / `tool_call_update`：

- `tool_input_start` creates a pending tool card.
- `tool_input_delta` accumulates JSON parameter fragments, best-effort parsing common fields like `file_path` and `content`.
- `tool_input_end` keeps the last parameter preview.
- `tool_call` overwrites the preview input with the complete input, but stays pending until the real
  `tool.updated` execution event arrives.

If the scheduled event of a later `tool.updated` uses the same `toolCallId` as the preview tool,
the UI must update the existing tool card instead of appending a duplicate card.

The v4 renderer side keeps reusing the same tool cards. `ToolCallRow.input` is the final structured input;
when it is absent and `inputText` is still partial JSON, the adapter uses
`buildZCodeStreamingToolInputPreview` to best-effort extract fields like `file_path`, `content`,
`new_string`, `old_string` and `command`. An empty preview is not shown as Parameters;
raw metadata only keeps the input length and completeness, without copying the full streaming raw input.

## Execution Boundaries

The streaming parameter preview does not change tool scheduling rules. Read-only and concurrency-safe tools like `Read` may still go through the existing
streaming tool coordinator; side-effecting or approval-requiring tools like `Write`, `Edit` and `Bash`
never execute during the parameter stream. File persistence, permission requests and failure/success states all keep coming from tool execution
phase `tool.updated` events.
