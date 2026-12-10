# Windows CUA Helper Two-Phase Readiness

## Goal

Windows named pipes have no Unix socket `.pending -> final` atomic handoff semantics. So on Helper cold start, the Host needs a fully auth-bound transport tuple before feature initialization completes, letting the Agent start the `forge-cua` MCP immediately; while the feature layer is still initializing, tool calls get a retryable `broker_unavailable` response from the broker to signal warming-up.

## States and timing

```text
Host                         Helper                         Agent / MCP
 |                            |                               |
 | fork(socket, token)       |                               |
 |--------------------------->| bind + authenticate           |
 |                            |-- transport_ready ----------->|
 |<---------------------------|                               |
 | publish socket/token       | load native + build backend  |
 |--------------------------->|                               |
 |                            |-- ready + broker_info ------->|
 |<---------------------------|                               |
 |                            |                               | tool call
 |                            |<------------------------------|
 |                            | warming_up => broker_unavailable
 |                            |------------------------------>|
```

`transport_ready` only means the named pipe is bound by the current child process and bearer-token auth is configured; it does not mean UIA, screenshot or input capability is ready; `ready` still means a full health probe succeeded. When an old Helper only sends `ready`, the Host treats it as transport ready too, staying backward compatible.

## Constraints

- The Host only accepts the exact child PID it forked and the pipe name it minted, and publishes the tuple to the Agent only after receiving `transport_ready`.
- Windows does not reuse an old pipe and does not fake an atomic switch by closing and rebinding; when the Helper fails or exits, the published tuple enters the existing recovery/recycle barrier.
- The Agent's MCP process stays alive; `broker_unavailable` is only for warm-up retries of unsent requests; action requests still follow delivery-state and never auto-replay possibly-sent side effects.
- A full `ready`/health failure still takes the original cleanup path; the plan only eliminates stranded Agents caused by the 1-second window during normal cold start.
