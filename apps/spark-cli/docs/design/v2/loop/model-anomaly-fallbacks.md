# Model anomaly fallback design record

## Document scope

This document records fallback strategies of the agent loop for anomalous model behavior, as the basis for later implementation. It focuses on scenarios such as too many tool calls, repeated tool calls, abnormal provider termination, streaming request failure, context overflow and malformed tool calls.

Core principle: **Spark targets long-running tasks; the tool call count has no hard stop condition and no default global cap such as 100**. Hard stops are only used for clear resource or safety boundaries, such as user cancellation, permission denial, tool timeout, output truncation, process termination, provider retry limit, unrecoverable context overflow, etc.

---

## 1. Common fallback approaches

- No global hard `max tool calls` limit; the `tool_calls` count is mainly for metrics. Configs like `maxSteps`, even if present, still pass tools to the model at runtime; they are essentially advisory soft limits.
- The turn loop is driven by `needs_follow_up`: when the model wants tools, execute them and feed results back; the turn ends only when there is no tool follow-up.
- The same tool with the same JSON input many times in a row can serve as a doom loop signal, handled via permission confirmation or a model-visible hint.
- When the provider returns `stop` but also carries tool calls, keep processing the tool calls to avoid ending too early.
- A malformed/unsupported tool call is first repaired; on failure it becomes a model-visible error output, and only fatal errors terminate the turn.
- Stream retry and request retry each have their own limits; a context limit can trigger auto compact.
- API/stream errors, context overflow, oversized tool output and bash/webfetch timeouts each have their own fallback.

---

## 2. Spark design principles

1. **Long-running tasks first**: the tool call count is only a telemetry/diagnostic input, not a runtime gate; the call count is not limited by default.
2. **Observable anomaly fallbacks**: all retries, compacts and fallbacks must emit events carrying `traceId`, `turnId`, `spanId` or a linkable parent-child relationship.
3. **The model self-corrects first**: if anomaly warnings are introduced in the future, they can only be model-visible hints; they must not disable tools, throw `ToolMaxCalls` or directly end the turn.
4. **Resource boundaries may still hard-protect**: tool timeouts, output size, process cancellation, permission denial, user interruption and unrecoverable provider errors may hard-fail or interrupt. Per-tool resource budgets also fall in this category, such as the WebSearch count per ask of a dynamic workflow subagent (`tool/13-websearch.md`): exceeding the budget only makes that tool return a model-visible error, without changing the tools list, ending the turn, or counting against other tools' call counts, so it is not a tool call count cap.
5. **Do not swallow errors**: low-level errors keep their original cause; only the loop boundary decides whether to turn them into a model-visible warning, a user prompt or a turn error.

Model network retries are executed by the Spark adapter itself, not the AI SDK's internal retry. The default retry count is 10, corresponding to `maxAttempts = 11` in events; logs need to record both `maxAttempts` and the derived `maxRetries`. The backoff strategy should support exponential backoff, jitter, `retry-after-ms` and `retry-after`, where provider headers override local backoff only when the wait time is reasonable.

---

## 3. tool call counting strategy

### 3.1 Configuration contract

`maxToolCalls` is no longer a runtime config. The tool call count is only used for logs, traces, metrics and diagnostic views. No global tool call warning threshold is provided by default; if anomaly reminders are needed later, they should go into a separate guard config with non-blocking semantics.

```typescript
interface ModelAnomalyGuardConfig {
  /**
   * Optional: when cumulative tool calls within a single turn exceed this value, inject a warning into the model.
   * No reminder when unconfigured. Not a hard stop condition.
   */
  toolCallWarningThreshold?: number;

  /**
   * How many consecutive occurrences of the same tool name + stable JSON input trigger a repeated-call warning.
   * Default 3.
   */
  repeatedToolCallWarningThreshold?: number;

  /**
   * Maximum number of budget-class warnings injected per turn, to avoid the warnings themselves causing context noise.
   * Default 3.
   */
  maxBudgetWarningsPerTurn?: number;
}
```

The historical `maxToolCalls` config should no longer affect runtime behavior. During migration the config parsing layer may ignore it or mark it deprecated, but the core runtime must not read it and must not throw `ToolMaxCalls`.

### 3.2 Runtime behavior

The runtime performs the context/token compact check before each model request. As long as the model still needs tool follow-up, it keeps executing tools and feeding results back; if the active context reaches the compact threshold, a mid-turn compact runs before the next model request, and the current task continues after compact succeeds. When the provider explicitly returns context overflow, each model-step retry chain runs at most one reactive compact; in-place retries do not reopen compact, and the guard resets only after a complete tool result batch advances to the next model step. Auto/reactive compact also share the `<3 tool turns / 3 consecutive refills` fast-refill breaker, i.e. the `next_turn` guard reset and rapid-refill breaker.

When the total tool call count exceeds some number, do not change the tools list, do not inject messages forbidding tools, and do not end the turn.

### 3.3 Event contract

```typescript
interface ModelAnomalyWarningPayload {
  category: 'tool_call_budget' | 'repeated_tool_call' | 'provider_finish_mismatch' | 'malformed_tool_call';
  severity: 'info' | 'warning';
  observedCount?: number;
  threshold?: number;
  toolName?: string;
  toolCallId?: ToolCallId;
  warningInjected: boolean;
  modelVisibleMessageId?: string;
}
```

Event requirements:

- `traceId` is required, following the current turn.
- `turnId` is required.
- The event itself does not represent turn failure.
- If the warning copy contains a model input summary, it must be redacted and truncated.

---

## 4. Repeated tool call warnings

Repeated tool calls are a stronger loop signal than the total count. Identify consecutive repeats by `toolName + stableJson(input)`:

- Trigger a warning after 3 consecutive repeats by default.
- Only warn the model; do not hard-stop because of repetition itself.
- For tools with side effects, still leave it to the permission system and tool contract to decide whether approval or denial is needed.
- `stableJson` must use structured serialization, not ordinary string concatenation.

The warning content should include the concrete tool name and repeat count, but must not directly expose the full sensitive input.

### 4.1 Precise definition of consecutive

The runtime maintains a repeated-tool-call streak that lives for a single turn lifecycle:

- The comparison key is `toolName + stableJson(input)`.
- Tool calls enter streak judgment one by one in the order the model produced them; when one assistant round returns multiple tool calls at once, they are also processed one by one in return order.
- Only when **the current tool call's comparison key is exactly the same as the previous tool call's** does the streak increment; otherwise it resets to 1 and switches to the new comparison key.
- Runtime-injected events such as `tool` results, permission events, scheduler events and compact events do not participate in streak comparison and do not interrupt the streak on their own.
- After any new user input enters the current turn, the streak must reset, to avoid misjudging continued attempts after an explicit user correction as a doom loop.
- The streak must reset when a new turn starts.

### 4.2 Warning trigger semantics

- A warning fires only once when the streak **first crosses the threshold**; for example with the default threshold of 3, the 3rd identical call triggers the warning, and the 4th and 5th do not re-inject the same warning until the streak is broken and re-accumulated.
- The warning both emits a session event and injects a `<system-reminder>`-style visible hint into the model before the next model request.
- The reminder exposes only the `toolName` and repeat count and does not echo the full input; a redacted summary may be kept in the runtime log when necessary.
- If the warning injection count for a single turn has reached `maxBudgetWarningsPerTurn`, the event should still be emitted, but with `warningInjected=false`, to avoid the reminder itself becoming context noise.

---

## 5. Other model anomaly fallback list

| Scenario | Fallback strategy | Hard stop? |
|------|----------|------------|
| Many tool calls | Only record telemetry/trace; optional non-blocking warning | No |
| Consecutive repeated identical tool calls | Inject a model warning and emit an event; go through the permission policy when there are side effects | No |
| provider `stop` but with tool calls | Process the tool calls first and record the provider mismatch | No |
| malformed tool arguments | Turn into a model-visible tool/function error so the model can correct it | No, unless the schema/adapter cannot construct the feedback |
| empty non-stop model result | Turn into `model_error`, emit `turn_error` and show the error in the TUI transcript | Yes |
| unsupported tool name | Feed back a model-visible error indicating the available tool range | No |
| stream disconnect / idle timeout | Retry per the provider retry strategy; turn error after the limit | Yes after the limit |
| request 429/5xx/network | Retry per the retry policy, recording attempt and backoff | Yes after the limit |
| context overflow | Try auto compact; continue after compact succeeds | Yes after compact fails |
| tool output too large | Truncate and keep the artifact/ref | No |
| tool timeout / user cancel | Produce an aborted/timeout tool result or turn cancel | Depends on the tool contract |

---

## 6. Follow-up implementation tasks

1. Update contracts: add the `ModelAnomalyWarning` event and payload schema.
2. Update runtime config: remove the core runtime's `maxToolCalls` read path.
3. Update runtime: delete the hard-stop logic that throws `ToolMaxCalls` beyond `maxToolCalls`.
4. Keep the normal tool follow-up sequence of prompt/message history, ensuring more than 100 tool calls produces no special provider-visible message.
5. Add repeated tool call detection: count by consecutive identical `toolName + stableJson(input)`.
6. Add tests:
   - More than 100 tool calls in a single turn does not throw.
   - Tool result follow-up still executes after more than 100 tool calls.
   - The tool call count never generates a provider-visible message forbidding further tool calls.
   - Consecutive repeated tool calls trigger the repeated warning.
7. Keep resource hard-protection tests: tool timeouts, output truncation and user cancellation are still handled per the tool contract.

---

## 7. Current implementation differences

Current implementation goal: `packages/core/src/runtime.ts` no longer uses `maxToolCalls` as a hard limit; the tool call count is only used for logs and result statistics.

Current `packages/contracts/src/errors/index.ts` still contains `ToolMaxCalls`. During migration it may be kept for a while for compatibility with historical events or old tests, but the new runtime must not treat exceeding the tool call budget as a turn error.
