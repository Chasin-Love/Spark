# Settings page "Show in sidebar" did not locate project focus

Status: done

## Current contract (2026-11-11)

This item is now accepted by the confirmed return behavior: exit settings and activate the task workspace already open for that device,
with no requirement for sidebar expansion, project row scrolling or auto focus. See the product spec in the [device settings contract](../../architecture/remote-device-connection-ux-spec.md#菜单和收起).
The old DOM locating query has been removed; the existing exit-settings and workspace activation flow is kept.
The records below are historical evidence under the old locating requirement and no longer serve as the admission condition for the current case;
for the latest acceptance see the [promotion record](../e2e-promotion/25-show-remote-project-in-sidebar-focus.md).

## Historical reproduction

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
Batch `r3-server-20261011125749338-152f05`'s `settings-safeguards` failed after 153.1 seconds.

The real SSH project was connected. After the settings page device card "更多 → 在侧边栏中显示" returned to the main interface,
focus was not given to the corresponding project for 10 seconds. The test already uses the current `data-project-workspace-identity`
to read which project owns the focus; the failure was not caused by still looking for the old test selector.

`SettingsPage.tsx`'s `onShowInSidebar` still queried `[data-remote-project-identity]` and
`dataset.remoteProjectIdentity`, then called focus on the `[role="button"]` inside.
The current `ProjectNode.tsx` outputs `data-project-workspace-identity`, and the project title is
the native button of `data-testid="virtual-project-toggle"`. The old query could not get the new project row, so the later scroll and focus never ran.

The device settings contract at the time required this action to locate the existing project, independent of the device's online state.
That batch did not change the business implementation and kept the locating and focus assertions; the later removal-confirmation step came after this failure and was not yet covered.

Evidence directory: `packages/desktop/.e2e-artifacts/r3-server-20261011125749338-152f05-settings-safeguards/`.

## Comments

The 2026-10-17 promotion replay `r3-server-promotion-20261016-shape-current-remote-settings-safeguards` reproduced it again. After first fixing the sidebar collapsed state left by the previous item's narrow-screen screenshot, real SSH, device rename, connection config and each settings section scope all passed; after clicking locate and returning to the main interface, the target project still did not get focus within 10 seconds. The failure recording confirmed the sidebar was expanded. The source at the time still had the old DOM query mismatch above, and the business implementation was unchanged; that batch kept the failure assertion under the old locating contract.

On 2026-10-20, staging `52cd1bc1d3`'s `r3-server-pending-52cd-a-pending-settings-safeguards`
again timed out on the locate-focus assertion. The first settings section case passed; the second had finished real SSH, rename and scope checks,
and the failure was at the `onShowInSidebar` acceptance in `conversation-session-remote-settings-safeguards.test.ts`.
The `SettingsPage.tsx` at the time still queried the old `data-remote-project-identity`. That batch was classified as an existing business defect,
with no change to that implementation; later steps like remove-device confirmation were not covered at the time.
