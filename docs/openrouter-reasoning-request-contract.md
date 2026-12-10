# OpenRouter Messages reasoning-parameter fix

## Scope and basis

2026-09-14: Air's GLM-5.3 connection test sent `thinking.type=enabled` without
`thinking.budget_tokens`, and was rejected by OpenRouter's Messages request validation (400).
The same prompt, key, and model with `adaptive + output_config.effort=low` returned 200 and finished completely.

- [OpenRouter Messages API](https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-a-message)：
  `enabled` must carry an integer `budget_tokens`; `adaptive` requires no budget.
- [OpenRouter Claude 4.6 迁移说明](https://openrouter.ai/docs/cookbook/evaluate-and-optimize/model-migrations/claude-4-6) (OpenRouter Claude 4.6 migration notes):
  adaptive and budget modes are different mechanisms; a budget-less enabled must not substitute for adaptive.

## Decisions

- Only fix the same kind of mapping for GLM, DeepSeek, Kimi K2, Qwen, and MiMo on OpenRouter Messages.
  These models' vendor-compatible Maps produce a budget-less enabled; they cannot be applied to OpenRouter directly.
- Use site-specific rules: the off level sends `thinking.type=disabled`; everything else uses adaptive,
  effort passed through unchanged, and a boolean-on `enabled` level maps to `high`. No arbitrary fixed budgets are added.
- Keep the existing level value ranges, output caps, model membership, enablement, and other capabilities; existing dedicated mappings
  for GPT, Claude, Kimi K3, etc. are unchanged. The old Claude budget strategy is not redesigned this time.
- The rule only matches `https://openrouter.ai/api`, an optional `/v1`, and a trailing slash, and the API must be
  `anthropic-messages`. Self-built Providers are equally affected, independent of Provider ID/template ID.
- No changes to other sites, Chat/Responses, personal Maps, or fixed manual configs; no data migration.
  No model-name branches are added in the Runtime. Desktop/remote reuse the same config resolution chain, with no new state or protocol.
- Fable already uses adaptive; the local 403 clearly comes from a region restriction and is not bypassed by changing the Map.

## Acceptance

- Parse the full effective config from the release JSON, enumerating every model and legal level of the OpenRouter template:
  no enabled may lack a legal budget; off must not become on.
- Explicitly assert adaptive + effort for the affected models; check that other sites/APIs and Personal overrides are unchanged.
- Keep the wire validation of Maps serialized by the real SDK and the low output cap (1 token) compatibility assertions.
- Do not write region-restricted models as passing real calls; do not auto-publish remote configs or modify user configs.

## Verification record (2026-09-14)

- The new config tests: 12 failed and 2 passed before the change; all 14 pass after the fix.
- 133 tests pass across 7 files covering config, catalog, historical Maps, layout, and release structure.
- 88 tests pass for real-SDK new-model wire and the second batch of catalog wire; 8 new OpenRouter
  cases cover the five model families and the off level. Only the network is intercepted; a mocked 200 never proves server support.
- Typecheck, format, and architecture checks pass; Lint: 0 errors, 42 pre-existing warnings.
- Air connected directly to OpenRouter, using the request shape resolved from the release config above and the original connection-test prompt,
  `low`, `max_tokens=1000`; both runs returned HTTP 200, `end_turn`, `message_stop`:

| Model                        | Result             |
| ---------------------------- | ------------------ |
| z-ai/glm-5.3-flash           | HTTP 200, finished |
| deepseek/deepseek-v4.1-flash | HTTP 200, finished |

The earlier GLM-5.3 adaptive control also succeeded completely.
The other models were not individually requested online; the Fable region restriction remains. No new packages were installed, Air's personal config was not modified, and no online config was published.
