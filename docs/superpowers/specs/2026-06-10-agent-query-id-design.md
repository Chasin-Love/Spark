# Agent Query ID design

## Background

`sessionId` identifies a whole session, `traceId` identifies the technical observability chain, and `inputId` mainly serves UI stop, queueing and terminal-state collection. Model requests still lack a user-semantic attribution field: from the moment one real user input is consumed until the next real user input is consumed, every model request in between should belong to the same query.

## Goals

- Add `queryId`, representing the lifecycle of "one real user input".
- Normal prompts, queued prompt drains and turn steers must all carry a queryId.
- Multiple model requests triggered by one user input, follow-up tool loop requests and stream retries all keep reusing the same queryId.
- The model adapter layer writes `x-query-id` into `generateText` and `streamText` request headers.
- When an old call has no queryId, the agent side falls back to `inputId`, so historical clients never lose main-path attribution.

## Non-goals

- `queryId` does not replace `traceId`, `sessionId` or `inputId`.
- It does not change the `inputId` semantics of UI terminal-state collection, stop routing and task owner commands.
- No fake user queries are forged for pure auxiliary requests. Auxiliary model requests like titling, compaction and the goal verifier only inherit the queryId on an existing traceContext; without a real user query it may be empty.

## Semantics

One real user input creates one queryId:

```text
user message/query A
  -> model request 1, x-query-id=A
  -> tool calls
  -> tool results
  -> model request 2, x-query-id=A
  -> retry/recovery request, x-query-id=A
until next consumed user message/query B
```

A steer is a new real user input. It does not modify a running model request; it injects a new user message after a tool result and before the next model request. Each steer must own its own queryId.

## Propagation rules

- The UI creates `inputId` and `queryId` together when creating a normal input.
- A renderer-local queued prompt saves its queryId, reusing the original queryId when actually drained.
- The web remote replayable host command queue saves its queryId, and the owner host reuses the original queryId when actually sending.
- The `session/send` and `session/steer` protocol parameters gain an optional `queryId`, which main-path calls must pass.
- The agent runtime writes the queryId when `executeTurn` creates the turn traceContext.
- `steerTurn` saves the queryId to the pending input; on drain it switches the next model request's traceContext to that queryId.
- The model adapter reads the queryId from the request traceContext/metadata and writes `x-query-id`.

## Compatibility

The protocol field stays optional because old clients, auxiliary requests and historical test paths may temporarily have no queryId. Compatibility strategy:

- `session/send`：`queryId ?? inputId`。
- `session/steer`：`queryId ?? inputId`。
- adapter: write `x-query-id` only when the status context carries a queryId.

## Edge Cases

- Several steers arriving in a row: each steer is an independent query; they must not merge into one queryId.
- A steer already drained: the queryId has entered a model request and cannot be withdrawn under "revoke pending input" semantics.
- A steer still in the pending queue: a withdrawal protocol keyed by `pendingInputId/queryId` may be added later.
- No user message may sit between a tool call and its tool result; a steer may only be injected after a tool result and before the next model request.
