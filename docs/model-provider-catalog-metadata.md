# Model Provider Catalog Metadata

> Historical doc: the approach described here was first superseded by the OpenCode config transition, then by the Provider Refactor.
> The current authoritative design lives in `docs/working-memory/provider-refactor/design/`;
> `docs/model-provider-opencode-config.md` is likewise kept only as a historical migration record. This doc describes the superseded
> `models_catalog_china_llm_zcode_2026-06-03.json` and `model-providers.v2.json`
> approach, kept only as historical background.

## Scope

This feature brings the development-stage China LLM catalog, provider display ordering and per-model runtime metadata into the formal provider config chain. It currently covers only desktop local-project app/host/agent sync; SSH remote and phone `/remote` keep the existing shared-host attachment boundary, with no new standalone runtime.

## Catalog Source

`modelProviderService.getCatalogProviders(sourceId)` uniformly returns in-app catalog models:

- `models-dev`: converted from the models.dev schema into the unified catalog.
- `china-llm-zcode-dev`: reads `models_catalog_china_llm_zcode_2026-06-03.json` at the repo root.

The China LLM catalog's `endpoints.baseURL + endpoints.paths[kind]` is the full request URL. Before being written into the agent registry it is normalized to the API base URL the runtime SDK needs, so the OpenAI compatible SDK never generates a duplicate path when appending `/chat/completions`.

## Historical Provider Store

In the historical approach, user provider config persisted to a standalone v2 file `model-providers.v2.json`:

```json
{
  "schemaVersion": "zcode.model-providers.v2",
  "providers": []
}
```

`models` supports an array of model objects, with a model's `kinds`, `modalities`, `contextWindow`, `maxOutputTokens`, `reasoning` and id in the same object. The old `model-providers.json` bare array and legacy metadata map migrate to model objects on read and are written to `model-providers.v2.json`; the old file stays unchanged, so users rolling back to an old version can still read their original config. If an old implementation is detected to have written the v2 store into `model-providers.json` and a `model-providers.v1.backup.json` exists, the old file is restored for the old version to read, while the new version keeps using the v2 store.

Display order is kept separately in `model-provider-display-order.json`. Ordering affects only settings page navigation and chat page provider grouping, never changing provider source, identity or runtime registry key.

## Settings Editing

The provider settings page supports editing:

- Provider name, enabled state, Base URL, API format, API Key.
- The API format dropdown shows only formats jointly supported by the current provider endpoint and the model metadata; a purely custom provider can still pick from the system's full set of supported formats.
- The model list shows compact model rows by default; the model ID stays inline-editable, and the edit button on the right of a model row opens a dialog to edit runtime metadata. The vision capability and context window capacity labels inside a model ID use the same thin-bordered round pill size, spacing and font size; the capacity value uses the UI font with tabular figures enabled, never switching to a full monospace run.
- The model list always shows all models. To the right of the model ID, three fixed tag columns show the supported API formats in the order Anthropic, OpenAI Compatible, OpenAI Responses; the currently selected API format tag is highlighted, other supported formats are dimmed, and unsupported formats keep an empty column so rows align vertically. When the current format is untestable, the connectivity test button stays visible but disabled, never blocking editing, deleting or maintaining model metadata for other formats.
- The dialog edits the context window and the model's `reasoning` metadata JSON; that JSON must conform to the `ModelProviderReasoningSpec` schema, and after saving it feeds into chat page thought level generation.
- `displayName` may still be kept by the catalog/store and join runtime projection, but the settings page offers no direct edit entry; `maxOutputTokens` is edited in the model dialog's "高级" (Advanced) area.
- Adding and deleting models.

## Runtime Sync

After the settings page adds, edits, disables, enables or deletes a provider, the UI:

1. Saves the host-side provider config.
2. Syncs to the agents of open workspaces via `workspace/updateProviderRegistry`.
3. Refreshes the current chat page's `configOptions` with the returned workspace state.

The chat page model dropdown reads the agent-returned `settings.model.available/current` first, so updating only the local JSON is not enough for the current session to see the new provider immediately. Runtime sync keeps the `workspaceIdentity` fallback rule: identity isolation uses `workspaceIdentity?.trim() || workspacePath`, path execution still uses `workspacePath`.

## Reasoning Metadata

The catalog's `reasoning.levels[level][kind]` is a provider options patch. When converted to Spark Protocol, the public kind `openai-compatible` maps to the runtime provider options namespace `openaiCompatible`, generating the chat page's selectable thought levels.

A model without explicit levels/patch never gets a fabricated reasoning option; the chat page shows only the selectable values actually declared by the agent registry.
