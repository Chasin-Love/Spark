# Todo 98: restore the Built-in Option Map's structural formatting

> Status: done and reviewed; 2026-09-09. Includes real-run findings and the user-approved keyboard drag isolation fix.
> Close-out: the development entry is closed; the remaining multi-end verification belongs to [Todo102](todo-102-verification-debt-closeout.md) V102-04, and the pending human promotion plus the settings fixture checker tool gap belong to V102-05, neither tracked separately here.
> Style guide: [Option Map 写作风格 (option map writing style)](../design/model/option-map-writing-style.md).

## 1. Problem and goal

Todo66 already required complex Maps to keep their line breaks and indentation. `9b0f11e996`, while implementing Todo95, simplified the logic but flattened some nested Maps into single lines; the settings page shows source strings verbatim, producing the long-line regression in the screenshot. The earlier request-equivalence tests did not cover the display formatting of real Built-in strings.

Goal: keep the current simplified logic and restore nested objects' structured formatting; simple ternaries stay on one line. Check every Built-in Option Map, including dedicated and API fallback ones, not just the one model in the screenshot.

## 2. Scope and change boundary

- The main change only reformats the Maps needing tidying in `config/provider/zcode-builtin.json`, updating the revision per the existing release contract; necessary tests and verification records are added. The only extra product-code change is the approved keyboard drag isolation below.
- No restoring redundant branches, no changing expression ASTs, request results for legal inputs, field omission/null, modes, budgets, or caps. This is this fix's change constraint, not a writing-style definition.
- No changes to level names/values, Selection migration, rule matching, priorities, Overlay, or UI editor format/save behavior; Todo95C is committed independently and not mixed into this formatting diff.
- No new Formatter, DSL, or runtime format conversion; Personal Maps are not re-laid-out, and unpublished old configs get no compatibility or migration.

### 2026-09-09 real-run additional ruling: keyboard drag isolation

F98-03 reproduced on Pro with real space keypresses: the dialog's React Portal keyboard events bubble to the background model row, KeyboardSensor eats the space and triggers an ordering write, and the later save fails on the revision change. The pointer sensor already had interaction-target isolation; keyboard did not reuse it.

The user approved folding it into this round's small fix: keyboard-initiated drag reuses the existing control/dialog isolation rules; inputs and dialogs do not start background reordering, and the model row itself still supports keyboard drag. Map format, save version validation, and ordering commit rules are unchanged, and it does not grow into a drag-system refactor. F98-03 keeps the real-space-keypress and verbatim-save assertions; component-level keyboard and Portal negatives and the model-row keyboard positive were added.

## 3. Compact impact analysis (planning / presentation)

| Entry | Shared implementation and display state | Source, validation, and save boundary |
| --- | --- | --- |
| Add model | Model edit draft → ProviderModelSettingsGroups → JsonSlotEditor | the Built-in inherited value serves as placeholder; the explicit draft as value; original validation and save are reused, and viewing never freezes recommended values |
| Edit model | the same control set; Personal/fixed config displays differ from inherited | Settings Facade/ConfigService still own saving the Personal Overlay; cancel writes nothing |
| Desktop / Web / phone settings | share the UI above | the same-version config keeps the same line breaks, and narrow-screen soft wrap does not replace the source string's indentation; no published Web or attachment changes involved |

What is shared is the string display; add/edit and inherit/fixed draft and commit semantics are neither unified nor changed.

Grading: must-inspect is the Built-in Map source strings; should-inspect is the value/placeholder of `ProviderModelSettingsGroups.tsx` and `ProviderModelMetadataFields.tsx`; invariant-only is Personal saving and the Model executor; evidence-only is Provider Node, Map, UI display, and the settings E2E tests.

Code evidence: `JsonSlotEditor` directly uses `value={value}` and `placeholder={effectiveValue}`, with no formatting step. codegraph is unavailable in this environment, so targeted config diffs and direct call reading were used, and no indexed depth-2 scan is claimed. No business surface/owner needing addition was found; the graph only gained spec/this-Todo references, with no product relationship change.

## 4. Confirmed decisions and cases

User ruling: objects expanded, two-space indent, simple ternaries on one line; style and change constraints are separate. No pending questions.

Only these dimensions are kept: nested/simple/complex branches × dedicated/fallback sources × placeholder/personal input. Accounts, plans, or the full combination of themes/languages/devices are not expanded; they do not change this round's source text format, and desktop plus narrow-screen each keep display evidence.

| Case | Setup / Action | Must assert | Planned evidence |
| --- | --- | --- | --- |
| F98-01 | read real Built-in representative nested Maps, complex branches, and simple Maps | object hierarchy line breaks, two-space indent, simple ternaries on one line; a simple maxOutput Map is not mechanically expanded | config-level regression test, not only handwritten multi-line fixtures |
| F98-02 | compile the before/after Maps and check config diffs | expression structure unchanged; no config change beyond Map formatting and revision; existing request tests pass | reuse the existing compile/equivalence tests; no persisted full old-config snapshot or large proof framework added |
| F98-03 | add/edit in settings, showing the inherited Map; enter personal formatting then cancel/save normally | inherited line breaks kept; personal input not re-laid-out; view/cancel produce no overwrite; normal save keeps the original boundary | shared UI tests + representative Electron E2E/screenshots, covering desktop and narrow-screen layouts |

The current catalog/coverage merge is recorded in this table; implementation reuses `providerModelMetadataDialog.test.ts` and the existing settings E2E's nearest cases, adding the corresponding case/manifest per e2e-case-lifecycle, without copying the whole matrix or auto-promoting pendings. Tests come first, using isolated configs, requiring no real account/model requests, and using no sleeps for readiness; unrun real phone/Web must be recorded explicitly.

## 5. Execution order and acceptance

1. First add F98-01's real-config formatting red light and F98-03's necessary display assertions.
2. Reformat the affected Maps and update the release revision; verify only formatting changed, with no smuggled logic simplification or renames.
3. Run the existing Map/Provider config unit tests and related UI/E2E; run `pnpm typecheck`, `pnpm lint`, `git diff --check`.
4. Re-review item by item against the style guide, save structure-display screenshots, test results, and the unverified scope, then commit and update status.

Completion needs both source-string/display-formatting evidence and behavior-unchanged evidence; Todo95's passing request tests are no substitute for this acceptance.

## 6. Implementation, verification, and per-item review

- F98-01: formatting assertions were written against the real Built-in first and confirmed red; 51 of the 65 Maps were reformatted, revision 12 → 13. Nested objects expanded, two-space indent, simple ternaries on one line, and simple output-cap Maps stay compact.
- F98-02: with the pre-item `9cd1ae31dd` as baseline, all 65 Maps were parsed one by one and the ASTs were identical after removing source positions; 505 evaluation groups returned the same results. With Map strings and revision restored, the whole config deep-compares identical. No smuggled values, matching order, Provider, or model capability changes; no temporary formatting script or new runtime formatter was kept.
- F98-03: SSR verified the inherited placeholder and personal value display verbatim. The Pro isolated-copy real run `desktop-e2e-20260909-125010-082` passed SC90-01 / F98-03 **2/2**. Editing an inherited value does not freeze it; consecutive spaces in keyboard-typed personal Maps are kept; cancel writes nothing; saved values read back verbatim; add-cancel writes nothing. Actual 1200px / 390px screenshots confirmed controls do not overflow and structural line breaks are kept, with long ternaries soft-wrapping naturally per the existing textarea on narrow screens.
- Additional bug: the pre-fix Pro `desktop-e2e-20260909-124116-723` log shows `reorderPersonalModels` succeeding during typing, followed by a save failing with `expected 1 / current 2`; `desktop-e2e-20260909-124340-109`'s direct assertion caught two lost spaces. After the component test's 7 control/Portal categories went red, the existing interaction-target judgment was reused to isolate keyboard initiation, and all 7 negatives plus the model-row keyboard positive passed; no version-validation bypass, paste simulation, or user Map rewriting was used to mask the problem.
- Local related Provider / Provider Node / Option Map / UI: **29 files, 422 tests passed**; root `pnpm typecheck`, `pnpm lint` (39 pre-existing warnings / 0 errors), and the diff check passed. Tests and product code were updated together.
- Abstraction re-review: the UI only displays source strings and manages drafts, still submitting the Personal Overlay through the original Settings; the shared Map compile, execution, Selection, and persistence boundaries are unchanged. No extra state, subscription, retry, or sync mechanism was introduced; the React change only filters the original event entry.
- Verification boundary: 390px is an Electron layout simulation, not claimed as phone shared-host / real Web production verification. The cases stay pending, not auto-promoted. The existing fixture checker does not support the settings spec domain, so the manifest was completed in the existing format with actual cases passing, without extending the checker tool; the original verification debt stays with Todo102 and was not advanced this round.
