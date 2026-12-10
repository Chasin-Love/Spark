# Settings Sync Provider Import

When `settings-sync` imports the `providers` category, it writes two chains at once:

1. the runtime config mirror
2. `~/.spark/v2/model-providers.json`, the data source of the settings page `模型供应商` (model providers)

## Import policy

- Only imports missing entries, never overwriting existing providers
- Runtime config still lands in each workspace config directory in the agent's native format
- Providers visible on the settings page only import "currently recognizable custom providers"

## Current mapping scope

### Claude Code

- Reads from `settings.json`:
  - `env.ANTHROPIC_BASE_URL`
  - `env.ANTHROPIC_AUTH_TOKEN` / `env.ANTHROPIC_API_KEY`
  - `model`
  - Claude slot mapping related env
- Without a custom endpoint or apiKey, no settings page provider is generated

### Codex

- Reads the current `model_provider` from `config.toml`
- Only imports the currently selected provider table
- Reads `OPENAI_API_KEY` from `auth.json`

### OpenCode

- Infers the provider key from the current `model` in `opencode.json`
- Only imports the currently selected provider
- Generates the settings page provider from the provider's `options.baseURL` / `options.apiKey` and `models`

## Dedup rules

Any of these hits counts as already existing:

- same provider id
- the core config of endpoint / apiKey / models / mapping / supportedFormats is exactly identical

This avoids duplicate imports and avoids overwriting providers the user has already adjusted manually on the settings page.
