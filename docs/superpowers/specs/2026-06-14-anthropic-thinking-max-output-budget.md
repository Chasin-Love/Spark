# Anthropic Thinking Max Output Budget

## Background

For a MiMo Anthropic-compatible request with `thinking.type = "enabled"`, the AI SDK counts the request-level `maxOutputTokens` and the fixed `thinking.budgetTokens` together into the final provider-visible `max_tokens`. When the model metadata's `maxOutputTokens` already equals the provider's maximum output limit, adding the thinking budget on top pushes the final `max_tokens` beyond the provider's supported range.

The failed request in the field:

- provider/model: `default-mimo/mimo-v2.5-pro`
- requestId: `d19aedba-9da4-477a-9765-696c9cb5eb00`
- request `maxOutputTokens`: `131072`
- request `thinking.budgetTokens`: `1024`
- provider error: `max_tokens 132096 is out of supported range (0, 131072]`

## Goals

- Under the Anthropic transport, the `maxOutputTokens` chosen by core is the total budget shared by thinking and visible output, and the final provider `max_tokens` must not exceed it.
- When fixed thinking exceeds the total budget, only the thinking budget of the current request is capped, without modifying the shared provider options.
- Non-Anthropic transports keep their existing behavior.
- When no fixed thinking budget is enabled, the existing behavior is unchanged.

## Plan

The fixed thinking budget must be smaller than the final `max_tokens`, i.e. capped at `min(configuredBudget, max_tokens - 1)`.
Spark sends requests through the AI SDK, and the AI SDK adds `maxOutputTokens` and the thinking budget together, so the two
request values are projected uniformly at the adapter request-option construction stage:

```text
effectiveThinkingBudget = min(configuredThinkingBudget, requestedMaxOutputTokens - 1)
aiSdkMaxOutputTokens = requestedMaxOutputTokens - effectiveThinkingBudget
```

When the normalized total budget is below 2, fixed thinking and visible output cannot both get at least 1 token. The adapter
must throw `InvalidModelRequest` before any network request, must not synthesize a zero or negative thinking budget, and must not silently turn off
the user-configured thinking. The Anthropic official 1,024-token floor is not introduced here; budgets of 2 or more keep being
projected by the formula above, preserving the protocol room of Anthropic-compatible BYOK endpoints.

For example, with a Compact total budget of 20,000 and fixed thinking of 32,000, this request uses
`thinking.budgetTokens=19,999` and `maxOutputTokens=1`, and the AI SDK finally sends
`max_tokens=20,000`. The projection must clone the current request's Anthropic options, so the later main request still uses the original 32K
thinking config.

`requestedMaxOutputTokens` still follows the existing rules:

- An explicit request `maxOutputTokens` wins.
- When omitted on the Anthropic transport, the adapter default `32000` still applies.
- When omitted on non-Anthropic transports, it stays unset.

The preflight candidate/baseline selection is unchanged, Compact thinking is not turned off, and no minimum, retry,
fallback or side-request special case is added.

## Verification

- Unit tests cover Anthropic `generateText` and `streamText` deducting the budget under a fixed thinking budget.
- Unit tests cover total budgets of 0.5 and 1 returning `InvalidModelRequest` before the request is sent, while a total budget of 2 still projects to
  1 token of thinking and 1 token of visible output.
- Unit tests cover fixed thinking above the total budget synchronously capping this request's options, with the original options unchanged.
- A wire test covers the Compact scenario finally sending `max_tokens=20000` with `thinking.budget_tokens=19999`.
- Unit tests cover the OpenAI-compatible transport being unaffected.
- Run `pnpm typecheck` and `pnpm lint`.
