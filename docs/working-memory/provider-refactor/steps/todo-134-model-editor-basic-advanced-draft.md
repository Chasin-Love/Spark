# Todo134: Model Editor Simplified View and Advanced Expansion

Status: implementation, review and this-round verification complete. The user has confirmed all rulings below; formal Electron / real-phone-chain acceptance did not run this round.

Later layout discussion is recorded in [Todo141](todo-141-model-editor-product-ux-alignment.md), currently a draft and not executed for now, and does not replace the currently implemented behavior of this file; after the user re-authorizes and it is implemented, the field positions, smart-switch position and bottom button layout will be updated.

## Final Interaction and Scope

| Area | Content |
| --- | --- |
| Default body | model ID, context length, ordered reasoning-tier list (editing the supported tiers, not choosing the session tier) |
| Advanced config, collapsed by default | max output Token cap, input types, model capabilities, reasoning parameter mapping |
| Fixed bottom left | smart-config switch and its existing description |
| Fixed bottom right | Restore (outline button), Save (primary button), Cancel |

- Advanced config expands in place in the same dialog; the separate second-level page from the early discussion is dropped. Basic fields are not shown twice.
- Create and edit reuse the same view; built-in model IDs stay read-only. Reopening defaults to advanced collapsed.
- Remove the border, radius and padding of the inner group cards. Keep the styling of the outermost dialog and input controls, without expanding changes into the Provider form or model list.
- Keep the personal-override border highlight, inherited placeholder, question-mark explanations, reasoning-tier editing interaction, Map format, drag exclusion, IME and save feedback.
- Latest explicit approval: the decorative icon in front of an editable boolean option becomes a checkbox indicator; keep the click area, keyboard semantics and override highlight of the original button, without nesting another focusable checkbox inside the button. Fixed text inputs keep the lock explanation.
- Restore becomes a bordered button, placed left of Save; it still restores the whole editable draft, keeps the model ID and standalone enabled, and does not persist immediately.
- All fields and operations must be reachable on desktop and narrow phone screens, light and dark themes, Chinese and English; the narrow-screen bottom may wrap lines without horizontal overflow.

## Field Ownership and Save Principles

1. The whole output-type group and the MFJS tool Schema no longer appear on the edit page, and no inoperable locked items are kept; the underlying config types, rules and execution capability stay.
2. The two fields leave the UI draft and override markers, and take no part in required-form validation. Manual mode neither accepts nor newly persists them.
3. The general mechanism follows Todo130: **manual config is extracted, cleaned and validated only by the editable-field schema**, never calling the full execution schema to attach invisible required fields to the user. New system fields do not enter manual config by default.
4. "Advanced collapsed" is only a visibility change; the fields inside are still editable and still belong to the complete draft; do not confuse them with removed system fields.
5. Smart mode saves the other items, does not generate MFJS or output-type overrides out of thin air, and does not clear existing legal system-field personal overrides. After switching to manual, saving follows the manual schema; system leaves keep coming from rule synthesis.
6. A legacy legal manual file that once carried MFJS: within the normalization boundary of the existing file codec, recognize the legacy editable shape or the legacy complete shape, then extract the current manual fields. Do not change schemaVersion, introduce no global data migration, and do not delete fields from an unknown/corrupt format and masquerade as success.
7. Keep the existing recommendation, restore identity and edit-generation protection. No new recommendation cache, second draft or persisted collapsed state.

| Action | Draft | Persistence |
| --- | --- | --- |
| Expand / collapse | keep all fields | no write |
| Edit basic / advanced | update the same draft | no write |
| Restore / switch to smart mode | reuse the existing Hook and async protection | no write |
| Save | validate all editable fields; advanced-field errors auto-expand and focus | original submission only after validation succeeds |
| Cancel | discard this edit | no write |

Error localization uses the existing structured field, never parsing translated copy; resubmitting the same error after manual collapse must still expand. The existing control locking during save is kept. Do not adjust ModelSelection, account sync, requests or in-flight execution to fix display.

## Impact and Acceptance

- UI: ProviderFormControls / ProviderCardSections sharing the Dialog, useProviderModelDraft, draft submission and personal-override mechanism.
- Provider: only the MFJS ownership of the manually editable schema changes; extraction/cleanup keep reusing the schema.
- Provider-node: the legacy manual format is normalized at the existing codec boundary. The full execution schema is unchanged.
- No change to the desktop continuous / mobile replayable chain, shared-host, Registry authority, database or real user config.
- The code graph tool is unavailable; targeted retrieval follows the declared provider-settings / model-capabilities surface. The architecture context returns legacy/unmanaged, with no new module boundary.

| Case | Requirement |
| --- | --- |
| M134-01 | basic fields visible by default, advanced collapsed; no MFJS/output type; bottom button order correct |
| M134-02 | expand/collapse keeps values, no writes; override highlight, checkbox and fixed-text lock kept |
| M134-03 | basic/advanced submitted together; manual save contains no hidden system fields |
| M134-04 | advanced errors expand and focus; resubmitting the same error works the same |
| M134-05 | the existing protections of restore/mode/close/save and stale recommendation results do not regress |
| M134-06 | new editable ID, built-in edit read-only; cancel does not persist, reopening defaults to collapsed |
| M134-07 | desktop/narrow screen, light/dark, Chinese/English, label/keyboard help and bottom layout |
| M134-08 | the new manual schema rejects hidden fields, saves without MFJS; the system MFJS follows rule updates |
| M134-09 | legacy manual legal shapes readable, repeated read/write stable; unknown/corrupt config still rejected |
| M134-10 | unrelated smart editing keeps existing hidden system overrides and produces no new hidden overrides |

Acceptance uses domain and draft unit tests plus real component/Hook interaction in actual Chromium; update the field and advanced-expansion steps of the existing Electron E2E in sync. Do not count a component fixture as a real phone shared-host or full formal-client pass.

## Baseline and Records

- Work started after fetching origin/staging to `6121d8ba48`; its new changes did not touch the model editor, and no merge ran this round.
- Implementation start `95c80f4ed8`, branch `provider-stabilization-20260911`; freshness and architecture baseline checks passed.
- The general field-ownership principle of Todo130 stays valid, and the concrete MFJS ownership is updated by this Todo. The restore semantics of Todo131 are kept, and the layout is superseded by this Todo.
- The Demo only approved layered expansion and the checkbox direction; other self-drawn styling is not an implementation basis. The early "separate second-level page / smart switch under the ID" discussion is superseded by this final ruling.

## Implementation and Review Results (2026-09-12)

- All interactions and field ownership above landed. The advanced component only manages display and error focus; model state is still managed by the existing Hook/submit callback; both entries pass structured validation fields.
- Removed the no-longer-used output controls (no reference/re-export in repo-wide dep:refs); editable options uniformly use the decorative checkbox, keeping the outer button interaction and override highlight. No nested interactive controls.
- Unit tests: the full Provider and Provider-node directories plus related UI draft/layout, 51 files and 565 items passed; the two ID read-only permission items added later passed too (all 22 items in the corresponding file green), 567 in total. New tests first verified the old implementation fails, then implementation.
- Real Chromium components/Hooks: restore generation protection, Chinese/English help and layout, advanced expand/value-keeping/save/error localization, 8 items passed; after adding joint basic+advanced save, cancel and highlight/checkbox styling, the 6 related cases went all green again. Covered 390px Chinese light and 1200px English dark; not a static HTML Demo.
- Runtime screenshots checked; the first run lacked Chromium dynamic libraries and reused the existing temporary dependency. The first screenshots lacked CJK fonts, so they were retaken with the fonts unpacked in isolation this round and checked, without modifying system installation or user config.
- `pnpm typecheck` passed; `pnpm lint` 0 errors / 42 warnings (no warnings from files added this round); architecture check 0 violations; changed-file format and diff checks passed.
- The footer switch, advanced expansion and MFJS exclusion assertions of the existing Electron pending E2E were updated in sync; pending was not promoted to formal regression. This round did not start formal Electron, Pro or real phone shared-host, and does not claim these pass.
- Verification logs: `/tmp/todo134-unit-final.log`, `/tmp/todo134-unit-extra.log`, `/tmp/todo134-browser5.log`, `/tmp/todo134-browser-delivery.log`; screenshots `/tmp/forge-provider-settings-batch/todo134-*.png` (local evidence, not committed).
- Scope re-review: the full execution schema, Builtin request capability, Selection, account state, data tables, protocol and remote-control chain were not modified. Legacy legal manual files are readable in the current version; there is no promise that old clients can read the new manual format after MFJS removal, so keep a backup of the corresponding config before rolling the app back. This round adds no hidden dual-write field for that.
- Pre-push related-test recheck: when 5357 items passed, the service-layer `providerRuntime` legacy test fixture was found to still provide MFJS only in manual rules; that system field was put back into the test Built-in, adding an end-to-end assertion that manual rules lack the field while the Registry execution config has it. The production Built-in already had default MFJS; no service product code changed.
