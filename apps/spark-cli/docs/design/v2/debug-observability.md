# Debug Observability App

`debug` is a development-only side-channel observation project, built with React, Vite and Hono. It does not enter the agent runtime and does not change the prompt, session, tool, model adapter or cache policy; it only reads the logs the agent has already persisted or explicitly exported, the SQLite session data and the session event JSONL.

## Goals

- Link, by `traceId`, the session, turn, model request, tool call, permission, subagent and error events involved in one top-level task.
- Express concurrent execution segments within the same trace with a Gantt chart, to avoid misreading tool calls, model requests and network requests as strictly serial.
- Visualize the composition of the provider-visible context, showing at least the character count, estimated token count and share of the system prompt, skills, tools and other sections.
- Show the overall prompt cache hit situation, including cache read/write tokens, the estimated hit rate, and the hit/miss status of observable text fragments.
- Show network requests in real time through a local debug HTTP(S) proxy, attributing them as far as possible by `traceId`, `sessionId`, `turnId` and `spanId`.
- When side-channel data is insufficient, explicitly mark the observation gaps, and tell agent runtime developers which events or artifacts need to be added.

## Non-goals

- Not enabled for production users, and does not pursue high concurrency, low latency or long-term storage efficiency.
- Does not modify the agent execution path, and does not obtain implicit data by monkey patching or hooking the provider SDK; the network proxy observes traffic only when the developer explicitly points the proxy environment variables of the process under test at the debug app.
- Does not save the full prompt to a new persistent location by default; if the source data originally had no full content, the debug UI can only show metadata and gaps.

## Data Sources

### Structured log JSONL

By default it reads `{home}/.spark/cli/log/*.jsonl`, and a custom `logDir` can also be passed through the UI/API. Logs are used for indexing:

- `traceId`、`sessionId`、`turnId`、`spanId`、`parentSpanId`、`toolCallId`
- `event`、`module`、`message`、`status`、`durationMs`
- The safe metadata in `context`, for example the section names, character counts and token counts recorded by `Context built`

When the logger recognizes the development environment's default debug, the runtime writes a debug-level log with `event: "context.built"`, containing the `name`, `source`, `chars`, `tokens`, `preview` and `content` of the context sections. This is the development-time observability path; at the default non-debug log level the full section content is not written. The log level is not configured through `SPARK_LOG_LEVEL`; when these snapshots are needed, rerun the CLI under test in the dev run form.

Before each model request, the runtime also writes `event: "context_usage_snapshot"` at debug level. It is not a stable public API but a development-time JSONL observation event, used by the debug app to show context occupancy. Consumers that need a stable interface (such as extension plugins) use the query methods of [Context composition](model/context-composition.md); both come from the same breakdown. The snapshot contains at least:

- `categories[]`: occupancy grouped by system prompt, meta user context, skills, tool prompt, tool schemas and messages.
- `categoryBreakdown[]`: the default log records only the contributor count and Top contributors of each group; a section contributor records `name`, `source`, `injectionTarget`, `cacheHint`, a tool contributor records tool name/server/readOnly/sideEffectScope, a skill contributor records skill name/source/scope/path, and a message role contributor records role/count. This field is used to answer "who contributes most of the context each round", and must not write the full prompt/message/tool schema text, nor list all contributors without a limit.
- `mcpToolCount`, `systemToolCount`, `skillCount`, `systemPromptSectionCount`: the default log records the counts, to help judge whether the number of tools/skills/sections is abnormal.
- `messageBreakdown`: message occupancy split by role.
- `tokenMethod`, `confidence`, `tokenizer`: the source note of each token count. The current version uses the local estimate `forge.estimateTokens.v1`, so `tokenMethod` is `estimated`; when provider token count is connected later it can write `provider_count`.

The full `mcpTools[]`, `systemTools[]`, `skills[]`, `systemPromptSections[]` and the full contributor detail belong to an explicit diagnostic mode or a dedicated debug artifact; the default daily log keeps only the compact snapshot. This way "which category grew" and "who the Top contributor is" can still be located from the default log, but all tool/skill/section detail is not written to disk repeatedly before every model request.

Logs go through a redactor by default, so the debug UI should not assume it can get the full tool input/output or the provider response.

### SQLite session DB

By default it opens `{home}/.spark/cli/db/db.sqlite` read-only, and a custom `dbPath` can also be passed through the UI/API. SQLite is used to show persisted state such as session, message, part and todo.

The message/part records in the current DB are not guaranteed to carry `traceId`. The debug app may merge them into the same view when the `sessionId` is known, but must mark them as a `session-only` source and must not pass them off as full trace evidence.

### Session event JSONL

The debug app supports reading a session event JSONL file or directory explicitly passed in by the user. This source is the side-channel format best suited to trace visualization, and the minimal event fields follow `docs/design/v2/logging.md`:

- `id` or `eventId`
- `sessionId`
- `turnId`
- `traceId`
- `sequenceNumber`
- `timestamp` / `occurredAt` / `recordedAt`
- `type`
- `payload`

If `model_request.payload.messages` contains a system message, the debug app can show the full context text and infer the share by section. If there is only `Context built` metadata, it can only show section names and counts.

If there is only SQLite `step-finish.tokens.input`, the debug app can show a low-confidence fallback named `Model input (SQLite aggregate)`, letting the developer see that this round really had provider input tokens; this fallback must not be passed off as system prompt, skills, tools or message blocks.

### Network capture proxy

The debug server starts a local HTTP(S) MITM proxy by default, with the contract in `docs/design/v2/network-capture-debug.md`. This data source is a development-time real-time in-memory view, is not written to the session DB, and does not replace runtime events. It is associated with a trace through the `x-forge-trace-id` header or the trace query parameter; a request with no attribution field must be shown as unattributed.

## Hono API

All APIs are read-only interfaces.

### `GET /api/traces`

Query：

- `logDir?: string`
- `dbPath?: string`
- `eventPath?: string`

Returns:

- Status, path, record count and warnings of the available data sources
- Recent trace list: summary of the first user message, `traceId`, associated sessions, event count, log count, first/last time, cache token totals

### `GET /api/traces/:traceId`

Query：

- `sessionId?: string`
- `logDir?: string`
- `dbPath?: string`
- `eventPath?: string`

Returns:

- Merged timeline: logs, session events, SQLite messages/parts
- Execution spans: durable turn, model, tool, permission, subagent and log segments, with the contract in `docs/design/v2/debug-execution-gantt.md`
- context snapshots: generated per model request or context built log
- cache reports: summarized per model complete, turn complete and assistant step-finish
- developer requests: questions the current data sources cannot answer and the runtime events suggested to be added

### `GET /api/observations/events`

Query is the same as `GET /api/traces`:

- `logDir?: string`
- `dbPath?: string`
- `eventPath?: string`

Returns `text/event-stream`, for the UI to update the trace list, trace detail and Gantt chart in real time. The event stream only sends lightweight change notifications and does not send the full timeline/context/cache payload directly; after receiving `change` the frontend must re-fetch the data under the current filter through the existing read-only API.

Events:

- `hello`: returns the currently observed source fingerprints and the server check interval when the connection is established.
- `change`: sent when the fingerprint of any observed source changes, containing `revision`, `changedAt`, `changedSources[]` and the full `sources[]`.
- `source-error`: sends a structured error when checking an observed source fails; the UI should show it as a recoverable state and wait for the browser to reconnect automatically or for the next event.

The server can implement change detection with a file system watcher or mtime/size fingerprint polling; this is a debug-only side-channel capability and must not affect the agent runtime main path. SQLite needs to observe the main DB, `-wal` and `-shm` companion files together, to avoid the UI not updating in WAL mode; `-shm` is a shared-memory index and readers may also update its mtime, so change judgment uses only its existence and size as signals, and the actual content refresh relies on the fingerprints of the main DB and `-wal`.

### `GET /api/network/status`

Returns the running status of the debug network proxy, the certificate path and copyable environment variables.

### `GET /api/network/requests`

Returns recent network requests, which can be filtered by `traceId`.

### `GET /api/network/events`

Returns the SSE real-time event stream of the network capture, for incremental UI list updates.

## UI Views

- Trace selector: the filter bar keeps only two selects; the first selects the project and the second selects the Trace; Trace options must show both the `traceId` and the summary of the first user message.
- Realtime status: the UI connects to `/api/observations/events` by default, and after an observed source changes it automatically refreshes the trace list, the current trace detail and the Gantt chart; the manual refresh button is kept as a recovery means.
- Timeline: shows turn, model, tool, permission, subagent, log and DB message/part by time. The `summary` and the expandable `payload` of timeline entries must keep the full content provided by the observed source, with no character-count truncation; the UI may control layout through wrapping, scrolling or folding, but must not replace the content with an elided preview.
- Gantt: shows execution segments within the same trace by lane; runtime spans come from `spans[]`, and network requests are converted by `NetworkRequestRecord` into the `network` lane and merged with the same `traceId`.
- Context panel: shows the tokens and character counts of system/skills/tools/other with horizontal share bars and a list; observable text can be expanded.
- Cache panel: shows cache read/write tokens, the estimated hit rate, attributable text fragments and the reasons for what cannot be attributed.
- Gaps panel: shows the development needs for the agent runtime, to ease adding observation events next.
- Network page: independently shows proxy status, certificate location, the environment variables needed to start the CLI under test, and a real-time HTTP(S) request list; the currently selected `traceId` highlights matching requests, and requests can also be filtered by trace within the page. Request rows use a fixed height, and the main URL and error message are single-line ellipsized, to avoid the list height jumping when real-time requests come in.

## Cache Attribution Rules

If the session event has both:

- `model_request.payload.messages`
- The later `model_complete.payload.usage.cacheReadTokens`
- Or `turn_complete.payload.cacheStats.cachedMessages`

the debug app can mark the prefix of the provider-visible messages as `hit` and the rest as `miss`. This is only an explainable estimate based on runtime cache stats, and does not mean the provider returned per-fragment hit details.

If there is only SQLite `step-finish.tokens.cache` or model usage tokens, only a token-level hit rate can be shown, and `limitations[]` explains that a per-text cache report is missing; a fabricated `unknown` message segment must not be generated.

## Observation Events the Agent Developers Need to Add

### `context_snapshot`

Before each model request output a read-only artifact or session event:

- `traceId`、`sessionId`、`turnId`、`modelRequestId`
- `sections[]`: `id`, `name`, `source`, `chars`, `tokens`, `contentHash`, `preview`, optional `artifactRef`
- `messages[]`: the provider-visible message's `role`, `chars`, `tokens`, `contentHash`, section reference
- `toolSchemaSetHash`

### `prompt_cache_report`

After the model response output:

- `traceId`、`sessionId`、`turnId`、`modelRequestId`
- `usage`: input/output/total/cacheRead/cacheWrite/reasoning token
- `segments[]`: `messageIndex`、`role`、`source`、`contentHash`、`tokens`、`cacheStatus` (`hit` / `miss` / `unknown`)、`reason`

### `session_event_jsonl_sink`

Provide a development-time config or CLI argument to append session events to a JSONL file. This capability must go through the existing event sink / storage port, and business modules must not write files directly.

### `http_trace_headers`

The HTTP adapter should write the top-level trace of the current execution context into the outbound request header:

- `x-forge-trace-id`

This header is the main basis for the debug proxy to attribute network requests. Fine-grained diagnostic information such as `sessionId`, `turnId`, `spanId`, `parentSpanId` and `modelRequestId` must not be sent as `x-forge-*` HTTP headers, and should be merged through runtime events/logs and the same `traceId`. The adapter should not generate a new trace ad hoc when there is no execution context.

## Test Coverage

- The JSONL parser can skip bad lines and return a warning.
- Trace merging can sort the logs and events of the same `traceId` into a stable timeline.
- The context analyzer can infer the `skills`, `tools` and `system_prompt` shares from a full system prompt.
- The cache analyzer can mark a prefix hit when `cachedMessages` exists, and report text attribution unavailable when there is only token usage.
- API tests use temporary fixture files and do not depend on real user logs or the DB.
- observation events can send `change` over SSE when a JSONL/SQLite source fingerprint changes, and the frontend automatically re-fetches data after receiving it.
- network capture can start a local HTTP proxy, redact sensitive headers, filter by `traceId`, and expose real-time requests through API/SSE.
