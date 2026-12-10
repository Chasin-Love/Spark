# Prompt Enhance

The chat input gains an "增强提示词" ("Enhance prompt") capability, which hands the current draft to the selected custom model provider for one polish pass before sending.

## Design

- The UI only collects the current draft and recent conversation context, and fills the enhanced text back into the composer.
- The real network request sinks to `modelProviderService.enhancePrompt()`, with the host side re-reading the latest provider config by `modelProviderId`.
- The request format is prioritized by the current Spark provider:
  - `claude` prefers Anthropic
  - `codex` / `opencode` prefer Responses
  - `glm` prefers OpenAI Chat
  - `gemini` prefers Gemini
- If the preferred protocol fails, other compatible formats the same provider offers are tried automatically.

## Current Scope

- Only the "custom model provider" scenario is supported.
- Native CLI/native models are not wired in yet, because they do not uniformly expose a reusable direct-HTTP auth config.
