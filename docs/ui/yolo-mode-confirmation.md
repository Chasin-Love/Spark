# YOLO Mode Switch Confirmation

## Behavior

Every time the user actively switches from a non-YOLO permission into YOLO (full access), a confirmation dialog shows first. Nothing in the Composer, forms or Runtime changes before confirmation; the original entry action runs only on confirm. Cancel and Escape keep the original permission and other config such as Plan and model. Picking YOLO while already in YOLO does not pop the dialog. Switching out and back in must confirm again.

Restore the original risk footnote, keeping the risk explanation, the "enable only when you trust the task content" and "you can switch back to permission mode at any time" hints. Below it and above the action buttons, show a standalone checkbox whose Chinese label is 「我已了解风险，并对自己的数据安全负责。」 (I understand the risks and take responsibility for my data security.) and whose English label is "I understand the risks and take responsibility for my data security.". Every new request starts unchecked; the confirm button is enabled only while checked, and unchecking disables it immediately. Checking itself changes no permission and submits no approval. The English confirm button uses "Confirm"; the Chinese keeps 「确认启用」 (Confirm).

Restoring a session, inheriting the default permission and programmatic state sync do not trigger it. There is no historical-session reminder, user confirmation record or automatic downgrade.

| Entry                         | Action after confirm       | State after cancel             |
| ----------------------------- | ------------------------ | ---------------------------- |
| Composer menu, cycle-permission shortcut | the original onSwitchMode updates the draft | draft unchanged |
| Scheduled-task and Off-Peak-task forms | the original field-change callback | value and dirty state unchanged |
| The fullAccess option of a permission approval | the original full-grant response | the original approval keeps waiting; other responses still selectable |

## State and Sequencing

The shared confirmation scheduling still has confirmDialogStore exclusively holding one pending request. The dedicated presentation uses the existing AlertDialog; useYoloModeConfirmation only holds the AbortController of this confirmation and copies no business state. Each entry keeps using its own owner and submit path.

```mermaid
sequenceDiagram
    participant U as user
    participant C as confirmation hook / AlertDialog
    participant O as original state owner
    U->>C: non-YOLO → YOLO
    Note over O: keep the original mode
    U->>C: check the risk confirmation, enabling the confirm button
    alt confirmed after checking and target still valid
        C->>O: call the original action once
    else cancel / Escape / target invalidated
        C->>C: end the request, submit nothing
    end
```

Each request binds the entry lifecycle, the original mode and the target identity: Composer binds the switch callback of the original owner; forms bind the record, project and editable state; approvals bind workspace/task/request. The request is cancelled on unmount, target change or a sync update of the original mode, and a late result is not submitted. Repeated clicks neither queue nor override the first request; Composer shortcuts do not pass through while the dialog is open. It can be re-initiated after closing.

The risk checkbox reuses the local checkboxSelection of ConfirmDialogHost, isolated by the current request object; it is not persisted, not written into the permission owner, and does not remember the last check. After cancel, confirm or target invalidation, every new request requires the check again.

Both desktop continuous and mobile replayable confirm at the explicit event entry of the shared UI and follow the existing command path after confirmation; the Host/Agent permission algorithm, protocol, queue and persistence structure are unchanged. Programmatic restore paths do not call the confirmation hook.

## Presentation

The Chinese and English originals explain file modification/deletion, command execution, network and app access, and data loss/leakage risks. The initial focus is 「取消」 (Cancel); Enter follows the currently focused button, and the global Enter auto-confirm of a plain confirmation dialog must not be used. Use semantic colors, light/dark themes and a scrollable mobile layout, with cancel and confirm always reachable.

The risk confirmation reuses the shared Checkbox; the label is clickable and wraps, using text-ui-base, leading-relaxed and the primary text color text-foreground; the risk footnote above independently keeps text-foreground-subtle, the mobile base font size/relative line height and the desktop auxiliary font size/line height. The checkbox is keyboard-focusable and toggled with Space; while unchecked the button is disabled, and mouse, Enter and Space can all not trigger the grant.

The current accepted tradeoff: closing does not auto-restore focus to the input box or the original control; continuing to type on desktop may require clicking the input box again. This round adds no auto-refocus or mobile input focus.

The visual hierarchy follows the APP design system, with font sizes scaling with the interface setting. Both mobile and desktop use the `text-ui-lg` title; the mobile description uses `text-ui-base` and `leading-relaxed`, which scales with the font size. Desktop keeps the 448px width cap of the generic confirmation dialog, with permission details and the risk note in the `text-ui-sm` auxiliary size. The dialog uses `bg-popover`, `rounded-2xl`, 16px mobile padding and 20px desktop padding, with a uniform 16px section gap. The permission list uses `bg-surface`, `rounded-xl`, `border-border` dividers, 20px icons and compact line height. The file and network icons use `text-icon-blue`, the command icon uses the secondary foreground; icons align vertically with each text group.

Buttons reuse the shared lg, px-4 and rounded-lg; cancel is secondary and confirm is the existing destructive red button, with no custom colors or button icons. Mobile follows the two-column equal-width layout of the switch-account dialog, 12px gap, buttons `h-auto min-h-11 whitespace-normal`, 44px minimum touch height, and wrapping for long copy and enlarged font sizes. Desktop keeps h-9, right-aligned on one row, 8px gap, sized to content. Mobile adaptation uses the existing sm breakpoint; no shortcut hint that implies Enter grants directly. No new theme variables or global component variants.

Visual acceptance covers 390/1200px, Chinese and English, and Zai Light/Dark, checking body readability, horizontal overflow at enlarged interface font sizes, same-row buttons and reachability, and keeps default-font-size screenshots. The risk checkbox only affects the YOLO presentation, keeping the existing focus and request lifecycle.

## Acceptance (accepted, manual-review/pending)

| ID   | Scenario and assertions |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| YC01 | build, guarded, historical edit → YOLO; no change before confirm, one commit after confirm; cancel/Escape keeps the original mode and Plan |
| YC02 | the menu and the cycle shortcut share the confirmation; repeated clicks/consecutive keys do not re-submit, and other Composer shortcuts do not pass through; switching out and back in re-confirms |
| YC03 | both automation forms update mode only after confirmation; cancel produces no dirty; save follows the original action |
| YC04 | the approval fullAccess does not respond before confirm; after cancel the original approval can still be handled; confirm keeps the complete original response |
| YC05 | switching target, unmounting, request end or a permission sync update during confirmation: the old confirmation does not grant; re-entering the same target cannot revive the old request |
| YC06 | existing YOLO restore, inheritance and repeated selection stay silent; two widths, Chinese and English, light/dark themes, cancel focus and layout stay consistent |
| YC07 | every opening of the risk dialog at every entry is unchecked with confirm disabled; checking only enables the button, unchecking disables it again; label click and keyboard Space both work; new requests reset after cancel, confirm or target invalidation; English confirm is Confirm |

Unit tests verify the shared request lifecycle; browser component integration verifies the real entries and layout; Desktop E2E verifies the real Composer menu, shortcuts and the approval full-grant chain. The browser fixture does not represent the real mobile relay transport; the Host/Agent path follows the existing contract. New cases stay pending and are not auto-promoted to CI.

The full-grant regression of YC04 reuses PA158: use the two inputs of turning Plan on and off via the build/guarded options selectable in the current menu. Before the second confirmation and after cancel, the original approval keeps waiting, the tool output file does not exist, and the Composer permission and queue are unchanged; after confirming again, the real Write executes, and both inputs show yolo when their edits are withdrawn, each Plan keeping its original value. Historical edit restore compatibility is still covered by the existing restore tests, not prepared through the hidden menu item.

## Risk Checkbox Verification (2026-10-19)

- Test first: targeted unit tests and the mobile browser both reproduced, on the old implementation, the confirm button still being usable while unchecked; after implementation, the targeted unit tests pass 13/13.
- `pnpm test:unit:affected --base c7a7d43bac`: 479 files, 5048 tests passed. Root types, E2E types, Lint (0 errors, 188 warnings), architecture, code format, coverage matrix and the open-source word check passed.
- YOLO browser 8/8 and the existing approval browser 8/8 passed; covering desktop/mobile, Chinese and English, light/dark themes, label click and keyboard, unchecking, per-request reset and the 18px interface font size. The original risk-footnote merged layout was checked in the screenshots.
- macOS Electron `desktop-e2e-20261019064551355-p69400-dddb5c5733fefffa`: YC01/02/07 and PA158, 2/2 passed first time, 0 flaky. Checking the box does not grant; the mode switches or the tool runs only after the confirm button submits; cancel and Escape keep the original state.
- The later presentation adjustment restored the original risk footnote, with the checkbox label placed standalone above the buttons using text-foreground / text-ui-base. The new browser assertions failed first on the old merged layout, then passed 8/8 after the adjustment, covering the standalone paragraph, primary/auxiliary text colors, 18px font size and button reachability. `pnpm test:unit:affected --base 73a71ff155`: 474 files / 5030 tests passed; root/E2E types, Lint (0 errors, 188 warnings), architecture, format and the coverage audit passed. Desktop/mobile, Chinese-English and light/dark screenshots were checked; this round was a pure presentation adjustment and native Electron was not rerun.
- The cases stay pending; mobile is still browser emulation, not covering a physical phone relay or Windows/Linux GUI.

## Verification Record (2026-10-16)

- Root typecheck, E2E typecheck, Lint (0 errors, 187 warnings) and architecture check passed; affected unit tests: 479 files, 5027 tests passed.
- macOS Electron E2E: `desktop-e2e-20261016090009132-p28318-85b75b3d45540775`, 1/1 passed. The menu, shortcuts and original Composer config all went through the real product entries.
- The shared UI browser cases cover 390/1200px × Chinese/English × light/dark, 8 groups, including both real automation forms and the real approval component. External services use fixtures; a physical phone relay or Windows/Linux GUI is not represented as verified.
- The existing approval browser regression `permission-full-access.test.mjs` passed 8/8. The two browser runners use independent Vite caches, avoiding dependency prebuild reuse across different entries when starting in parallel.
- Desktop was promoted after manual review on 2026-10-20; `pending-resume-52cd-q-919-{isolated,default}-20261019` each passed 1/1. The case has no model business requests; default replay command: `pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/permissions/conversation-session-yolo-confirmation.test.ts'`.
- Browser command: `node --test packages/ui/test/browser/manual-review/pending/yolo-confirmation.test.mjs`. Screenshots are in `packages/desktop/.e2e-artifacts/yolo-confirmation-browser/`; the case stays pending.
- YC04 full-grant supplementary verification: first reproduced the old edit-menu step failure in `desktop-e2e-20261016102021040-p7043-30f435482ecd87bb`; after fixing the test, `desktop-e2e-20261016102405153-p17903-f251c26df3acc8b9` passed 1/1 on macOS Electron. Verified zero writes before confirm/after cancel, the preserved original approval and config, the real Write output after confirming again, and the yolo/Plan of the two queue withdrawals. Root typecheck, E2E typecheck, Lint, architecture and fixture validation all passed; this supplementary verification changed only tests and docs.
- PA158 replay: `SPARK_E2E_MANUAL_REVIEW=1 E2E_PROVIDER_HTTP_MODE=replay E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-permission-full-access.json pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/manual-review/pending/conversation-session-permission-full-access.test.ts'`. Still pending.
- The visual adjustment kept the copy and confirmation flow unchanged. The new assertions for body readability and same-row mobile buttons each failed first on the old style and then passed on the new. The final browser run passed 8/8, including the 18px interface font size, no horizontal overflow, same-row buttons and reachability; Chinese-English and light/dark screenshots were checked. Root typecheck, Lint (0 errors, 187 warnings) and architecture check passed; during the visual iteration, affected unit tests passed 479 files / 5027 tests, and after the mobile tightening the confirmation-related targeted unit tests passed 18/18.
- The first desktop visual regression run `desktop-e2e-20261016113127768-p84378-374b60709347033f` timed out on the second Escape-close assertion; a rerun without code changes, `desktop-e2e-20261016113633721-p97426-f1ea706601ade73c`, passed 1/1. The cause of that timeout is unconfirmed, and focus or close logic is not changed on its basis; later mobile adjustments only change the small-screen layout, and the desktop presentation rules are unchanged. E2E typecheck passed, and the case stays pending.
- After the buttons were unified to the generic dialog style, browser 8/8, confirmation-related targeted unit tests 18/18, root typecheck, Lint (0 errors, 187 warnings), architecture and format checks passed. macOS Electron `desktop-e2e-20261016122033407-p67478-b54547bd4137cfb9` passed 1/1 on first run, including Escape close; the pending boundary of the existing focus-restore issue is kept, and the confirmation logic is unchanged.
- The final desktop switched to the 448px compact layout, with confirm using the shared destructive variant. The new width assertion failed first on the old 576px style; after the adjustment, browser 8/8, targeted unit tests 18/18, root typecheck, Lint (0 errors, 187 warnings), architecture and format checks passed. macOS Electron `desktop-e2e-20261016122552270-p79983-48455cfa0390b102` passed 1/1 on first run, with confirm/cancel/Escape and the shortcut flow keeping the original behavior.
- Mobile adaptation follows the title hierarchy, relative line height and two-column equal-width touch buttons of the switch-account dialog, keeping the 16px content gap. The title assertion failed first on the old style; the final browser run passed 8/8, verifying the default and 18px interface font sizes, the mobile 44px minimum button height and 12px gap, the desktop 36px button height and 8px gap, with light/dark screenshots checked. Affected unit tests selected by the base commit: 479 files / 5027 tests; root typecheck, E2E typecheck, Lint (0 errors, 187 warnings), architecture and format checks all passed. This round was a pure style adjustment; desktop and mobile visual evidence comes from the browser component regression, with no new physical-phone or native-Electron run evidence.
