# Logging and Trace

Spark's logs are not a collection of debug output, but the observability contract of the agent runtime. All session, turn, message, model request, tool call, permission, storage operation and external I/O must belong under the same top-level `traceId`, and restore the call chain through `spanId` / `parentSpanId`.

## Goals

- Create a stable `traceId` for each top-level task, covering the whole session's task chain by default.
- Create its own span for each turn, model request, tool call, permission and adapter I/O.
- A session event is the recoverable source of truth, a structured log is the diagnostic index, and a trace span is the timing and call chain.
- Logs by default do not save secrets, tokens, the full prompt, full tool input/output or private content.
- Both core and adapters receive an explicit `ExecutionContext` / `TraceContext` and must not generate an unrelated trace midway.

## Three Output Layers

### Session Event

The append-only session event records recoverable state, including user messages, model results, tool lifecycle, permission lifecycle, compact boundary and errors. An event must contain:

- `eventId`
- `sessionId`
- `turnId`
- `traceId`
- `sequenceNumber`
- `timestamp`
- `type`
- `payload`

### Structured Log

Logs are used for troubleshooting and audit indexing, written to JSONL by default. The minimal fields of each line:

- `timestamp`
- `level`
- `event`
- `message`
- `module`
- `traceId`
- `spanId`
- `parentSpanId`
- `sessionId`
- `turnId`
- `toolCallId`
- `durationMs`
- `status`
- `error`

The log payload must first go through a redactor. Default sensitive keys include `apiKey`, `token`, `authorization`, `cookie`, `password`, `secret`, `credential`.

An error log must keep a diagnosable cause chain. For any error written through `logger.error(message, error, context)`, the `error` field in the JSONL must contain at least the outer error's `name`, `message`, stable `code` / `type` (if present), and recursively record a summary of the same kind for `cause`. The structured `context` on the error object must also go into the log and pass through the redactor. `turn.failed` must not leave only `UNKNOWN_ERROR`; the original failure reason, such as a provider missing an API key, an illegal model request, a permission denial or a tool execution failure, must be locatable directly from the log without querying session storage again.

User interfaces such as the CLI/TUI must also be aware of deep system state: when the entry layer shows an error, wait, retry, permission, model, tool or I/O state, it should preferably show a stable status code, an actionable summary and a safe cause chain summary, rather than only the outermost wrapper error. A user-visible summary must be assessed for privacy and secret leakage risk, and the full payload still goes only to controlled logs or the debug path.

### Conversation Command Audit Index

The renderer log is not the source of truth for conversation operations in production. A low-frequency, user-initiated
V4 conversation command that changes session history must, after the Agent server completes the command side effect, write one `info` structured log,
so the default production JSONL can directly locate the operation, while avoiding dependence on whether client logging is enabled. Such a log proves that the
server has completed the corresponding command, which is not equivalent to proving the user triggered it through a specific button or keyboard entry.

- `conversation.command.edit_user_query.completed`: recorded only after the conversation rewind has been committed and the edited
  canonical intent has been accepted. Fields include at least `traceId`, `sessionId`, `commandId`,
  `clientId`、`targetRowId`、`targetEntityId`、`workspaceMode`、`intentKind`、
  `attachmentCount` and `status=completed`.
- `conversation.command.fork_assistant.completed`: recorded only after the stable fork is complete and the child session id is obtained.
  Fields include at least `traceId`, `parentSessionId`, `childSessionId`, `commandId`,
  `clientId`、`targetRowId`、`targetEntityId`、`targetBoundaryMessageId`、
  `revisionAtDecision` and `status=completed`.

The above logs must not record `newText`, the original query, the goal objective, attachment content or other full user input.
The rejected/failed result of the same command continues to be expressed by the command ACK and the unified error log, and a failed request must not
be mis-recorded as completed. edit/fork are low-frequency user lifecycle operations, and their daily count in production is far below message flow events,
so `info` is used rather than `debug`.

### Model Stream Diagnostics

Both `generateText()` and `streamText()` must record locatable model SDK diagnostic logs. `model.sdk.generate.completed` is already used for the non-streaming completion path. Besides `model.sdk.stream.completed`, the streaming path must also record `model.sdk.stream.failed` when the stream iteration throws, with the same level of diagnostic fields as the completion log:

- `chunkCounts`
- `errorChunkCount`
- `lastChunkType`
- `finishReason`
- `rawFinishReason`
- `textDeltaChars`
- `reasoningDeltaChars`
- `toolCallCount`
- `usage`
- `error` (on failure)
- `errorAfterFinish` (`true` if the error was thrown only after `finish` / `message_stop`)

The goal of this kind of log is not to change the control flow, but to expose separately the tail fault of "the response was complete but `ECONNRESET` / `aborted` appeared again when the connection was closing", to ease reproducing and judging whether it is a provider stream cut, a proxy reset, or the client misreading an extra error after completion.

### Trace Span

A span represents one timeable operation. Minimal fields:

- `traceId`
- `spanId`
- `parentSpanId`
- `name`
- `startedAt`
- `endedAt`
- `status`
- `attributes`
- `error`

P0 only requires local memory and logs to be usable; the OpenTelemetry exporter, metrics and external collector go to a later telemetry phase.

## Startup Timing Logs

Startup timing belongs to structured logs and does not enter session events, to avoid writing diagnostic noise into recoverable session facts. All startup logs must use the existing logger/redactor and carry a chainable `traceId`, `sessionId` (if already present), `module`, `event`, `stage`, `durationMs`, `status` and `context.totalDurationMs`.

`durationMs` is the duration of the current stage; `context.totalDurationMs` is the cumulative time from the start of that startup flow to the current log. Timing uses a monotonic clock, and a log failure must not affect the startup flow.

App-server process startup records at least:

- `app_server.startup.started`: entry starts.
- `app_server.startup.config.completed`: config loading is complete.
- `app_server.startup.session_store.completed`: the session store has been opened.
- `app_server.startup.connection.completed`: the Spark app-server connection has been established.
- `app_server.startup.completed` / `app_server.startup.failed`: total startup duration.

Spark app-server `session/new` records at least:

- `app_server.session.new.started`: the new session request is received and the session trace is created.
- `app_server.session.new.validate.completed`: request constraint validation such as cwd, MCP server and additional directories is complete.
- `app_server.session.new.config.completed`: initial mode, model and thought level resolution is complete.
- `app_server.session.new.app.completed`: Spark app/runtime creation is complete.
- `app_server.session.new.record.completed`: Spark app-server session record registration is complete.
- `app_server.session.new.commands.completed`: the available commands notification has been sent.
- `app_server.session.new.completed` / `app_server.session.new.failed`: total new session duration.

`createSparkApp()` must also record the `bootstrap.app.startup.*` stages, covering config, runtime config, storage, MCP adapter, runtime construction and total duration. When the app-server creates an app it must pass the same `traceContext` and `loggerFactory` into `createSparkApp()`, so that `app_server.session.new.*` and `bootstrap.app.startup.*` can be associated by the same `traceId/sessionId`.

## Layering Constraints

- `contracts` only defines `Logger`, `LoggerFactory`, `TraceContext`, `ExecutionContext`, `Span`, schema and port.
- `adapters` implement file logging, console sink, redaction, directory resolution and a future exporter.
- `bootstrap` creates the logger factory and the root trace context and injects them into the runtime.
- `core` only records domain events and calls the logger/tracer ports, and does not read environment variables, the file system or the console directly.
- CLI/TUI/SDK are responsible for showing the `traceId` and do not concatenate the underlying log format directly.

## Environment Variables

All first-party environment variables use the `ZCODE_` prefix:

- `SPARK_LOG_DIR`: overrides the default log directory.
- `SPARK_LOG_CONSOLE`: when `1`, also writes diagnostic logs to stderr.

Log level is not configured via environment variables. Callers can pass a logger `minLevel` explicitly or adjust the level through the logger factory runtime interface; when not passed explicitly, development defaults to `debug` so local debug apps can see `context.built` and `context_usage_snapshot`, and normal runs default to `info`. Development is detected via `SPARK_RUNTIME_ENV=development` or a local source/tsx CLI entry; `SPARK_RUNTIME_ENV=production` and `SPARK_RUNTIME_ENV=test` explicitly use the normal defaults. `NODE_ENV` does not participate in Spark runtime detection, so user shell or package-manager variables cannot affect agent behavior. `SPARK_LOG_LEVEL` is not part of the supported environment-variable surface and must be ignored when set.

The default log directory comes from cross-platform directory resolution; the first version may use `{home}/.spark/cli/log`. The default log filename is `zcode-YYYY-MM-DD.jsonl`, where the date is the machine's local calendar day, not the UTC date; otherwise positive timezones such as Beijing time would write logs into the previous day's file when started after local midnight, making startup-time debugging misread it as missing logs.

## Log retention and automatic cleanup

By default only the structured log files of the most recent 7 local calendar days are kept. Cleanup targets only `zcode-YYYY-MM-DD.jsonl` files matching the default log naming contract; other files, subdirectories, artifacts, session events, SQLite DBs and debug output must never be deleted by the log cleanup task.

Log cleanup is not a startup gate and must not add user-perceived startup latency. After `createSparkApp()` and the Spark app-server agent finish starting, the logging adapter schedules one cleanup in the background with a 60-second delay; it does not run immediately before config loading, SQLite migration, runtime construction or Spark Protocol connection. Short-lived commands may skip this cleanup round because the process exits.

Cleanup boundaries are judged by the local date in the filename, not mtime. With local date `2026-05-08` as an example, logs from `2026-05-02` through `2026-05-08` are kept and matching logs from `2026-05-01` and earlier are deleted. A missing log directory, concurrent deletion, permission errors or a single-file deletion failure must not affect the agent main flow; failures only write a structured warn containing the directory, filename, retentionDays, cutoffDate and a safe error summary.

This capability adds no environment variables. If retention days or delay configuration is ever opened up in the future, this spec must first define the config layers, priority, error behavior and test coverage; capabilities expressible via config file, CLI argument or session config should preferably not become `ZCODE_` environment variables.

## Default log payload boundary

`{home}/.spark/cli/log/zcode-YYYY-MM-DD.jsonl` is the default locating log. Its goal is to answer "which session/turn/trace/protocol seq/event type had a problem at what time", not to store complete protocol messages, model streaming content or tool input/output mirrors. Default logs may record indexes, states, counts, durations, byte counts, key lists and short summaries; high-frequency paths must never write complete `protocolMessage`, complete stream deltas, complete tool input/result, complete stdout/stderr tails or complete request/response headers.

High-frequency events must be written in summarized form:

- `event_store.appended` does not write default logs per event for `model_streaming`, `tool_call_progress`, `streaming_tool_ledger_updated`, `model_network_status` and other events at or near message-stream frequency; they are aggregated per session/turn/event type into `event_store.appended.summary`, recording `firstSessionEventSequenceNumber`, `lastSessionEventSequenceNumber`, `eventCount`, `payloadBytes`, `payloadKinds`, `firstEventId`, `lastEventId` and the flush reason.
- Spark Protocol `session/event` send logs keep `deliveryKind`, `protocolSeq`, `eventId`, `protocolEventType`, `payloadKind`, `sessionEventType` and the source event sequence; by default only `protocolMessageBytes`, `protocolPayloadBytes`, `payloadKeys` and `payloadSummary` are recorded, never the complete `protocolMessage`.
- context usage writes a compact snapshot by default: total token/char, categories, message breakdown, per-category contributor counts and Top contributors. Complete `mcpTools`, `systemTools`, `skills`, `systemPromptSections` and full contributor details belong only to explicit diagnostic logs and do not enter the default daily log.
- `zcode_protocol.process.memory_sample` reuses the 60s sampling cadence of `process/resourceSample` to write process memory samples (`rssKb` / `heapUsedKb` / `heapTotalKb` / `externalKb` / `arrayBuffersKb` plus counters such as resident sessions and event store row counts), but only writes when heapUsed changed more than 5% since the last write, any counter changed, or a full 5 minutes elapsed since the last write; see the repo-root `docs/monitoring/memory-diagnostics-log.md` for gating and field definitions. Samples contain no session id, path or any content.

Error and warning logs may keep more context than debug indexes, but must still obey size caps and sensitive-information redaction: by default prefer locating fields such as `errorMessage`, `code`, `statusCode`, `requestId`, `toolCallId`, `payloadBytes`, `tailBytes`, `outputPath`; raw content may only appear in bounded tails or diagnostic artifacts.

## Runtime propagation

1. The CLI or SDK generates a root `TraceContext` when creating the app.
2. `AgentRuntime.executeTurn()` creates the turn span and passes the same `traceId` to the event store, model adapter, tool executor and permission service.
3. model/tool/permission only create child spans, never a new root trace.
4. adapter I/O must receive the current context, and logs record the same `traceId` and the current `spanId`.
5. Outbound network adapters must propagate the current `traceId` into request headers; model requests send `x-request-id`, `x-zcode-trace-id`, `x-zcode-session-type`, `x-query-id` (when a query exists) and `x-session-id` (when a session exists). `x-zcode-session-type` may only be `main`, `subagent`, `side_chat` or `other`, used only for statistics and diagnostics. Fine-grained diagnostics such as `turnId`, `spanId` and `parentSpanId` stay in status events, session events, trace spans and structured logs, and never enter provider-visible HTTP headers.
6. Error wrapping must preserve the cause and use structured error fields in logs and session events.

`cause` recording should have a depth limit and handle circular references; logging failures must not affect the main flow. Logs may keep error messages and stable diagnostic fields, but must never record secret values, complete prompts, complete provider response bodies or unredacted headers.

## Acceptance

- Session events produced by the same prompt use the same `traceId`.
- The `traceId` a tool handler receives matches its owning turn.
- Outbound model HTTP request headers contain the same `x-request-id` and `x-zcode-trace-id` as the model status event, plus the `x-zcode-session-type` resolved from the call source.
- CLI `--json` output contains `traceId`.
- Log files are JSONL with sensitive fields redacted.
- `turn.failed` logs contain the outer runtime error plus the original `cause`'s `name`, `message`, `code` / `type` and redacted `context`, so common failure causes can be located without querying SQLite.
- When the TUI catches a turn failure it shows a safe cause-chain summary so the user can directly see deep failure states such as `provider_not_configured`.
- Logger file write failures do not affect the agent main flow.
- Spark app-server `session/new` logs cover the validate/config/create app/register/notify commands/total phases, each phase log containing a non-negative `durationMs` and the same `traceId/sessionId`.
- Log filenames use the local calendar day; `2026-05-05 02:46 +0800` must be written to `zcode-2026-05-05.jsonl` and must not fall into the previous day's file because UTC is still `2026-05-04`.
- Log retention cleanup is scheduled after startup completes, delayed 60 seconds by default, keeping at most the most recent 7 local calendar days of `zcode-YYYY-MM-DD.jsonl`, and cleanup failure does not affect the CLI/TUI/Spark app-server main flow.

## Message first-response attribution facts

TurnStarted may carry `isFirstMessage`: read from the persistent session_input of the current `queueItemId` (inputId when there is no intent);
the admission sequence starts at 0 and is not reset by cancellation or dequeue. Only the first admitted input whose
run turnNumber is 0 is confirmed as the first; it is omitted when old sessions lack complete admission history, without affecting execution.
V4 keeps the original turn.started field set and additionally sends a separate turn.admission notification carrying this flag and
the original intent.admittedDelivery mapping; guide keeps unknown sendMode. Model request usage reuses
model.request.metrics, keeps the missing/0 and cacheTokens fallback, and does not change the strict format of usage.delta.
For the full semantics on the consumer side and the six completion properties see
[conversation telemetry spec](../../../../../docs/monitoring/conversation-telemetry-v4.md#message-first-response-attribution2026-11-10).
