# Streaming Tool Input Backpressure

## Background

The Spark Protocol already splits the tool-parameter stream into `tool_input_start` / `tool_input_delta` / `tool_input_end`, the basic capability for streaming function calls. The two-task incident on 2026-06-13 showed that renderer CPU saturation was not agent compute overload, but the UI re-parsing the accumulated `rawInput` into a full preview on every `tool_input_delta`, writing it into the task message store, and triggering a React render.

The typical case is a ~36KB `Write` input split into 785 deltas. The real network delta content is small, but the UI scans an ever-longer accumulated string on every delta, producing near O(n^2) parse and render cost. Background tasks write the store at the same frequency, and two concurrent tasks stack up on the main renderer.

## Goals

- Keep streaming function calls: the active task still sees tool cards and parameter previews as soon as possible.
- Non-active tasks no longer materialize every tool-parameter delta into the message tree.
- Large `Write` / `Edit` inputs no longer get fully parsed and fully written to the store on every delta.
- When switching back to a running background task, continue with the already accumulated tool-input buffer, never losing the first half of the parameters.
- Tool status events no longer write the same input into the UI store repeatedly across queued/started/closed/committed.
- Do not change the delivery-semantics boundary of desktop `desktop-continuous` or mobile `web-remote-replayable`.

## Design

### Active Live

The active task keeps consuming the full continuous stream, but tool-parameter previews need a budget:

- `tool_input_start` creates the tool card immediately.
- The first `tool_input_delta` previews immediately, for quickly recognizing tool shapes like `Write` / `Edit` / `Bash`.
- Later `Write` / `Edit` deltas preview only on a 1000ms budget based on `SessionEvent.timestamp`, with the interim suffix merged into one update; accumulated byte growth must not bypass this time budget.
- Other tools keep the existing time/byte budgets; command-parameter feedback must not slow down just because file tools are throttled.
- `tool_input_end` only updates the tool card status as a lightweight boundary and no longer parses the full raw input; when the final `tool_call` carries the complete input it materializes once, avoiding back-to-back duplicate parsing of a large JSON across end/call.
- Preview events' `raw` keeps only `streamingRawInputLength` and does not write the full `streamingRawInput` into the message store.

### Background Summary

A non-active task's background monitor uses the summary profile:

- `tool_input_start` may create a lightweight tool card, so the background task still looks like it is progressing.
- `tool_input_delta` only goes into the projection state's tombstone buffer, never writing the message store or triggering a React render.
- The tombstone buffer records `rawInput`, `deltaCount`, the latest preview position, and the full-input status.
- `tool_input_end` is still delivered immediately as a lightweight status; the final `tool_call`, tool result, permission, elicitation, and task terminal are also still delivered immediately.
- When switching back to active, the foreground subscription inherits the background projection state, so the next delta/end/tool_call can materialize with the full accumulated buffer.

### Tool Input Dedup

In the tool status stream, the same tool call's input may appear repeatedly in `tool_call_closed`, `scheduled`, `tool_queued`, `tool_started`, `tool_result_committed`, and similar events. The UI projection maintains tool-input-materialized state:

- On first seeing the complete input, emit `tool_call` and cache it.
- Later status events carrying the same input only emit `tool_call_update`, without the input.
- The duplicate raw payload drops the complete input, keeping only `inputOmitted: true` and `inputRef: "tool_call"` for debugging.

### Protocol Payload Backpressure

The Spark Protocol boundary also needs to avoid repeated full payloads:

- Consecutive `model.streaming:tool_input_delta` are merged into larger diff packets at the protocol server boundary; the first delta flushes immediately, later ones flush by the existing event-timestamp budget or a deterministic byte budget, and any pending batch must also flush before any non-delta control event arrives. The UI-visible projection of `Write` / `Edit` converges to 1000ms again at ProductProjection / the compatibility projection and cannot be bypassed by the protocol byte threshold.
- Consecutive `model.streaming:text_delta` / `reasoning_delta` are also merged at the same protocol boundary. The first delta flushes immediately to preserve the feel that "the model has started outputting"; later ones flush by the event-timestamp budget and deterministic byte budget, avoiding waking the renderer tens of thousands of times when a provider chunks the thinking stream into 1-5 character packets, while never letting the user feel the body text stopped streaming.
- `streaming_tool_ledger_updated` is the runtime replay ledger, used only by the agent reducer to restore running state, and is no longer mapped to the app `session.updated`.
- After `model.streaming:tool_call` has delivered the complete input, `tool.updated:scheduled` for the same `toolCallId` no longer carries the input again.
- The scheduled tombstone keeps `inputOmitted: true`, `inputRef: "model_stream"`, and `inputByteLength`, so logs can confirm the omission behavior.
- If scheduled appears before `tool_call`, or there is no provably delivered complete input, the protocol still keeps the original input, to avoid breaking recovery.

## Boundaries

- The renderer projection/store, the services compatibility task projection, and the Spark Protocol payload all participate in throttling/dedup; the runtime's internal eventStore still keeps the full ledger.
- desktop continuous still subscribes with `deliveryKind: "desktop-continuous"`; only the deterministic projection throttles the UI-visible input updates of `Write` / `Edit`.
- Protocol coalescing still keeps diff semantics, merging only the `delta` fields of adjacent `tool_input_delta` / `text_delta` / `reasoning_delta`, never putting the accumulated full input back into a delta event; batch boundaries are decided only by first-packet eagerness, the event-timestamp budget, the byte budget, and event order. The time budget must be based on `SessionEvent.timestamp`, not a live timer, so live and replay share the same `afterSeq` recovery boundary.
- web remote replayable's snapshot/gap recovery semantics are unchanged; if a future change pushes the background summary down to the service layer, it must explicitly carry `clientMode` / `deliveryKind`.
- Permission requests, user input requests, task completion/failure, and stream gap snapshots must not be throttled.

## Acceptance

- With two concurrent tasks and a large Write input, peak renderer CPU is significantly lower than before the optimization, no longer pegged at 100% for long stretches.
- In a CDP profile, `streaming-tool-input-preview.ts` is no longer the main hotspot on every delta.
- The active task sees the `Write` / `Edit` tool card and the first parameter segment immediately; during the run, expensive previews materialize at most once per second, and the finish shows the precise final state immediately.
- `+N/-N` jumps atomically to that sample's real statistics at every sampling point, never catching up line by line with `requestAnimationFrame`.
- After switching back, a background task can display the complete tool input.
- The final snapshot agrees with the message tool card input/result.
- `pnpm lint` and `pnpm typecheck` pass.
