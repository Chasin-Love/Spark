# Todo 35: Legacy Personal Provider user-intent migration closeout

> Status: completed
>
> Date: 2026-08-28
>
> Source: Todo 33 pre-launch Legacy Importer re-review
>
> Related task: [`Todo 33`](./todo-33-personal-provider-config-file-cutover.md)

> 2026-09-17 follow-up ruling: [Todo161](todo-161-cli-legacy-output-token-migration.md) adds an explicit output-limit migration only for Standalone CLI first import; this document's context-only CLI conclusion is superseded by that item, while the Desktop and historical implementation evidence is kept.

## 1. Problem

Todo 33 already switched the formal Personal Provider/Model Config to `provider_config.json`, but the existing Legacy Importer
still migrates by "diffing the old Effective Config against the current Built-in". The old `config.json` mixes in Built-in Presets,
Catalog enrichment, settings-page default backfills, account runtime state and already-retired model hardcode, so the diff cannot equal user intent.

The current implementation also has three direct deviations:

- `source=builtin` can still migrate API Keys, enabled, user-added models and Model Rules;
- Personal Providers missing `group=standard-personal` cannot project as complete Personal Providers after migration;
- system-generated facts like `maxOutputTokens`, modalities, tools, structured output and reasoning get frozen into Personal Rules.

## 2. Final ruling

The migration keeps only the stably expressible user custom Provider invocation intent, model members/order, and custom models'
`contextWindow`. The Importer no longer parses or compares the current Built-in Config, and creates no second model-fact inference.

```text
old config.json
      |
      +--> source = builtin
      |      `--> whole Provider discarded
      |
      `--> user custom Provider
             |
             +--> Personal Provider Config
             |      ├─ providerId / group
             |      ├─ label / logo
             |      ├─ API Key / management URL
             |      ├─ API Schema / Base URL / Headers
             |      ├─ enabled
             |      └─ modelIds / modelOrder
             |
             `--> Personal Model Config Rules
                    `─ keep only valid contextWindow
```

`models-dev` is retired, and `workspace` is not a real input of this migration; the Importer builds no compatibility branches for them. Providers missing
`source` but recognized by the old Reader as user custom structures keep being handled per the old Reader's `custom` default semantics.

## 3. Provider migration

### 3.1 Built-in

`source=builtin` is discarded wholesale, producing no Provider Overlay or Model Rule. API Key, Endpoint, Schema, Headers,
enabled, model add/delete, model order and all account state are not salvaged. The current Spark Built-in Config and Account Overlay
re-provide the formal facts.

### 3.2 User custom Providers

A valid custom Provider migrates these fields:

- a non-empty after-trim `providerId`;
- the fixed `group=standard-personal`;
- user name and logo; the label may be omitted when the name equals the ID;
- API Key and API Key management URL;
- the API Schema, normalized Base URL and Headers explicitly saved in the old config;
- `enabled` kept as-is, `undefined` not backfilled;
- non-empty, undeleted, deduplicated `modelIds`;
- the same valid member order written to `modelOrder`.

source, Catalog identity, created/updated times, `systemDisabledReason`, login/plan/connection-failure and other runtime state are not migrated.

## 4. Model migration

Old string models only provide member identity, producing no Model Rule. Old object models with `deleted=true` are removed from both members and rules;
other object models produce an exact `providerId + modelId` Personal Rule only when `contextWindow` is a finite positive integer:

```ts
new ModelConfig({
  properties: new ModelPropertiesConfig({ contextWindow }),
});
```

`contextWindow` does not depend on `modified`, is not compared with Built-in defaults, and does not call the Resolver inside the Importer.

The following model facts are all discarded, re-resolved by the current Built-in Model Config Rules:

- `maxOutputTokens` and `hasMaxOutputTokens`;
- Text/Image/Video/Audio/PDF input/output formats and `modalitiesConfigured`;
- tools、structured output、native web search、mid-conversation system；
- reasoning spec/mapping/profile；
- compatibility、priority、disabled reason、model headers/options、`modelIdByKind`；
- Catalog names and display metadata.

`modified` is only a marker that the whole old model entry was edited; it cannot prove a leaf field was user-modified, so it does not participate in migration decisions.

## 5. File and runtime boundary

Todo 33's lifecycle is unchanged: only when `provider_config.json` does not exist, read the old `config.json` read-only and run the import once,
no backup, no reading `model-providers.json`, and after a successful write only watch `provider_config.json`. This Todo adds no Provider v1/v2
intermediate-format compatibility, and does not modify account, model selection or Active Model freeze semantics.

## 6. Test plan

Write failing tests first, then modify the production implementation:

1. a Built-in Provider migrates zero even with API Keys, modified models and added models;
2. a custom Provider fully keeps invocation config, `standard-personal` group, enabled, members and order;
3. string/object/deleted/blank/duplicate models project correctly;
4. valid contexts migrate fully, not depending on `modified`; illegal or missing contexts produce no Rule;
5. max output, modalities, tools, structured output, reasoning, compatibility etc. do not enter Personal Rules;
6. the migration result keeps semantics after the formal codec JSON round-trip;
7. a migrated custom Provider composes with Built-in generic Model Rules into a complete Registry model;
8. Provider Runtime first import, skipping import with an existing formal file, and file-watch regressions pass.

## 7. Done criteria

- the Legacy Importer no longer depends on the Spark Built-in Snapshot or the Effective diff projection;
- Built-in, Catalog/account state and retired model capabilities do not enter Personal Config;
- custom Providers have complete group, invocation config, members and ordering after migration;
- a Personal Model Rule may only contain `properties.contextWindow`;
- targeted unit tests, related Services/Provider tests, root `pnpm typecheck` and `pnpm lint` pass;
- commit as a Conventional Commit when done.

## 8. Implementation result

- The Importer deleted the Spark Built-in Snapshot input and the Effective diff projection; `source=builtin`, retired
  `models-dev` and non-Personal `workspace` inputs do not get written to the formal file;
- `projectEffectiveProvidersToPersonalConfig`, provided only for the old migration, was confirmed to have no production callers and was deleted together with its public export and
  self-tests, avoiding continued exposure of the wrong "infer Personal intent from Effective Config" entry;
- custom Providers directly generate Personal Config with `group=standard-personal`, keeping invocation config, enabled,
  deduplicated model members and the original order;
- old string/object/deleted/blank/duplicate models uniformly go through a single member collector; a Personal Model Rule may only contain a valid positive-integer
  `properties.contextWindow`;
- the old capability migration implementations for reasoning conversion, max output, modalities, tools and structured output are deleted;
- vertical tests prove that after composing the migrated context with the current generic Built-in Model Rule, complete formats, capabilities and max output all come from
  the current rules, and can enter the formal Resolver;
- Services first-migration tests prove the `provider_config.json` codec round-trip keeps group, member order and the context Rule;
- a later lifecycle review found the Standalone CLI importer still referenced the already-deleted Effective→Personal projection; it has been synced to
  directly generate the `standard-personal` Provider, likewise keeping only model members, order and valid `contextWindow`, avoiding the CLI
  silently degrading migration to empty config at startup due to the missing export;
- targeted Services tests 13, `@spark/provider` 151, `@spark/provider-node` 44 all pass; root
  `pnpm typecheck` and `pnpm lint` pass, lint reporting only 33 pre-existing warnings unrelated to this round; full `pnpm test:unit`:
  1486 files passed, 1 skipped, 12672 tests passed, 25 skipped.
