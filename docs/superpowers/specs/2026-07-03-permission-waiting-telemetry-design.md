# Permission Waiting Telemetry Design

## Change Summary

Restore the permission wait timing of `message_completion.waiting_ms`, and add to the existing
`agent_step` a `waiting_ms` with the same definition. Permission waiting is attributed to the
`tool_call` that triggered the authorization; no `permission_wait` step is added, and the semantics of `agent_step_cnt` and
`loop_index` do not change.

## Metric Definitions

### `message_completion`

- `duration_ms = max(finishedAt - sendTime, 0)`。
- `duration_ms` is the wall-clock time of the whole message turn, including model, tools and waiting for user authorization.
- `waiting_ms` is the accumulated value of all permission wait intervals in this turn.
- When several `tool_call`s in the same turn need authorization, they are accumulated segment by segment:

```text
message_completion.waiting_ms = Σ permissionWaitDuration
```

### `agent_step`

- Keep the existing three step kinds `reasoning`, `tool_call`, `generation`.
- All steps report `waiting_ms`, fixed at `"0"` for non-`tool_call`.
- `tool_call.duration_ms` stays the wall-clock time from tool start to tool close, including permission waiting.
- `tool_call.waiting_ms` accumulates only the permission waiting attributed to the current tool call:

```text
tool_call.waiting_ms = Σ max(permissionWaitEndAt - permissionRequestedAt, 0)
```

- `waiting_ms` is not subtracted from `duration_ms`. When pure execution time is needed, the consumer computes it:

```text
execution_ms = max(duration_ms - waiting_ms, 0)
```

## State Model

`messageTelemetry` remains the single state owner of the UI telemetry lifecycle.

- The active prompt stores permission wait intervals indexed by `requestId`.
- Each interval contains at least `requestedAt` and the attributed `toolCallId`.
- An active `tool_call` step stores its own accumulated `waitingMs`.
- For intervals already closed but whose tool step has not appeared yet, staged by `toolCallId`:
  `waitingMs` and `earliestRequestedAt`, waiting for a later tool event to backfill.
- The prompt stores the whole-turn accumulated `waitingMs`, used for `message_completion`.

`toolCallId` is read first from the raw permission payload; when it cannot be obtained, the protocol's current
`requestId` is used as a fallback match. When no active tool can be matched, the waiting still counts into
`message_completion`, but is not wrongly attributed to other tool steps.

## Event Handling

### Permission Request

On receiving `permission_request`:

1. Register only when the current prompt is already active.
2. Idempotent by `requestId`; repeated stream/replay does not reset `requestedAt`.
3. Record the matching `toolCallId` for step attribution.

### Permission Response

Both of the following entries may close an interval, and rely on `requestId` idempotent de-duplication:

- The current client successfully submits the permission response;
- The stream receives `permission_response`, including a response completed by another client.

After closing, the interval duration is added to the prompt. If the matching `tool_call` already exists, it is also added to the step;
if the tool step has not appeared yet, it is written to a pending attribution aggregated by `toolCallId`, and then the open interval of that
`requestId` is deleted. This keeps request-level idempotency and does not lose tool attribution on out-of-order responses.

### Tool or Task Termination

- When the matching `tool_call` closes, the still-open wait intervals attributed to that tool are first closed at the tool termination time.
- When a terminal `tool_call_update` lacks a preceding `tool_call`, the fallback step must absorb the closed
  and still-open wait attribution of that tool; its `startedAt` must not be later than the earliest permission request, and must guarantee
  `duration_ms >= waiting_ms`。
- When message terminal states such as `task_complete`, `task_error` and user stop arrive, all still-open wait intervals are closed at the
  message termination time.
- Therefore when the user stops the task without authorizing, `permission_request → finishedAt` still counts into
  `tool_call.waiting_ms` and `message_completion.waiting_ms`.

## Multi-Client and Duplicate Event Boundaries

- Desktop `desktop-continuous` and phone `web-remote-replayable` use the same telemetry
  aggregation definition, and do not change their respective message recovery protocols.
- When replayable replay or foreground/background listeners see the same request or response repeatedly, the start must not be reset or accumulated twice.
- After the phone completes authorization, the `permission_response` received by the desktop observer can close normally.
- This change does not modify the business responsibilities of relay, main, host or the Spark protocol.

## Validation and Tests

Unit tests must cover:

| Case | Scenario | Assertion |
| --- | --- | --- |
| PW01 | A single tool requests and completes one authorization | `waiting_ms` of tool and completion are the same; `duration_ms` at both levels includes the wait |
| PW02 | Several tools in one message turn each wait for authorization | completion equals the sum of each tool `waiting_ms` |
| PW03 | The same tool requests authorization several times in a row | tool and completion both accumulate all intervals |
| PW04 | User stops/task terminates while permission is unanswered | the open interval is counted to the termination time |
| PW05 | request/response delivered repeatedly | start not reset, waiting not accumulated twice |
| PW06 | Another client responds to the permission | the stream response can close the wait |
| PW07 | permission cannot be matched to an active tool | completion counts the wait, other tool steps are not polluted |
| PW08 | reasoning/generation step | `waiting_ms="0"` |
| PW09 | permission request → response → terminal tool update, preceding tool call missing | the fallback tool step backfills the closed wait, and `duration_ms >= waiting_ms` |
| PW10 | permission request → terminal tool update, preceding tool call missing | the open wait is closed at terminal and attributed to the fallback tool step, and `duration_ms >= waiting_ms` |

Regression assertions for `duration_ms`:

- `message_completion.duration_ms` always equals `max(finishedAt - sendTime, 0)`;
- `agent_step.duration_ms` always equals `max(stepFinishedAt - stepStartedAt, 0)`;
- Adding `waiting_ms` does not change the two formulas above.

After implementation, run the relevant unit tests, and what the repo mandates:

```bash
pnpm typecheck
pnpm lint
```

## Non-Goals

- No new `permission_wait` agent step.
- No change to `agent_step_cnt`, `loop_index` or existing step types.
- Elicitation / AskUserQuestion waiting is not counted in this `waiting_ms`.
- No change to the server-side telemetry storage structure or external dashboard computation.
