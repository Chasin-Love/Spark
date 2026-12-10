# App network request Request ID header

## Background

App-side external business APIs already converge on `ApiClient`, and error diagnosis reads the backend response's
`x-request-id` / `x-trace-id` / `x-span-id`. But outbound requests carry no stable request-level ID,
so production troubleshooting can only rely on backend-generated IDs, unable to tie local logs, packet captures and server entry logs together up front.

## Goals

- App-originated external business HTTP requests carry `x-request-id` by default.
- The `x-request-id` value is a UUID string, generated once per HTTP request.
- When the caller already passed `x-request-id` / `X-Request-Id` explicitly it must be kept, avoiding overwriting an existing business-side trace ID.
- `NodeApiClient` uniformly covers the OAuth, model provider, usage, repo snapshot/wiki and other `ApiClient` paths.
- The feedback API, still having a custom upload implementation, must also cover plain API requests, attachment init/complete, single-shot upload and log chunk upload requests.

## Non-goals

- No new protocol fields, no change to `@spark/protocol`.
- This header is not added to WebSocket, RPC, IPC, SSH or browser local resource reads.
- The header is not force-injected into arbitrary third-party bot providers, MCP URL probes or user-configured webhook URLs, avoiding breaking third-party compatibility or CORS.
- `x-request-id` is not written to production info logs; only the header key may be logged, so high-frequency requests never flood the logs.

## Design

The service layer gains one shared helper:

1. Use `Headers` to normalize caller-passed headers, tolerating plain objects, arrays and `Headers` instances.
2. With no existing `x-request-id`, call `createUuid()` to generate a UUID and write lowercase `x-request-id`.
3. If the caller already passed a same-named header, keep its value.

`NodeApiClient.request()` calls the helper uniformly after endpoint rewrite and Spark source header merging.
This way, whether the target is the default endpoint, a test endpoint or a plain external API, a request-level ID is present,
while the source header override rules stay unchanged.

`FeedbackHttpClient`'s plain `fetch` requests, `http/https.request` single-shot uploads and log chunk PUTs
also share the same helper. Each chunk/attempt of a log chunk upload is an independent HTTP request, so each generates
its own `x-request-id`, letting the backend locate the single failed request.

## Verification

- `NodeApiClient` unit tests cover default `x-request-id` generation, keeping an explicitly passed request id, and an external abort not affecting header generation.
- The endpoint rewrite unit test covers Spark endpoint source headers coexisting with `x-request-id`, and plain external requests carrying the header too.
- `FeedbackHttpClient` unit tests cover plain feedback API, log chunk PUT and single-shot attachment PUT all carrying `x-request-id`.
- After completion run targeted vitest, plus `pnpm typecheck` and `pnpm lint` per repo requirements.
