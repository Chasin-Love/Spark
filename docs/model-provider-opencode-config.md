# Model Provider OpenCode Config

## Status

> Historical implementation note, superseded by the Config/Registry/ModelFactory design of the Provider Refactor. The
> `config.json`, Runtime Model and Registry Snapshot delivery in this text are only for understanding the pre-migration code, not current fact.
> For the current design see `docs/working-memory/provider-refactor/design/`.

This historical scheme once replaced the `forge.model-providers.v1` catalog and the `model-providers.v2.json` store, and was later
superseded by the current `.spark/v2/provider_config.json`, Spark Built-in Release and per-Environment own Registry scheme.

## File boundaries

| File                                             | Semantics                                                    |
| ------------------------------------------------ | ------------------------------------------------------------ |
| `~/.spark/v2/config.json`                        | Authoritative source of app model providers, containing the `provider` field (see Provider Schema). |
| `~/.spark/v2/model-providers.json`               | One-time migration source; only valid old content is read, and the original file is kept unchanged after migration. |
| `~/.spark/v2/model-providers.v2.json`            | Fully ignored: not read, not deleted, not migrated.          |
| `~/.spark/cli/config.json`                       | Config file used by the standalone CLI; does not take part in app provider migration. |
| `models_catalog_china_llm_forge_2026-06-03.json` | Source for completing model metadata when migrating the legacy `model-providers.json`. |

When `config.json` already exists and contains a valid `provider`, the old file does not overwrite the user's new config.

## Provider Schema

The Provider structure is compatible with the provider shape of the opencode config, and aligns toward the agent's provider definition.
When Spark writes back it no longer writes the top-level `$schema`, nor the `forge` extension object, nor internal derived fields such as the provider top-level
`api`, `npm`, `endpoints`. The request address is written only in `options.baseURL`.

The provider transport type uses `kind`:

```jsonc
{
  "provider": {
    "deepseek": {
      "name": "DeepSeek",
      "kind": "openai-compatible",
      "options": {
        "apiKey": "sk-...",
        "baseURL": "https://api.deepseek.com/v1",
      },
      "models": {},
    },
  },
}
```

Migration compatibility rules:

- When reading an old file the top-level `$schema` is still accepted, and is removed on write-back.
- When reading an old file the provider top-level `api` is still accepted, only as the fallback source for `options.baseURL`.
- When reading an old file `npm` is still accepted, and converted into a `kind` without the `@ai-sdk/` prefix.
- When reading an old file the provider/model `forge` extension object is still accepted.
- When `config.json` already has `kind` or `options.baseURL`, the runtime follows the new structure fields;
  leftover `endpoints`, `apiFormat`, `defaultKind`, `forge` are only migration input when the new fields are missing.
- On write-back, the provider top-level `api`, `npm`, `endpoints`, `apiFormat`, `defaultKind`,
  `providerMappings`, `createdAt`, `updatedAt`, the provider/model `forge` extension object, and
  the old `forge*` prefixed keys in `providerMappings` are all removed.
- Fields the app needs internally, such as `endpoints`, `apiFormat`, `defaultKind`, are derived by storage on read from
  `kind + options.baseURL`.
- The settings page Base URL input and the `options.baseURL` read/write must keep the path segment the user configured; the suffixes must not be
  removed automatically just because `kind` is `openai` / `openai-compatible` / `anthropic`, such as `/v1`,
  `/responses`, `/chat/completions`. A historical catalog / legacy endpoint may,
  during migration, keep doing the compatibility normalization of "full operation URL -> runtime base URL", but it must not act on the user's current input.
- Spark's own built-in/plan-type providers currently all use the `anthropic` runtime, and no longer use model-level
  `kinds` to express multi-protocol capability under a single provider.

## Model Schema

Models keep the following main fields:

- `name`
- `reasoning`
- `limit`
- `modalities`
- `options`
- `headers`

`reasoning` is for the UI, the config page and the Spark Protocol, and says whether the model supports thinking and the reasoning strength levels that can be
shown. The App only stores and delivers the level values, such as `high`, `max`; which fields in the provider request these values map to is
maintained by forge-cli, and the app no longer stores provider-specific `model.variants` in `config.json`.

```jsonc
{
  "deepseek-v4-pro": {
    "name": "DeepSeek V4 Pro",
    "reasoning": {
      "enabled": true,
      "variants": ["high", "max"],
      "defaultVariant": "max",
    },
    "limit": {
      "context": 1000000,
      "output": 384000,
    },
    "modalities": {
      "input": ["text"],
      "output": ["text"],
    },
  },
}
```

## Request parameter merging

The app side only projects the provider, model, context/output limit, current thought level and the reasoning
variants available to the current model. The mapping from reasoning strength to provider options within one model request is done inside forge-cli,
and is not delivered from the app config.

```text
provider.options
  -> model.options
  -> forge-cli 根据 selected reasoning level 生成供应商请求字段
```

`reasoning.variants` is the only source of the reasoning level list on the app side. The historical `model.variants` is accepted by the schema only as old
config leftovers; after being read it generates no app-internal provider patch, and it is cleaned on write-back.

When reading `config.json.provider[].models[]`, `model.limit.context` and `model.limit.output`
are the standard source. To stay compatible with early test configs and historical leftovers, the read boundary also accepts the top-level
`model.contextWindow` / `model.maxOutputTokens` as a fallback; once persisted again they are still written back uniformly as
`model.limit.context` / `model.limit.output`, and the top-level fields are not spread further.

## Migration

Migration reads only from `~/.spark/v2/model-providers.json`. Two historical shapes are supported:

1. The old bare array `ModelProviderConfig[]`.
2. `{ schemaVersion, providers }` mistakenly written into the old file in the past.

Migration rules:

- `id` -> `provider` map key。
- `name` -> `provider[id].name`。
- Default runtime protocol -> `provider[id].kind`, with the value `anthropic`, `openai` or `openai-compatible`.
- `apiKey` -> `provider[id].options.apiKey`。
- Default endpoint runtime base URL -> `provider[id].options.baseURL`.
- `headers` -> `provider[id].headers`。
- `models[]` -> `provider[id].models`。
- `contextWindow` -> `model.limit.context`。
- `maxOutputTokens` -> `model.limit.output`。
- `modalities` -> `model.modalities`。
- Old `reasoning.levels[level][kind]` -> `model.reasoning.variants`; the provider-specific patch
  is no longer written to `config.json`.

When a model ID ends with `[1m]`, the App forces the values below to converge in the storage normalization, settings page save and Spark Protocol projection stages:
`contextWindow` / `model.limit.context` to `1000000`, so that the settings page, the desktop
continuous chain, the phone remote-control replayable recovery chain and the agent context meter use the same 1M denominator,
and are not overridden by a 128k saved in an old config or a smaller value the user typed by hand.

Models in the old `model-providers.json` often have only a string id, without model facts such as `contextWindow`,
`maxOutputTokens`, `modalities`, `reasoning`. During migration the local
`models_catalog_china_llm_forge_2026-06-03.json` is used to fill the missing metadata by model id;
for example `deepseek-v4-pro` gets `contextWindow: 1000000` from the catalog, avoiding falling to the old
128k fallback value. `model-providers.v2.json` takes no part in reading or migration.

After a successful migration `~/.spark/v2/config.json` is written atomically, and the old file is not modified.

## App and Agent boundary

The App settings page reads and writes `~/.spark/v2/config.json`, and projects out:

- The UI compatibility DTO, for the settings page and chat page to display.
- `ForgeProviderRegistrySnapshot`, for the app service to resolve the currently selected model within this process.

The Agent's `--stdio` mode does not read the app config file. It only consumes the runtime
model config delivered by the app through the protocol: the current provider, current model, context/output limit, current thought level, and the reasoning variants
available to the current model. The reasoning provider options needed to generate a request are maintained by forge-cli according to the level value.
The UI provider/model list is based on the app-side `modelProviderService`, and does not depend on the agent snapshot
returning the full catalog.

The remote-control chain keeps following the shared-host attachment boundary: the phone `/remote` does not start a separate
agent runtime for provider config, and does not read the remote machine's own provider config.

## Verification

Must cover:

- With only `model-providers.json` present it can migrate into `config.json.provider`.
- The written config contains no top-level `$schema`.
- The written provider uses `kind`, and contains no provider top-level `api`, `npm`, `endpoints`,
  `apiFormat`, `defaultKind`, `providerMappings`, `createdAt`, `updatedAt` or `forge`
  extension object.
- When a legacy string model is migrated, `contextWindow` and other metadata can be filled from the local catalog.
- With only `model-providers.v2.json` present it does not migrate, and the result equals having no old provider config.
- When `config.json.provider` already exists it is not overridden by the old config, but is cleaned into the new schema.
- After the settings page saves a provider, only `config.json` is modified.
- Agent `--stdio` initialization and `session/send` do not receive the full provider registry, only the current model runtime config.
- The UI model selection list comes from the app provider data source, and the agent snapshot only needs to provide the current model state.
- The standalone CLI is still affected only by `~/.spark/cli/config.json`.
