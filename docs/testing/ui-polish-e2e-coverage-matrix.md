# UI Polish E2E Coverage Matrix

- Formal entry: `settings/general/settings-ui-polish.test.ts` holds 9 local cases, entering the macOS and Windows desktop CI; UP-00 runs only on Windows. The remote `MP-UI-05-remote` uses `settings/general/settings-ui-polish-ssh.test.ts`, with the Linux remote queue configuring the SSH target. The Linux no-target queue keeps targeting the local `MP-UI-05` regression.
- MP-UI-06 verifies the scroll area's 5px outer edge and 16px right content padding in a narrow window. The 16px is measured from the scroll area's usable content boundary; the width taken by the system scrollbar does not count as app padding.
- MP-UI-06's hover and keyboard focus are desktop mouse scenarios. The Windows CI settings spec has the test process explicitly declare a hover-capable fine pointer, then verifies the same background via real mouse and keyboard input; it does not depend on whether the Windows service session has a mouse attached.
- Windows original comparison `ci-conversation-windows-335842-1118504-1-1`: mouse events landed and the control entered `:hover`, but the browser reported `(hover: hover)` as false and the background stayed transparent; moving directly via CDP changed nothing. After the test process declared mouse capability, the Windows strict replay `ci-conversation-windows-335839-1118492-1-1` passed 18/18 across two full runs, with MP-UI-06 and UP-00 both passing first time in both.
- After the split, the macOS strict replay `settings-polish-20261111160517-57114`: 8 cases passed, UP-00 skipped per platform; after adding the mouse precondition check, the MP-UI-06 targeted replay `mp-ui-06-macos-20261111170800-91910` passed.
- After the split, `MP-UI-05-remote` passed strict replay on macOS Electron and a standalone Linux arm64 SSH target: `local-docker-20261111080720-3f8d1b`.

- Logo style migration: UP-00 verifies the Windows settings page's old position with the 18px base and 11px static SVG. Windows real run passed: `desktop-e2e-20261009065931122-p21208-9f6085045aa4ea21`, 1/1; light/dark theme screenshots checked.

## Todo153: thought level display and config order

Per the [控件 spec (control spec)](../ui/chat-thought-level-control.md) and [Todo153](../working-memory/provider-refactor/steps/todo-153-thought-level-display-mapping.md), the following semantics are confirmed, with the browser candidate at `packages/ui/test/browser/manual-review/pending/thought-level-display.test.mjs`; the fixture uses the real shared control, SubagentReasoningField and the toolbar shortcut hook, isolates the settings service and sends no model requests.

| Case  | Preconditions and actions                                                                                                           | Assertions                                                                                          | Status                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------ |
| TL-01 | One config contains off, minimal/low, max/ultra, extra-high/extra_high, default; desktop 1200 / touch phone 390, Chinese/English and dark/light themes; open the menu and select | Copy matches the spec; same-named aliases not deduped; default keeps the source name; the menu respects config order and submits the raw value; no overflow in the viewport | accepted; eight browser groups passed, pending manual promotion |
| TL-02 | Under the same sizes and themes, operate the select menu, click cycling, Ctrl+T and the Subagent field in turn                       | Shared config order wrapping at the end; the shortcut does not open the menu; Subagent shows the same copy and submits the raw value | accepted; eight browser groups passed, pending manual promotion |

Off item in the middle, an unknown value named off, empty/invalid values and single-level read-only are covered by targeted component unit tests. Browser screenshots are for visual checking; this group does not represent full Electron, phone remote-control reconnect or provider request chain verification, and is not auto-promoted to formal desktop E2E.

## 2026-09-12 current full-page verification

This section replaces the retired description below of the AddProviderCard footer / smart toggle old position. MP-UI-01 verifies the four Zhipu template grouping, returning to the original selection, DeepSeek's two default members, atomic creation and direct entry into details; MP-UI-04 deletes from the Provider more menu, confirming navigation and Personal are removed together; MP-UI-06 verifies real edit, cancel, save, level sorting and the two visual mark entries per the current help title, identity row smart toggle and restore button layout.

Pro final `provider-20260912-pro-settings-polish4`: WDIO reported 9 passing / 1 skipped, with UP-00 returning early on macOS, **not representing a Windows pass**; 8 cases actually executed and passed, the SSH case skipped for lack of environment. The first failures were not evidence of product regression: the test missed the menu / help title / final DeepSeek directory; plus UP-01 left a menu open so later wheel events were blocked by the modal pointer shield. Tests fixed, full scroll assertions kept, product unchanged. MP-UI-01 also passed standalone.

Logs `/tmp/provider-20260912-pro-settings-polish{,2,3,4}.log` and `/tmp/provider-20260912-pro-create-isolated.log`. 390px Chinese/English dark/light edit screenshots checked: title, groups and action buttons stay in the viewport, the Map still wraps multiple lines, and the body area scrolls independently; not a real phone shared-host device.

## Todo98 source Map structure layout

F98-03 (accepted, pending not promoted): reuses `settings/manual-review/pending/provider-model-smart-config.test.ts`, add/edit reads the real Built-in multi-line Map, with desktop and 390px screenshots; typing consecutive spaces triggers no background sorting, cancel writes nothing, and a normal save reads back as-is. Pro `desktop-e2e-20260909-125010-082`: SC90-01 / F98-03 **2/2 passed**. F98-01 scans the structural line breaks and simple ternaries of all real Built-in Maps; F98-02 passed all 65 AST and 505 evaluation comparison groups, with no runtime formatter. 390px is layout simulation only, not posed as real phone remote-control verification. Extra keyboard isolation has 7 control/Portal negative cases and a model-row keyboard-start positive case.

## Feature Summary

Todo103 candidate regression: MP-UI-06's hover/keyboard-focus color comparison must wait for the tested control's existing CSS animation to finish before reading the final computed style. Transition frames must not be taken as the recommended style, and the test must not pass by removing the animation, loosening color assertions or extending a fixed sleep. The 2026-09-09 Pro original run captured hover alpha=0.047 and focus final alpha=0.05, a test sampling race; product styles and the original ruling are unchanged.

| Field                 | Value                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| Change                | Profile menu preference order; model-provider empty and add-provider states                    |
| Change layer          | Presentation + provider connection validation                                                  |
| Operating mode        | implementation-handoff                                                                         |
| User-visible surfaces | Desktop sidebar profile menu; desktop/web model-provider settings                              |
| Existing specs        | `docs/desktop/sidebar-zoom-menu.md`, `docs/model-provider-family-merge.md`                     |
| Out of scope          | Model request traffic, mobile replay recovery, remote workspace runtime, provider billing APIs |

## Impact Brief

### UI Surface Matrix

| Scenario                                 | UI entry                                    | Shared implementation               | State owner / source                      | Validation / gating                                                   | Commit sink                                          | Mode boundary                                      | Isolation invariant                                                      |
| ---------------------------------------- | ------------------------------------------- | ----------------------------------- | ----------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------ |
| Inspect preference order                 | Sidebar avatar menu                         | `WorkspaceSidebarFooter`            | React props + desktop zoom platform state | Zoom is desktop-only                                                  | Existing theme/locale callbacks and desktop commands | Order is shared; zoom remains desktop-only         | Opening the menu must not mutate preferences                             |
| Inspect add-provider guidance            | Settings > Model provider > Add provider    | `AddProviderCard`                   | Local add-provider draft                  | Add action disabled until required fields and a model exist           | Existing model-provider service create action        | Responsive desktop/web layout                      | Hint must not create a second validation rule                            |
| Delete the final editable provider model | Settings > Model provider > Custom provider | `ProviderModelsSection`             | Model-provider registry                   | Empty list is allowed for an existing provider                        | Existing provider update action                      | Desktop/web share UI; no replay semantics involved | Empty models remove chat candidates while preserving the provider editor |
| Resolve a zero-model Coding Plan         | Provider family connection resolver         | `resolveCodingPlanEntitlementState` | Model-provider registry                   | Connection requires credential + endpoint, not a non-empty model list | No UI mutation                                       | Shared pure resolver                               | Empty models must not disconnect entitlement                             |

### Ranked Relationships

| Rank           | Relationship                                           | Reason                                                                            | Evidence                                        |
| -------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------- | ----------------------------------------------- |
| must-inspect   | Provider settings -> model-provider service            | Deleting the final model persists through the existing provider update path       | `ModelProviderSection`, `ProviderModelsSection` |
| must-inspect   | Coding Plan visibility -> provider connection resolver | The regression was caused by treating `models.length` as a connection requirement | `providerFamilyConnectionVisibility.ts`         |
| should-inspect | Add-provider footer -> add-provider draft validation   | Guidance and disabled action must agree                                           | `AddProviderCard.tsx`                           |
| conditional    | Profile menu -> desktop zoom commands                  | Zoom appears only in Electron desktop mode                                        | `WorkspaceSidebarFooter.tsx`                    |
| invariant-only | Provider settings -> chat model picker                 | Zero models means no selectable chat model, without changing plan identity        | `docs/model-provider-family-merge.md`           |

### Codegraph Evidence

The repository declares `surface.provider-settings -> service.model-provider` as a
`must-inspect` edge in the feature graph. A live codegraph tool is not available in this checkout,
so depth-2 verification uses direct imports/callers and existing E2E helpers. The sidebar profile
menu is a graph-drift candidate because its preference surface is not yet declared in the curated
feature graph; this test task does not change its state or persistence contract.

## Boundary Decisions

| Decision                         | Status   | Included                                                                        | Pruned / reason                                                                                                                                           |
| -------------------------------- | -------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UP-01 profile menu order         | accepted | Visible top-level order in desktop mode                                         | Theme and locale value changes: existing behavior, unchanged by this branch                                                                               |
| MP-UI-01 add-provider footer     | accepted | Divider, info hint, DOM/visual left-right order, disabled action                | Provider request/send: already covered by P0-02                                                                                                           |
| MP-UI-02 empty editable provider | accepted | Delete the final custom-provider model; empty hint and Add Model remain visible | Coding Plan models are server-synced/read-only, so zero-model connection stays resolver-unit coverage; Team/Start/Z.ai variants are pairwise unit-covered |
| Locale variants                  | pruned   | One runtime locale plus exact zh/en locale unit assertions                      | Layout uses the same message id and responsive flex contract                                                                                              |
| Theme variants                   | pruned   | Semantic classes asserted by unit test                                          | No theme-specific branch or raw color was added                                                                                                           |
| Mobile/remote runtime            | pruned   | Responsive class contract remains unit-covered                                  | No process, protocol, replay, owner, or workspace identity change                                                                                         |

## Accepted Cases

2026-09-08 Todo93 C93-01~12 (implemented / verified): same-identity plan loss prompts only once, switching only when the concrete target is clicked; covers repeated refresh, identity switching, startup baseline, unknown/pending, old button races and conditional write failures. The old Todo88 R06 / SPMC-08 “刷新即自动切换” (auto-switch on refresh) expectation is superseded, and its historical pass does not mean the new contract passes; that chain's coverage was kept and real-click, no-write-before-click/read-after-click assertions were added; Pro desktop-e2e-20260908-101239-586 4/4 passed. The full scenarios and isolated E2E handoff are in [Todo93](../working-memory/provider-refactor/steps/todo-93-account-plan-loss-manual-switch.md).

2026-09-08 final ruling: Todo92's G92 group-restore cases and the `provider-model-group-reset.test.ts` experiment are withdrawn. The formal plan becomes Todo92 F92-01~08: personal override borders expressed per item, level as a whole while Mapping is independent, hover/focus same background, MFJS with no leading checkbox, container titles converged; jointly verified with Todo90 M90-01~08 for “智能配置” (smart config) on/off, all required fields, no name matching, cancel and save. Implemented per the final contract and passed joint acceptance; the old Air preview does not count as evidence; no “自定义 · 恢复推荐” (custom · restore recommended) is shown, and no group or global restore button is added.

2026-09-08 Todo 89 addition W89-05/W89-08 (accepted): when a personal model in the isolated config lacks contextWindow, the settings page can still open edit, save the fix, toggle and delete; duplicate adds are rejected by the real write entry, and after failure the dialog and inputs stay, with no duplicate members. Inherited member deletion protection is covered by DOM/service cases. Added pending `settings/manual-review/pending/provider-settings-write-recovery.test.ts`, not promoted to the formal gate before manual review. The config source is the config parse snapshot, not only the executable Registry; unfixed models must not appear in the executable selection. This item follows Todo89 and the current Provider spec, not the old Service/read-only account model descriptions in this page's historical tables. Actual run records are in Todo89's acceptance table.

2026-09-07 Todo 88 / R08, R13 correction: the model edit dialog explicitly keeps two always-visible groups, “推理设置” (reasoning settings) holding level and Mapping, “高级设置” (advanced settings) holding MFJS; not the old collapsed advanced area. The follow-recommended toggle sits in the save/cancel action row, and small screens reuse the same form action component with wrapping. MP-UI-06 additions: cancel after unfollowing, reopen still follows; save after unfollowing, reopen stays pinned and keeps the original edit; switch pinned back to follow, then edit Mapping, save and reopen keeps the new value. Verify actual persistence, not only draft or CSS assertions. Keep covering long model IDs with prefixes/suffixes, Chinese/English and dark/light themes, 390px edit layout; after saving with image capability on, both the settings model row and the normal select menu show the visual mark. New verification awaits a Pro run; old evidence below is not counted as passing.

| Case     | Setup                                 | Action                 | Assertions                                                                                             | Evidence                     | Status   |
| -------- | ------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------- | -------- |
| UP-01    | Desktop workspace ready               | Open avatar menu       | Language, theme, zoom appear in the committed top-level order                                          | Electron DOM + unit          | promoted |
| MP-UI-01 | Default provider settings             | Open Add provider      | Four Zhipu templates grouped; template/custom creation opens persisted detail; outer page scroll works | Electron DOM/geometry + unit | promoted |
| MP-UI-02 | Custom provider starts with one model | Delete its final model | Empty dashed hint and Add Model action remain visible                                                  | Seeded files + Electron DOM  | promoted |

## Coverage Goal

- Every changed branch in `providerFamilyConnectionVisibility.ts` is covered by unit tests.
- Every added render branch and class contract in `AddProviderCard.tsx` and
  `ProviderCardSections.tsx` is covered by unit tests and one real Electron path.
- The sidebar order is covered by an Electron DOM-order assertion; callback and desktop zoom
  command behavior remain covered by their existing tests.
- Targeted V8 coverage is measured for the four changed source files. `100%` is a goal for changed
  lines and branches; unreachable framework/bootstrap code is reported rather than hidden.

## E2E Handoff

- Formal spec: `packages/desktop/test/e2e/settings/general/settings-ui-polish.test.ts`
- Provider fixture: none; the case seeds local provider/settings files and performs no model request.
- Timing: ordinary UI waits (`fast-text` equivalent), no stream timing.
- Docker preset: settings/default desktop suite after manual review and promotion.
- Human review confirmed on 2026-08-19; settings-domain promotion completed without conversation fixtures.

## Runtime Evidence

- Formal Electron run after promotion: `desktop-e2e-20260819044246639-p7031-0eaf856fbfb1eeae`
- Formal result: 3/3 passed without `SPARK_E2E_MANUAL_REVIEW`.
- Formal artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260819044246639-p7031-0eaf856fbfb1eeae/summary.md`.
- Electron manual-review run: `desktop-e2e-20260819042607776-p64629-52e741b6f1da02f5`
- Result: 3/3 passed (UP-01, MP-UI-01, MP-UI-02).
- Artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260819042607776-p64629-52e741b6f1da02f5/summary.md`.
- No provider request is made, so no replay fixture or timing class is required.
- Targeted V8 run covered 100% of executable lines added by this branch in the four changed source files;
  whole-file percentages are intentionally not presented as 100% because those components contain unrelated legacy paths.

## 2026-09-08 Todo90 / Todo92 final execution evidence

Pro `desktop-e2e-20260908-110541-867`: 3 specs / 9 cases passed; the SC90-01 new pending case covers adding pinned mode, empty input rejection, cancel without write, edit reopen and keeping disabled state, and the original MP-UI-06 keeps verifying edit, level sorting, Mapping and Model Selection consumption, extended with 390px dual-theme/Chinese-English and hover/focus, title-not-clipped assertions. The rest, UP-01, MP-UI-01~05 and Todo89 W89-05/08 fix entries, regressed green.

M90-01~08 and F92-01~08 are covered jointly by 317 related unit tests plus the representative Electron runs above; full case pruning and unverified platforms are in Todo90 §8 / Todo92 §7. Source lifecycle, identity and failure injection use controlled Promise/real Runtime write tests, without copying every account brand combination. The new case stays as `settings/manual-review/pending/provider-model-smart-config.test.ts`, not auto-promoted. Pro screenshots `packages/desktop/.e2e-artifacts/todo90-92/model-editor-{dark,light}-390.png` were checked; not the Air historical preview, and not posed as real phone remote-control verification.

## Menu radius migration (2026-09-04)

The following are the source spec and historical run evidence pinned to staging; the full Todo103 candidate still needs the shared regression and does not inherit a historical “通过” (pass) as this round's pass.

- Spec: [DESIGN.md Radius](../../DESIGN.md#radius).
- Scope: shared DropdownMenu, ContextMenu and Select expanded panels use `lg`; items (including checkbox/radio items and submenu triggers) use `md`; submenu shells restart at `lg`. Select triggers are unchanged.
- Accepted: UP-01 additionally reads computed radii from the opened profile menu (8px shell, 6px items at the default root size). Shared component contract tests cover all three implementations and submenu variants.
- Desktop and mobile Web share these primitives and theme-independent radius utilities. This change adds no process, clientMode, deliveryKind, stream or recovery behavior.
- Separate mobile and cross-OS visual runs remain outside this targeted desktop check.

### Migration verification

- Red: the new shared-radius and business-override contract tests failed against the old styles.
- Green: 22 targeted unit tests passed; `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, and `pnpm lint` passed (41 existing lint warnings, no errors).
- macOS Electron: `settings-ui-polish.test.ts`, 3/3 passed, including computed menu shell/option radii. Run: `desktop-e2e-20260904075731227-p32863-d53541f289639947`.
- Windows caption and automation/off-peak menu overrides were removed so these surfaces inherit shared radii. ContextMenu, Select, checkbox/radio items and submenus have contract coverage; their individual runtime paths and mobile/Windows/Linux visual checks were not run in this change.

## macOS root frame background (2026-09-04)

UP-01 adds a `DesktopWindowFrame` computed-background transparency assertion on macOS. This is the historical verification record of the transparent root background rule of the time; the current root background rule follows [DESIGN.md](../../DESIGN.md#color-usage-rules), and this section's historical pass is not treated as current behavior; unit tests cover the macOS, Windows, Linux and Web background branches. Only the root background style changes, not child area backgrounds or remote-control behavior.

- Verification: the macOS unit test failed before the change and all four platform branch unit tests passed after; repo-wide typecheck, E2E typecheck and Lint pass (41 pre-existing warnings, 0 errors).
- macOS Electron: 3/3 passed, root frame computed background is `rgba(0, 0, 0, 0)`; run ID: `desktop-e2e-20260904082702490-p81892-0a8af92f6cb52575`.
- The Windows/Linux/Web background branches have unit tests but no standalone platform visual verification; the settings page and error page reuse the same component and were not screenshot-verified page by page.

2026-10-09 platform sizes: UP-00 Windows settings page 6px outer edge, 8px corner radius and top-right action group alignment passed, run `desktop-e2e-20261009070918592-p12424-e7971ff15e21066b`.
