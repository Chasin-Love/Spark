# Stream Error Retry

## Background

app-server mode enables model streaming output by default. The Vercel AI SDK's `streamText().fullStream` may emit a provider 429, 5xx or network failure as an `error` chunk, instead of throwing directly from the async iterator.

The historical implementation immediately converted the `error` chunk into `ModelStreamEvent.error` and handed it to core. After receiving it core would terminate the turn, so the adapter's custom retry loop had no chance to publish `model_retry_scheduled`, and the Spark app-server side could not notify z-code-2 through `_meta.forge.apiRetry`.

## Contract

- For an ordinary main request (`preserveProviderStreamBoundaries` not enabled), if a model attempt
  ends normally but satisfies all of: `finishReason` is not `stop`/`tool-calls`, text is 0, reasoning
  is 0, tool call is 0, usage is 0, then the adapter identifies it as a generic empty
  completion and automatically retries **at most 1 time**. This retry reuses the unified backoff and status events, but does not use the
  core stream recovery budget; if the adapter's `maxAttempts` already forbids the next physical request,
  there is no retry.
- A new exception covers only context overflow, refusal and content filtering: when `finishReason` or `rawFinishReason` hits
  `context_exceeded`、`context_length_exceeded`、`context_window_exceeded`、
  `model_context_exceeded`、`model_context_window_exceeded`、`prompt_too_long`，
  or `refusal`, `content-filter`, `content_filter`,
  even if text/reasoning/tool/usage are all zero, a generic empty completion retry must not be stacked on top.
  The criterion only does trim and case normalization, and does not widen the scope by fuzzy matching of arbitrary error text.
  Non-streaming requests read the SDK top-level `rawFinishReason`, compatible with the existing `providerMetadata.rawFinishReason`;
  streaming finish likewise supports both sources; it is used for the empty-response judgment, and does not modify the existing metadata pass-through or business error recognition.
  The existing empty-response handling of `stop`, `tool-calls`, `tool_calls` stays unchanged.
  Ordinary `length`, `max_tokens`, `max_output_tokens` and `other`/`unknown`
  keep the earlier judgment. EOF detection and recovery for a missing finish are unchanged.
- When there is an explicit context overflow and no body text, valid reasoning (including opaque metadata) or complete tool call,
  the Adapter converts it before a successful finish/completed into the existing `ModelContextExceeded`, and publishes one
  `model_request_failed`, with Core's original catch deciding Reactive Compact and retry, and no Continue appended.
  The judgment is unrelated to whether usage is zero. Other responses stay as they are, including any context-limit response with valid output;
  the Adapter does not judge Continue, and does not migrate or delete Core's original successful-response compatibility branch.
  The error keeps the usage the provider already reported, accounted by the existing failure event; no `ModelComplete` is forged.
  compact itself reuses the existing error/fallback boundary, and does not change the recovery count or cancellation semantics.

```text
provider completion -> adapter checks the termination reason
                       | explicit context overflow + no valid output -> failed -> core existing catch / Reactive Compact
                       | other responses -> original empty-response retry judgment and caller handling
```

- The first attempt of a generic empty completion must not release `start`,
  `finish` or other events belonging only to that attempt to core before the retry; when the second is still empty the existing behavior is kept, and core
  generates the visible error `empty_model_response`. Non-streaming `generateText` and streaming SSE use the same
  attempt cap and boundary.
- A generic empty completion must not override a provider business error: if finish/provider
  metadata can resolve a safety check, auth, quota, content filtering or other business error, classify it as a business error first,
  keeping its existing retryable/non-retryable policy. User cancellation must also not trigger an empty completion retry.
- The compact `preserveProviderStreamBoundaries=true` request is not covered by this rule; compact
  continues to be decided by its provider boundary, stream-to-non-stream fallback and commit boundary
  rules on whether to retry.

- If a streaming request receives a retryable `error` chunk before the first committed model event, or the iterator throws a retryable network error, it should be handled by the adapter's unified retry policy.
- Before a retry, `model_request_failed` and `model_retry_scheduled` must be published, so core/Spark app-server can keep forwarding the retry status.
- The runtime status event keeps using `attempt` / `maxAttempts` to count total attempts; the TUI and Spark app-server private UI metadata must convert it in the projection layer to the user-visible retry count, with the first retry shown as `1/N`.
- During a retry no `ModelStreamEvent.error` should be produced to core, because that event means this turn is unrecoverable.
- The adapter may buffer and discard side-effect-free stream prelude events, currently including `start`, `text_start`, `text_end`, `reasoning_start`, `reasoning_end`, `tool_input_start`, `tool_input_delta` and `tool_input_end`. These events are not immediately written into the assistant content of the session store and do not execute a tool; if this attempt then fails, they should be discarded directly and restarted from the next attempt.
- In an ordinary main request, a `reasoning_delta` / `text_delta` of zero text length is also a retry-safe prelude. Anthropic's `signature_delta` is converted by the AI SDK into an empty `reasoning_delta` carrying signature metadata; it must be buffered with the prelude and must not trigger the already-output boundary. On success the complete events and the signature are released in the original order; on a retryable failure the prelude of the current attempt is discarded. This is judged by `text.length === 0`, with no trim, no discarding of the signature, and no special-casing of specific provider error codes.
- A non-empty `reasoning_delta` is user-visible live thinking output and must be released immediately to core and the UI, so like a non-empty `text_delta`, `tool_call`, `finish` and `error` it crosses the adapter retry boundary. A retryable failure after crossing is handed to core recovery; the adapter must not buffer visible reasoning and release it only after body text or a tool appears.
- The buffering and release of empty deltas continues to be held only by the adapter's `pendingRetrySafeEvents` of the current attempt, reusing the existing error classification, request cleanup, backoff and budget; cancellation, non-retryable errors, budget exhaustion and the compact `preserveProviderStreamBoundaries` boundary keep their original semantics. core adds no zero-byte recovery and does not expand a second budget.
- This boundary is inside the CLI, and retry state continues to be projected through the existing model status events. Desktop `desktop-continuous` keeps the direct continuous path, and phone `web-remote-replayable` keeps snapshot/gap recovery; no protocol, persisted field or migration is added, and host attachment, workspace identity and tool execution timing are not changed.
- A retryable failure after crossing the adapter retry boundary does not mean this turn must terminate. The adapter should still throw the failure up to core, but the core runtime may, per `streaming-tool-execution-and-recovery.md`, start a new SSE streaming request from the nearest provider-safe recovery anchor. This runtime recovery must explicitly discard the assistant tail of the failed attempt and must not merge partial text into the next request context.
- If the failure hits the declarative fallback of the execution Selection, the model switch must still obey the same recovery anchor contract: first close
  the complete tool calls in pairs with real or synthetic results, then switch the model; the discarded assistant uses the unified
  `StreamRecoveryDiscarded` persistence mark. It means "waiting for later recovery" and not request success: when the last one is still that attempt, cold resume
  treats it as interrupted, and only when a later normal assistant exists is it resumed as success. If no fallback target can be resolved, the
  accepted tools must still first be committed as real, cancelled or synthetic interrupted results, so the durable ToolPart and the live/cold history are closed;
  then the original provider error is kept and terminates, no fallback request is made, and it does not go back to the failed execution provider for recovery.
  If settlement committed tool results, the output-token continuation budget must be reset; a pure text/reasoning tail discard does not reset it.
  This boundary uses the same runtime event/persistence facts for desktop continuous and mobile replayable.
- The SSE stream does not use the ordinary HTTP total request timeout; the adapter uses an idle timeout between events. Each wait for the next AI SDK stream chunk / SSE event is timed separately and reset when an event arrives; the total time may exceed the initial idle timeout. The default initial idle timeout is 600000ms and can be overridden by `modelStream.idleTimeoutMs` in `~/.spark/cli/config.json`. The SSE idle timeout increases by count in retry scenarios: the first request uses the configured base timeout, the first retry adds 30000ms to the base, the second retry adds 60000ms, and each later retry keeps adding 30s. The adapter's internal pre-output retry increments with `attempt - 1`; core stream recovery after crossing the adapter boundary must pass `streamRecovery.retryNumber` to the adapter as the request-level retry number, because to the adapter a recovery request still looks like a new `attempt=1`.
- When the SSE idle timeout fires, `model_stream_stalled` must be published, the current provider request aborted, and it normalized to `stream_idle_timeout`. If the retry boundary has not been crossed, the adapter's unified retry budget is reused; if a non-empty `reasoning_delta`, non-empty `text_delta`, `tool_call` or `finish` has already been produced, the adapter must not replay automatically, and this stream failure is handed to core runtime recovery to decide whether to start a new SSE streaming request.
- v1 adds no `stream_reset` event; before reaching the retry boundary or the stream ending successfully the adapter does not release the invisible retry-safe prelude upstream. A non-empty `reasoning_delta` is already a live visible boundary, and core uses the existing `stream_recovery_tail_discarded` to let the projection close the failed row as interrupted, and the new assistant message id then carries the recovered stream.
- On a non-retryable error or an exhausted retry budget it should be wrapped as a stable adapter error, keeping the original cause, statusCode, attempt, requestId, traceId and model information.
- The retry budget tier `modelRetryBudget` is bound on the model handle by the runtime, and the adapter only reads and never changes it: `default` uses the `maxAttempts` resolved by the adapter; `unbounded` is for workflow actors, with no cap on transient failures; `single-attempt` narrows this request's `maxAttempts` to 1, so transient failures are not retried and the first failure is thrown up to core. `single-attempt` is used only for an execution-scoped Selection that carries a `selectionFallback` declaration (such as the Highspeed speed-up card), and core falls back to the session model after the failure to continue this turn; it does not change the backoff curve, failure classification, the extra attempts of auth refresh/signature repair, or the compact boundary, and the `maxAttempts` of the status event honestly reports 1.
- An adapter-internal retry is a new physical provider request, and every new `model_request_started` must carry a new `requestId` and `x-request-id`, linked by the same `traceId` and an incrementing `attempt`; `model_retry_scheduled` still belongs to the old request that just failed.
- Every physical stream attempt that ends because of a provider, network or stream read error must, before entering the next retry or throwing the final error, abort its own request signal, and within the same bounded barrier wait for the iterator's async close and the consumption cleanup of the AI SDK `fullStream` tee retained branch to finish; this cleanup does not depend on `preserveProviderStreamBoundaries`. A close exception or timeout only logs a low-frequency warn, and must not override the original provider error or block the retry indefinitely. A natural EOF does no extra abort; an ordinary consumer ending early on its own and a caller stop keep closing asynchronously on a best-effort basis, and must not be slowed by the internal cleanup timeout.
- A provider business error inside an HTTP 200 SSE must be recognized first at the provider fetch boundary, for example `event: error` + `error.code/error.message` of the `data` JSON. If the business error can be mapped to `HTTP 5xx`, or its structured provider code clearly indicates an upstream network failure, such as `1234`, `network_error` or `network_error_retryable`, and the request has not yet produced any committed model event to core, the adapter's unified retry budget should be reused; otherwise the stream body should fail and the Model Runner publishes the final `model_request_failed`.
- After the fetch boundary checks the JSON business error through `Response.clone()`, if it decides to throw `ProviderBusinessError`, it must consume the original response body in a bounded way; consuming only the clone and leaving an unreachable original tee branch occupying a connection slot is forbidden, and so is the underlying stream staying pending forever and blocking the throw of the resolved business error. Full consumption is preferred here over only calling `cancel()`, because the completion of `cancel()` does not mean the Undici connection is reusable.

## Recovery semantics after an SSE Event has been received

After an SSE stream is interrupted there is no connection-level resume, and it does not rely on `Last-Event-ID` to stitch the model output. A model generation stream is not an ordinary subscription stream: when the connection drops the provider side may have kept generating, executed provider-native tools or discarded internal state; the client cannot prove that "the next event" can follow seamlessly after the tokens already received locally. So what Spark recovers is the model semantic state, not the SSE connection itself.

Recovery flow:

1. After the adapter detects an idle timeout, EOF-before-finish, `response.failed` or an iterator error, it must first abort the current provider request.
2. The core runtime freezes the stream ledger already received by this attempt, distinguishing the stable anchor from the incomplete tail.
3. The runtime discards the incomplete tail and starts a new model request only from the nearest provider-safe anchor.
4. The `model_request_started` of the new request must carry `streamRecovery` metadata, containing at least `recoveredFromRequestId`, `retryNumber` and `maxRetries`, so the log can directly link "old request failed -> new request recovered". core must also pass the same `retryNumber` to the adapter as the request-level SSE idle timeout retry number, so that the idle timeout of the first recovery request increases by 30000ms over the configured base timeout, instead of continuing to use the first request's window.

Event commit boundary:

| Event | Recovery handling |
| --- | --- |
| `start` / `text_start` / `reasoning_start` | Recorded only as the attempt prelude, not as a recovery anchor. |
| Empty `text_delta` / empty `reasoning_delta` (including pure signature) | An ordinary request buffers them before the first valid output; on a failure retry they are discarded with the prelude, and on success they are released in the original order with the metadata kept. |
| Non-empty `text_delta` | Can be shown and recorded live, but before `finish` it is an incomplete assistant tail; it must be discarded at recovery and must not be sent back to the model context as a completed assistant message. |
| Non-empty `reasoning_delta` | Can be shown and recorded live, but is not a model context anchor; it is discarded with the failed tail at recovery. |
| `tool_input_delta` with no `tool_call` formed yet | No tool is executed; discarded at recovery. |
| `tool_call` accepted but the tool not executed | The tool is not treated as completed; at recovery the next model request decides again, or a synthetic not-executed result is recorded. |
| Tool executed and the result committed | That tool result is a provider-safe anchor; the recovery request must keep the assistant tool_call and tool result, to avoid repeated execution. |
| Tool execution state unknown or with side effects | Must not be executed again; a synthetic interrupted tool result must be written or recovery blocked. |
| `finish` / provider `response.completed` | This stream succeeded completely, and the recovery state is cleared. |
| `error` / provider `response.failed` / EOF-before-finish / idle timeout | Enters adapter retry or core recovery, depending on whether the adapter retry boundary has been crossed. |

Observability requirements for core recovery:

- `stream_recovery_started` must record the failure reason, `failedRequestId`, `retryNumber` and `maxRetries`.
- `stream_recovery_tail_discarded` must record the discarded assistant message, the body/thinking byte counts and the tool call IDs.
- `stream_recovery_retry_started` must record the chosen `anchorId` and `failedRequestId`.
- The `model_request_started` right after it must carry `streamRecovery.recoveredFromRequestId`, so the user does not need to guess from timestamps whether the request was really resent.
- The Spark app/server/UI projection layer must convert `model_request_started.streamRecovery.retryNumber/maxRetries` into the existing `apiRetry` runtime state, so the retry hint at the bottom of the current running turn shows core recovery's `1/10`, `2/10`, and does not wrongly clear the state because the adapter has `attempt=1`.
- An ordinary adapter retry's `model_request_started attempt>1` only means "start the next request", does not mean recovery succeeded, and must not clear `apiRetry` immediately; otherwise on a network jitter the hint at the bottom of the current running turn would flicker between "retrying" and the empty state.
- The recovery success boundary of `apiRetry` is when the retry attempt first produces valid model progress (`text_delta` / `reasoning_delta` / tool input / tool call) or the request completes successfully; a final failure, cancellation and the turn terminal state must also clear this runtime state.
- The request-level SSE idle timeout retry number of core recovery must be consistent with `streamRecovery.retryNumber`; the default base timeout is 600000ms, so the 1st recovery uses 630000ms, the 2nd uses 660000ms, and each later one adds 30000ms.

## SSE Idle Timeout config

`~/.spark/cli/config.json` supports configuring the initial idle timeout of model streaming output:

```json
{
  "modelStream": {
    "idleTimeoutMs": 600000
  }
}
```

- The unit of `modelStream.idleTimeoutMs` is milliseconds, meaning the longest silent time to wait for the next SSE/AI SDK stream event.
- This value only controls the base timeout of the first request; adapter retry and core stream recovery still add 30000ms per retry.
- This value is not the ordinary HTTP total request timeout. As long as stream events keep arriving, the total time of a single model request can exceed this value.
- This value is read when the model adapter is constructed; after changing `config.json`, a new agent/runtime must be created to guarantee it takes effect, and hot updates of an already constructed adapter are not promised.
- This value should not be put into `provider.options.timeout` / `chunkTimeout`. The provider config describes vendor connection parameters, while `modelStream.idleTimeoutMs` describes Spark's own recovery boundary for SSE event silence.

## Environment variable overrides

The default values of the model adapter's retry policy can be overridden by `FORGE_` environment variables; the entry exists only in the bootstrap/adapter layer, and core does not read `process.env`.

| Environment variable | Default | Semantics |
| --- | --- | --- |
| `SPARK_MODEL_RETRY_MAX_RETRIES` | `10` | The maximum number of retries for a retryable failure, not including the first request; `maxAttempts` in runtime events equals this value plus one. |
| `SPARK_MODEL_RETRY_BASE_DELAY_MS` | `2000` | The initial delay in milliseconds of the exponential backoff, which may be `0`. |
| `SPARK_MODEL_RETRY_BACKOFF_FACTOR` | `2` | The exponential backoff multiplier of each retry delay, which must be greater than `0`. |
| `SPARK_MODEL_RETRY_MAX_DELAY_MS` | `60000` | The cap in milliseconds of the ordinary exponential backoff delay, which may be `0`; a provider `retry-after` hint still takes priority when `x-should-retry` is not explicitly `false` and it does not exceed 5 minutes or is shorter than the current exponential backoff. |

Priority: the `retry` option explicitly passed to the adapter > `SPARK_MODEL_RETRY_*` environment variables > built-in defaults. An illegal environment variable value does not make startup fail; the adapter ignores that variable and falls back to the next layer's default, so that one wrong debug variable does not make the CLI completely unusable. Logs and status events must not output the full set of environment variables, and may only expose the normalized retry budget.

What is computed above is the local backoff. When the request carries an admission port that implements `retryCooldownMs` (currently only the main agent's observer), the final wait of an ordinary retry (excluding off-peak queueing) is `max(local backoff, the remaining cooldown reported by the port)`, with the cooldown part capped at 5 minutes; the first request does not read the cooldown. When the cooldown lengthens the wait and `jitter` is on, jitter of the same tier as Retry-After is added afterward (at most 20%, no more than 5 seconds, and the total wait still no more than 5 minutes). The one retry of an empty completion waits by the same rule, and returns the admission ticket before the sleep; its status event does not transfer the ticket, and the governor still settles it as `ended`. `model_retry_scheduled.delayMs` reports the final wait; when the cooldown is stacked, the `model.retry.delay.resolved` log also records `admissionCooldownMs` and `backoffMs`. For where the cooldown comes from see `docs/dynamic-workflow/concurrency.md` "Where the port is bound".

## Test coverage

- After a pure-signature or empty-body delta, when only an unfinished `tool_input_start` / `tool_input_delta` appears and then an SSE 503 error chunk, a connection reset or an idle timeout occurs, it should go through adapter retry, and the failed attempt's signature, empty deltas and tool input must not leak to core. When the AI SDK normalizes an early EOF into an empty completion, continue to verify the existing single empty completion retry; this time EOF detection or its budget is not extended.
- The signature of a successful attempt must be kept intact and released in the original order before the complete tool call; non-empty body/thinking, a complete `tool_call` and the compact provider boundary still stop the adapter replay. Cancellation, non-retryable errors and budget exhaustion all add no request.
- When a stream `error` chunk is 429, it should retry before the first committed output and publish `model_retry_scheduled`.
- When an ordinary streaming SSE ends with `finishReason=other` and zero text/reasoning/tool/usage, it should publish only
  one `model_retry_scheduled` and not leak the first attempt's events to core; when the second
  succeeds only the second's valid output is finally seen, and when the second is still empty `empty_model_response` is still generated.
- When non-streaming `generateText` returns the same zero-output empty completion, it should retry only once;
  the second returns a valid result, or the second is still empty and the existing empty-response error is handed to core.
- A zero-output `rawFinishReason=model_context_window_exceeded` in both streaming and non-streaming produces no
  adapter retry and turns into one over-window failure, keeping the reported usage; this holds when the normalized finish is `length`
  or `other`. Synonymous context-overflow markers are handled the same way; with valid output it is returned as is regardless of whether finish is continuable.
  Refusal, content filtering, ordinary output limits and unknown markers keep their original behavior.
- Desktop I73 builds the replay precondition from the no-account state through the Personal Provider UI, does not seed unrelated fake OAuth credentials,
  to avoid a login-expired popup covering the interaction under test. The Provider is initialized only once, and each scenario creates a new task through the UI and selects the model,
  not requiring a thinking level unrelated to the retry semantics. It also verifies an empty SSE with an explicit context limit: first prepare compactable history,
  then strictly execute the three requests over-window failure -> compact -> recovery, with no Continue appended; the final normal reply returns to idle,
  and the usage of the failed request, compact and recovery request is recorded independently and the totals are neither duplicated nor missed.
- An empty completion of compact `preserveProviderStreamBoundaries=true` must not get an extra retry
  from the ordinary main request rule.
- When the second stream after a retry succeeds, only success events are finally produced to core.
- The `model_retry_scheduled` event should keep `reason=rate_limited`, `statusCode=429`, `nextAttempt` and `delayMs`, for Spark app-server to convert into `_meta.forge.apiRetry`.
- An ordinary adapter retry's `model_request_started attempt>1` should not clear `apiRetry`; it is cleared only on the next model progress or successful completion, to avoid retry state flicker.
- When a provider SSE `event: error` carries a non-zero business code, it should be normalized to `ProviderBusinessError`, and the final user sees the provider message, not an empty output or `finishReason: other`.
- When a provider business error can be mapped to `HTTP 5xx` or clearly indicates a provider network failure, it should go through the unified retry budget before the first committed output; the final failure is published after the cap is reached.
- When `ECONNRESET` or an idle timeout occurs in the iterator after receiving only `reasoning_delta`, the adapter should keep the live visible reasoning and throw the failure up; core must discard the unfinished reasoning tail of that attempt and start a new SSE request from the previous provider-safe anchor. The recovery request must not carry the failed reasoning, and must not append the new output to the old assistant message id.
- When a retryable failure occurs with no provider event at all, or only an unreleased retry-safe prelude, it is still retried by the adapter within the same logical request, and consumes no extra core recovery budget.
- When `ECONNRESET` occurs in the iterator after receiving only `tool_input_delta` and before receiving `tool_call`, the buffered tool input events of that attempt should be discarded and retried.
- Even without `preserveProviderStreamBoundaries` enabled, the failed attempt of an ordinary stream must abort the request signal before the next retry starts, and wait for the iterator's async close to complete or reach the internal cleanup timeout; tests must separately prove that the next attempt does not start before the async close completes, and that a close that never completes does not block indefinitely. The existing behavior of an ordinary consumer ending early on its own must not change as a result.
- Resource isolation of consecutive HTTP business errors must use a real AI SDK provider and a local HTTP server to cover the full default retry budget; the test must prove from the server side that all 11 physical requests actually arrived, and that after the budget is exhausted the last original provider error is received. A mock iterator callback, `Response.bodyUsed` or `model_request_started` can only prove that the caller entered the cleanup/retry code, and cannot replace evidence that the connection slot and reader were released.
- When the SSE event interval exceeds `modelStream.idleTimeoutMs`, `model_stream_stalled` should be published, the provider request aborted, and the failure/retry event entered with `stream_idle_timeout`.
- The idle timeout of SSE retry should increase by retry count; tests must cover the adapter publishing the incremented `model_stream_stalled.timeoutMs` based on the request-level retry number.
- When the total SSE time exceeds `modelStream.idleTimeoutMs` but every event interval is less than the idle timeout, it should keep completing normally and should not trigger the ordinary HTTP total timeout.
- The `modelStream.idleTimeoutMs` config should enter the runtime config from `~/.spark/cli/config.json` and be passed into `AiSdkModelAdapter`.
- When a retryable network error occurs in the iterator after `text_delta` or `tool_call` has already been produced, it should not be retried automatically.
- Even if the adapter has `attempt=1`, as long as the core recovery's `model_request_started` carries `streamRecovery.retryNumber/maxRetries`, the Spark UI, the service runtime snapshot and the protocol `_meta.forge.apiRetry` should all show the corresponding retry count.
- `SPARK_MODEL_RETRY_MAX_RETRIES` overrides the default retry budget, and `maxAttempts` is still reported as "first request + retry count".
- When `modelRetryBudget = single-attempt`, a transient failure such as 429 must not publish `model_retry_scheduled`, the first failure throws the adapter error directly, and the status event `maxAttempts` is 1; this applies equally to streaming and non-streaming.
- `SPARK_MODEL_RETRY_BASE_DELAY_MS`, `SPARK_MODEL_RETRY_BACKOFF_FACTOR` and `SPARK_MODEL_RETRY_MAX_DELAY_MS` override the exponential backoff defaults.
- The explicit adapter `retry` option takes priority over environment variables; an illegal environment variable value falls back to the default.
