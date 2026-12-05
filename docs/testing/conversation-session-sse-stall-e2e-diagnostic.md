# Conversation Session SSE Stall E2E Diagnostic

## Goal and boundaries

This doc defines a set of Desktop real-chain diagnostic E2E that use a local replay provider to stop emitting events at different SSE semantic boundaries, observing idle timeout, automatic recovery, UI projection, network requests, and tool side effects.

The chain under test is not an adapter/core unit test, but:

```text
Desktop renderer (desktop-continuous)
  -> window-scoped Local Host
    -> Spark CLI runtime
      -> provider adapter
        -> local replay HTTP/SSE server

first request:  event...event...<cut point>........(silence > idle timeout)
                                                   |
                                                   v
                                      adapter/core recovery boundary
                                                   |
second request:                          provider request -> success SSE
                                                   |
                                                   v
                         runtime event -> Host -> renderer -> V4 timeline
```

This round only verifies the desktop local `desktop-continuous` main chain; it does not change the mobile `/remote` `web-remote-replayable` gap/snapshot recovery boundary, nor add relay/main business state. remote workspace, queue/Stop races, restart recovery, retry exhaustion, and side-effecting tools are not cross-multiplied with this diagnostic matrix.

## Why diagnostic

The final product contracts of the top-level `S02/S03/S06` are still `decision-needed`: for example, whether partial text should ultimately be kept, folded, or marked as an error; whether retry exhaustion means failed or interrupted; and how buttons and the queue are handled are not yet decided. This spec therefore lives in `manual-review/pending`:

- hard assertions only cover confirmed or safety-required invariants;
- undecided UI/terminal states are only sampled, never writing the current implementation up as the product contract;
- the facts produced backfill this doc's "measured results" for later product decisions;
- a pending diagnostic is not counted as the top-level fault `covered`.

The confirmed `S02-R1` still holds: a retryable reasoning-only stream break or idle timeout should drop the incomplete reasoning tail and recover from a safe anchor with a new assistant identity, without changing queue, Stop, or delivery boundaries.

## Interruption point matrix

| Case      | First SSE cutoff position                                                                   | Semantic boundary                                   | Hard assertions                                                                                                                | Diagnostic sampling                                              |
| --------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| SSE-ST-01 | only `message_start`                                                                        | retry-safe prelude                                  | eventual success; exactly 2 main requests; no tool calls                                                                       | `canStop/runtimeStatus/timeline` at stall; row/timeline after closeout |
| SSE-ST-02 | inside a thinking block, with `thinking_delta` present                              | reasoning-only visible boundary                     | eventual success; exactly 2 main requests; incomplete reasoning never enters the recovery request history; no tool calls       | whether the thinking marker is visible at runtime and how it is projected after recovery |
| SSE-ST-03 | inside a text block, with `text_delta` present                                      | user-visible text boundary                          | the partial marker appeared in the live UI; the stall must exit bounded; if recovery happens, eventual success; no tool calls  | the current behavior of the partial after recovery: kept / folded / removed |
| SSE-ST-04 | inside a tool block, `input_json_delta` is unclosed JSON                            | tool not yet committed                              | the stall must exit bounded; the tool is not executed; if recovery happens, the request carries no unfinished tool call        | whether the unclosed tool block enters the UI/store              |
| SSE-ST-05 | tool block has `content_block_stop` but no `message_delta/message_stop`             | committed tool block / uncommitted message boundary | the tool executes once after `content_block_stop`; the recovery request carries the successful `tool_result`; the same toolCallId never re-executes | the UI/runtime projection of the complete tool block after recovery |
| SSE-ST-06 | the first stream ended normally and the read-only `Read` executed successfully; the next model continuation stops after `message_start` | post-tool continuation boundary | the tool executes only once; the three main requests are tool call, stalled continuation, recovered continuation in order; the latter two both carry the same successful `tool_result` | the loading/runtime projection of the stall after the tool completes |

Each stalled response schedules a sentinel event after the cutoff, later than the E2E idle timeout. The client should first cancel that attempt due to idle timeout; the next fixture immediately returns the unique completion marker. The E2E worker shortens the model stream idle timeout to `1000ms` only for this spec; it never enters production config and never spreads to other workers.

## Evidence and judgment

Each case must collect all of:

| Layer         | Evidence                                                                      |
| ------------- | ----------------------------------------------------------------------------- |
| UI            | cutoff marker, `canStop`, timeline text, row count; recovery-complete marker and idle state |
| Network       | the main request sequence, `fixtureId/status`, and the recovery request's message history |
| Runtime/store | snapshots of `runtimeStatus/state/activeInputId` at stall and after completion |
| Tool          | the toolCallId count in DOM/store; the `tool_result` and `isError` the provider actually received |

The failure criteria are: no real recovery provider request triggered, unable to complete after recovery, the recovery request polluted by the old partial, an uncommitted tool executed, a committed tool not executed, a successfully executed tool re-executed, or the tool result not becoming the recovery anchor. How the current UI shows the discarded partial and whether it finally shows interrupted history are only recorded as facts and never fail the diagnostic.

replay capture only backfills `responseEvents` when the response handler ends normally. This group's stalled attempt is aborted first by the client idle watchdog, so that capture record stays `pending` with `responseEventCount=0`; this does not mean the cutoff event never arrived. Whether the cutoff arrived is judged by fixtureId, the live UI cutoff marker, the runtime streaming state, and the Agent streaming log; the new provider request appearing afterwards proves the watchdog canceled the old attempt and entered recovery.

Formal isolated replay found that the recovery request also has a registration window: SSE-ST-06's recovery request was created at `06:28:53.931`
and completed normally at `.960`; only waiting for the request count to grow may read `fixtureId=null`. The recovery result must wait until that request's
capture state exits `pending`, asserting a 200 response; the old stall request canceled by the watchdog is not awaited.
The original 5-second sentinel upper bound, request count, history, and tool side-effect assertions still apply, with no added delay or retries.

## Fixture and spec

- provider fixture：`packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-sse-stall-diagnostic.json`
- case manifest：`packages/desktop/test/e2e/fixtures/cases/conversation-session/conversation-session-sse-stall-diagnostic.json`
- pending spec：`packages/desktop/test/e2e/conversation-session/runtime/conversation-session-sse-stall-diagnostic.test.ts`

Run command:

```bash
desktop_dir="$PWD/packages/desktop"
E2E_PROVIDER_REPLAY_FIXTURE_PATH="$desktop_dir/test/e2e/fixtures/upstream/common.json,$desktop_dir/test/e2e/fixtures/upstream/conversation-session/conversation-session-sse-stall-diagnostic.json" \
  pnpm --filter @spark/desktop test:e2e:serial -- \
  --spec ./test/e2e/conversation-session/runtime/conversation-session-sse-stall-diagnostic.test.ts
```

## Measured results

A real WDIO run completed on macOS on 2026-08-27, 6/6 passed. The test worker's base idle timeout is `1000ms`, and each stalled fixture's sentinel event is at `5000ms`; all six cases entered recovery before the sentinel arrived and finally returned to idle. This round's observed watchdog-to-recovery-request/terminal times were about `0.9s~2.8s`; the differences include event cut points, runtime scheduling, and retry backoff, and should not be read as a production SLA.

| Case      | Measured facts of the current implementation                                                                                                                                 |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSE-ST-01 | with only `message_start` received, the UI stays streaming / can Stop; after idle timeout, a 2nd model request starts from the user safe anchor and succeeds, finally returning to idle. |
| SSE-ST-02 | the thinking partial is visible in the live UI; the recovery request does not carry that incomplete reasoning, the partial no longer shows after completion, and the 2nd model request succeeds. |
| SSE-ST-03 | the text partial is visible in the live UI; the current implementation still automatically starts a 2nd model request that succeeds, and the partial no longer shows after completion. This discarding behavior is still a pending product decision. |
| SSE-ST-04 | the unclosed `input_json_delta` is not committed and `Read` is not executed, and the recovery request does not carry that tool call; the 2nd model request succeeds. |
| SSE-ST-05 | after the tool `content_block_stop` is received, even without assistant `message_delta/message_stop`, `Read` still executes immediately and succeeds; after idle timeout, the 2nd request carries the successful `tool_result` and nothing re-executes. |
| SSE-ST-06 | the first model stream commits normally and `Read` executes successfully; after the 2nd continuation carrying the successful `tool_result` stalls, only the model continuation is retried as the 3rd request, and the tool does not re-execute. |

All cut points' stall snapshots are `canStop=true/state=streaming`, and all completions are `canStop=false/state=idle`. SSE-ST-05's Agent log further proves `content_block_stop` is the actual tool commit boundary: the same toolCallId shows only one `tool.call.started/completed`, and the successful result then becomes the stream recovery anchor.

The production default base idle timeout is `600000ms`, the first recovery request's idle timeout is `630000ms`, and each later one adds `30000ms`. This E2E only shortens the current worker's base value; it verifies the state machine and side-effect boundaries, never claiming production recovers after 1 second.
