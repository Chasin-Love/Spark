# Todo115: Provider header action consolidation and enable/disable misclick fix

> Status: implemented on 2026-09-11 and passed local review, component, and browser verification; final acceptance of the whole batch is pending.

> Later ruling: account-type Providers do not allow a global disable and show no toggle, and existing account disabled values no longer take effect; see [Todo117](./todo-117-preserve-account-domain-on-provider-save.md). The toggle in this item's layout adjustment only applies to manual-Key types and does not restore the account enable/disable entry.

> 2026-09-12 follow-up verification: Pro full-page more-menu delete→confirm→navigate and Personal removal pass; template creation, plain details, reordering, and editing regressions pass. Fixed an existing E2E gap that still looked for a standalone trash icon; the product was unchanged. Whole-batch type/lint/architecture checks and real dual-size browsers pass; mobile shared-host untested. Current results follow the [整批最终复审](./provider-stabilization-20260911-final-review.md) (whole-batch final review); the "pending whole batch / Pro untested" notes below are kept as historical process.

## Background

A user reported being disabled after renaming a provider, later confirmed as a misclick when clicking the blank area below the name to end editing.
The current `InlineEditableProviderCard` wraps the enable/disable toggle in a whole-row `label`, so blank areas also trigger the switch.
This is a hit-area problem, not a proven case of rename-saving overwriting `enabled`.

## Confirmed plan

```text
[图标] Kimi                              [开关]   ⋯
                                                 重命名
                                                 ──────────
                                                 删除供应商
```

- Keep the provider icon and name on the left; remove the standalone pencil and standalone delete icons next to the name.
- Enable/disable moves to the right of the details header, with the more menu right of the toggle; it no longer occupies its own row.
- No persistent "enable" or "enable provider" text; the toggle itself expresses the current enable state.
- The manual-Key toggle hints the next action on hover or keyboard focus: "禁用供应商" (Disable provider) when enabled, "启用供应商" (Enable provider) when disabled. Fill in both Chinese and English; account types show no toggle.
- Keep an explicit accessible name and toggle state; the Tooltip does not replace the accessible name.
- The click area covers only the toggle itself plus a modest touch target; the title, text, and in-row blank areas must not toggle. Remove the whole-row label activation area; the hit area must not overlap the neighboring menu.
- Rename and delete fold into an always-visible `⋯` dropdown menu, not hover-dependent; delete is separated from ordinary actions and keeps the existing delete confirmation flow.
- After the menu closes, reuse the existing name-editing flow; no new rename-save mechanism. Providers that cannot be renamed/deleted get no corresponding action; with no usable menu items, no empty menu shows.
- Choosing rename only records the edit intent; the intent is consumed and editing starts in the menu's `onCloseAutoFocus` when it finishes closing, and the input autofocuses on mount. A menu in its closing animation can still regain focus from mouse movement, so the input must not mount early; no timers or next-frame scheduling to hand off focus. Ordinary close still returns focus to the menu button, and Enter/blur-to-confirm plus Esc-to-cancel semantics are unchanged.

## Semantics and scope

- This item adjusts the **Provider details header**, not model rows. Connection field arrangement, section spacing, and the model list stay as-is; previously rejected layout suggestions are not added.
- Account Providers show no global toggle, and no Family global toggle is introduced; the shared write/parse constraint that accounts cannot be disabled and the plan-selection fix are handled by Todo117, not reimplemented here.
- Keep the Provider outer `enabled`'s sparse persistence and shared state result; no new state source. Editing connection and model config is still allowed while disabled; no unbinding, no Key clearing, no changing a model's own enable state, no deleting Selections, and no interrupting pinned executions.
- Desktop and mobile Web share interaction semantics; narrow screens, long names, and long translations must not squeeze out the toggle or menu. Follow `DESIGN.md`'s size, font, theme, and focus rules.

## Implementation and acceptance

- [ ] First add an interaction regression: after renaming, click the blank area of the old enable row to end editing; the name saves normally and the Provider's `enabled` is unchanged.
- [ ] Consolidate the header actions, fix the toggle hit area, and remove the old whole-row enable layout and duplicate action entries.
- [ ] Verify toggle clicks/keyboard operations submit only once; blank areas, the name, and more-menu operations do not switch enablement; rename-saving keeps the original enable state.
- [ ] Verify more-menu rename, delete confirmation, and cancel; account types and undeletable items keep their original permission boundaries.
- [ ] Verify plain Providers and account plans, enabled and disabled, Chinese and English, light and dark themes, desktop and mobile narrow screens; including long names and non-overlapping menu/toggle hit areas.
- [ ] Update the related E2E, run the targeted regressions, typecheck, and lint in batch; record actual run evidence and untested scope, never claiming interaction passes from static code alone.
- [ ] After completion, review scope, persistence semantics, and accessibility; write the results back to this Todo and commit.

## 2026-09-11 implementation and review

- The header's right side holds the manual-Key toggle and the more menu; delete/rename reuse the original callbacks. No empty menu when there are no actions; no toggle for accounts. The whole-row label and standalone pencil/trash icons are deleted; connection and model section layouts are unchanged.
- The Switch has Chinese/English next-action aria-label and Tooltip. Browser screenshot review additionally found the Tooltip data-state overlapping the Switch and the shared extended hit area reaching into the menu: fixed with a local wrapper isolating the state attribute and shrinking the horizontal hit area to 4px only here; shared controls unchanged.
- Run together with Todo132: 109 unit tests pass (including cancel/confirm delete going through the existing confirmAndDeleteModelProvider, and name-saving not changing enabled); 6 real-browser component cases pass. 390 Chinese light / 1200 English dark cover focus, long names, non-intersecting hit areas, menu, toggle states, and no horizontal overflow.
- Root typecheck and lint (0 errors / 41 warnings) pass. Existing Electron create/rename cases were adapted to the menu and explicit blur, without claiming Electron was actually run; real mobile shared-host/Pro await whole-batch verification. Chinese glyphs were missing on Linux this time; Chinese copy DOM/interaction pass, and no Chinese font visual acceptance is claimed.
- Screenshots and computed styles: `/tmp/zcode-provider-settings-batch/header-options-*.png`, `header-options-*.json`. Review confirms only the action layout/name-submit boundary changed, with no new state source, permission, persisted field, or execution-eligibility judgment.
