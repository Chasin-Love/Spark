# Workspace Header Help Menu

The Workspace header action area provides a lightweight help menu to the left of the terminal button, as the user's fixed entry for support, feedback and docs inside the main workspace.

## Layout

- In the full Workspace Header of an existing task, the help button sits to the left of the Terminal toggle and belongs to the same header action group as the editor switch, Terminal and Side pane.
- The new-task draft state has no full Workspace Header, but the top-right corner still offers the same help button.
- The button uses the icon-button style, keeping `icon-md` size and `ghost` visuals to avoid crowding the workspace title.
- The narrow remote-phone screen reuses `simplifyForNarrowRemote`, hiding the help button and Terminal button to keep the remote title bar uncrowded.
- On Windows / Linux desktop, the new-task draft state has custom-drawn window controls at the top right, so the help button must keep a safe right-side spacing away from the minimize, maximize and close areas.

## Menu items

The menu has two groups with no group titles; only desktop places one separator between the groups.

The first group, top to bottom:

1. Product docs: opens `https://zcode.z.ai/docs`.
2. User community: goes through `IPlatformService.openCommunity()`.
3. Report a problem: opens the built-in feedback form, keeping `type=bug`, `module=其它`, `includeLogs=true` and the screenshot behavior.
4. Request a feature: opens the standalone feature-request dialog, keeping `type=feature` and `includeLogs=false`.

The second group shows only on desktop, top to bottom: Export logs, Copy device MID, Resource manager, Check for updates, About Spark. Copy device MID reads the current device identifier from `IPlatformService.getDeviceId()` and writes the text through the standard clipboard API; success or failure shows a localized toast. Check for updates shows only in production, keeping the existing dynamic copy and disabled state; Preview hides it. About is always the last item.

"Export logs" reuses the `titleBar.menu.help.exportLogs` copy and `createHelpMenuActionHandlers().exportLogs`, calling the same main-process export function the system menu uses via `IPlatformService.exportLogs()`. The exporting toast, failure message and the post-completion reveal of the log bundle in the system file browser are kept, with no new export implementation. Web (including phone remote control) has no local export capability, keeps only the first group, and renders neither Export logs nor an extra separator.

"Copy device MID" shows only on desktop. It reuses the stable device MID already injected into the renderer, without reading telemetry files, adding IPC, or distinguishing macOS, Windows and Linux implementation paths.

```text
question-mark menu → shared export action / toast → IPlatformService.exportLogs() → IPC ─┐
system menu → DesktopCommandIds.ExportLogs ────────────────────────────┤
                                                                  ↓
                                                    main exportLogs → log bundle / system reveal
```

Update state chain: main updater (sole owner) → platform snapshot / state event → menu display; click → existing desktop command → main updater. Live events win over earlier snapshots, and responses are not applied after unmount.

Acceptance: the shared question-mark menu on the desktop task page, draft state and settings page all open the About window, showing "关于 Spark" / "About Spark" in Chinese and English; Web shows no invalid entry.

Export acceptance: component unit tests cover the desktop entry, shared action and Web hiding; the English draft-state and Chinese settings-page scenarios in `help-menu-about.test.ts` actually click Export logs, verify the main process generates a ZIP and requests a system reveal and closes the export toast when done, then verify menu order and the About entry. The system reveal call is intercepted in the isolated E2E while the actual archiving still runs.

Copy acceptance: component unit tests cover success, clipboard failure and Web hiding; the desktop E2E actually clicks the English "Copy device MID", reads from the Electron system clipboard and checks it against the device MID currently injected into the renderer.

2026-10-09 verification: macOS arm64 Preview E2E 4/4 passed, with English Zai Light and Chinese Zai Dark screenshots checked; the help config uses a local fixture and asserts order after dynamic items finish loading. Related unit tests 34/34, typecheck, E2E typecheck, lint, architecture and format checks pass; lint has 68 warnings not from this change. Windows/Linux real machines, phone browsers and production-identity E2E were not run. Run record: `packages/desktop/.e2e-artifacts/desktop-e2e-20261009043852849-p29715-f22a05c87493b116/summary.json`.

All visible copy must go through i18n; menu items use lucide icons, with no Chinese hardcoded into components.

## Feature request dialog

- Does not reuse the generic problem-report form, so bug semantics like screenshots, logs and problem description do not distract the user.
- The dialog contains guidance copy, the required "需求描述" (request description) and "期望的解决方案" (expected solution) fields, and an optional contact field.
- The red `*` on required titles reuses the same marker component as the problem report and uses `aria-hidden`, so screen readers do not read the decorative symbol into the title.
- The two required inputs express field semantics through `required`, `aria-required` and localized accessible names, not relying on reading out the asterisk.
- FB-REQ-A11Y-01: the real help menu cases in `feedback-upload-privacy.test.ts` cover Chinese/English, narrow/wide windows and dark/light themes, checking that both asterisks are visible yet hidden from assistive technology and that an empty form cannot submit; no real feature request ticket is submitted.
- "重置内容" (Reset content) sits at the bottom left; "取消" (Cancel) and "提交需求" (Submit request) sit at the bottom right.
- Submit is allowed only after both required fields have content.
- On submit, the two fields are organized into a structured Markdown description, and a `feature` type ticket is created through the feedback service.
