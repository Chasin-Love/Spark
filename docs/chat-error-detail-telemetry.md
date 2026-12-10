# Chat error detail telemetry

Todo103 G13-C; sources `e690365f2e`, `a5f4687368`. Keep the error summary, display detail, error classification and retry behavior; only add underlying error diagnostics.

```text
Core bounded error chain projection
   -> TurnErrorPayload
   -> ProductProjection / V4 lastError schema
   -> SessionPane / UI error normalization
   -> chat_error_banner
```

- `underlyingErrorMessage`: the message of the deepest non-wrapper frame.
- `underlyingErrorDetail`: the same frame's detail / errorDetails / details.
- With no non-wrapper frame, use the last frame; with no corresponding content, the field is omitted. Keep the original error chain's cycle protection and length caps; do not walk arbitrary context / headers / responseBody.
- The UI only passes structured fields and does not re-infer the underlying cause. An underlying message may be reported as `error_detail_message` after checking; keep the existing event names, dedup and classification dimensions.
- Explicit difference from upstream: `docs/monitoring/conversation-telemetry-v4.md` forbids uploading full detail, URLs, auth headers or raw responses. So upstream's direct `error_detail_text` reporting is not restored; truncating at 500 characters is not redaction. `underlyingErrorDetail` stays only in the internal protocol / UI and must not enter telemetry directly.
- New message reporting follows length limits; when credentials / auth headers, URLs or raw HTML responses are detected, a fixed redaction notice is used instead; the local display detail is unaffected. This text check is not a complete detector for arbitrary sensitive content, and error producers still must not stuff full prompt/tool content into message.
- Both the live and snapshot schemas keep the fields; types must not be widened only to be dropped by an intermediate conversion, and desktop continuous / web replayable routing does not change.

Acceptance: Core multi-layer causes and the same underlying frame; missing / wrapper / cycle cases; projection and runtime schema round trip; the UI normalization wrapping path; Banner conversion and the final payload; recognized sensitive text and overlong underlying messages are restricted, and underlying detail is never reported.
