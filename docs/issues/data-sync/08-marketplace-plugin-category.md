# 08: marketplace plugin category

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** the "plugins" category gains the marketplace plugins installed locally, handling only plugins with scope user.

- Create: network sources (github / git / url) are added to the remote marketplace directly; for Personal Source local-directory sources, first mirror the marketplace manifest and the selected plugin's source code to the remote, then add. After that, install on the remote, set the enabled state, and sync a safe subset of options.
- Compare: only the version numbers in the two ends' overviews.
- Update: the "update" checkbox is allowed only when the remote source's latest version exactly equals the local version.
- Items whose remote version is newer are not selectable, because a version cannot be pinned or downgraded.
- An Orphaned Installed Plugin shows as "source deleted" and cannot sync; Builtin Plugins are not listed.
- During remote add / install, that row shows "stop", and the user can stop that item individually. The dialog has no global cancel and still cannot be closed while pushing.

**Blocked by:** [07: inline plugin category](07-inline-plugin-category.md)

## Acceptance criteria

- [x] Candidates only include marketplace plugins with scope user; Builtin Plugins and plugins bundled with official resource packs are not listed.
- [x] The alignment key is `name@marketplace`; versions come from the two ends' overviews, and equal versions mean "synced".
- [x] The create flow reuses the existing add / mirror / install / enable / configure capabilities. The orchestration takes source / target as parameters, never hardcoding "local as source", keeping the pull direction possible later.
- [x] "Update" is selectable only when the remote source's latest version equals the local version; otherwise the row is not selectable, with the reason "the remote source's latest version differs from local". After updating, the remote version is rechecked; on mismatch with local, the item is marked failed.
- [x] When the remote version is newer, a yellow "differs" shows and the row is not checkable.
- [x] An Orphaned Installed Plugin (local source deleted) cannot sync, with the reason "source deleted"; mirroring does not support cross-marketplace dependencies, and when encountered the item cannot sync with the reason stated.
- [x] Each item can fail individually.
- [x] During remote add / install, the row shows "stop", reusing the existing `cancelPluginOperation`; stopping only affects that row. The dialog has no global cancel; closing the dialog is still forbidden while pushing.
- [x] Chinese and English copy are both complete.
- [x] Tests added before code changes.

## Verification

- Seam 2: inject fake local / remote Agent services and overviews; assert version comparison, update selectability conditions, unselectable-when-remote-newer, Orphaned and Builtin handling, per-row "stop" calling `cancelPluginOperation`, and the final result of the call order.
- Seam 1: export and import of the Personal Source mirror archive (following the existing plugin sync service tests).
- Seam 3: push a marketplace plugin from a local-directory source through the new dialog; assert on the remote that it is installed with a consistent enabled state. Covers the scenario of the original WPL-011 case.
