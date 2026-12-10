# Agent Auto Compact Output Reserve Design

## Background

Before sending a model request, the Agent runtime uses `contextWindow - outputReserve` as the input-side auto-compact budget. When `maxOutputTokens` is explicitly configured, the auto-compact policy uses it; otherwise the old logic fell back to `32_000`.

When the Anthropic adapter receives no `maxOutputTokens`, it defaults main model requests to `64_000` output tokens. With thinking on, the final Anthropic request body can also stack the thinking budget on top of `max_tokens`, for example `64_000 + 1_024`.

So when the model's `limit.output` is not configured, the auto-compact budget and the real model request budget disagree on defaults: the compact side reserves `32_000` for output while the request side asks for `64_000`, leaving the input-side threshold too loose.

The model catalog also has many models with `limit.output > 64_000`, some even equal to or beyond `limit.context`. If the auto compact threshold directly used those huge output caps, `effectiveContextWindow` would be deducted to a tiny value or even 0, making conversations compact too early or repeatedly while plenty of messages remain. The threshold needs a policy-driven output reserve, not the provider's claimed maximum output as the standing per-turn reserve.

## Goals

- When `maxOutputTokens` is not configured, the agent auto compact default output reserve is `64_000`.
- An explicitly configured `maxOutputTokens` still wins over the default, but both the auto compact threshold and the output cap in real model requests are capped at `64_000`.
- `summaryReserveTokens` stays a test or policy override, but its default and cap follow `64_000`.
- The compact log's `effectiveContextWindow`, `inputBudgetTokens`, `outputReserveTokens` reflect the capped reserve the compaction threshold used; `maxOutputTokens` keeps recording the model's real config.

## Non-goals

- The user config file format is unchanged.
- `limit.output` is not forced onto every custom model.
- The adapter's existing Anthropic default `64_000` behavior is unchanged.
- Provider usage + incremental input estimation is not implemented in this change.

## Behavior

When `maxOutputTokens` is missing from the runtime config:

```text
outputReserveTokens = 64_000
effectiveContextWindow = contextWindow - min(64_000, contextWindow)
autoCompactThreshold = floor(effectiveContextWindow * 90%)
```

When `maxOutputTokens` exists in the runtime config:

```text
rawOutputReserveTokens = maxOutputTokens
outputReserveTokens = min(rawOutputReserveTokens, 64_000)
effectiveContextWindow = contextWindow - min(outputReserveTokens, contextWindow)
```

Example: `contextWindow = 200_000` with no `limit.output`:

- Old logic: `effectiveContextWindow = 168_000`, threshold `151_200`
- New logic: `effectiveContextWindow = 136_000`, threshold `122_400`

This makes auto compact trigger earlier under the Anthropic default output budget, keeping the input-side budget from being looser than the real request.

Example: `contextWindow = 200_000` with `limit.output = 131_072`:

- Old logic: `effectiveContextWindow = 68_928`, threshold `62_035`
- New logic: `effectiveContextWindow = 136_000`, threshold `122_400`

This keeps an oversized output cap from eating through the input-side budget; the model catalog can still keep `maxOutputTokens = 131_072` as raw capability info, but runtime requests are capped by the rule below.

The same cap also applies when the same model request goes to the provider:

```text
requestMaxOutputTokens = min(configuredMaxOutputTokens, 64_000)
provider max_tokens <= 64_000
```

Anthropic thinking requests keep the existing thinking budget deduction: first cap the configured max output at `64_000`, then deduct the fixed thinking budget, so the `max_tokens` the AI SDK finally assembles never exceeds `64_000`.

## Verification

- `apps/spark-cli/packages/core/tests/compact-policy.test.ts` covers the default reserve of `64_000` when `maxOutputTokens` is not configured.
- `apps/spark-cli/packages/core/tests/compact-policy.test.ts` covers the auto compact reserve capped at `64_000` when `maxOutputTokens > 64_000`.
- `apps/spark-cli/packages/core/tests/runtime-model-anomaly.test.ts` covers the cap on the `maxOutputTokens` the runtime passes to the model adapter.
- `apps/spark-cli/packages/adapters/tests/runner-options.test.ts` covers the cap on `maxOutputTokens` in AI SDK request options, and that the final Anthropic request after the thinking deduction stays within `64_000`.
- Regression run:
  - `pnpm --dir apps/spark-cli/packages/adapters exec vitest run tests/runner-options.test.ts tests/runner.test.ts`
  - `pnpm --dir apps/spark-cli/packages/core exec vitest run tests/runtime-model-anomaly.test.ts tests/compact-policy.test.ts`
  - `pnpm typecheck`
  - `pnpm lint`
