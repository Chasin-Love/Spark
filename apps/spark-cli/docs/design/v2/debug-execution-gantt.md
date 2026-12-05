# Debug Execution Gantt

The raw `timeline` of `debug` is good for keeping the factual order, but cannot express concurrent execution. Operations such as tool call, model request and permission may overlap, so the debug UI needs to restore the trace into duration segments and show them with a Gantt chart.

## Goals

- Add `spans[]` to `GET /api/traces/:traceId`, dedicated to expressing durable execution segments.
- `timeline[]` keeps the raw events, logs and SQLite message/part, shown in reverse chronological order, without truncation.
- `spans[]` is for concurrency visualization, describing turn, model, tool, permission, subagent, network, storage and log by `startAt`, `endAt`, lane and status.
- The UI renders the Gantt chart with the mature open-source library `vis-timeline`, supporting horizontal zoom, scrolling, grouping by lane and clicking to see span details.
- Network capture records can be converted into `network` lane spans and shown together with the runtime spans under the same `traceId`.

## Non-goals

- The Gantt chart does not replace the raw timeline; the original text of events is still based on the timeline and payload details.
- Real concurrency that was not observed is not inferred. A record without `startAt` cannot generate a span.
- Network spans are not kept long term. Network spans come from the debug server's real-time in-memory request list.

## Span Contract

```ts
type TraceSpanLane =
  | "turn"
  | "model"
  | "tool"
  | "network"
  | "permission"
  | "storage"
  | "subagent"
  | "event"
  | "log";

type TraceSpanStatus = "running" | "ok" | "error" | "cancelled" | "unknown";

interface TraceSpan {
  id: string;
  traceId?: string;
  sessionId?: string;
  turnId?: string;
  spanId?: string;
  parentSpanId?: string;
  toolCallId?: string;
  lane: TraceSpanLane;
  label: string;
  source: "log" | "eventlog" | "sqlite" | "network";
  startAt: string;
  endAt?: string;
  status: TraceSpanStatus;
  summary?: string;
  payload?: unknown;
}
```

A missing `endAt` means no end event has been observed yet. The frontend may render it as a running/unknown state, but must not write the current time back into the API result.

## Event Pairing Rules

- `turn_started` -> `turn_complete` / `turn_error`, paired by `sessionId + turnId`.
- `model_request` -> `model_complete` / `model_error`, paired preferably by `modelRequestId/requestId/id`, falling back to `sessionId + turnId` when missing.
- `tool_call_started` -> `tool_call_result` / `tool_call_error`, paired preferably by `toolCallId`.
- `permission_requested` -> `permission_resolved` / `permission_denied`, paired preferably by `permissionId/requestId`, falling back to `toolCallId` when missing.
- `subagent_spawned` -> `subagent_stopped`, paired preferably by `subagentId/subagentSessionId/childSessionId`.
- A structured log with `durationMs` can generate a span in `log` or a more specific lane, with `startAt = timestamp - durationMs` and `endAt = timestamp`.

## UI

- The top provides three view entries: `Trace`, `Gantt`, `Network requests`.
- With no hash route it enters `Gantt` by default, because it is the main view for debugging the execution process.
- The filter bar keeps only the project select and the Trace select; each option of the Trace select shows both the `traceId` and the first user message.
- The `Gantt` page uses the current `traceId` and merges the API `spans[]` with the network request spans of the same trace.
- The `Network requests` page provides an independent list, trace filtering, proxy status and one-click copying of environment variables.
- The visible content of a Gantt bar stays compact, showing only the operation name, status and duration; `traceId`, `turnId`, `toolCallId`, `spanId` and the full payload stay in the tooltip and the detail panel, to keep bars from turning into large log text.
- A Gantt range bar must have a UI-only minimum visible width. A millisecond-level tool call still keeps its real `startAt`/`endAt`, tooltip and detail duration, but the bar on the canvas gives at least a clickable area, so that a fast execution segment is not squashed into a vertical line.
- The Gantt toolbar must provide an in-window fullscreen toggle. This toggle only makes the Gantt panel cover the current browser window and does not call the browser Fullscreen API; Esc and the same button should both exit it, and after switching the timeline width and height must be refitted. In fullscreen mode the detail panel has a fixed height and the remaining space goes to the timeline; timeline items should be laid out close to the top, to avoid a large blank area above caused by bottom orientation after enlarging.
- Clicking a `traceId` in a network request should switch to the corresponding trace; clicking a Gantt span should show source, status, duration, trace/session/turn/tool identifiers and payload.

## Test Coverage

- The analyzer can turn overlapping tool calls into two overlappable `tool` spans.
- The analyzer can turn model request and turn events into spans of different lanes.
- When an end event is not paired, a span with `startAt` is still returned, with status `unknown`.
- The frontend typecheck covers the `vis-timeline` data mapping, network request span merging and the new `TraceDetailResponse.spans` contract.
- The frontend unit tests cover the minimum bar width style of range items, ensuring that a quickly completed tool span is not a line that is hard to click.
