# Builtin Provider Historical Maintenance List

> This doc keeps the target list and rulings as of the original investigation time, and does not represent the current config or the live upstream state.
> Since 2026-10-14, routine maintenance is in the [maintenance entry](../../../builtin-provider-maintenance/README.md),
> and configured members and default enable/disable are in the [current state](../../../builtin-provider-maintenance/current-state.md).
> The tables and the removal section of this doc also differ from history; do not restore or delete models directly based on it.

> Historical status: the Builtin maintenance baseline of Todo 76/79 at the time; later inventory moved to the new maintenance directory.
>
> Date: 2026-09-10 (Todo105/111/112/113 update)

This doc only answers "which entries Spark builds in and which models each entry maintains". It is not a copy of the Provider Config, and does not describe
the reasoning map, capability fields, request headers or Personal Provider Instances.

Protocol choice follows a unified principle: when the vendor or a specific model/Endpoint supports Anthropic Messages, the official template prefers Anthropic; otherwise it picks the other API Schema that the entry
actually supports and has the best verification. When different models need different protocols, the template identity is split, and it is not disguised as one fixed-protocol entry.

## Maintenance Levels

```text
Focus maintenance: default enabled=true, the product first choice and main test target
General maintenance: default enabled=false, still provides full config and optional capabilities
No maintenance: does not enter the Builtin Template, no compatibility migration
```

"General maintenance" is not a Legacy/Compatibility layer; it only means it still has real value in the official entry but is not the current default recommendation.

## Entry List

The model IDs in the table are the product maintenance scope. Ordinary API entries use `templateId`; account entries use the specific `providerId`.
The `account:zai-*` / `account:bigmodel-*` in the table are only a doc shorthand that merges the plan entries of the same vendor for display; the actual config still keeps
each specific Account Provider ID.

| Vendor                   | Type             | ID                               | Base URL                                                 | Product maintained models                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | ---------------- | -------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Z.AI Coding Plan API     | API Template     | `zai-api`                        | `https://api.z.ai/api/anthropic`                         | `GLM-5.3`★、`GLM-5.3-Flash`★                                                                                                                                                                                                                                                                                                                                                                                            |
| Z.AI API                 | API Template     | `zai-standard-api`               | `https://api.z.ai/api/paas/v4`                           | `GLM-5.3`★、`GLM-5.3-Flash`★、`GLM-5V-Turbo`★、`GLM-5.1`○、`GLM-5.1-Highspeed`○、`GLM-5`○、`GLM-5-Turbo`○、`GLM-4.7`○、`GLM-4.7-FlashX`○、`GLM-4.7-Flash`○、`GLM-4.6`○、`GLM-4.5-Air`○、`GLM-4.5`○、`GLM-4.6V`○、`GLM-4.6V-Flash`○、`GLM-4.6V-FlashX`○、`GLM-4.1V-Thinking-FlashX`○、`GLM-4.1V-Thinking-Flash`○、`GLM-4-FlashX-250414`○、`GLM-4-Flash-250414`○、`GLM-4V-Flash`○、`codegeex-4`○、`charglm-4`○、`emohaa`○ |
| BigModel Coding Plan API | API Template     | `bigmodel-api`                   | `https://open.bigmodel.cn/api/anthropic`                 | `GLM-5.3`★、`GLM-5.3-Flash`★                                                                                                                                                                                                                                                                                                                                                                                            |
| BigModel API             | API Template     | `bigmodel-standard-api`          | `https://open.bigmodel.cn/api/paas/v4`                   | `GLM-5.3`★、`GLM-5.3-Flash`★、`GLM-5V-Turbo`★、`GLM-5.1`○、`GLM-5.1-Highspeed`○、`GLM-5`○、`GLM-5-Turbo`○、`GLM-4.7`○、`GLM-4.7-FlashX`○、`GLM-4.7-Flash`○、`GLM-4.6`○、`GLM-4.5-Air`○、`GLM-4.5`○、`GLM-4.6V`○、`GLM-4.6V-Flash`○、`GLM-4.6V-FlashX`○、`GLM-4.1V-Thinking-FlashX`○、`GLM-4.1V-Thinking-Flash`○、`GLM-4-FlashX-250414`○、`GLM-4-Flash-250414`○、`GLM-4V-Flash`○、`codegeex-4`○、`charglm-4`○、`emohaa`○ |
| Z.ai                     | Account Provider | `account:zai-*`                  | Fixed by plan entry                                           | Personal/Team: `GLM-5.3`★、`GLM-5.3-Flash`★；Start/off-peak keep their own lists                                                                                                                                                                                                                                                                                                                                                       |
| BigModel                 | Account Provider | `account:bigmodel-*`             | Fixed by plan entry                                           | Personal/Team: `GLM-5.3`★、`GLM-5.3-Flash`★；Start/off-peak keep their own lists                                                                                                                                                                                                                                                                                                                                                       |
| Kimi                     | API Template     | `moonshot-kimi`                  | `https://api.moonshot.cn/anthropic`                      | `kimi-k3`★、`kimi-k2.7-code`★、`kimi-k2.6`★、`k3`○、`k3-256k`○、`kimi-k2.5`○、`moonshot-v1-8k`○、`moonshot-v1-32k`○、`moonshot-v1-128k`○、`moonshot-v1-8k-vision-preview`○、`moonshot-v1-32k-vision-preview`○、`moonshot-v1-128k-vision-preview`○                                                                                                                                                                       |
| MiniMax                  | API Template     | `minimax`                        | `https://api.minimaxi.com/anthropic`                     | `MiniMax-M3`★、`MiniMax-M2.7`★、`MiniMax-M2.7-highspeed`★、`MiniMax-M2.5`○、`MiniMax-M2.5-highspeed`○、`MiniMax-M2.1`○、`MiniMax-M2.1-highspeed`○、`MiniMax-M2`○                                                                                                                                                                                                                                                        |
| DeepSeek                 | API Template     | `deepseek`                       | `https://api.deepseek.com/anthropic`                     | `deepseek-flash`★、`deepseek-v4-pro`★、`deepseek-v4-flash`○                                                                                                                                                                                                                                                                                                                                                             |
| Alibaba Cloud (China)    | API Template     | `qwen-alibaba-model-studio-cn`   | `https://dashscope.aliyuncs.com/apps/anthropic`          | `qwen3.8-max`★、`qwen3.8-flash`★、`qwen3.5-plus`○、`qwen3.5-flash`○、`qwen3-max`○、`qwen-plus`○、`qwen-flash`○、`qwen3-vl-plus`○                                                                                                                                                                                                                                                                                        |
| Alibaba Cloud (Global)   | API Template     | `qwen-alibaba-model-studio-intl` | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `qwen3.8-max`★、`qwen3.8-flash`★、`qwen3.5-plus`○、`qwen3.5-flash`○、`qwen3-max`○、`qwen-plus`○、`qwen-flash`○、`qwen3-vl-plus`○                                                                                                                                                                                                                                                                                        |
| Xiaomi MiMo              | API Template     | `xiaomi-mimo`                    | `https://api.xiaomimimo.com/anthropic`                   | `mimo-v2.5-pro`★、`mimo-v2.5`★、`mimo-v2-pro`○、`mimo-v2-omni`○、`mimo-v2-flash`○                                                                                                                                                                                                                                                                                                                                       |
| OpenAI                   | API Template     | `openai`                         | `https://api.openai.com/v1`                              | `gpt-6-astra`★、`gpt-5.6-sol`★、`gpt-5.6-terra`★、`gpt-5.6-luna`★、`gpt-5.6`○、`gpt-5.3-codex`○                                                                                                                                                                                                                                                                                                                         |
| Anthropic                | API Template     | `anthropic`                      | `https://api.anthropic.com/v1`                           | `claude-fable-5-1`★、`claude-fable-5`★、`claude-opus-5`★、`claude-sonnet-5`★、`claude-haiku-4-5-20251001`★                                                                                                                                                                                                                                                                                                              |
| xAI                      | API Template     | `xai`                            | `https://api.x.ai/v1`                                    | `grok-4.6`★、`grok-build-0.1`★、`grok-4.3`○                                                                                                                                                                                                                                                                                                                                                                             |

`★` means focus maintenance, default enabled; `○` means general maintenance, default disabled.

### OpenRouter

OpenRouter is an ordinary API Template, currently using `templateId=openrouter`. The official template uniformly uses Anthropic Messages, and the Base URL is
`https://openrouter.ai/api`. This round assumes the maintained models in the list all support this entry, and no separate OpenRouter Chat/Responses template is created; only if clear counter-evidence appears in the future
will a follow-up Todo be opened for other Schemas.

The model scope covers all maintained models of the ordinary API Templates of each vendor in this list; as long as OpenRouter currently actually provides them, all are included, and not only a few
"representative models". Each upstream vendor has at least one focus model enabled by default, and the other models of the same vendor are general maintenance, default disabled. OpenRouter's own full
dynamic catalog is not copied into the Builtin Config, and models not in the Spark maintenance scope are still used by the user through a custom Provider.

OpenRouter model IDs are registered as the values it actually returns. For example `openai/gpt-5.6-sol` may currently appear, corresponding to upstream `gpt-5.6-sol`; this is only
a naming fact of OpenRouter, not a general format of all aggregating vendors, and does not require stripping the prefix at runtime. The OpenRouter config is still maintained independently and does not reuse the upstream
Provider's capability or Option config.

The current target maintenance list (based on the IDs that actually exist in the 2026-09-04 Models API) is grouped by upstream vendor as follows:

The list registers only model IDs directly usable for ordinary chat/Agent requests; batch variants such as `:batch` returned by OpenRouter are not separate model members, and `:free`
and other variants that affect actual routing or billing are registered separately only when they need independent config.

- OpenAI：`openai/gpt-6-astra`★、`openai/gpt-5.6-sol`★、`openai/gpt-5.6-terra`★、`openai/gpt-5.6-luna`★、`openai/gpt-5.3-codex`○；
- Anthropic：`anthropic/claude-fable-5.1`★、`anthropic/claude-fable-5`★、`anthropic/claude-opus-5`★、`anthropic/claude-sonnet-5`★、`anthropic/claude-haiku-4.5`★、
  `anthropic/claude-opus-4.8`○、`anthropic/claude-opus-4.7`○、`anthropic/claude-opus-4.6`○、
  `anthropic/claude-opus-4.5`○、`anthropic/claude-sonnet-4.6`○、`anthropic/claude-sonnet-4.5`○；
- DeepSeek：`deepseek/deepseek-v4-pro`★、`deepseek/deepseek-v4-flash`★；
- Moonshot：`moonshotai/kimi-k3`★、`moonshotai/kimi-k2.7-code`○、`moonshotai/kimi-k2.6`○、`moonshotai/kimi-k2.5`○；
- Z.AI：`z-ai/glm-5.3`★、`z-ai/glm-5.3-flash`★、`z-ai/glm-5.2`○、`z-ai/glm-5.1`○、`z-ai/glm-5v-turbo`○、
  `z-ai/glm-5`○、`z-ai/glm-5-turbo`○、`z-ai/glm-4.7`○、`z-ai/glm-4.7-flash`○、`z-ai/glm-4.6`○、
  `z-ai/glm-4.6v`○、`z-ai/glm-4.5-air`○、`z-ai/glm-4.5`○；
- Qwen：`qwen/qwen3.8-max`★、`qwen/qwen3.8-flash`★、`qwen/qwen3.7-max`○、`qwen/qwen3.7-plus`○、
  `qwen/qwen3.7-flash`○、`qwen/qwen3.6-plus`○、`qwen/qwen3.6-flash`○、`qwen/qwen3.5-plus-20260420`○；
- MiniMax：`minimax/minimax-m3`★、`minimax/minimax-m2.7`○、`minimax/minimax-m2.5`○；
- Xiaomi MiMo：`xiaomi/mimo-v2.5-pro`★、`xiaomi/mimo-v2.5`★；
- xAI：`x-ai/grok-4.6`★、`x-ai/grok-build-0.1`○、`x-ai/grok-4.3`○。

### OpenCode Zen

OpenCode here means the OpenCode Zen API, not the OpenCode Agent runtime. Zen uses the same site
`https://opencode.ai/zen/v1`, but the models are split into three Templates by official Endpoint/Schema:

- `opencode-zen-responses`: GPT 5.6 Sol, Terra, Luna, and other GPT Responses models;
- `opencode-zen-messages`: Anthropic Messages models such as Claude and Qwen;
- `opencode-zen-chat`: Kimi, DeepSeek, MiniMax, GLM and Zen's free Chat models.

The OpenCode Zen maintenance scope covers the still-valid models of each vendor in the official model table, and other brands are not omitted because one brand already has a focus model. Each
upstream brand entering the list has at least one focus model enabled by default, and other official models of the same brand are general maintenance, default disabled. The current target list is expanded by protocol:

- Responses：`gpt-6-astra`★、`gpt-5.6-sol`★、`gpt-5.6-terra`★、`gpt-5.6-luna`★、`gpt-5.5`○、`gpt-5.5-pro`○、
  `gpt-5.4`○、`gpt-5.4-pro`○、`gpt-5.4-mini`○、`gpt-5.4-nano`○、`gpt-5.3-codex`○、`gpt-5.3-codex-spark`○、
  `gpt-5.2`○、`gpt-5.1`○；
- Anthropic Messages：`claude-fable-5-1`★、`claude-fable-5`★、`claude-opus-5`★、`claude-sonnet-5`★、`claude-haiku-4-5`○、
  `claude-opus-4-8`○、`claude-opus-4-7`○、`claude-opus-4-6`○、`claude-opus-4-5`○、
  `claude-sonnet-4-6`○、`claude-sonnet-4-5`○；Qwen：`qwen3.7-max`★、`qwen3.7-plus`○、`qwen3.6-plus`○、
  `qwen3.5-plus`○；
- OpenAI-compatible Chat：`kimi-k3`★、`minimax-m3`★、`minimax-m2.7`○、`deepseek-v4-pro`★、
  `deepseek-v4-flash`○、`glm-5.2`★、`glm-5.1`○、`big-pickle`★、`mimo-v2.5-free`★、`hy3-free`○、
  `ling-3.0-flash-fin-free`○、`nemotron-3-ultra-free`○、`nemotron-3.5-lightning-free`○、
  `muse-spark-1.2-contributor-free`○。

The above is Spark's maintenance list, not Zen's full dynamic catalog; before the formal write, the final gate is still the return value of Zen's official `/zen/v1/models` and the protocol verification result.

The "general maintenance" models of Z.ai, BigModel, Kimi, MiniMax and Qwen use the official available model list of each specific API entry at implementation time as the final gate;
if an ID is no longer accepted by that entry, it is deleted from the table and the corresponding Template together. They are not maintained here just because the vendor website still keeps historical material.

## Removal Scope

- The Z.ai / BigModel personal/team Account and manual Coding Plan templates preset only `GLM-5.3`, `GLM-5.3-Flash`; other model rules or user-saved selections are not deleted.
- Ordinary Z.ai / BigModel API templates keep the other official GLM models under maintenance, with non-focus members default disabled; it is not mixed with the Coding Plan API as one entry.
- Kimi deletes `moonshot-v1-*`; K2.5/K2.6 are general maintenance as long as the official API still supports them, and are not deleted directly because the version number is older.
- MiniMax deletes M2.1 and earlier models; M2.7/M2.5 are still listed in official release docs and are kept as general maintenance candidates.
- MiMo deletes `mimo-v2-pro`, `mimo-v2-omni`, `mimo-v2-flash`; the official announcement retires these old models on 2026-06-30, and the migration target is the V2.5 series.
- Anthropic deletes the retired Claude 3.x, Sonnet 4, Opus 4 and Opus 4.1; Opus 4.8/4.7, Sonnet 4.6 and others are still kept as general maintenance.

## Boundary of This Round

- This round modifies the Template members and Model Rules of existing Builtin Providers, and brings in the two ordinary API entries OpenRouter and OpenCode Zen per this table.
- Azure, Volcano Ark and AWS Bedrock are still handled separately by Todo 22 and are not written into this round's entry table.
- Google Gemini is still not included in this table because its native API Schema is independent.
- Vendor models not in the table do not enter the Builtin Template; users can still fill them in themselves in a custom Provider.

### List Scope for OpenRouter / OpenCode

- OpenRouter is a dynamic aggregating catalog, and its full catalog is not copied into the Builtin Config; nor is there a narrow selection covering only a few brands. The maintained set is the intersection of "the upstream
  models already maintained in this table" and the models OpenRouter currently actually provides: every vendor's maintained model is fully included as long as OpenRouter provides it; each vendor picks at least one focus
  model enabled by default, and the rest are general maintenance, default disabled. "Each vendor" here means the ordinary API Template vendors in this table, and the Account
  Provider of the same vendor is not counted again. IDs with suffixes such as `/` and `:free` are saved as is.
- The OpenRouter model list is registered by the model IDs it actually returns; in the current example upstream `gpt-5.6-sol` corresponds to `openai/gpt-5.6-sol`, but this is only
  a naming fact of OpenRouter, not a general format of all aggregating vendors, and does not require ID stripping at runtime. Model Rule and Model+API Rule may express known variants with
  prefix/suffix patterns, while Template Model, Provider Model and Site Rule do not use such model wildcards. The model set is a slowly updated closed maintenance
  scope, and when a model is added or renamed an explicit `modelMatch` rule is added directly.
- Official OpenCode Zen models use the same site, but different models are actually spread across three Endpoint/Schemas: Responses, Anthropic Messages, OpenAI-compatible Chat.
  The `api.type` of the current `ProviderTemplate` is a single value, so the list first registers the three template identities `responses`, `messages` and `chat`; at implementation
  models of different Schemas are not disguised as one fixed template, nor is a temporary set of fields extended before a type design exists.
- The OpenCode model list follows Zen's official `/zen/v1/models` and docs; the ★/○ in the table express only Spark's default enable policy, and do not represent Zen's billing or
  recommendation level.
- The OpenCode Zen maintained set covers the still-valid models of each vendor in its official model table, and other brands are not omitted because one brand already has a focus model; each upstream brand with models entering the
  list has at least one default-enabled model, and the other official models are general maintenance, default disabled.

## Sources

- [Z.AI Models](https://docs.z.ai/guides/overview/overview)
- [Kimi Code Models](https://www.kimi.com/code/docs/en/kimi-code/models.html)
- [DeepSeek Models](https://api-docs.deepseek.com/quick_start/pricing/)
- [Alibaba Model Studio Models](https://help.aliyun.com/en/model-studio/models)
- [Xiaomi MiMo API Models](https://mimo.mi.com/docs/en-US/quick-start/model)
- [OpenAI Models](https://platform.openai.com/docs/models/gpt-4-turbo-and-gpt-4)
- [Anthropic Model Deprecations](https://docs.anthropic.com/en/docs/about-claude/model-deprecations)
- [MiniMax Model Releases](https://platform.minimaxi.com/docs/release-notes/models)
- [xAI Grok 4.6](https://docs.x.ai/developers/grok-4-6)
- [OpenRouter Models](https://openrouter.ai/docs/guides/overview/models)
- [OpenRouter Models API](https://openrouter.ai/docs/api/api-reference/models/get-models)
- [OpenCode Zen](https://dev.opencode.ai/docs/zen)
