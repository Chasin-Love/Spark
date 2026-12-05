# Model Provider Model Editor Design

## Goal

The model provider settings page's "Add Model" and "Edit Model" uniformly use the same dialog editor. Fields are sectioned in the task order of model identity, Token limits, input/output, model capabilities and model options, avoiding mixed layouts; sections show no extra titles and build hierarchy directly through spacing and borders. Adding a model no longer inserts a blank row first; the model list is written only after the user confirms and validation passes. For the underlying modality source and runtime projection boundary, see `docs/superpowers/specs/2026-08-21-model-provider-modality-settings-design.md`.

## Current State

- `ProviderModelsSection` currently opens `ProviderModelMetadataDialog` on clicking Add Model, calling `onAddModel` after validation passes.
- `ModelRowInput` already maintains the model draft, and edits the model ID, context window and max output Token through `ProviderModelMetadataDialog`.
- `ProviderModelDraftValues.maxOutputTokensValue`, the positive-integer validation and the chain saving to `ModelProviderModelConfig.maxOutputTokens` already exist; what is missing is the modality input entry, and new additions still default to 200K context / empty max output.
- The API formats a model supports are stored in `ModelProviderModelConfig.kinds`; the mapping from `ModelProviderApiFormat` to `ModelProviderKind` is provided by `mapModelProviderApiFormatToKind`.
- The API format when adding a model is derived from the current settings page's API format; the dialog shows no API-format multi-select.

## UX

- Clicking "Add Model" opens the model edit dialog directly, titled "Add Model".
- Clicking the edit button of an existing model row opens the same dialog, titled "Edit Model Config".
- Dialog sections and order:
  1. Basic info: Model ID and Enable Model are two independent vertical fields, showing "Model ID + input" first, then "Enable Model + switch". Model ID is required and trimmed on save; it is the only empty field on add.
  2. Token limits: context window and max output Token. Both use numeric text inputs without steppers and must be positive integers; new-add defaults are `1000000` and `128000`.
  3. Input and output: input types are laid out flat with wrapping allowed; Text is selected by default and cannot be deselected, other visible input types are selectable. Output types show only fixed Text, no other options.
  4. Model capabilities: show the "Model Capabilities" field label, with Tool Call, Structured Output, Native Web Search and Mid-conversation System options below.
  5. Model options: Reasoning Levels, Reasoning Mapping and MFJS Tool Schema, shown directly.
- Audio/PDF are not shown on the settings page for now; the underlying layer keeps compatibility with old configs and remote authoritative facts, and editing visible types must not silently delete existing hidden values.
- All sections are always shown with no collapse entry.
- Sections build hierarchy with spacing and light borders, keep a transparent background, and introduce no extra card fill. Desktop keeps compact density, and on narrow screens fields and options wrap naturally without changing semantics.
- The add dialog focuses the Model ID by default on open; the edit dialog focuses and selects the context window by default, for quick replacement of a common value.
- The dialog shows no API-format selection. Reasoning Levels, Reasoning Mapping and MFJS Tool Schema are shown directly as ordinary model config.
- Both add and edit dialog footers show "Cancel" and "Save". Cancel closes the dialog and discards the current dialog draft; Save commits the model draft and closes after validation passes, and provider persistence continues through the existing outer save chain.
- When adding a model, the API format defaults to the current settings page's API format. When editing an existing model, the model's existing `kinds` are used by default.
- When adding a model, max output Token starts editable from `128000`. After the Model ID stops changing for 300ms, the existing model provider catalog service is queried by the full model ID (trimmed, case-insensitive); during the query all defaults and the draft are kept, save is disabled, and a compact loading shows.
- The catalog only backfills when it explicitly declares `maxOutputTokens` and the user has not yet edited that field; no match, no declaration, query failure or a late result keeps the current value and does not clear the `128000` default. The runtime 32K fallback must not be shown or written into the form.
- Catalog auto-backfill only happens in add mode. Edit mode shows the saved value and allows manual modification, without triggering catalog queries.
- When the Model ID changes, if the current max output value came from the previous model's catalog auto-backfill and the user has not edited it, restore the `128000` default before querying; a manually entered value is not cleared. After the dialog closes or input keeps changing, an old query result must not overwrite the current draft.
- The catalog query must not modify the context window in the form; new model drafts default to 1M, and `[1m]` models keep following the forced 1M rule. This change adds no catalog backfill or post-save re-read for Context window.
- Cancelling or closing the dialog adds no model and commits no edit draft. Save closes only after validation passes; on validation failure the dialog stays open and shows the error.

```text
open the add dialog ──> ID empty + Context=1M + Max output=128K + Input/Output=Text
Model ID changes ──> pending ── 300ms stable ──> query the catalog
                                               ├─ explicit value and user has not edited ──> backfill
                                               └─ no hit/failure/already edited ──> keep the current value
input changes again or dialog closes ─────────────────────────────────────> ignore old query results

click save ──> validation fails ──> keep the dialog
        └─> validation passes ──> commit the model draft + close the dialog
                              └─> the existing outer provider save chain
```

## Data Rules

- On save, API formats convert to `ModelProviderModelConfig.kinds`.
- `kinds` is saved in fixed order: `anthropic`, `openai-compatible`, `openai`.
- `defaultKind` prefers the kind matching the current settings page API format; if that kind is not selected, use the first of the selected `kinds`.
- At least one API format must be selected; otherwise return `invalid` with field `kinds`.
- `resolveProviderModelDraftCommit` does not parse reasoning JSON from the dialog draft; on commit it keeps the existing `reasoning` through `...currentModel`.
- `resolveProviderModelDraftCommit` requires max output Token to be a positive integer and saves it as `maxOutputTokens`; the new-add default is `128000`.
- When editing an old model missing `maxOutputTokens`, the draft shows `128000`; a successful save writes that value.
- An editable local model saves output modalities fixed as `["text"]`; read-only authoritative models do not go through this commit path.
- After add-model validation passes, the parent `saveModels` is called to write the complete model; no intermediate blank row is created.
- After edit-model validation passes, the existing `onModelCommit` is reused to update the specific row.

## Components

- `ProviderModelDraftValues` keeps `kindsValue` for commit rules, adds draft state for input modalities and whether they were touched, and does not contain `reasoningJsonValue`.
- Extend `resolveProviderModelDraftCommit` to validate and commit `kinds`, `defaultKind`, input modalities, fixed Text output and the explicit source.
- `ProviderModelMetadataDialog` keeps the add and edit titles, organizing existing fields by model identity, Token limits, input/output, model capabilities and model options; sections provide no collapse entry.
- `ProviderModelsSection` manages the add dialog's open state, the new draft and the catalog query timing, creating the default draft when the add button is clicked.
- `ModelRowInput` keeps owning the edit dialog of existing rows, passing in the current API-format kind for saving `defaultKind`.

## Validation And Errors

- Model ID empty: on add, show the Model ID error and do not commit; on edit, an empty ID no longer deletes the model, deletion stays with the trash button.
- API format empty: show the API format error, do not commit.
- Context window invalid: follow the current context-window error.
- Max output Token not a positive integer: show the max output Token error, do not commit.
- Input modalities missing Text: do not commit; in normal UI Text cannot be deselected, and the commit resolver keeps a defensive check.
- The dialog-side reasoning-strength JSON validation error no longer exists.

## Testing

- Unit tests cover all flat fields of the add and edit dialogs, plus the 1M, 128K, Text input/output defaults of a new model.
- Interaction unit tests cover empty Model ID, 300ms debounce, catalog hit, no hit/undeclared, query failure and late-result isolation.
- Interaction unit tests cover query pending, the user overriding an auto-backfilled value, keeping the user value when the Model ID changes again, and keeping `128000` on no hit/failure.
- Unit tests cover edit mode not querying the catalog and allowing modification of an existing max output Token.
- Unit tests cover the dialog no longer rendering the advanced collapse, input Text not being deselectable, and output showing only fixed Text.
- Unit tests cover a new model defaulting to the current settings page API format.
- Unit tests cover draft commit saving the Model ID, `kinds`, `defaultKind`, context window, max output Token, input modalities and fixed Text output, and keeping the existing `reasoning`.
- Unit tests cover no commit when the API format is empty.
- Keep the existing model row tag, test button disabled, and metadata draft validation tests.
- Desktop E2E reuses I08's real settings-page add-provider chain, covering flat fields, 1M/128K/Text defaults, query pending/loading, real catalog backfill, user override, input modality selection, fixed Text output, edit-mode echo and modification, config persistence, and the final provider request's `max_tokens`.
- Catalog no-hit, undeclared, query failure and late-result isolation stay in interaction unit tests with a controllable service mock; E2E adds no catalog injection, caching or retry capability for these exceptional branches.
