# forge-cli default reasoning-family completion design

## Background

When the user customizes a provider/model, the App-side Catalog may lack complete reasoning metadata. forge-cli already has a layer of default inference in the workspace dynamic provider overlay, but it currently only covers DeepSeek V4, GLM, GPT and some Anthropic DeepSeek scenarios. For models like Qwen, Kimi and MiMo, if the dynamic model passed by the App has no `reasoning`, the catalog override the agent generates will not include `supportsReasoning` or `reasoning.levels`, and session settings will have no selectable reasoning levels later.

This change only completes the forge-cli side, without changing the App/UI Catalog generation logic or introducing shared inference.

## Goals

- When a dynamic provider model has no `reasoning` metadata, forge-cli fills in default reasoning by provider kind and model family.
- A Qwen OpenAI-compatible provider uses the canonical `openaiCompatible.enable_thinking`, never the generic `thinking.type` by mistake.
- Kimi/MiMo use the generic thinking toggle: OpenAI-compatible goes through canonical `openaiCompatible.thinking.type`, Anthropic goes through `anthropic.thinking`.
- The existing DeepSeek V4, GLM-5.2 and GPT default inference behavior stays unchanged.
- Automatic inference only produces canonical direct fields, never `extra_body`.

## Non-goals

- Does not change the reasoning-level list display logic in `packages/ui`.
- Does not change the App Catalog storage or model editor in `packages/services`.
- No manual reasoning override form.
- The inference helper is not extracted into a shared package.

## Design

The dynamic provider overlay in `apps/spark-cli/packages/bootstrap/src/forge-protocol/workspace-model-catalog.ts` is the only behavior entry of this change. Today `createDynamicProviderDefaultReasoning(kind, modelId)` can only see the provider kind and model id; Qwen needs the provider id prefix for recognition, so it changes to take the full `provider` and `model`.

Default inference order:

1. Anthropic kind：
   - DeepSeek V4 keeps using the DeepSeek V4 Anthropic reasoning depth.
   - GLM-5.2 keeps using the GLM-5.2 Anthropic reasoning depth.
   - Catalog thinking-toggle families such as GLM, non-V4 DeepSeek, Kimi and MiMo use the Anthropic thinking toggle.
2. OpenAI kind：
   - GPT keeps using the OpenAI provider reasoning effort.
   - Other families get no generic OpenAI-compatible parameters.
3. OpenAI-compatible kind：
   - GLM-5.2 keeps using the GLM-5.2 reasoning depth.
   - GPT keeps using the OpenAI-compatible reasoning effort.
   - DeepSeek V4 keeps using the DeepSeek V4 reasoning depth.
   - Qwen uses the direct `enable_thinking` toggle.
   - Kimi, MiMo, GLM and non-V4 DeepSeek use the direct `thinking.type` toggle.

`isCatalogThinkingToggleProtocolModel` stays the unified recognition boundary for families like Kimi/MiMo/GLM/DeepSeek, but the Qwen branch must come before the generic thinking-toggle branch.

## Tests

Add coverage in `apps/spark-cli/packages/bootstrap/tests/forge-protocol.test.ts` for a dynamic provider without reasoning metadata:

- Qwen OpenAI-compatible provider: generates `enabled/disabled` levels and maps them to `enable_thinking: true/false`.
- Moonshot Kimi OpenAI-compatible provider: generates `enabled/disabled` levels and maps them to the generic `thinking.type`.
- Xiaomi MiMo Anthropic provider: generates `enabled/disabled` levels and maps them to `anthropic.thinking`.

For regression, run the targeted vitest, then the project-required `pnpm typecheck` and `pnpm lint`.
