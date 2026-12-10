# Lite Model Tier Implementation Plan

## Background

Spark's first-version model scheduling needs only two capability tiers:

- `main`: the main model, handling the ordinary agent loop, code changes, complex reasoning and default tool calls.
- `lite`: the lightweight model, handling low-risk, short-context, structured small tasks.

`lite` must be an optional capability. When the user does not configure `lite`, all lite requests resolve to the current `main`, ensuring a single-model config is still fully usable.

## Goals

1. Use the `lite` name uniformly in the spec, contracts, config and runtime.
2. Remove the old `small` / `small_model` config compatibility and expose only `lite`.
3. Build one explicit model resolution entry, so business logic only expresses the request role and does not assemble model strings directly.
4. The first version does no automatic task complexity classification and uses `lite` only in explicit scenarios.

## Non-goals

- Do not build a large model catalog.
- Do not build an automatic main/lite classifier.
- Do not add a `SPARK_MODEL_LITE` environment variable. If an environment variable is truly needed later, its purpose, priority, error behavior and test coverage must be added first.
- Do not scatter provider compatibility branches into the core runtime.

## Config contract

Recommended single-model config:

```json
{
  "provider": {
    "deepseek": {
      "kind": "openai-compatible",
      "name": "DeepSeek",
      "options": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "sk-..."
      },
      "models": {
        "deepseek-v4-pro": {}
      }
    }
  },
  "model": "deepseek/deepseek-v4-pro"
}
```

When `main` and `lite` need to be distinguished:

```json
{
  "provider": {
    "deepseek": {
      "kind": "openai-compatible",
      "options": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "sk-..."
      },
      "models": {
        "deepseek-v4-pro": {},
        "deepseek-chat": {}
      }
    }
  },
  "model": {
    "main": "deepseek/deepseek-v4-pro",
    "lite": "deepseek/deepseek-chat"
  }
}
```

Resolution rules:

1. A `model` string is equivalent to `model.main`; the value must be `provider/model`.
2. `model.main` / `model.lite` accept only `provider/model` strings and do not accept an inline target.
3. `model.lite` is optional; if missing, the `lite` role resolves to the current `main`.
4. `small_model` and `model.small` are no longer accepted as compatibility input, and the schema must reject them.
5. If `model.lite` points to a non-existent provider/model, the error is attributed to `provider_not_configured` or `model_not_found`, and must not silently fall back to main.
6. `apiKey` and `headers` belong to the provider connection config and are read first from `provider.*.options`; when `apiKey` is not configured the adapter may fall back to environment variables, but no `apiKeyEnv` user field is exposed.

## Role resolution contract

Add a unified resolution entry:

```typescript
type ModelRequestRole = "main" | "lite" | "compact" | "review" | "subagent";

interface ModelRoleResolver {
  resolve(role: ModelRequestRole, context: ModelRoleContext): ModelRef;
}
```

Default mapping:

| Role | Default model |
|------|----------|
| `main` | `model.main` |
| `lite` | `model.lite ?? model.main` |
| `compact` | `model.main` |
| `review` | `model.main` |
| `subagent` | parent model |

Later, the role policy may point `compact` or a specific subagent at `lite`, but the first version does not change this automatically.

## First batch of lite use cases

Wire it in only for explicit low-risk scenarios:

- Local TUI session title generation; if the user has not configured `model.lite`, this request must resolve to the current default/main model, but `modelRef.role` is still recorded as `lite`. Spark app-server and headless do not enable title generation by default.
- Short summaries of tool batches.
- Structured judgments for hook prompts.
- away summary / idle summary。
- Simple permission explanations or read-only classifiers.

Not used for:

- The main agent loop that needs cross-file changes.
- Destructive tool decisions.
- Compact body summaries, unless a later spec explicitly allows it.
- The final conclusion of a review or security judgment.

## Implementation order

1. The spec is updated: `docs/design/v2/model/README.md` and the loop interface draft use `lite`.
2. Contracts：
   - `ModelRole.Small` becomes `ModelRole.Lite`.
   - `RuntimeConfig.model` is resolved from the provider-first config into `{ main, lite? }`.
   - User config does not keep the `RuntimeConfig.model.small` compatibility entry.
   - User config does not keep the inline target compatibility entry.
3. Config adapter：
   - File config reads `model.lite`.
   - Reject `model.small`, `small_model` and inline target.
   - Do not add a lite environment variable.
4. Bootstrap/runtime：
   - Introduce `ModelRoleResolver` or an equivalent helper.
   - The runtime no longer holds a single `defaultModelRef` as the only source for all requests.
   - Ordinary requests use `role: "main"`.
   - Explicit low-risk sidecar tasks use `role: "lite"`.
5. Events/logging：
   - `model.request` and network status events record the final `ModelRef`.
   - A `requestedRole` must also be recorded, to explain why a request went to `lite` or inherited `main`.
6. Tests：
   - First add contracts/config/resolver unit tests.
   - Then connect the runtime scenario tests.

## Test requirements

Must cover:

- When `model.lite` is not configured, `lite` resolves to `main`.
- When `model.lite` is configured, lite scenarios use lite, and main scenarios still use main.
- The schema rejects `small_model`, `model.small` and inline target.
- When the lite provider is not configured, a structured error is returned with no silent fallback.
- Session/model events contain the final `ModelRef` and the request role.
- A subagent inherits the parent by default, and is not automatically downgraded because lite exists.

Verification commands:

```text
npm run lint
npm test
```

## Acceptance criteria

- A single-model user can keep working without any new config.
- A two-model user only needs to configure `model.lite` to let explicit sidecar tasks use the lightweight model.
- Core business logic does not read config keys or environment variables directly, and gets the model only through the role resolver.
- `small` / `small_model` are no longer accepted as user config, events or public API input.
