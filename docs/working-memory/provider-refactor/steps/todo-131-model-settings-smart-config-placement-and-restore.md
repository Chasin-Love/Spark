# Todo131: model settings page smart-config placement and the "Restore" button

> 2026-09-12 follow-up ruling: [Todo134](todo-134-model-editor-basic-advanced-draft.md) moved smart config back to the fixed bottom left, and changed Restore to an outline button placed left of Save. This document's restore semantics and async protection are kept; the old layout no longer applies.

> 2026-09-11 in progress: reuses Todo130's field cleanup. The restore request follows the existing recommendation Hook's request identity/generation, plus a current draft edit-intent check; on success the recommendation and draft are applied once, on failure the original draft is untouched. Closing, editing again and starting a save all invalidate the old restore intent. No second recommendation cache is built; the layout is verified in the same batch as Todo125.

> Status: **product implementation, local verification and review complete; final acceptance of the whole batch pending**. The 2026-09-11 Goal authorized implementation.
>
> Final name: **「恢复」 (Restore)**. Not 「重置」 (Reset), 「恢复推荐」 (Restore recommendation) or 「恢复推荐并保存」 (Restore recommendation and save). It only modifies the current draft and takes effect after save; it works even with an empty ID, and is disabled only while saving.
>
> Related: [Todo125 question-mark help and final copy](./todo-125-model-settings-help-copy.md), [Todo130 manual config field boundary](./todo-130-manual-model-config-editable-field-boundary.md). This Todo owns the layout and the restore action; it reuses Todo130's field ownership and mode conversion and does not redefine system/personal config. It supersedes the earlier "smart config at the bottom" layout rule, and Todo125's help copy and question-mark interaction stay valid.

## 1. Background and final ruling

The user wanted a reset capability on the model config page. After discussion it was decided:

- No direct save. The current page has save/cancel, and a Restore that persists immediately would create the misunderstanding that even Cancel cannot undo it, and would mix in unsaved model ID changes.
- Smart config moves into the model ID's container; the model ID input shrinks, smart config sits on the right, and the question-mark help moves with the title.
- The freed bottom left holds the Restore button; Save and Cancel stay on the right.
- The user finalized the button name as 「恢复」 (Restore); the meaning is still restoring the current model's smart recommendation and enabling smart config, not restoring the saved values from when the dialog opened.
- The user explicitly rejected "disable Restore when the ID is empty". An empty ID also clears editable overrides and enables smart config, but no empty-ID recommendation request is made; after an ID is filled in, matching follows the original path.

This round only writes the doc; it does not auto-implement related Todos and does not modify config files or formal fact documents.

## 2. Layer one: page layout

Desktop/wide screen:

```text
┌─────────────────────────────────────────┐
│ Model ID                  Smart config ?     │
│ [ GLM-5.3             ]       [toggle]    │
└─────────────────────────────────────────┘

...existing model config groups...

[Restore]                         [Save] [Cancel]
```

- The model ID input still takes the main width; the smart-config area on the right keeps a stable width, and the toggle is not moved out of that container.
- Long IDs may scroll horizontally inside the input; the actual value is not truncated or abbreviated; no new ID length limit is set for layout.
- On narrow phone screens the container switches to vertical stacking so the input is not squeezed; the bottom buttons may keep wrapping responsively, keeping long translations and touch usable.
- An inherited model's ID is read-only, and smart config can still be toggled; during save the existing body lock and toggle disable apply.
- The question mark follows the "smart config" title, reusing Todo125; the model ID gets no new question mark just because it is in the model ID container.
- Restore uses the existing weak-styled button, and Save stays the primary button; keep the save/cancel order and do not change other field grouping, dialog scrolling, focus rules or visual hierarchy.
- The smart-config toggle follows Todo130: always shown and disabled only while saving, leaving no second bottom toggle.

## 3. Layer two: the restore action

### 3.1 What gets restored

- Clear the personal overrides of the current model's editable fields, including saved overrides represented in this draft and edits not yet saved this time.
- Enable smart config, restoring recommendations by the current model ID, current Provider and current connection config; when smart config was already on, it can still clear all overrides in one go.
- Keep the currently entered model ID, not reverting to the ID at dialog open; keep the owning Provider, model enabled state, members and ordering.
- System fields keep being resolved by the system per Todo130: not copied into personal config, hidden mappings not frozen, no hidden-item editor added.
- Does not restore other models, does not modify Provider API Key, Base URL or connection config, and does not call a whole-Provider reset.
- Does not call the save API on click; it does not persist the current rename along the way.

### 3.2 Relationship with save/cancel

```text
Click Restore
    |
current draft clears editable overrides + smart config on
    |
    +--> Save: takes effect formally via existing validation, revision and atomic commit
    |
    `--> Cancel: discard this draft, keep the previously saved config
```

No confirmation dialog or direct-save entry is added. Fields edited after Restore are still new personal overrides, and the final save must not unconditionally clear later edits just because "a restore happened".

### 3.3 Empty ID, resolution failure and concurrency

| Condition | Behavior |
| ---------------------- | --------------------------------------------------------------------- |
| ID empty | Restore is clickable; clears overrides, enables smart, keeps the empty ID; no empty-identity request; matches normally after an ID is filled |
| Current identity already has a valid recommendation | May reuse a result that still applies to the current Provider/model/connection environment, projecting the draft immediately |
| Needs re-resolution | Restore is not disabled while resolving; only results belonging to the current identity and this restore intent are applied |
| Resolution failed | Keep the pre-restore draft, report the failure in the existing feedback area, never clear first and make the user bear the loss |
| Resolved normally but the recommendation itself has gaps | Show only the actually obtained recommendation, follow the real gap feedback and save validation, and do not fabricate a complete config |
| Saving | Restore disabled; clicking cannot change the draft being submitted |

Except saving, no extra disable conditions are added for empty ID, already in smart mode, no overrides, or a recommendation request in flight.

Keep the action atomic when async resolution is needed: keep the draft before resolving, apply once when success still matches the identity/edit generation, and do not break current edits on failure. While waiting, if the user changes the ID, fields, mode or Provider, closes the dialog or restores again, old results/old errors must not overwrite the new intent; an unfinished restore before a save starts must not suddenly change the draft during the save. Prefer reusing the existing edit-generation/request-identity mechanism; add no fixed delay, second recommendation cache or separate state service.

## 4. Layer three: implementation boundary

| Location | Purpose of change or check |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `ProviderModelMetadataDialog.tsx` | move smart config to the right of the ID container; change the bottom leadingAction to Restore; keep responsiveness, ID read-only and save lock |
| `ProviderModelMetadataDialogActions.tsx` | reuse the existing Switch and action area, wire the restore action and saving disable; do not change other pages' shared action order |
| `useProviderModelDraft.ts` / `ProviderModelDraftState.ts` | provide a clear draft action for restore, reusing the field cleanup and projection used when enabling smart config, covering the case of already being in smart mode |
| `ProviderFormControls.tsx` / `ProviderCardSections.tsx` | editing and adding share the same restore entry; keep each identity permission, error display, revision and save transaction |
| i18n and existing help components | the zh button is verbatim 「恢复」 (Restore); English translates the same meaning; smart-config help follows Todo125's final copy |

File locations are relative to `packages/ui/src/settings/model-provider-section/`, except i18n/shared components. Implementation picks the necessary changes by actual references; not every file must change, and do not refactor all SettingsFormActions for this.

Do not assume restore is implemented by only calling `onChange(true)`: when the mode is already on, an ordinary mode change may not clear overrides. The restore intent needs explicit expression, but do not build a second field list or schema; the editable-field contract, hidden-field exclusion and mode save all reuse Todo130.

No new schema, persisted field, file, data table or protocol; the underlying semantic corrections Todo130 needs are owned by it. This Todo can be implemented in the same batch as Todo130, but a third restore mode must not be assembled on top of the old "whole config frozen" basis.

## 5. Verification and implementation order

First check Todo130's interface and field boundary, add draft/component tests, then wire the layout and action; APP interactions need settings-page E2E, and record the actual config read/write facts before and after save.

| Case | Scenario | Must assert |
| ------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| R121-01 | wide screen, narrow screen, long ID, long translation, inherited ID read-only | toggle only in the ID container, question-mark position correct; Restore at bottom left, save/cancel kept; no truncated values or unreachable controls |
| R121-02 | smart mode already has overrides, click Restore again | overrides cleared, smart stays on; no immediate write; does not rely on the toggle going false to true |
| R121-03 | click Restore in manual config | editable items return to recommendation and smart turns on; ID/Provider/enabled kept; system fields not frozen |
| R121-04 | click Restore with an empty ID, then fill in an ID | button usable, clears overrides and enables smart, no empty-ID request; matches by current identity after filling |
| R121-05 | restore → edit again → save; restore → cancel; save failure | new edits kept, cancel not persisted, failure keeps the draft; the button itself does not submit |
| R121-06 | restore after switching A to B, B request slow/failing | A's recommendation not used; failure does not clear the original draft; clear error feedback |
| R121-07 | restore in flight, then keep editing/switch mode/change Provider/close/restore again/start saving | old success and failure never overwrite the new generation, no duplicate writes or draft mutation during save |
| R121-08 | saving=true / recommendation pending / no overrides | only saving disables; the rest allow restore, no useless restrictions added |

- Draft and mode are verified with real Hooks/pure functions; interactions use DOM/E2E clicks, not just static layout string checks.
- Save/cancel verifies at least call counts and real Repository output; with no save before/after restore the disk is unchanged, and saving after restore keeps the independent enabled state.
- UI changes follow DESIGN.md, both themes and i18n; desktop and phone existing settings entries behave the same, keeping shared-host and not changing the continuous/replayable message flow.
- Follow the repo process of tests first, then implementation, running architecture, typecheck, lint, related unit tests and necessary E2E; new E2E is lifecycle-managed, and not-run is not written as passed.
- This round's baseline check still reports local staging 5 commits behind origin/staging; doc-only record, no auto-merge of remote. Re-align and re-check the code before implementation, especially whether Todo125/130 have landed.

## 6. Current delivery and remaining work

Implemented: smart config on the right of the ID row, on its own next row on narrow screens; Restore at the bottom left. Add/edit reuse the same draft action and Todo130 field cleanup; ID, enabled and hidden config are kept, and the whole projection applies after a successful restore. No new persisted fields, protocol, recommendation cache or save entry were added.

Local review: saving invalidates old restore intent first; the original recommendation Hook also checks request identity/generation, and neither old success nor old errors can overwrite the new draft. An empty ID only clears the draft without requesting; already-smart can also clear overrides. Failure keeps the original edits; the help entry and Restore do not trigger each other.

Tests went red first (missing Restore button), then after implementation the real Hook + dialog browser covered atomic restore, failure, edit/mode/provider/close/restore-again/save-start/ID change, including empty-ID no-request, restore no-write, and save-failure draft kept. Both 390 zh light and 1200 en dark pass; 60 related unit tests pass. Root typecheck (including Electron E2E), lint 0 errors/41 warnings, architecture 0 violations.

Electron `provider-model-smart-config` gained real Repository assertions for restore-cancel disk unchanged, restore-then-edit-then-save, and independent enabled kept, along with updates to the two affected settings cases. **This group did not actually run Electron**; the real file-interaction acceptance waits for the Goal's whole-batch execution and is not replaced by an isolated browser route; Todo130's real-file manual/smart round trip has separately passed.
