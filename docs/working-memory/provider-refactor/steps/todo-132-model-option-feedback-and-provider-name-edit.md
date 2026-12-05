# Todo132: model option background feedback and provider name edit fixes

> Status: **implemented 2026-09-11, local review and verification passed; final acceptance of the whole batch pending**.
>
> Two final rulings: (1) only strengthen the selected background of the model block options, text/icons stay as-is, and the border keeps expressing only personal overrides. (2) Custom provider name editing does not save on a timer: Enter/blur confirms, Esc discards this edit; the auto-save mechanism of address/API Key stays.
>
> Related: [Todo92 control override and interaction feedback](./todo-92-model-smart-config-and-override-feedback.md), [Todo130 manual config boundary](./todo-130-manual-model-config-editable-field-boundary.md), [Todo131 layout and Restore button](./todo-131-model-settings-smart-config-placement-and-restore.md). This Todo does not bundle the implementation of other items.

## 1. Item one: model block option click feedback is not obvious

### 1.1 Current problem

The scope is the image/video/PDF, model capability, MFJS and other block options in the model editor; it is not expanded into a site-wide Switch rework, and does not adjust the smart-config slide toggle's colors.

`modelEditorControlStyle()` currently expresses on/off mainly through background color. In the Zai light theme, `--color-selected` and `--color-hover` are both `rgba(13,13,13,0.05)`; with the mouse resting on the button, unselected-hover and selected-hover backgrounds are the same. The dark theme's corresponding 10% and 5% whites, plus the selected-hover blending, make the gap even smaller.

Synthesis examples of the existing color values on a pure white/dark panel: light is about `#f3f3f3` before and after click; dark unselected hover is about `#2b2b2b`, selected hover about `#313131`. These are style-computation evidence, not completed browser screenshot acceptance; actual pixels vary with the real underlying background.

The user rejected the suggestion of also strengthening text/icons, and explicitly withdrew it. The text color change, bolding or icon emphasis from the early proposal must not be implemented.

### 1.2 Target style

| State dimension | Final rule |
| ---------------- | ---------------------------------------------------------------------- |
| On/off | expressed only through a clearer background difference; light theme selected darkens, dark theme selected brightens |
| Hover / keyboard focus | slight interactive background change, on and off still clearly different; a closed hover must not look enabled |
| Personal override | the border keeps expressing only the override source; no border for on/off, no border-thickness change or focus ring added |
| Text/icons | original color, weight, glyph and size kept, no extra emphasis for selected |
| Layout/controls | keep current size, spacing, icons and grouping; no checkboxes, checkmarks or "on/off" text added |

Fix the option style locally in the model editor; do not change site-wide `--color-selected` / `--color-hover`, and do not change other pages' buttons or inputs. `modelEditorControlStyle` is also reused by text input/mapping editors, so only the option branch where selected is boolean may be adjusted; text inputs must not be darkened along.

Follow the current theme semantic colors, giving sufficiently distinguishable selected and hover levels through local styles. Concrete values are finalized by actual dual-theme preview, not hardcoded from guesses. Fixed text input/output options keep their locked semantics and do not become editable because of the color strengthening.

### 1.3 Acceptance focus

**Without moving the mouse away, click the same button repeatedly, and every on/off toggle is clearly visible.** Also check the states after mouse-away, keyboard focus and phone touch; selection must be distinguishable without relying on hover.

## 2. Item two: provider name auto-save makes Esc ineffective

### 2.1 Current problem and repro

The user perceives a save after about 1.8 seconds; the current code has `MODEL_PROVIDER_TEXT_IDLE_TRIGGER_MS = 1200`, and both name input and IME composition end schedule the shared auto-save.

`handleNameKeyDown()` takes `getProviderFormLabel(provider)` on Esc, which is the currently saved/projected name, not the value at edit start.

```text
original name A → input B → auto-commit B after idle → Provider View updates to B
                                             |
                                            Esc
                                             |
                                restores current View name B, cannot cancel back to A
```

An isolated component verification of the real `InlineEditableProviderCard` state and save logic has run (a simplified Header receives events, and the parent simulates the View callback after save): Esc before auto-save restores the original name with no save call; after advancing 1200 ms to complete the auto-save, Esc keeps the new name. Both problem-behavior assertions pass; this is not a post-fix E2E.

Another related point: `commitPendingDraft()` saves the whole Provider draft, and entries like address, API Key, connection test and cleanup can also carry the name. Only deleting the name's own timer is not enough to make Esc effective.

### 2.2 Final interaction

| Action | Behavior |
| ----------------------------- | ------------------------------------------------------------------------ |
| Enter name editing | establish this name edit draft and edit identity, showing the current name |
| typing / stop typing / composition end | only change the name draft, no timed save, no auto-exit from editing because of it |
| Enter (not an IME candidate confirmation) | confirm the name, save and end this edit, reusing the blur commit, no duplicate write |
| blur | confirm, save and exit editing; blank/unchanged names follow the existing validation and no-commit rules |
| Esc (not in IME composition state) | discard this name edit, restore this edit's original name display and exit; no save or compensating rollback request is sent |
| IME candidate confirmation | keep the existing composition protection, do not treat a candidate Enter as confirm-and-save |

Esc means canceling the **locally unconfirmed name draft**, not writing an old value back over remote/other-window changes that already happened. After exiting, keep showing the authoritative Provider View, and do not write back an old-version whole Provider for the sake of "restoring".

### 2.3 Isolation from other save entries

```text
name edit draft ──Enter / real blur confirm──> name save
       |
       `────Esc──────────────────> discard name draft (no write)

address / API Key draft ──original idle / blur / cleanup──> original save mechanism
                           |
                  does not carry the unconfirmed name draft
```

- An unconfirmed name must not mix into other fields' idle, connection test, model operation, cleanup or other commits. Reuse the existing field ownership and commit boundary; do not build a second Provider service or persistence protocol.
- Name composition start/end should no longer start a timer for the name; the isolation must not cancel or discard the address/API Key's own pending save intent along the way.
- Esc must first invalidate the name commit intent, then exit editing; a later blur, unmount or cleanup must not resubmit using the name in the old closure.
- When Enter causes a blur, only one commit may happen; an unchanged name is not committed. Only a real blur confirmation commits, and the later events produced by an Esc-ended edit must not count as confirmation.
- When switching Provider/unmounting, check the old target binding: a normal blur confirmation commits to the old target; cleanup must neither sneakily save the unconfirmed name nor apply old results to the new Provider.
- Keep the existing save-failure feedback/retry and Provider update protection, showing no fake success; do not implement a racy "auto-save B first, then send A once more" rollback for name undo.
- Do not change the existing save timing of address, API Key or API format, do not adjust the shared idle delay, and do not change the name field schema, permissions or server-side revision/atomic-write rules.

## 3. Change entries and implementation order

| Item | Main locations (relative to `packages/ui/src/settings/model-provider-section/`) | Boundary |
| -------- | -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Block feedback | `modelEditorControlStyle.ts`, check `ProviderModelMetadataFields.tsx`, `ProviderModelModalityOptions.tsx` | local selected/hover backgrounds; text, icons and the override border kept |
| Name interaction | `InlineEditableProviderCard.tsx`, the Header of `ProviderCardSections.tsx` | per-edit name draft, Enter/blur/Esc, IME events |
| Commit isolation | `ProviderDraftSave.ts` and the cards' `commitPendingDraft` call sites | adjust field extraction only when necessary; other fields save as usual without carrying the unconfirmed name |
| Shared scheduling | `useIdleTrigger.ts` | only check consumers, do not modify global timer behavior or delay constants |

First check the page style and interaction baseline against DESIGN.md, then add name regression tests, implement the two local changes, and verify in batch at the end. If Todo130/131 have landed, wire into the latest layout and do not bring the old layout back.

This Todo only handles these two problems: no whole Provider card refactor, no new modes, confirmation dialogs, shortcuts or other buttons.

## 4. Verification checklist

| Case | Scenario/action | Must assert |
| ------- | ------------------------------------------------------- | ----------------------------------------------------------------------- |
| S122-01 | light/dark themes, mouse held in place, toggling image/capability/MFJS repeatedly | selected/unselected backgrounds clearly different; text, icons, size unchanged |
| S122-02 | no-override/personal-override × on/off × hover/keyboard-focus; phone touch | border only expresses override, closed hover does not look enabled, no new ring/checkbox; state distinguishable after touch |
| S122-03 | number boxes/mapping boxes on the same edit page and controls on other settings pages | not collaterally changed by the option style fix; fixed locked options still cannot toggle |
| N122-01 | change A to B, keep editing past the original idle time, then press Esc | timeout does not save, Esc restores the original name/exits; advancing the timer or triggering cleanup later still does not write B |
| N122-02 | change A to B, press Enter / click outside to blur | the correct name saved exactly once; unchanged/blank follow the original rules |
| N122-03 | address/API Key auto-save, connection test and other commits exist while the name is unconfirmed | other fields save by the original mechanism, the unconfirmed name is not carried; Esc does not clear other fields' intents |
| N122-04 | blur/cleanup after Esc; switch Provider; delayed save response | the canceled name is not resubmitted, and the new Provider or a newer-generation state is not overwritten |
| N122-05 | zh IME input/candidate Enter/composition end | no mid-way confirmation or timed name save; real Enter/Esc still work |
| N122-06 | name save success/failure, then enter editing again | success shows the authoritative new name; failure has feedback and a retry path, no fake success or auto-compensation to the old name |

- The name tests use real component events with controlled time/Promises; testing only that Escape maps to cancel is not enough - the actual save calls/output must be verified.
- APP interactions get E2E covering edit start, idle pause, Esc, Enter and blur; observe writes through a test Service/isolated Repository, without modifying real account config.
- Styles must be checked against the browser's actual computed style and interaction screenshots, not only class-name assertions. Dual-theme, desktop/phone representative verification; style-computation examples are not runtime acceptance.
- Record necessary UI logger/test save evidence during repro and fix, without printing API Keys; comments explain the background conflict and the name-commit ownership rationale.
- Code implementation follows the repo's architecture, typecheck, lint, related unit tests and E2E; ends that cannot run are honestly left on the books, without expanding scope for unrelated defects.

## 5. Current status

Implemented on an independent stabilization branch on 2026-09-11; pre-work freshness passed, and no real Provider data was changed.

After completion, append real changes, screenshot/write evidence, tests and commit records; an old problem repro passing is not written as the product fix passing.

### This round's implementation and evidence

- The name no longer calls idle schedule/cancel; Enter/blur explicitly include it in the save through nameConfirmed, and other save entries exclude the name by default; Esc cancels the edit identity first, then exits, with no compensating write. Switching Provider clears the old edit identity and discards the old feedback revision. Connection draft timing is unchanged.
- Tests first reproduced the idle mis-save and the Key save carrying the name. After the fix, 109 unit tests pass together with Todo115, covering IME, one-time confirmation, blur/cleanup after Esc, Key retention, save-failure retry and target switching. No second save service/schema was introduced.
- Model boolean options locally use a foreground 15% background, hover/focus 20%; closed, text-box/Map input branches unchanged. Real-browser repeated clicks in place on image/capability/MFJS prove the background differs, while text/icon color, size and the override border are unchanged; fixed text stays locked.
- 6 browser component cases pass; dual-theme/representative-width computed values and screenshots are saved in `/tmp/zcode-provider-settings-batch/header-options-*.json`, `selected-*.png`. The screenshots were actually viewed, not only class names asserted; the local machine lacks zh fonts, so zh visual glyphs do not count as passing.
- Root typecheck/lint pass; the Electron create-provider helper has been changed to more-menu entry and blur confirmation, and Electron/real-phone full-chain passing is not claimed yet. Final whole-batch acceptance keeps covering it.
