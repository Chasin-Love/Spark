# message_completion provider_name

## Background

`message_completion` used to report only `model_provider`. With custom providers that field is usually an internal provider id or uuid, so analysis by real request domain was not directly possible.

## Approach

- Keep `model_provider` for compatibility with the existing data warehouse metrics.
- Add `provider_name`, currently the provider endpoint's hostname; only the hostname is reported, without protocol, path, query, header or API key.
- The initial send snapshot parses the hostname from the current provider registry's endpoint `baseURL`.
- When the runtime receives `model_request_started`, if the event carries `baseURL`, the send snapshot is overridden with the real request `baseURL`'s hostname.
- `send_btn` and `message_completion` share the same prompt telemetry extraDetail; first send, continue-chat and queued sends all carry the same `provider_name` initial snapshot in the send event.
- When the URL cannot be parsed, the field stays empty, so an internal uuid or raw endpoint is not reported as a hostname.

## Impact

This change only affects UI telemetry extraDetail; it does not modify the app-agent protocol or task flow semantics. Desktop continuous and mobile web-remote replayable both reuse the same prompt telemetry state, and `provider_name` is reported with the existing `message_completion` as an ordinary dimension field.
