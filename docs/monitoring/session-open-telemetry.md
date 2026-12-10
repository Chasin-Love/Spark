# Session First-Open ARMS Instrumentation

## Goals

Record the key durations from the desktop Renderer acquiring an existing session at the pane, to the first authoritative snapshot being rendered and ready for input, distinguishing the Renderer, Window Host, CLI runtime and historical-session restore stages. The current implementation takes pane acquire as the Renderer's observable start; the user's raw mouse event has not yet entered this unified chain.

This plan only adds two ARMS Custom Events:

- `perf_ui_session_open_start`: reported once when the logical open starts, serving as the denominator for samples with no result (crash, protocol disconnect, permanently stuck).
- `perf_ui_session_open_result`: reported once when it ends in success, failure or timeout, with `value` as `total_ms`.

No separate ARMS event is sent per stage. Stage durations are computed locally in each process with a monotonic clock, carrying CLI/Host timing via the ACK of `v4/conversation/subscribe`; the Renderer aggregates them in the result event.

## Product Boundary

- Only Desktop `desktop-continuous` installs the real ARMS reporter; Web/mobile `web-remote-replayable` do not send ARMS.
- Only measure the process of an already-existing session being opened by user navigation, restore or split view. Empty-draft first-send session creation, draft-prewarm
  session promotion, and successful pending `createSession` recovery all count as "creating a new Task" and must not send
  `perf_ui_session_open_start/result`. Only when a new Task has left the current pane and is explicitly opened again does it enter this metric as an existing
  session.
- Only measure one user logical open; subscribe retry, same-sub recovery or duplicate frames before and after the ACK are not counted as new opens.
- `open_kind` distinguishes `cold`, `warm`, `keep_warm`: only a `cold` open that creates a new projection store and initiates this subscribe carries Host/CLI/Renderer first-frame stage timing; `warm` and `keep_warm` reuse an existing projection store and still record this `total_ms` and paint timing, but must not reuse the previous subscribe's stage durations.
- Session content, workspace path/identity, prompt, tool input/output, MCP server names and Skill body must not enter ARMS.
- `MCP` startup is parallel runtime work; MCP connection time is not added to the session first-screen total; the wait for MCP's first model request has its own existing model-request observation.
- `content_settled` (history backfill, plan directory, lazy-loaded resources done) is not this metric's endpoint; this metric's endpoint is that the current store has entered `live`, the target session's first snapshot has painted and the Composer is interactive. A leftover snapshot during reconnect cannot end this open on its own.

## Time Boundaries

```text
R0 pane acquire
  -> R1 acquire / subscribe initiated
  -> Host prepare
  -> CLI process bootstrap (new process only)
  -> CLI session restore / context / history / V4 projection
  -> initial frame ready / transport
  -> Renderer snapshot apply
  -> React commit
  -> paint + main-thread yield
R8 interactive_ready
```

`total_ms = R8 - R0`. Absolute times of different processes are never subtracted directly across processes; Host/CLI each compute their duration, and the Renderer computes the perceptible duration from pane acquire.

## ARMS Events

### `perf_ui_session_open_start`

`group=ui_perf`，`value=1`。properties：

| Field             | Value                                           |
| ----------------- | ----------------------------------------------- |
| `session_open_id` | Opaque correlation ID of this logical open      |
| `session_id`      | Current session ID, following the existing talk/session correlation policy |
| `open_trigger`    | Low-cardinality buckets such as sidebar/search/deeplink/reload |
| `open_kind`       | `cold` / `warm` / `keep_warm`                   |
| `client_mode`     | `desktop-continuous`                            |

### `perf_ui_session_open_result`

`group=ui_perf`, `value=total_ms`. Besides the start event's fields, properties allow:

| Field                                               | Meaning                                                                                                    |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `status`                                            | `success` / `failed` / `timeout`                                                                           |
| `error_phase` / `error_code`                        | Failure stage and structured reason code                                                                   |
| `total_ms`                                          | pane acquire → interactive_ready                                                                           |
| `renderer_prepare_ms`                               | click → subscribe initiated                                                                                |
| `host_prepare_ms`                                   | Host receives request → CLI subscribe request sent                                                         |
| `provider_registry_sync_ms`                         | Historical field name; currently records how long Host waits for this Environment's Provider Registry readiness, and does not mean cross-Environment sync |
| `task_meta_read_ms`                                 | Time for Host to read session/task metadata                                                                |
| `cli_request_ms`                                    | Host initiates CLI subscribe request → receives CLI ACK                                                    |
| `cli_bootstrap_ms`                                  | New CLI process start → Protocol ready; empty for a reused process                                         |
| `cli_session_restore_ms`                            | CLI receives conversation subscribe → initial projection ready                                             |
| `initial_frame_encode_ms`                           | CLI builds first-frame wire projection → physical wire encoding done                                       |
| `initial_frame_transport_ms`                        | initial frame ready → Renderer fully received                                                              |
| `renderer_snapshot_apply_ms`                        | frame received → ProjectionStore apply done                                                                |
| `react_render_ms`                                   | snapshot apply → React commit                                                                              |
| `paint_to_interactive_ms`                           | React commit → main thread yields after paint                                                              |
| `cli_process_state`                                 | `spawned` / `reused`                                                                                       |
| `session_runtime_state`                             | `cold` / `warm`                                                                                            |
| `attempt_count`                                     | subscribe/retry count                                                                                      |
| `persisted_message_count`                           | Historical message count, count only with no body                                                          |
| `snapshot_row_count`                                | First-screen projection row count                                                                          |
| `snapshot_bytes`                                    | First-frame size                                                                                           |
| `plugin_count` / `skill_count` / `mcp_server_count` | Low-cardinality counts                                                                                     |

These stages overlap in parallel, and the stage fields in properties are not required to simply sum to `total_ms`; the dashboard takes `total_ms` as primary and uses the stage fields for attribution.

## CLI/Host Internal Timing

`openTiming` may only appear in the `v4/conversation/subscribe` ACK, never in sessions-index, workspace-config, resync or conversation snapshot:

- Host: `hostPrepareMs`, `providerRegistrySyncMs`, `taskMetaReadMs`, `cliRequestMs`; all of these timings now map to snake_case fields of the final ARMS result.
- CLI: `cliBootstrapMs` (new process), `cliSessionRestoreMs`, `initialFrameEncodeMs`; all of these timings now map to snake_case fields of the final ARMS result.
- Renderer: `rendererPrepareMs`, `initialFrameTransportMs`, `rendererSnapshotApplyMs` are computed by the Renderer's local monotonic clock, `reactRenderMs` is computed from snapshot apply to React commit, then mapped to the ARMS result.
- CLI also returns `sessionRuntimeState` and `snapshotRowCount`; `cliProcessState` is filled in by Host based on whether the runtime was reused.
- Finer `plugin/skill/memory/history` stages are not sent to ARMS one by one; if core stages are abnormal online, do a second layer of diagnosis through existing CLI/Host debug/trace, avoiding amplifying each session into many events.

Skill discovery may read each `SKILL.md` to parse metadata, but does not load the Skill body into model context at session open. MCP connections may start in parallel after the runtime is constructed, and only the first model turn waits for tool registration.

## Dedup, Failure and Sampling

- `session_open_id` is generated in the Renderer and runs through this logical open; retry/recovery reuse the same ID.
- Both start/result events are fire-and-forget through the ARMS observation side path and do not block UI or protocol.
- Desktop start/result are reported 100%; no per-stage events are added, and nothing is reported at the stream/delta level.
- Calls exceeding the session-open watchdog report `status=timeout`; when a process crash or window destruction leaves no result, the start/result gap can be used to estimate unfinished samples.
- Detailed `plugin/skill/memory/history/projection` sub-stages only enter the existing CLI/Host structured debug/trace and are not high-frequency ARMS events.
