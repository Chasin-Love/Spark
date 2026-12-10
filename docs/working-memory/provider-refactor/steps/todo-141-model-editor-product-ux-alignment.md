# Todo141: Model Editor Dialog Layout and Advanced Configuration Experience Alignment

Status: complete (implemented and re-reviewed after the user re-authorized on 2026-09-12). The decisions below were re-applied on the existing editor without directly merging product branch code.

## Source and Boundaries

- Compares `origin/feat/model-config-ux` (`20648a44f9`, product implementation `7d581b31e6`) with local `ff9a8463e0`.
- Re-apply the approved visual and interaction changes on the current editor, without whole-file overwrites. The product branch is based on the old editor and still contains inner cards, output types, MFJS, and different checkbox color/accessibility semantics; those are not adopted.
- Once implemented, this Todo supersedes Todo134's field positions, smart-switch position, and bottom button layout; Todo134's draft, override, manual validation, and async protection remain in effect.
- Only the add/edit model dialog is adjusted; the Provider page, model selection menu, underlying config types, model requests, account sync, and data migration are not touched.

## Final Layout

| Region | Contents and order |
| --- | --- |
| Standalone row under the title | Smart-config name, question mark, and switch horizontally left-aligned, using the product branch's compact internal spacing |
| Default body | Model ID, context window, max output tokens |
| Advanced configuration, collapsed by default | Input types, model capabilities, reasoning config group |
| Reasoning config group | **Reasoning levels and reasoning parameter mapping are adjacent vertically, placed in the same group**; not scattered, no card borders added |
| Bottom left | 重置表单 / Reset form: a smaller, underlined text button |
| Bottom right | Cancel, Save; Save is the primary button |

- Page copy is unified as “推理等级” ("Reasoning levels"), keeping the “从低到高” ("from low to high") explanation; what is edited is the model's supported ordered level list, not the session's current level. English keeps Reasoning levels.
- The advanced entry uses “高级配置 / Advanced settings”.
- Keep the current layout without inner cards; group borders, backgrounds, and extra padding are not restored.
- The ~24px spacing between fields is adjusted to 16px; ~4px between label and input; spacing between options within the same field stays as is. 16px is an explicit requirement of this round, not considered fully implemented by the product code.
- Keep the outer dialog, fixed title, and footer, with only the body scrolling; narrow screens allow sensible wrapping, but must not squeeze out actions or overflow horizontally.

## Controls and Expand Interaction

- All input types show a checkbox indicator, including text; text is always checked and cannot be unchecked, keeping the locked explanation. Image, video, and PDF keep the current editing ability.
- Model capabilities keep using the existing checkboxes. Reuse the existing indicator style, do not follow the product branch in changing colors or outer accessibility semantics, and do not nest a second interactive checkbox.
- The advanced entry shows a background only on hover, transparent otherwise, keeping a keyboard-visible focus; the arrow direction follows the expand state.
- Add content expand/collapse and fade animations, preferring existing component capabilities; the animation must not make content, the overlay border, or the error focus invisible.
- Expand/collapse only changes display; it does not drop the draft or the local editing state of reasoning levels, and does not trigger save, re-initialization, or extra config queries. Normal blur-commit still follows existing behavior.
- Advanced configuration is collapsed by default when the dialog is closed and reopened.

## Preserved Behavior and Necessary Wiring

1. Add and edit share the same view; keep the existing ID read-only rule, initial focus, IME handling, technical input attributes, and drag exclusion.
2. “重置表单” ("Reset form") is only a rename and restyle; it keeps calling the existing draft-restore logic: restore the whole editable draft, keep the model ID and independent enabled, do not save immediately, and do not restore to the values at open time.
3. Basic and advanced belong to the same draft and the same save. Collapsing advanced does not skip validation; output types and MFJS do not return to the page, draft, or invisible required-field validation, following the existing manually editable schema boundary.
4. Adjust structured error locating to the new positions: reasoning level and reasoning parameter mapping errors auto-expand and focus the corresponding control; max-output errors locate the basic field and no longer trigger advanced expansion. Resubmitting the same error after manually collapsing still locates it.
5. The product's default collapse component is not wired into the local error auto-expand mechanism, so it cannot simply be swapped in; the expand animation and focus timing must be coordinated, without arbitrary-delay fallbacks.
6. Editing stays locked during save, and the smart switch moved into the title area must also be disabled; keep save feedback and cancel behavior.
7. Personal override borders, inherited placeholders, help text, reasoning level editing/sorting, Map edit format, and restore and stale-request protection are unchanged.

## Implementation and Acceptance

- [x] Update the corresponding layout/interaction tests first, then implement against the current abstractions; do not copy the product branch's old test expectations over local boundaries.
- [x] Both add/edit entries: the default three fields, advanced grouping, Chinese reasoning-level and English copy, title smart switch, bottom order, and reset styling match the table above.
- [x] Reasoning levels and mapping are adjacent; text is checked and locked, other options are editable; override highlight is kept, and there are no inner cards, output types, or MFJS.
- [x] Animated expand/collapse keeps field values and local editing state without writing config; cancel does not save, and reopening defaults to collapsed.
- [x] Hidden reasoning level/Map errors can expand and focus, repeated errors still work; max-output errors locate the basic field.
- [x] Reset only changes the draft, basic/advanced save jointly, and manual-mode validation boundaries, during-save disabling, and async stale-result protection do not regress.
- [x] Combined verification of desktop wide screen / phone narrow screen, light/dark themes, Chinese and English, keyboard operation, and body scrolling; updated the relevant unit tests and interaction E2E, with endpoints not actually run explicitly recorded.
- [x] Item-by-item review after completion, running the relevant type check, lint, and architecture check; record real evidence before marking complete, and do not treat the current read-only review as implementation acceptance.

## Implementation, Verification, and Re-review Record

- The layout change is limited to the shared model edit dialog, field display, and copy. `useProviderModelDraft`, submit validation, Overlay serialization, request config, and sync are all unmodified; add and edit share the existing data boundary.
- The advanced area uses a stay-mounted CSS grid height/opacity transition, with `inert` and `aria-hidden` excluding interaction and screen-reader navigation when collapsed; the local state of level editing is preserved. Expansion follows the structured error field, focus is coordinated with the real animation `finished`, repeated validation and dialog close clean up old focus, and no delayed retry is added.
- Browser red-then-green; the full `provider-settings-batch.test.mjs` passes **26/26**, of which the four Todo141 cases cover add/edit, 390px Chinese light / 1200px English dark, normal/reduced animation, repeated validation, local draft, basic errors, joint save, reopen, and cancel. The original batch's reset race, save lock, manual config, and help interaction also pass.
- `providerModelMetadataDialog.test.ts`, `providerModelSmartDraft.test.ts`, `providerModelMaxOutputLookup.test.ts`, and `modelConfigHelpCopy.test.ts` pass **51/51**; root `pnpm typecheck` passes (including the Desktop E2E type check); `pnpm lint` 0 errors, 42 pre-existing warnings; `pnpm architecture:check --changed` 0 violations; modified-file format check and `git diff --check` pass.
- The push gate's first round widened to 328 test files and found four misaligned expectations in two old test files: advanced fields must be expanded first, max output no longer belongs to the advanced area, and “推理档位” ("reasoning tiers") was renamed to “推理等级” ("reasoning levels"). The locating/copy expectations were fixed, the substantive assertions were kept (late queries do not overwrite user input; editing and expanding do not trigger extra queries), and a reset-copy check was added; the four files above re-ran green together.
- Real browser screenshots were inspected: field spacing measured 16px, no horizontal overflow on narrow screens, body scrollable after expansion with title/footer retained; screenshots and Playwright traces are at `/tmp/forge-provider-settings-batch/todo141-*`.
- Item-by-item re-review confirmed: reasoning levels and mapping are in the same borderless group, max output is back in the basic area; text reuses the original checkbox indicator and lock icon without changing option accessibility semantics or override colors; reset still only changes the draft and keeps ID and enabled; hidden system fields do not join the manual required rules.
- Boundary: this round's real run was Linux Chromium with the real shared UI plus an isolated service fixture, not passing itself off as Mac Electron or phone shared-host joint real-machine verification. The native `provider-model-smart-config.test.ts` had selectors/copy updated and passes the type check, but native cases were not re-run this round; pending cases were not promoted on their own. Codegraph is unavailable; targeted re-review went along the shared dialog, both entries, the draft Hook, validation, and controls.
