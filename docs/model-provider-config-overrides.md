# Model Provider Config Metadata Merge

## Background

The App-side authoritative source for model providers is the `provider` field of `~/.spark/v2/config.json`. This file may come from
an old-version migration, remote sync, manual user editing or a settings page save. Model metadata the user has explicitly configured must be
preserved; the local catalog only fills in missing facts.

## Design

`packages/services/src/model-provider/modelProviderServiceStorage.ts`, after reading
`~/.spark/v2/config.json`, first converts the provider config into the internal `ModelProviderConfig`, then runs the catalog
metadata merge。

The merge rule is uniformly fill-only:

- When the user has configured `model.limit.context`, that value is kept and the catalog's `contextWindow` may not override it.
- The App normalizes context before the catalog merge: a missing or invalid value uses the same 200K default as a newly added model,
  and a `[1m]` suffix uses 1M; the catalog no longer participates in context overriding or filling.
- When the user has configured `model.limit.output`, that value is kept and the catalog's `maxOutputTokens` may not override it.
- When the user has not configured an output capability, the catalog may fill in `maxOutputTokens`.
- `128K` and `200K` may also be explicit user configuration; the storage format records no value provenance, so guessing from the value alone
  that it is a historical fallback and replacing it is forbidden. Same-valued configs written automatically by old versions are likewise kept, avoiding migration damage to user values.
- Other metadata keeps the existing conservative fill-in and migration rules.
- After missing metadata is filled in, the existing `writeProviderStoreFile` persistence flow is unchanged.

The current fill-in data source uses the repo-root
`models_catalog_china_llm_forge_2026-06-03.json`。`apps/spark-cli/api.json` / models-dev
snapshot does not participate in the App config catalog merge.

## Configuration priority

```text
context: user provider config > App context normalization ([1m] / 200K default)
output:  user provider config > catalog maxOutputTokens > 32K runtime fallback
```

This priority also decides the model-level output budget used by normal requests; only when the model value is entirely missing does it fall back to 32K.
The adapter no longer imposes a separate global request cap; see
[模型请求输出上限策略 (Model request output cap policy)](./model-request-output-tokens.md).

## Verification

- With `limit.output = 131072` in config and 64000 in the catalog, both the service return value and the persisted config keep 131072.
- With `limit.output` absent from config and 64000 in the catalog, the service may fill it in and persist 64000 through the existing flow.
- With `limit.context = 128000` or `200000` in config and 1000000 in the catalog, both the service return value and
  the persisted config keep the user value.
- With `limit.context` absent from config and 1000000 in the catalog, the service still persists
  200000 per the App normalization rules; `[1m]` models still persist 1000000.
- Custom models not in the catalog keep the user's original values.
- The old `model-providers.json` migration path and the fill-in semantics of non-output fields are unchanged.

## Provider logo display fallback for old configs

When the effective config has no explicit logo (undefined), the built-in template logo is matched by API type and baseUrl; an explicit null or an already-configured logo is not overridden. Only trailing slashes are stripped from the URL; case, query and other path parts are not normalized. The type and processed URL must match exactly; when the same match key has different logos, inference is abandoned. The fallback only affects the effective display config: it does not write back to the personal config, and does not inherit template auth, request settings or model lists; an unknown address still gets no inferred icon.
