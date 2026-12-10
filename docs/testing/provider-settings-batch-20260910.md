# Provider Settings Browser Cases in This Batch

## Rename Close-Animation Focus Regression (2026-10-28)

PRN-01 (accepted, pending): at 390px Chinese light / 1200px English dark, after clicking rename in the real Header/Card, move the mouse inside the menu close animation, then move it outside the menu. After the menu finishes closing, the name input must remain and hold focus; direct keyboard input should write the name, and Enter saves exactly once without changing the enabled state. Using the keyboard to choose rename again, Esc abandons the input without an extra save.

The test pauses and completes the real close animation via the Web Animations API, explicitly hitting the still-mounted closing menu instead of guessing the animation window with fixed waits; it does not proactively focus or fill the name input to mask focus loss. It reuses the isolated save route and writes no real config. For the focus handoff spec see [title bar actions](../working-memory/provider-refactor/steps/todo-115-provider-header-actions-and-toggle-hit-area.md).

Run: `node --test --test-name-pattern='provider rename keeps focus|header name and option feedback' packages/ui/test/browser/manual-review/pending/provider-settings-batch.test.mjs`. Covers shared components at desktop / phone widths, not a substitute for full Electron or phone shared-host verification.

Verification result: on the old implementation both cases lost name input focus after the mouse move; after the fix, the two new cases plus the two existing title-bar cases pass 4/4 together. No product delay, retry or global menu behavior was added; the browser pending classification is kept.

## MiMo Template Split (2026-10-14)

MIMO-03 (accepted, pending): at 390px Chinese light / 1200px English dark, the real template picker shows Xiaomi MiMo API and Xiaomi MiMo Token Plan separately, with consistent tooltip and icon; clicking each sends only the create action of the corresponding templateId, and the detail Base URLs are the pay-as-you-go and China Token Plan addresses respectively; no horizontal overflow, page error or extra writes. For the spec and official verification see [MiMo templates](../provider-mimo-templates.md). Reuses the existing browser fixture and does not claim native Electron, phone shared-host or real paid requests are verified.

Run: `node --test --test-name-pattern='mimo templates' packages/ui/test/browser/manual-review/pending/provider-settings-batch.test.mjs`.

Both cases pass this round and the screenshots were reviewed: the two templates, icons, both addresses, Chinese light and English dark all render correctly. The 18 config-related targeted tests and the final 17 affected tests pass; pending status is kept.

## Todo148 Dock App Icon Correction (2026-09-15)

Todo150 name addition: the existing `zai app icon` dual-size/language cases also assert the two template cards and their tooltips read `Z.ai Coding Plan` and `Z.ai API` respectively, with icon and protocol unchanged.

OpenRouter name regression: at 390 Chinese light / 1200 English dark the add-template card shows `OpenRouter` with no Anthropic suffix; the hover tip uses the same name. Config unit tests also verify the production/test names and that the protocol and URL are unchanged.

Two new `zai app icon` cases: 390 Chinese light / 1200 English dark. In the real template picker, the two Z.AI templates, the navigation after selection and the detail use the same 128px app PNG, the image actually decodes, stays square and is not inverted; pure display with no writes, clicking a template only triggers the original create action, with no extra save or page error. Screenshots are kept for visual review; still browser pending, not a substitute for phone shared-host or full Electron acceptance.

## Whole-page Legacy Case Alignment (2026-09-12)

Pro's first run of the existing `settings-ui-polish` found MP-UI-04 still looking for a standalone trash can and MP-UI-06 still treating the group title as a label, both conflicting with the Todo115/125 settled implementations. The tests now really click delete inside the more menu and locate the group title via the help entry; the original delete persistence, style and edit-save assertions are kept. MP-UI-01's scroll check moved after the create step, still executed and asserted, avoiding a standalone scroll failure masking the template-creation evidence; no check deleted, no product layout adjusted, no creation standard relaxed.

The full settings scroll case matches this round's baseline; Pro currently reports the outer layer did not scroll after the wheel, cause undetermined. The failure stays recorded and this round does not count as fully green; the added run diagnostics only record geometry / hit element / scroll amount, reading no account data.

Later investigation: MP-UI-01 passes standalone with its full scroll assertions; in the combined batch the preceding UP-01 left the avatar menu open, later DOM clicks bypassed the modal menu and kept operating, while the real wheel hit the root HTML and never entered main. Test cleanup fix: UP-01 closes the menu properly and waits for the pointer barrier to release, without changing product scrolling or deleting failed assertions. This was an existing test-isolation problem.

In round two MP-UI-04/06 passed, and MP-UI-01 exposed a stale catalog expectation: Todo113's round-two official DeepSeek template has the two members `deepseek-flash` / `deepseek-v4-pro`; the old `deepseek-v4-flash` rule is kept but no longer listed as an official default member. The precise assertion was updated to the final catalog, without deleting model rules or restoring duplicate defaults.

The final combined batch `provider-20260912-pro-settings-polish4` passed: 8 items actually executed, UP-00 returned early on non-Windows, 1 item skipped for SSH. WDIO's 9 passing includes that Windows no-op, so Windows cannot be claimed tested. Full create/back, delete, reorder, edit-save and viewport/scroll assertions all ran; the 390px Chinese-English light-dark screenshots were reviewed. Detailed evidence is in the 2026-09-12 section of `ui-polish-e2e-coverage-matrix.md`.

## Todo127 Desktop Refresh Full-chain Addition

BR117-N02 (accepted, pending): an isolated full Electron app obtains two versioned Built-in URLs through a test HTTPS proxy. The initial version serves test model capacity 500K and request-mapping marker 0.17; after only switching the test control plane to the new URL, clicking refresh on the settings page changes the UI to 700K, and a subsequent real connection-test wire uses the new marker 0.37. The Personal file and the preset recent-selection cache are unchanged. It reuses the formal download, Account/Registry update and Model creation paths, never writing Active directly or stubbing the Settings View. The proxy only replaces external network responses and does not relax HTTPS verification; it touches no real account, auto-publishes nothing, and adds no business behavior beyond the model request. Old-execution freezing is proven separately by existing Core/SDK tests; this case does not impersonate running-Model acceptance.

```text
settings page refresh -> Host formal download -> test control plane URL -> test HTTPS CDN
  -> Active atomic swap -> Account/Registry -> 700K UI
  -> connection test new Model -> actual wire 0.37
```

This item does not replace joint phone shared-host / SSH Environment verification. The case lives in settings/manual-review/pending and stays awaiting manual promotion.

## Todo116 Native Open Addition (2026-09-12)

K116-N01 (accepted, pending): an isolated Electron profile holds two manual Providers created from preset templates, one plain API Key and one Coding Plan API Key, with non-empty / empty Keys. Each Provider's `apiKeyManagementUrl` points at a unique path under a random local port of the test process. The real settings page should show only one obtain entry; before the click the server has no request for that path, after the click the system default browser requests exactly the configured path, and the config file bytes stay unchanged. No model requests are made, no real account is touched, and no other default-browser page is read. Purely custom Providers without a templateId do not show this entry, per the existing decision.

```text
isolated Personal Config single URL -> Settings View -> unique button
    -> IPlatformService -> preload / IPC -> shell.openExternal
    -> system default browser -> local unique canary GET
```

Case: `packages/desktop/test/e2e/settings/providers/provider-key-native-open.test.ts`. Requires an interactive desktop with a default browser; not included in the desktop-less Docker gate; the arriving request only proves the native-open chain, not official console login state or phone shared-host. The exact official template URLs and the dual-size combos with / without Key reuse existing tests, with no extra permutation. The test opens two local acceptance pages with no account content.

Todo131/125: the real edit Hook+dialog gains 6 cases (3 per size): atomic recovery and failure retention; old success and failure both invalidated on edit/mode/provider/close/repeat-recovery/save-start/ID change; 9 help hover/focus/tap, Escape, finalized rich text, viewport bounds and no draft modification. The original 130 two cases add empty-ID recovery with no request/no write. The new 6 targeted cases pass; combined-batch results are in the Goal ledger; layout screenshots are in the same temp directory. Three Electron settings cases were updated, but this group has not been run on real Electron yet; Chinese font rendering is still limited by Linux fonts.

Todo130: two new cases, manual editable fields and pending cancellation, with the real useProviderModelDraft+dialog verifying an empty ID can switch tiers without sending requests, old success/failure cannot overwrite the draft after switching to manual mid-flight, and nothing is saved. Both 390 Chinese light and 1200 English dark pass; recommendation and save networks are isolated by test routes, not equivalent to Electron/remote real-device. The manual schema's actual file round-trip is verified separately by Provider/Node tests.

Todo122: two new subagent selection error copy cases; the real ToolLayout renders the test-injected public error message, verifying the 390 Chinese light / 1200 English dark detail and that copying carries the full reason and selection identity. Both pass; Core's real parsing, projection and foreground/background runner have 84 separate tests, and the fixture is not passed off as a cross-process real-device chain.

Todo126 adds two coding plan vision badge cases: under the same dual sizes/themes, iterate personal, team and manual plan Keys, using the real ModelConfigSelect menu and settings Card to verify GLM-5.3 has no vision badge and Flash keeps it; server bridging and image capability are kept as-is. Both targeted runs pass.

2026-09-11 Todo115/132: two new header name and option feedback cases (390 Chinese light / 1200 English dark). Real Header/Card menu focus, pause-not-save, Esc-not-save, Enter single submit, long-name layout, Tooltip not covering the toggle state, and the extended hit area not touching the menu; the real Modality/Boolean components verify the same-position click changes the background color while text/icon/border/size stay unchanged. All six pass together with the save route isolated; not a substitute for the whole-page Electron/phone Host chain. The Linux fonts this round lack Chinese glyphs, so Chinese copy/interaction is assertable but does not count as Chinese-glyph visual pass.

2026-09-11 Todo117 addition: at 390/Chinese/light and 1200/English/dark, a real account Provider card shows no master toggle while the model toggles remain, and mounting writes no enabled; the original manual Coding Plan Key cases keep verifying toggling. Plan selection and save side effects are covered separately by real ModelProviderSection callback tests; the browser card fixture does not impersonate a whole-page Host joint run.

Same day Todo119/124: after disable, the model test button is disabled and recovers on re-enable; the success hint uses the Fixture Provider rather than an internal fixture ID, and the semantic green background/text/border and close button coexist. The four browser cases pass together. Name echo, success/failure/exception and eligibility-hint localization are supplemented by real React component event tests; signature network errors passing through verbatim are covered by service tests.

Related: [Todo107](../working-memory/provider-refactor/steps/todo-107-provider-settings-feedback-enablement-and-template-links.md), [Todo111](../working-memory/provider-refactor/steps/todo-111-zhipu-coding-plan-api-key-and-standard-api-templates.md).

Case file: `packages/ui/test/browser/manual-review/pending/provider-settings-batch.test.mjs`; the companion fixture uses the real TemplatePicker, ProviderCard, Navigation and feedback components, with service writes isolated by test routes; no real user data is written.

| Case                           | Size/theme/language | Verification                                                                                                                                                                        |
| ------------------------------ | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| provider batch 390/zh-CN/light | phone width, light, Chinese | four Zhipu template groups and ordering, no horizontal page overflow; with or without a Key there is only one get-API-Key entry, and clicking delivers the template main URL; toggle writes the outer field, Key is kept; horizontal drag leaves x unchanged; a failed delete retries the original operation; the connection success hint can be closed |
| provider batch 1200/en-US/dark | desktop width, dark, English | the same behavior set, verifying shared components and localization, without creating a second Web Provider judgment |

The two original cases passed on 2026-09-10; on 2026-09-11 the dual-entry assertions were changed per Todo116 to the single-entry and empty-Key assertions above, and the new results follow Todo116. Screenshots are in the test output temp directory `forge-provider-settings-batch`. The pending classification is kept; no self-promotion to formal Electron regression.

Run: `CHROME_EXECUTABLE_PATH=<Chromium> node --test packages/ui/test/browser/manual-review/pending/provider-settings-batch.test.mjs`. Linux needs Chromium runtime dependencies and Chinese fonts. This environment already has isolated shared libraries and a temporary official-release Noto CJK font set.

The existing Electron `settings-ui-polish` has been updated to the final two-member DeepSeek catalog, menu and help titles and passes on a real Pro run; `provider-settings-write-recovery` also passed in a Pro combined batch. The former's SSH branch still skips; neither equals phone shared-host joint verification. Native console opening is proven separately by K116-N01 and is not used to claim official login state passes.

2026-09-12 Todo137 confirmed new coverage: the existing vision badge browser cases add Z.ai / BigModel Start Plan. Under both sizes/languages/themes, the settings list and model menu both hide the GLM-5.3 vision badge while Flash still shows it; only the shared display component is verified, actual image capability unchanged per unit tests. Red first then green, 2 browser cases pass; pending classification kept.

2026-09-12 Todo138 verified: a newly added model starts with an empty ID tier; entering an ID receives the recommended tier, clearing restores the empty list; an explicitly edited tier survives response parsing. Reuses the real ProviderCard add entry, covering 390/Chinese/light and 1200/English/dark, with service routes isolated.

Todo138's two additions went red then green; of the file's 22 items, 21 passed on first run, and the phone provider batch was disturbed by file hot-reload - after pinning the file, both provider batch items passed on an independent rerun. Pending status kept; not promoted to full Electron/remote regression.

## Todo141 Additional Acceptance (2026-09-12)

Added on top of the existing real-editor browser cases: 390px Chinese light, 1200px English dark, basic field order, title-area smart toggle, bottom reset/cancel/save, text-lock checkbox, no cards and no horizontal overflow; expand/collapse keeps the local draft, repeated reasoning-level/mapping errors refocus on expand, a basic max-output error does not expand; reset does not persist, the title toggle is inoperable while saving, and reopening defaults to collapsed. Continues covering the original manual config, personal overlay and async stale results, without changing the input method implementation or treating the browser fixture as desktop/phone real RPC joint acceptance.

This round's full batch passed **26/26**, including the four Todo141 cases (reasoning-level validation covering reduced motion). Screenshots were taken with the Noto CJK fonts installed and reviewed, field spacing measured at 16px; the `/tmp/forge-provider-settings-batch/todo141-{390,1200}.zip` interaction traces and basic/advanced screenshots are kept. Two entries, normal/reduced animation, repeated errors, local edit retention, reopen and joint save all pass. The native E2E selectors and copy are aligned; this round only passed type checking, without rerunning Mac Electron / real phone remote; the pending classification is unchanged.

## Todo143 Checkbox Color Regression

On the existing two `header name and option feedback` cases, add real style comparison of the system Checkbox: 390px Chinese light / 1200px English dark, input type, plain capability, personal overlay capability, checked and unchecked box colors, checkmark inversion and 16px / 12px sizes; single keyboard toggle, outer border and text lock kept. Both cases were red on the old implementation; after the fix they pass 6/6 combined with the four Todo141 cases. Checked screenshots reviewed; Linux currently lacks some Chinese glyphs, so no font visual acceptance is claimed. Only browser pending cases were modified, no promotion, no impersonating native real-device / phone shared-host verification.
