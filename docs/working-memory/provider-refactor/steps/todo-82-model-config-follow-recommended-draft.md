# Todo 82: model config follow-recommendation and Draft materialization

> Status: completed
>
> Date: 2026-09-04

## Background

The model edit dialog offers both the model list row switch and an in-dialog "enable" switch; both entries modify the same model `enabled` config, causing duplication. The current dialog bottom also has "restore all defaults", but the model config already uses sparse merging of Built-in recommended values with the Personal Model Config Overlay, and lacks an explicit "follow recommendation" mode.

This Todo converges the two interactions into one config-mode switch: the user can keep following the Built-in recommended config, or pin the current config as a complete personal config. Switching only modifies the dialog Draft; it persists only after clicking "save".

## Product rulings

### 1. Delete the duplicated model-enable entry in the dialog

- Delete the "enable" switch next to the model ID in the model edit dialog, and its Draft field.
- Keep the `enabled` switch on the right of the model list row as the sole UI entry for the model enable state.
- `enabled` is still a formal field of Model Config, but is not in the editing scope of the "follow recommended config" switch.

### 2. "Follow recommended config" replaces "restore all defaults"

The dialog keeps only one config-mode switch; recommended copy:

- zh: `跟随推荐配置`
- English: `Follow recommended settings`

Switch on means continuing the current sparse Overlay logic; off means pinning the current model's personal config. Delete the bottom "restore all defaults" button and its duplicated interaction; do not add a second reset entry.

### 3. Config semantics of the two modes

```text
Follow recommended config: on
  -> non-overridden fields use Built-in recommended values
  -> Personal Overlay stays sparse
  -> after the recommended config updates, non-overridden fields follow

Follow recommended config: off
  -> current Effective values are written into the Personal Overlay
  -> all editor-managed fields show as real inputs
  -> Built-in recommended values no longer participate in these fields' results
```

What is saved in the off state is a complete "editor-managed fields" Personal Overlay, not a one-off UI snapshot. When saving again in the on state, the model's Personal Overlay is cleared, restoring recommended values and placeholders.

### 4. Draft-only switching

```text
open dialog
    |
    v
read current Personal Overlay + Effective Built-in
    |
    v
form a local Draft
    |
    +-- on -> off: materialize current Effective values into the Draft
    |
    +-- off -> on: clear the Draft Personal Overlay, restore placeholders
    |
    +-- keep editing: only modify the Draft
    |
    +-- cancel: discard all Draft changes
    |
    `-- save: commit the current mode and config in one go
```

Switching modes, editing fields and "restore recommended values" must not directly write Personal Config, refresh the Registry or trigger remote sync. Only after a successful save is it committed and refreshed through the existing Provider Settings Facade single-save entry.

### 5. Where the mode is stored

The mode belongs to the Personal exact model config record of a specific `providerId + modelId`; an optional field is suggested:

```ts
{
  type: "provider-model",
  providerId,
  modelId,
  useRecommendedConfig: true,
  config: {
    // Personal Model Config Overlay
  }
}
```

- missing or `true`: follow recommended config;
- `false`: pinned personal config.

This field is Settings config-mode metadata; it does not enter `ModelConfigObject`, and does not participate in the Model Registry, ModelFactory or request parameters. The existing `provider-model` Rule name and Provider/Model identity are unchanged; the UI uses a clear name like "personal model config" or `personalExactConfig`.

### 6. The boundary of `enabled`

"Follow recommended config" only covers the editor-managed config fields: Context, Max Output, input/output types, capabilities, Reasoning, Mapping and advanced config. The model `enabled` is managed separately by the list row switch; a mode switch must not secretly enable or disable a model.

So "complete Personal Overlay" means completely covering the editor-managed fields; the mode switch does not replace the model list's enable operation.

## Implementation scope

- Extend the current Personal exact model config record to store the config mode; preferably land together with Todo 76's `provider-model` Rule consolidation, adding no Provider-layer or Registry-layer config.
- Add "follow recommended config" to the model edit Draft, ensuring form values, placeholders, Personal-source styles and the save-button state update immediately on switch.
- When turning follow off, generate the complete editor-managed-fields Overlay from the latest current Effective values; a stale Built-in snapshot must not be used.
- When turning follow on, clear the Draft Overlay; restore recommended values after save. This action does not keep the previous personal overrides; if the user mis-operates, they can cancel before saving.
- On save, reuse the existing model Draft save entry and revision check; the mode field and config commit in one atomic operation.
- Before saving in off mode, validate that the Personal Overlay covers all editor-managed fields and the resolved result no longer depends on Built-in backfilling these fields; a validation failure must not partially save.
- Keep the outcome of the existing "restore all defaults" core capability, carried by the "follow recommended config" switch; delete the old button, old callbacks and the state branches used only by the old entry.
- Pure custom models without a Built-in recommendation baseline do not show this switch, or show it disabled, and keep using ordinary Personal config editing.

## Non-goals

- No change to Provider top-level config, Provider Template, Account Access or Provider/Model identity.
- No change to the Model Registry, ModelFactory, Adapter or request protocol; the Runtime does not read the config-mode field.
- No change to the `enabled` switch semantics of the model list row.
- No new "follow recommendation strategy" or another Model Config Overlay type.
- No auto-save, auto Registry refresh or separately-triggered remote Provisioning on switch.

## Tests and acceptance

Write tests first, then implement:

- The dialog no longer shows the duplicated model "enable" control; the model list row enable switch behavior is unchanged.
- After opening the dialog, switching only changes the Draft; Personal Config, Registry and remote sync do not change before save.
- On -> off: all editor-managed fields fill with the current Effective values, placeholders disappear, and a complete Personal Overlay forms after save.
- Off -> on: the Draft Overlay is cleared, fields restore recommended values/placeholders, and the original Personal overrides are not kept after save.
- Cancel after switching: the pre-switch mode and all fields are restored, with no write-to-disk result left.
- Modifying any field and saving in off mode still keeps a complete Personal Overlay; later Built-in updates do not change these fields.
- After re-editing and saving in on mode, non-overridden fields keep following Built-in updates.
- `enabled` keeps its original value through any mode switch and can only change via the model list row switch.
- Existing configs missing the mode field are treated as "follow recommended config", no data migration needed.
- When the Built-in baseline is missing or incomplete, no half-done Overlay may be generated; the save should fail clearly and write no partial result.
- Registry revision changes, concurrent saves and late responses must not overwrite a new Draft with old Effective values.
- Run Provider Settings, Model Config, Registry, Settings UI related unit tests and necessary desktop/remote regressions; confirm the model-selection semantics of Model Selection, Automation, Subagent, Wiki and Composer are unchanged.

## Relationship with existing Todos

- Todo 55 decided Model `enabled` is kept and Provider top-level `enabled` deleted; this Todo only deletes the duplicated dialog entry and does not change that conclusion.
- Todo 76 completed the layered consolidation of Provider Site, Template Model and Provider Model Rule; this Todo's mode field merges into the same Personal exact `provider-model` record, creating no extra layer.
- Todo 77 is complete; the switch style reuses existing design-system controls; this Todo only adds the config-mode semantics.
- Todo 81 owns the model-selection invalidation hint for Composer/idle tasks, independent of this Todo's model config inheritance mode.

## 9. Implementation record (2026-09-04)

- The `provider-model` Personal Rule gains the optional `useRecommendedConfig` metadata; absent or `true` means follow recommendation, `false` means pinned personal config. This metadata does not enter `ModelConfig` and does not participate in the Registry, ModelFactory or request parameters.
- Settings Facade, Provider Config Service and UI Form Projection are wired through for this field; saving still uses the original revision check and single Personal Repository update.
- The model edit dialog deleted the duplicated model-enable control and the "restore all defaults" entry, keeping the list row as the sole `enabled` editing entry; a Draft-only "follow recommended config" switch was added. Pure custom models without a Built-in inheritance baseline do not show the switch.
- Saving in pinned mode materializes the current Effective editor-managed fields into a complete Personal Overlay; switching back to recommended mode clears the old Overlay only after the user explicitly switches this time, while keeping the independent model enable state.
- Added Provider Config, Facade, Draft, Dialog and model-row regression tests; 119 affected tests all pass, `pnpm typecheck` passes, `pnpm lint` passes (repo's existing 40 warnings, 0 errors).
