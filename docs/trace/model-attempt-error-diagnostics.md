# Model Attempt Error Diagnostic Fields

## Background

`model_attempt` currently keeps only the normalized error message. When a streaming request is wrapped as
a `TerminalStreamChunkError`, the real network exception may sit in the wrapper error's cause chain, so
ARMS only sees `terminated`, unable to distinguish a connection reset, DNS, TLS or another transport error.

## Goal

When ending a failed `model_attempt` span, keep the existing sanitized fields and additionally write the diagnostics of the error at the
end of the cause chain:

- `error.cause.type`
- `error.cause.code`
- `error.cause.message`

Field values must pass through the existing error sanitizer, with length and character set limits matching `error.type` and
`error.message`; request bodies, auth credentials or full response content must never be written.

## Collection rules

1. `TerminalStreamChunkError` must expose its wrapped error's `cause`, so both the classifier and telemetry can
   read the original exception along the cause chain.
2. The cause-chain fields are written only when a nested error exists and the source error is claimed for the first time; a parent span never copies
   the error body again.
3. Without a cause chain, keep the existing behavior; a telemetry field failure must never affect the model request.

## Query example

```sql
json_extract_scalar(attributes, '$["error.cause.type"]')
json_extract_scalar(attributes, '$["error.cause.code"]')
json_extract_scalar(attributes, '$["error.cause.message"]')
```

These fields can be aggregated together with `forge.model_attempt.error_category`,
`forge.model_attempt.failure_stage`, HTTP status codes and request/session ids.

## Todo103 merge boundaries and acceptance

- Source: `79413e33cb`. Keep the diagnostic intent above, never restoring the old `registry.ts` or nested `statusContext.model`; this round changes no model selection, retry count, request fields or user-visible error copy.
- Fill cause only when an independent nested error object exists; a plain Error or a self-referencing cause must never register itself as the root cause again.
- Walk one wrapper chain in the order cause first, adapterError second, error last; keep the original eight-level cap and cycle detection, never expanding to scanning arbitrary error object properties.
- G13-A01: the terminated-stream wrapper keeps the real cause; without a cause it keeps adapterError; the message and adapterError identities are unchanged.
- G13-A02: nested causes are sanitized, plain errors and self-references produce no fabricated cause; deep chains and cycles are bounded.
- G13-A03: in the real in-memory OTel exporter, the first span receives the sanitized root cause, and a parent span does not report it again; a span without a nested cause gets no new cause attribute.
- G13-A04: streaming usage, raw finish reason, partial tool input and off-peak retry regressions. When the raw finish reason test still references the deleted AiSdkModelRegistry, only migrate it to this file's existing TestProviderConfigFixture, never deleting or loosening the original assertions.
- This subgroup has only logging/telemetry side effects and changes no App interaction, so no new UI E2E; the actual exporter and adapter unit tests verify the execution behavior. Other source commits of the conversation error Banner are still verified independently by later G13 work, and this subgroup's pass cannot stand in for that.
