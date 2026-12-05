# BG26 429 Failure Projection Isolation Design

## Goal

Stabilize BG26's case-local synthetic `429` replay, verifying that the provider's original error reaches the background subagent failed notification, the failure hover and snapshot restore. BG26 does not add or change product-side main-model retry, queue or stream recovery semantics.

## Runtime evidence and root cause

In the early failing run `desktop-e2e-20260721-110945-241`, child attempts 1-6 reached the replay server, while attempt 7 showed only `model.request.started` / `model.network.started`; the stall point drifts across runs. The following experiments were all disproven by real E2E:

1. After adjusting the product-side stream cleanup/abort order, the focused test passed, but BG26 still stalled before the physical request was sent.
2. After explicitly closing the 429 response connection, run `desktop-e2e-20260721-121455-420` received the first 429, then stalled before attempt 2 was sent.
3. After merely setting BG26 retry to 0, run `desktop-e2e-20260721-122552-864` recorded child `attempt=1/maxAttempts=1`, but the first physical request still never reached the replay server.

So the failure is not in projection, hover, snapshot restore or product error conversion. As a projection case, BG26 inherits both the product default retry and the process-level global fetch channel; after the parent request completes, the child request can stall on that shared test channel before the replay server. Dropping retry to one only shrinks the case semantics; it cannot isolate the unstable channel by itself.

```text
Old chain
  parent title / launch / ACK
    -> process-level global fetch channel
  child 429 (retries by default)
    -> some attempt, or the first, shows only network.started
    -X-> replay server
    -> child has no terminal failed
    -> the parent notification never arrives

Target chain
  BG26 worker
    -> retry = 0
    -> SPARK_HTTP_PROXY = current replay server
    -> Node http + a per-request independent ProxyAgent
    -> 1 real 429
    -> child terminal failed
    -> parent failed notification
    -> live hover
    -> snapshot restore after switching tasks
```

## Plan

Adopt case-local worker isolation, without modifying product network code:

1. WDIO `beforeSession` detects BG26 from the current worker specs and sets `SPARK_MODEL_RETRY_MAX_RETRIES=0` for that worker only.
2. After the replay server starts and gets its dynamic port, only the BG26 worker sets `SPARK_HTTP_PROXY` to that server's base URL and clears any explicit `SPARK_NO_PROXY`. `ProxyAgent` sends absolute-form HTTP URLs, which the replay server already supports.
3. Non-BG26 workers and capture mode restore the proxy/no-proxy config from before WDIO startup, avoiding cross-talk with other cases or the developer environment.
4. The BG26 fixture keeps one real `429 AccountRateLimitExceeded`, the original provider message and `retry-after: 0`, deleting retry fixtures not part of this case's contract.
5. The provider message, status code, child marker, notification matcher and UI/restore assertions stay unchanged.

This boundary matches BG26's confirmed semantics in the conversation case catalog: `429` serves only as a real-failure representative and does not define main-model retry/queue semantics. The product default retry is still covered by adapters focused tests.

## Impact boundary

- Only test infrastructure, the BG26 fixture/manifest and targeted tests are modified.
- `apps/spark-cli`, `packages/ui`, `product-projection.ts`, conversation projection and E2E timeouts are not modified.
- The runtime, snapshot and restore boundaries of desktop `continuous` and phone `web-remote-replayable` are all unchanged.

## Verification results

- Worker isolation and replay server focused tests: `8 passed`.
- BG26 fixture contract: `5 fixtures`, passed.
- BG26 as-is passed two consecutive rounds:
  - `desktop-e2e-20260721-123822-673`
  - `desktop-e2e-20260721-124220-804`
- Both capture rounds showed 5 complete requests, with only one `429` on the child; the Agent log recorded `attempt=1/maxAttempts=1/statusCode=429`, followed by `turn.failed`, `subagent.background.failed` and the parent notification request, with the original provider message preserved.
