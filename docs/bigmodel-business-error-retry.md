# BigModel business-error retry policy

Recorded: 2026-06-08

## Background

The BigModel / Z.AI compatible API wraps some recoverable failures into business error codes, sometimes even inside SSE error frames of an HTTP 200. The Spark adapter already normalizes such responses into `ProviderBusinessError` at the provider fetch boundary, which the model runner then classifies into the unified retry budget.

This is a conservative change: no retry-directory refactor, no new protocol fields, only adding BigModel business codes to the existing classification table, reusing the existing failure events, retry events, and logs. If an SSE error chunk has no structured `code` field and only carries a BigModel strong-format prefix like `[1302][...][request_id]` in the message, the adapter also extracts the four-digit business code first and then enters the same classification table.

Reference: [BigModel API error code FAQ](https://docs.bigmodel.cn/cn/faq/api-code)

## Implementation locations

- `apps/spark-cli/packages/adapters/src/model/failure-provider-business-codes.ts`
- `apps/spark-cli/packages/adapters/src/model/failure-classifier.ts`
- `apps/spark-cli/packages/adapters/src/model/failure-inspection.ts`
- `apps/spark-cli/packages/adapters/src/model/provider-finish-business-error.ts`
- `apps/spark-cli/packages/adapters/src/model/runner-generate.ts`
- `apps/spark-cli/packages/adapters/src/model/runner-retry.ts`
- `apps/spark-cli/packages/adapters/src/model/runner-stream.ts`
- `apps/spark-cli/packages/adapters/src/model/runner-status.ts`

The implementation keeps reusing the existing retry loop, stream retry boundary, and log publishing paths; business-code classification, error-object inspection, SSE error-chunk reconstruction, and delay calculation stay in the files above, avoiding spreading provider specifics into the core runtime.

## BigModel business codes that retry

| Business code | Semantics | Spark classification | retry reason |
| --- | --- | --- | --- |
| `1120` | temporary account access exception; docs suggest retrying later | `model_request_failed` | `server_error` |
| `1230` | API call flow exception | `model_request_failed` | `server_error` |
| `1234` | network error | `model_request_failed` | `network_error` |
| `1302` | concurrency too high | `model_rate_limited` | `rate_limited` |
| `1303` | call frequency too high | `model_rate_limited` | `rate_limited` |
| `1305` | platform traffic limit or overload | `model_rate_limited` | `rate_limited` |
| `1312` | model access load too high | `model_request_failed` | `provider_overloaded` |

These errors auto-retry only before any committed model event has been produced upstream. A streaming request that has already produced `text_delta`, `tool_call`, or `finish` is still never auto-replayed, avoiding duplicate text or duplicate tool calls.

## Retry-After Header

When the provider returns `retry-after-ms` or `retry-after`, the adapter prefers the provider-specified wait time; a sane ceiling is 5 minutes. If the same response carries `x-should-retry: false` or `x-should-retry: 0`, the `retry-after` does not drive the wait and only the local retry judgment is kept.

When using the provider-specified wait time, with jitter on (the default), add a random jitter **on top**: `[0, min(retry-after x 20%, 5 seconds)]`; the wait is never shorter than the provider-required value. Reason: a batch of requests rate-limited at the same moment gets the same `retry-after`, and without jitter they all wake in the same millisecond and hit the limit together again (one cause of the 2026-10 production 1302 storm). With `jitter: false`, the wait is exactly `retry-after`, for testability.

The response headers must flow through all three paths: a `ProviderBusinessError` thrown directly by the fetch layer, a `ProviderBusinessError` reconstructed from an AI SDK error chunk / finish metadata, and a business error wrapped in `APICallError.cause`. Otherwise the adapter misreads `retry-after` as missing and falls back to local exponential backoff.

## Streaming attempt cleanup boundary

Every failed attempt preparing to enter the next physical request must first abort the current request and wait within a bounded barrier for the iterator and the AI SDK tee's retained branch to clean up. This constraint applies both to `iterator.next()` throwing directly and to the path where the adapter schedules a retry internally after the AI SDK produces a `type: "error"` chunk.

A cleanup exception or timeout must not override the original provider error, nor block the retry indefinitely; but the next `streamText()` must not start before cleanup completes or the bounded timeout fires.

## BigModel business codes that do not retry

| Business code | Reason |
| --- | --- |
| `1113` | a terminal business error explicitly returned by the provider; auto-retry does not change the result |
| `1304` | daily call limit; retrying soon does not change the result |
| `1308` | usage cap; must wait for the reset time |
| `1309` | Coding Plan expired |
| `1310` | weekly/monthly quota cap; must wait for the reset time |
| `1311` | the plan has no permission for the model |
| `1313` | fair usage restriction; continuing to retry easily amplifies abnormal traffic |

These errors stay non-retryable even when carried by an HTTP 429, because they are not transient concurrency or platform-load problems; auto-retry would waste budget and could worsen provider-side rate limiting.

## Logging

No new log entries; the model runner's structured status events are reused:

- `model_request_failed`: a single attempt failed, recording `requestId`, `traceId`, `attempt`, `maxAttempts`, `reason`, `retryable`, `statusCode`, a safe error message, etc.
- `model_retry_scheduled`: about to enter the next attempt, recording `nextAttempt`, `delayMs`, `reason`, `statusCode`, etc.

These two events are logged at `warn` level through the logger in `runner-status.ts`. They are low-frequency lifecycle events, not per-chunk high-frequency logs.

## Test coverage

- `failure-classifier.test.ts` covers BigModel transient codes being classified retryable.
- `failure-classifier.test.ts` covers quota, plan, and long-term-limit codes staying non-retryable.
- `failure-classifier.test.ts` covers `retry-after` surviving error-chunk reconstruction and `APICallError.cause` wrapping.
- `runner-provider-business-network.test.ts` covers a `1305` business error in SSE publishing a failure event and a retry-scheduled event when safe to replay, and the next request succeeding.
- `runner-provider-business-network.test.ts` covers `retry-after` in an SSE error chunk deciding the wait time of the next physical request.
- `runner-retry.test.ts` covers that with jitter on, the `retry-after`-based wait lands in `[retry-after, retry-after + min(20%, 5 seconds)]`, never earlier.
- `runner-provider-business-network.test.ts` covers that after an SSE error chunk schedules a retry, the next physical request must wait for the previous round's abort, `iterator.return()`, and bounded cleanup of the tee's retained branch.

## Follow-up direction

If retry logic is to be further centralized later, the provider business-code mapping, HTTP status fallback, network inspection, and retry-budget configuration can be unified under `apps/spark-cli/packages/adapters/src/model/retry/`. This round skips the directory-level move to keep the change surface small.
