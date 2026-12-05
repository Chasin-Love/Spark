# Debug Network Capture

`debug` provides a development-time local network capture capability, used to link the provider, MCP, plugin and other external HTTP(S) requests of the Jcode/ZCode CLI with `traceId`. This capability belongs only to the debug app and does not enter the default execution path of the production CLI.

## Goals

- When the debug server starts, it starts by default an HTTP(S) MITM proxy bound to the local loopback address.
- Use the mature library `http-mitm-proxy` for the base capabilities of HTTP proxy, HTTPS CONNECT, per-domain certificate generation and WebSocket proxying.
- Provide a local certificate container directory in the repo to hold the CA certificate and private key generated on this machine, but the generated files are not committed by default.
- The UI shows recent network requests live, including method, URL, status code, duration, request/response byte counts, errors and attributable trace.
- The UI shows the request list on a separate network requests page, and converts attributable requests into `network` lane spans of the Gantt chart.
- The API and UI give the explicit environment variables that can be used directly to start Jcode/ZCode: `SPARK_HTTP_PROXY`, `SPARK_AGENT_CA_CERT`, and the UI provides a one-click copyable shell snippet.

## Non-goals

- No system-level global proxy installation, and no change to the operating system trust chain.
- Do not keep the full request body, response body or sensitive headers for long.
- No guarantee to capture network traffic that does not follow proxy environment variables, certificate pinning, native sockets, HTTP/3/QUIC, or that bypasses Node/adapter.
- Business modules do not read the debug proxy state directly; if the runtime needs to pass trace through, it must inject a header through the HTTP adapter contract.

## Certificate container

Default container directory:

```text
packages/debug/certs/network-ca/
```

`http-mitm-proxy` maintains in this directory:

- `certs/ca.pem`: the local CA certificate that needs to be imported into the local trust chain or explicitly exposed to the Spark runtime through `SPARK_AGENT_CA_CERT`.
- `keys/ca.private.key`: the local CA private key, used only to generate site certificates on the current development machine, and must be excluded by `.gitignore`.
- `keys/ca.public.key`: the local CA public key, which likewise does not need to be committed.

To change the certificate, delete `packages/debug/certs/network-ca/` and restart the debug server to regenerate it. This directory is the local state container of the debug app and does not take part in release artifacts.

## Startup and configuration

The debug server enables the network proxy by default, listening by default on:

```text
127.0.0.1:4184
```

The supported debug app environment variables are as follows, all affecting only the debug server:

- `SPARK_DEBUG_NETWORK_CAPTURE=0|false|off`: turn off the default network proxy.
- `SPARK_DEBUG_NETWORK_HOST`: the proxy listen host, default `127.0.0.1`. Unless a remote machine explicitly needs to connect, do not bind a public address.
- `SPARK_DEBUG_NETWORK_PORT`: the proxy listen port, default `4184`.
- `SPARK_DEBUG_NETWORK_CA_DIR`: the certificate container directory, default `packages/debug/certs/network-ca/`.
- `SPARK_DEBUG_NETWORK_MAX_ENTRIES`: the number of recent requests kept in memory, default `300`.

When starting Jcode/ZCode, use the explicit environment variables returned by the API, for example:

```sh
SPARK_HTTP_PROXY=http://127.0.0.1:4184 \
SPARK_AGENT_CA_CERT=/absolute/path/to/packages/debug/certs/network-ca/certs/ca.pem \
pnpm --filter @spark/cli dev
```

The Spark runtime filters the standard proxy/certificate variables in the user's shell; the debug app only provides `SPARK_HTTP_PROXY` and `SPARK_AGENT_CA_CERT` as the explicit entry for model/provider capture. Ordinary user variables such as `http_proxy` are sealed and then restored only to Bash/tool/MCP stdio child processes, so during development, to capture model traffic use the `ZCODE_*` variables here, and if you only want user commands/curl/git to go through the local proxy you can keep using the standard proxy variables.

The UI must render these variables as a copyable startup environment snippet on the network requests page, and support at least:

- POSIX shell：`export NAME='value'`
- PowerShell：`$env:NAME = 'value'`
- Windows cmd：`set "NAME=value"`

The copy action only writes to the browser clipboard, and does not automatically modify the user's shell, system environment variables or the debug server process environment.

## Trace attribution

The proxy extracts attribution information from the request header and query:

- `x-zcode-trace-id`、`x-trace-id`、`traceparent`
- `traceId`, `trace_id` in the query

The HTTP adapter should write the `traceId` of the current `ExecutionContext` into the `x-zcode-trace-id` header. Fine-grained diagnostic information such as `sessionId`, `turnId`, `spanId`, `parentSpanId` and `modelRequestId` is kept only in runtime events and logs, and is not sent as outbound network headers. The proxy only reads this attribution information, does not generate a new runtime trace, and does not pass off unattributed requests as attributed.

## API contract

### `GET /api/network/status`

Returns the proxy status, port, certificate path, copyable environment variables, recent request capacity and recent errors.

### `GET /api/network/requests`

Query：

- `traceId?: string`
- `limit?: number`

Returns recent requests, in reverse time order. When `traceId` is present only matching requests are returned.

### `GET /api/network/events`

Server-Sent Events. When the connection is established it first sends `status` and `snapshot`, and then sends live:

- `status`: the proxy started, stopped or failed.
- `request`: a network request that was added or updated.
- `reset`: the request buffer was cleared.

## Gantt chart integration

The frontend can convert a `NetworkRequestRecord` into a `TraceSpan`:

- `id = "network:" + request.id`
- `lane = "network"`
- `source = "network"`
- `startAt = request.startedAt`
- `endAt = request.completedAt`
- `status = pending -> running, complete -> ok, error -> error`
- `traceId` follows the proxy attribution field; `sessionId`, `turnId`, `spanId`, if they need to be shown, should be obtained by merging from the runtime event/log side

Unattributed requests can appear only on the separate network requests page; when the user views a trace in the Gantt chart, only network requests whose `traceId` matches are merged, to avoid wrongly linking traffic of other processes into the current trace.

## Data security

By default only a redacted copy of the headers and the byte counts are kept, and the body is not kept. The values of the following headers must be displayed as `[redacted]`:

- `authorization`
- `proxy-authorization`
- `cookie`
- `set-cookie`
- `x-api-key`
- `api-key`
- `openai-api-key`

## Test coverage

- The API returns a stable disabled status when the proxy is not enabled.
- The proxy store can keep the recent requests by capacity and filter by `traceId`.
- Header/query trace attribution can recognize `x-zcode-*` and query parameters.
- The HTTP proxy smoke test uses a temporary local upstream and a temporary certificate directory, and does not depend on the real external network or user certificates.
