# Todo 76: Builtin Provider Config layering and Provider Site rules

> Status: done
>
> Date: 2026-09-04

## Goal

Without changing the existing sequential overlay mechanism, reorganize the rule semantics of `zcode-builtin.json`. Clearly separate the model baseline, API Schema, Provider Site (a concrete Base URL), Provider Template and Provider instance, so site configuration is not mistakenly written as a generic model rule.

## Fixed overlay order

```text
Model ID
    -> Model ID + API Schema
    -> Provider Site / Base URL
    -> templateId + modelId
    -> Built-in Provider Instance Model overlay
    -> Personal Provider Instance Model overlay
```

The order stays unchanged. A later layer overrides only the fields it explicitly declares; being later does not automatically give a layer ownership of all fields.

`Personal Provider Instance` is a product concept for a concrete Provider instance created by the user; its model changes still use the same `ModelConfigOverlay`, and no separate Personal Rule structure is created.

## Responsibilities of each layer

### Model ID

Provides the basic facts of the model itself: context window, maximum output limit, basic input modalities and basic reasoning values. `maxOutputTokens.max` is a capability limit, not a request default.

### Model ID + API Schema

Provides the protocol-level baseline: the reasoning map, output length field mapping, JSON Schema encoding, tool call format and media serialization. The configuration here is a default baseline and does not assume all sites are exactly the same.

### Provider Site / Base URL

Matches real service behavior by concrete site URL. It can override the protocol baseline before it, for example the reasoning map, search capability, PDF, JSON Schema, tool calls or extra request fields of one URL. It is not model membership or template enable/disable configuration.

The rules in the current `zcode-builtin.json` that write Z.ai/BigModel Anthropic capabilities with `modelMatch: ".*"` + `apiMatch` + `baseURLMatch` should be reclassified and reorganized under Provider Site semantics.

### templateId + modelId

Expresses the model membership and default enable/disable of a builtin template, for example `enabled`. A Template is not an executable Provider, and should not unintentionally override protocol behavior already confirmed by a concrete Site.
Within the current maintenance scope the Template Model Rule uses only `enabled`; other fields of the underlying `ModelConfigOverlay` are not additionally forbidden, but without a clear requirement no runtime capability override is added to a Template.

### Built-in Provider Instance Model overlay

Expresses the exact model override that Spark Builtin Config provides for a specific `providerId + modelId`.

### Personal Provider Instance Model overlay

Expresses the exact model override the user saved in Personal Config for a specific `providerId + modelId`. The two layers reuse the same `provider-model` Rule type and `ModelConfigOverlay`; the difference is expressed only by the Builtin/Personal config source.

Personal Config allows only exact `providerId + modelId` overrides; it does not support, read or write any Personal global `match` rule. The user can modify any Model Config leaf, but cannot use Personal Config to create a new layer of global rules.

## API Schema selection principle for official templates

One vendor may support several API Schemas at the same time. Official templates uniformly prefer Anthropic Messages; only when the vendor or a specific model/Endpoint does not support
Anthropic is another Schema chosen, the one that entry actually supports and has been verified most fully. This judgment rests on the template's actual request evidence, and is not inferred from marketing labels such as "OpenAI-compatible".
If different models on the same site must use different Schemas, split the template identity, or first propose an explicit per-model API configuration design; do not stuff models with different protocols
into one fixed `api.type`.

## Maintenance scope and completeness boundary

The maintenance scope is expressed only by one short inventory table of Builtin Provider entries, and the full Provider Config is not copied again in the design document. For the concrete list see
[`Builtin Provider Maintenance List`](../../design-v2/builtin-provider-inventory.md). The table format is:

```text
供应商 | 类型 | templateId / providerId | Base URL | 产品维护模型
```

- An ordinary API entry fills in `templateId`; an Account entry fills in the concrete `providerId`.
- The models in the table are the models the product actively maintains; a Template's `builtinModelIds` is the matching fact in the config, and no duplicate column of "which Templates a model belongs to" is maintained.
- No model display names, Provider Site Catalog or Legacy/Compatibility model list are maintained additionally.
- Historical models in the vendor catalog that are not in the table do not enter a Builtin Template, and no compatibility migration is done for them.
- Small relay sites and self-hosted inference services can still use the generic Model/API baseline, but the user must configure models the product does not maintain.

The model set in the inventory table is the input of the completeness check: every model in the table must have a Model baseline, the three API Schema
baselines, and declare `enabled` item by item in the matching Template/Account Provider. Maintaining the vendor's full catalog is not required, nor is
building the full Model × URL × Schema matrix.

This table must be maintained by the design document and cannot be inferred from Rules that happen to appear in code. Provider URL special rules do not form a separate
"Site list": `providerSiteRules` is written in the config only when a difference actually exists; with no rule, the earlier-layer baseline is used.
Research documents record evidence only.

## Field-by-field discussion list

Before implementation, confirm item by item the baseline of the following fields, whether a Site override is allowed, and the default policy:

| Field | Baseline taken first | Can a Site override | When unconfirmed |
| --- | --- | --- | --- |
| `contextWindow` | Model | yes | use the known Model value |
| `maxOutputTokens.max` | Model | yes | use the known limit |
| `reasoningLevel.values` | Model | yes | conservative, add no levels |
| `reasoningLevel.map` | Model + API Schema | yes | unavailable without a reliable mapping |
| `maxOutputTokens.map` | API Schema | yes | unavailable without a reliable mapping |
| `support_pdf` | Model | yes | do not declare support |
| `supportsToolCall` | Model/API | yes | must not turn off a capability Spark requires |
| `supportsJsonSchemaOutput` | Model/API | yes | do not declare support when unconfirmed |
| search/system message capability | API baseline | yes | do not declare support when unconfirmed |

Saying "can override" describes a configuration capability, and does not mean every site must write an override; with no override the earlier-layer baseline keeps being used.

## Match rule principle

`match` is used only to express "one object has several equivalent spellings", and not to infer vendor, capability or product semantics through complex regexes. Prefix/suffix matching is allowed only
for the two layers Model Rule (`modelRules`) and Model+API Rule (`modelApiRules`); Template Model and Provider Model must use the full
`templateId/providerId + modelId` for exact matching, and Provider Site must match with URL rules, without applying model wildcard logic.

Model IDs are a slowly updated closed maintenance set, so a Model Rule allows prefix/suffix matching by default, for example `.*GLM-5\\.3.*`, to cover vendor namespaces
or confirmed version suffixes. Model rules may overlap and are handled by a simple writing order: generic model family rules come first, specific model/variant rules later; for example
`.*GLM-5.*` before `.*GLM-5\\.3.*`, and the latter before `.*GLM-5\\.3-Flash.*`. This way `GLM-5.3-Flash` can inherit the generic config, and then a
more specific rule overrides the differences. No runtime "most similar" ordering is introduced, and no infinitely broad rule is written for an unknown Provider. Suffixes with different product semantics
(such as `-flash`, `-turbo`, `-thinking`, `:free`) should still get explicit specific rules, and must not be swallowed as ordinary aliases.

For example, the case of a model ID or genuinely equivalent separator spellings can be handled by normalization or narrow matching; a URL that looks like some service must not automatically lead to inferring its model, search or JSON Schema capability.

## Base URL matching boundary

The Base URL is parsed with standard WHATWG URL parsing before rule matching. The current normalization behavior is: protocol and Host are handled by URL semantics, and the default port and trailing slash cause no extra difference; Path, Query and Fragment get no business guesswork. Whether Query/Fragment take part in a concrete rule is decided by an explicit rule, and no proxy URL auto-inheritance or URL rewriting logic is added.

Provider Site rules should stay simple, specific and readable; a proxy address does not automatically inherit the official Site config because it "looks like" the official address, unless it hits the same explicit rule or has other explicit configuration.

## Proposed reorganization of Builtin Config

1. Keep the existing sequential overlay, and introduce no dynamic priority algorithm.
2. Reorganize the rules hit by `baseURLMatch` centrally under Provider Site semantics, and formally split them from `matchRules` into a separate `providerSiteRules`, so site rules no longer pose as ordinary Model Rules.
3. `templateModelRules` keeps carrying template model membership and `enabled`, and is not extended into a second source of truth for all capabilities.
4. The generic maps of an API Schema serve only as a baseline; when a concrete site differs, a Site rule overrides.
5. `providerModelRules` keeps serving as the exact Provider instance override, and the Personal Overlay is applied last.
6. Do not guess capabilities ad hoc by model name, URL or API Schema in the Runtime, Adapter or UI.

## Execution phases

1. **Land the maintenance scope**: maintain in the design document one inventory table of "vendor, type, ID, Base URL, product-maintained models" and list the three API Schemas; do not create a Legacy/Compatibility model list or a duplicate Site Catalog.
2. **Type split**: formally split `modelRules`, `modelApiRules`, `providerSiteRules`, `templateModelRules` and `providerModelRules`; each layer gets its own outer Rule type that reuses `ModelConfigOverlay` internally; Builtin Provider Instance and Personal Provider Instance reuse the same `provider-model` type.
3. **Builtin Config migration**: put the existing rules into the matching groups in the fixed order, keeping the order semantics of each overlay.
4. **Completeness check**: check the Model baseline, Model×Schema baseline, Site differences and Template enabled in the maintenance list; Provider models not in the list do not enter a Builtin Template, and unknown Providers are not required to build a matrix.
5. **Regression verification**: add Config Schema, group order and overlay unit tests; run the existing Provider Config, Resolver, Registry and Settings/Selection tests to prove this format change did not change existing consumer behavior. With no UI behavior change, no new business E2E is added; the existing Provider E2E is reused for the final smoke test.

## Currently out of scope

- Do not rediscuss the already finished retirement of Option `default`, Reasoning completion and explicit request budgets.
- This Todo does not directly implement PDF, tool calls or JSON Schema; the concrete changes of those capabilities belong to Todo 74, and this Todo only provides their config layering constraints.
- Do not change the existing abstraction that a Provider Template is not an executable Provider.
- This Todo does not decide the concrete capability values of PDF, tool calls or JSON Schema; Todo 74 executes them, but they must obey this Todo's layering and completeness constraints.
- The current config is not yet formally released, so the Personal generic match rule is deleted directly from the new Schema, with no migration or compatibility read added; historical models of unmaintained Providers are not migrated either.

## Acceptance criteria

- Every mainstream Model maintained in the document has a Model baseline.
- Every mainstream Model maintained in the document has an API baseline for the three API Schemas; when a combination does not apply, no config is forged for it.
- A Provider Site maintained in the document gets a Site override only when an explicit difference exists; small or unknown sites use the generic baseline.
- Every Template's model members have an explicit `enabled`.
- Every Builtin Rule can state whether it belongs to Model, API Schema, Provider Site, Template or Provider Instance.
- URL rules express concrete site behavior, and no longer pose as generic capabilities of all Providers.
- The same Effective Model Config uses the same overlay result in Settings, Model Selection, Runtime and the Adapter.
- The existing sequential overlay behavior stays predictable, with unit tests for rule conflicts.
- Providers outside the maintenance list need no new Site Rule and can use the Model/API baseline.

## Implementation record (2026-09-04)

- The serialized output of Built-in Model Config and the actual `config/provider/zcode-builtin.json` are split into `modelRules`, `modelApiRules`, `providerSiteRules`, `templateModelRules` and `providerModelRules`, and the Resolver still appends group by group in the agreed order, with no dynamic priority introduced.
- The three kinds of Builtin match rules still reuse the same `match` Rule and `ModelConfigOverlay` internally; Personal no longer enters this generic match pipeline.
- `parseZCodeBuiltinModelConfigRules` reads the new groups and merges them in the fixed order; the old `matchRules` read branch is kept only for development-time test Fixtures not yet synced, and the encoded output no longer generates the old field. The official builtin file no longer uses the old field.
- `toZCodeBuiltinJSON` puts rules without API/URL conditions into `modelRules` by field presence, those with `apiMatch` into `modelApiRules`, and those with `baseURLMatch` into `providerSiteRules`.
- Added cross-layer order tests and an actual-file group completeness test, and passed the Provider/Provider Node/Runtime tests (54 tests before, 30 tests in this migration regression). `pnpm typecheck` passes, and `pnpm lint` passes (0 errors).

This round did not change the consumer paths of Runtime, Adapter or Model Selection; they keep consuming the same `ModelConfigRules.resolve` result. The 134 existing Builtin rules were classified mechanically by field semantics, with rule content and in-group order unchanged. Personal config is converged separately to exact `provider-model` only, with no global match kept; the capability rule adjustments of 74/79 still close out with their own Todos.
