# Todo 79: OpenRouter / OpenCode Provider Integration Boundary and Existing Foundations

> Status: completed (first round of Builtin template integration)
>
> Date: 2026-09-04
>
> Source: migrated from Todo 22's OpenRouter/OpenCode Zen chapter; Todo 22 keeps carrying other Providers like Azure, Volcano Ark and AWS Bedrock.

## 1. Existing Foundations

### OpenRouter Model ID

OpenRouter model IDs are stored as ordinary strings in the structured `providerId + modelId`. IDs containing `/` or `:free` (for example `vendor/model:free`) must not be split into Provider, slugified or rewritten. The existing OpenRouter colon-model E2E already covers this save-and-restore boundary.

### OpenRouter Attribution

`packages/shared/src/openrouter-attribution.ts` already recognizes OpenRouter by the final `baseURL`: the protocol must be HTTPS, and the host must be `openrouter.ai` or its subdomain. On a hit it adds:

```text
X-OpenRouter-Title: Spark
X-OpenRouter-Categories: programming-app
```

This infrastructure covers model requests, connection tests, Repo Wiki/Git commit requests and bootstrap Provider headers; it does not mean OpenRouter has completed Built-in Template integration.

### OpenCode Model ID

`packages/shared/src/opencode-model-id.ts` is unrelated to OpenRouter. It only generates stable runtime IDs for the OpenCode Agent's custom models:

```text
<provider-slug>-<provider-hash>/<modelName>
```

used to avoid model-ID collisions between different custom Providers.

## 2. OpenRouter Built-in Template First-Round Integration Scope

Maintained membership follows the [`Builtin Provider Maintenance Inventory`](../design-v2/builtin-provider-inventory.md). OpenRouter does not integrate only a few representative models,
but covers all maintained models of each vendor's ordinary API Template in that table: any upstream model currently offered by OpenRouter joins the OpenRouter Template;
the same vendor's Account Provider is not double-counted. Each vendor has at least one key model enabled by default, the rest generally maintained and off by default. OpenRouter still does not copy its own
full dynamic catalog, and models outside Spark's maintained scope keep being used by users through custom Providers.

OpenRouter's model list mirrors the maintained models of each vendor's upstream API Template in that table. A current real naming example of OpenRouter is the upstream model ID
`gpt-5.6-sol` corresponding to `openai/gpt-5.6-sol`; this is only OpenRouter's model membership and naming fact, not a universal format of all aggregation providers, nor
config reuse or runtime ID conversion. OpenRouter still needs to maintain independent Model/API/Site configs for its own model members,
because an aggregation site may change protocol fields, capabilities and parameter mappings.

OpenRouter offers Chat Completions, Responses and Anthropic Messages entries at the same time. Per the project's unification principle, the official template uniformly adopts
the Anthropic Messages protocol, and the template display name is `OpenRouter`. Unless explicit material says a maintained model cannot use Anthropic Messages, the maintained models in the inventory are
assumed to support that entry; this round builds no separate OpenRouter templates for Chat or Responses, and does not proactively split for lack of model-level protocol documentation.

Public material can confirm the entries exist, but cannot directly give a complete "which Schema each model can only use" list: the Chat Completions doc describes that it can use
models OpenRouter offers, the Anthropic Messages doc lists Anthropic semantics like PDF, tools and `output_config`; the Models API provides a model's
`supported_parameters`, and there is also a per-model endpoints query API. None of them is a model-to-Schema matrix that could directly replace request verification. So this round adopts
the explicit product assumption: inventory models uniformly enter the Anthropic template, not interpreting "the doc does not say so" as "unsupported". Only when clear counter-evidence appears later will a
follow-up Todo be opened to discuss other Schema templates.

- Confirm the public API Schema, Endpoint, auth and recommended model members;
- keep the as-is semantics of Model IDs containing `/` or `:free` in ModelSelection, Registry, Runtime and persistence;
- confirm the Anthropic entry's reasoning, tool call, JSON Schema, web search, usage and streaming response contracts;
- write OpenRouter site differences into the Provider Site Config, not hardcoding aggregation-site capabilities into the Model baseline;
- complete Anthropic template and connection-test smoke tests with representative real requests; per-model verification results do not decide whether to split templates.

## 3. OpenCode Zen Built-in Template First-Round Integration Scope

OpenCode here means the OpenCode Zen API, not the OpenCode Agent runtime. OpenCode Zen also joins the Builtin maintenance inventory, covering
the still-valid models of each vendor in the official model table; other brands must not be skipped just because one brand already has a key model. The key/general maintenance levels follow the global principles of the Builtin Provider maintenance inventory. The official table shows that under the same Zen Base URL there coexist:

```text
Responses              gpt-5.6-sol / gpt-5.6-terra / gpt-5.6-luna / GPT series
Anthropic Messages     claude-opus-5 / claude-sonnet-5 / qwen3.7-max etc.
OpenAI-compatible Chat kimi-k3 / deepseek-v4-* / minimax-m3 / glm-5.2 etc.
```

The current ProviderTemplate API config is single-valued. Per the unification principle, Zen models that can use Anthropic Messages go to
`opencode-zen-messages` first; models supporting only Responses or OpenAI-compatible Chat go to `opencode-zen-responses` or
`opencode-zen-chat` respectively. The implementation must not stuff models of different Schemas into one fixed template, nor invent temporary per-model API fields first; if it later turns out
one site shell must be shared, a type design is raised separately.
Maintained membership and the default-enable policy follow the inventory: each upstream brand entering the inventory has at least one model enabled by default; the brand's other official models are generally maintained and off by default.

- Confirm OpenCode Zen's API Schema, Endpoint, auth and model catalog;
- separate the OpenCode Agent's runtime ID conversion from the `modelId` semantics of Provider Config;
- confirm the reasoning, tool call, JSON Schema, usage and streaming response contracts;
- complete Built-in Template, Access, Model Config and real-request verification.

## 4. Boundaries and Non-Goals

- This round only completes the maintenance-scope and integration-boundary registration, not masquerading OpenRouter or OpenCode Zen as a finished Built-in Provider;
- do not reuse OpenCode's runtime Model ID conversion for OpenRouter;
- do not infer OpenRouter's model capabilities from the existence of the attribution header;
- do not handle the Google Gemini native Schema, Azure, Volcano Ark or AWS Bedrock in this Todo.

## 5. Relationship to Historical Todos

- Todo 22's original OpenRouter/OpenCode Zen chapter migrates to this Todo; Todo 22 keeps the independent integration plans of other Providers.
- Todo 76's Builtin Config layering applies to this Todo: Model baseline → Model + API Schema → Provider Site → Template Model → Provider Model → Personal Provider Instance.

## 6. References

- [OpenRouter Models](https://openrouter.ai/docs/guides/overview/models)
- [OpenRouter Models API](https://openrouter.ai/docs/api/api-reference/models/get-models)
- [OpenCode Zen](https://dev.opencode.ai/docs/zen)

## Implementation Record (2026-09-04)

### Naming Correction (2026-09-15)

- Per the user's request, the OpenRouter template's Chinese/English name is unified as `OpenRouter`, removing the `(Anthropic)` suffix; the template card and hints use the same config name.
- The production config is the only edit source, and the test config is generated by the existing sync script; the `openrouter` template ID, Anthropic Messages protocol, URL, models and reasoning mappings are unchanged.
- Personal names of already-created providers are not migrated or renamed; other template names like OpenCode stay unchanged.
- Verification: the new name assertion went red on 2 items first, then after the change the OpenRouter contract unit tests passed 16 items; two Pro browser cases, narrow-screen Chinese light / wide-screen English dark, verified the card and hover hint both pass. Root typecheck, Desktop typecheck:e2e and the config sync check passed, lint 0 errors (42 pre-existing warnings). The browser pending does not replace full Electron / phone remote-control acceptance.
- The historical naming record of the first integration round is kept below.

- Added a standalone `openrouter` Template, fixed to `OpenRouter (Anthropic)` and `https://openrouter.ai/api`; model IDs are stored as-is in the aggregation site's actual naming, without stripping vendor prefixes or reusing upstream Runtime configs.
- Added the three Templates `opencode-zen-responses`, `opencode-zen-messages` and `opencode-zen-chat`, corresponding to Zen's three protocol entries; different protocols of the same site are no longer mixed in one ProviderTemplate.
- OpenRouter and OpenCode model members are registered per the maintenance inventory, key members enabled by default, the rest generally maintained and off by default; each member has an independent `template-model` record and a minimal complete output-limit config.
- Added a Builtin integrity test confirming the aggregation Template's independent API config, model members and Registry Provider order; related Provider Node tests pass, `pnpm typecheck` and `pnpm lint` pass (0 error).
- This integration did not change the OpenCode Agent runtime's ID conversion, nor map the aggregation site's config capabilities into the upstream Provider's reuse rules.
