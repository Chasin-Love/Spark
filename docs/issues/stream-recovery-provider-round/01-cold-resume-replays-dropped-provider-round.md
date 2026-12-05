# After stream recovery, cold resume replays one more server-side tool round than live

Status: needs-triage

## Symptom

One model response contained, in order, a local tool, a server-executed tool (whose result never arrived) and a read-only local tool. The read-only tool executed early in the stream and
committed its result, then the stream failed and stream recovery began. After that:

| Request              | Tool results                                    |
| -------------------- | ----------------------------------------------- |
| The next live request | `[write (interrupted during recovery), read]`  |
| The next request after cold resume | `[native (INTERRUPTED error result), write, read]` |

The two sides' request bytes differ: after a restart the cache misses from this message on, and the model sees a server-side call after restart that it had not seen before.

Repro: the `stream-failure` scenario in `apps/spark-cli/packages/bootstrap/tests/tool-history-order.test.ts`.

## Root cause evidence

- When a local tool has already committed, stream recovery goes through `streaming-tool-coordinator.ts`'s `recoverFromModelFailure` →
  `commitAcceptedToolSettlement`. It only commits the local tools (`settlement.toolCalls`) into the live history;
  the server-side round was already persisted by `provider-tool-rounds/cards.ts` during the stream, but never entered the live history.
- This path never marks the assistant message with `StreamRecoveryDiscarded`. Only when no local tool was accepted at all does
  `recoverPartialAssistantOutputFailure` set that mark. So the hydrator does not strip the tool part carrying
  the `providerExecuted` mark in this message, and cold resume replays this round.
- The "replay" section of [Anthropic Stream Compat](../../../apps/spark-cli/docs/design/v2/model/anthropic-stream-compat.md)
  only requires a voided attempt to strip server-side rounds on both the live and cold-resume sides; it does not cover this "tools already committed" recovery path.
- It also exists on `origin/staging` `4637771911`: back then this test failed at an earlier assertion and never reached the cold-resume comparison.
  It was not introduced by [Assistant content block order](../../../apps/spark-cli/docs/design/v2/model/assistant-block-order.md).

## To decide

The fix direction needs deciding first:

- live keeps this attempt's server-side round (`commitAcceptedToolSettlement` commits it too), or
- cold resume strips it (this path also marks the message or part, and the hydrator filters by the mark).

Whether this attempt's text and thinking blocks persist and enter the live history on this path is unverified, and needs confirming together before the fix.

## Test

The `stream-failure` scenario currently asserts the known difference (cold resume has one extra `native` result). After the fix, delete this branch
and go back to "cold resume equals live".
