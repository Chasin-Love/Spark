# Settings「在侧边栏中显示」does not locate the project

Status: done

## 2026-11-11: acceptance scope adjustment

The currently confirmed requirement is exiting the settings page back to the original task workspace; sidebar auto-expanding, scrolling or precise focusing is not required.
The case now verifies settings-page exit and original remote workspace restore, still keeping device edit, Scope, removal confirm and disconnect checks.
The product spec was synced to the [设备设置合同 (device settings contract)](../../architecture/remote-device-connection-ux-spec.md#菜单和收起).
The run evidence of the old focus behavior below is kept, no longer blocking this case's promotion.

## Reproduction and runtime evidence

After a real SSH connection, `conversation-session-remote-settings-safeguards.test.ts` enters device settings,
edits device info, walks the Chinese/English, light/dark theme and narrow-window checks, then clicks「在侧边栏中显示」.
The old expectation was returning to the main UI and focusing the matching remote project; in fact the sidebar stayed collapsed, focus landed on `body`, and the project never gained focus.

Reproduced twice in a row on 2026-11-10: `local-docker-20261110103911-959e83` and
`local-docker-20261110104055-4e31e0`. The second's `failed-sidebar-focus.json`
records 0 nodes of the old `[data-remote-project-identity]`, while the current
`[data-project-workspace-identity]` node exists, matches identity but holds no focus.
`failed-sidebar-focus.png` also confirms the sidebar stayed collapsed. The follow-up removal confirm and disconnect checks were not yet run.

## Confirmed cause and fix scope

The old `SettingsPage`'s `onShowInSidebar` looked up the removed `data-remote-project-identity`,
while `ProjectNode` now provides `data-project-workspace-identity`. The callback got no target node,
so the follow-up scroll and focus never ran. Returning to the workspace also never expanded the sidebar left collapsed by the narrow-window check.

Per the current contract, delete the invalid DOM query and its `requestAnimationFrame` callback, keeping settings exit and workspace activation.
No sidebar expand, scroll or focus flow is added. This item is not a missing SSH dependency.

```text
old flow: exit settings → activate workspace → query old project DOM next frame → no node, locating never ran
new flow: exit settings → activate workspace (sidebar expanded state takes no part)
```

Acceptance uses the formal case `conversation-session/remote/configuration/conversation-session-remote-settings-safeguards.test.ts`,
verifying settings-page exit, the original remote workspace visible and interactive, then continuing device edit, Scope, removal confirm and disconnect checks.

## 2026-11-11 revised verification

After deleting the old locate callback and rebuilding from current source, the strictly isolated replay `local-docker-20261111025816-4dcd49`
and the default replay `local-docker-20261111030225-87d4b8` both passed 2/2, no skips, no retries.
Coverage includes returning to the workspace and the follow-up removal confirm and disconnect actions; Chinese/English, light/dark themes and the narrow desktop layout checks keep passing.
The run environment is macOS Electron connected to a dedicated Linux SSH container; no new Windows/Linux desktop real-run evidence was added.
Device management settings show only on Desktop, excluded on Web and phone by `isSettingsSectionAvailable`.
