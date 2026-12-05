# Tool result settlement

Registers the existing `settleToolResults` boundary, keeping the original method path and call style. The contract reuses the method types and adds no executor, state copy or persistence step. After a result enters history, the session capability tags are set synchronously from the result (read-only on the result, through the `session-features` contract; the tag entry write is queued asynchronously by that module and does not enter this settlement's wait chain).

```text
Whole batch of execution results → synchronously written into the two Runtime histories → original async persistence and recovery anchor
```

- The Runtime is still the only owner of history; the caller passes in the original callID, tool declaration and result, and does not execute the tool again.
- The wrapper mark of a DeferredToolCall is saved with the target result; model projection and cold recovery keep using the original chain.
- A persistence failure must not leave an in-process history with a call but no result; cancellation follows the existing whole-batch wrap-up rules.
- This registration does not change desktop continuous or phone replayable delivery.

Runtime regression is in `tests/runtime-tool-result-settlement.test.ts` and `tests/runtime-streaming-tool-part-identity.test.ts`.
