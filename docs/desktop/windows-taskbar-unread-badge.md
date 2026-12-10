# Windows taskbar unread badge (taskbar overlay badge)

## Background

The desktop plays a sound when a task completes, but a user who is listening to music or focused elsewhere easily misses it. The app icon on the taskbar needs a numeric badge (like the macOS Dock badge) so "how many finished sessions are unviewed" is visible at a glance.

The app-level unread badge chain already exists (renderer counting → IPC → main-process aggregation → `app.setBadgeCount`) and works on macOS / Linux; on Windows, Electron's `app.setBadgeCount` is a no-op on that platform, so phase one deliberately stayed no-op (see `unreadBadge.ts`'s original comment and cases). This note is phase two's Windows gap-filling spec.

## Badge semantics

- Badge number = **tasks newly completed during this app run that the user has not opened yet**. Unreads existing at startup do not light it, same rationale as the 2026-10-30 tray dot removal: the badge only reports "new things", and the user should never see an old badge they cannot clear on every boot (2026-11-05 product decision).
- The data is **co-sourced** with the sidebar blue dot (the authoritative tree from host `projectService.readTree()`, counting only projects the sidebar actually renders, excluding orphans and soft-deletes, which have no blue-dot anchor and whose inclusion would only produce ghost "badge without blue dot" alerts), but the counting semantics **diverge** from the blue dot: blue dot = all unreads, badge = unreads new to this run. Having historical unreads at startup is a normal shape (blue dot lit, badge 0), not a bug.
- **Demarcation mechanism** (`mergeBaselineForHosts` / `countUnreadTasksSinceBaseline`, project-sidebar/view.ts): the baseline is a **per-host** Map. When a host first appears in the success set returned by the read layer (`onlineHostIds`, explicitly passed through by `readProjectSidebarTree` → `mergeProjectTrees`, including hosts that return an empty tree), that host's "unread task key → unreadAt" is snapshotted into process memory (module-level, anchored to the renderer process lifecycle, never persisted or written back, cleared on app restart; a Provider remount does not reset it). Thereafter the count is the number of authoritative-tree unreads whose "key is not in that host's baseline" or whose "unreadAt differs from the baseline value"; the same task completing again refreshes unreadAt and lights the badge again. Demarcation uses task identity (dedup key), not time comparison: a remote workspace's `unreadAt` is written by the remote clock, and comparing it with the local "startup moment" breaks under clock skew; identity comparison stays co-sourced throughout (two reads of the same tree), with no external variables.
- **The success signal must be passed explicitly by the read layer, never inferred from the tree**: `mergeProjectTrees` still synthesizes projects from cached rows when a remote read fails (for sidebar display), so "project is in the tree" does not prove a successful read; conversely, inferring success from "a task entered the tree" is incomplete too, since an empty-tree host (read succeeded but no tasks yet) has no tasks, and when its first new unread enters the tree during this run it would first be skipped by the count for "host has no baseline", then absorbed by the first baseline, swallowing the new event and pinning the badge at 0. So `onlineHostIds` is produced explicitly at the read boundary: local always succeeds, remote follows `readTree` fulfillment (empty tree counts), then converges by entry membership. The baseline snapshot iterates all tasks, not the display selector, which excludes archived tasks, while unarchiving only changes `archived` and leaves `unreadAt` alone; if archived unreads missed the baseline, the moment of unarchiving would be misjudged as a new completion and light the badge.
- **Why per-host instead of one global snapshot**: the directory tree fills in host by host; a remote Source Server connects after the first read completes (when offline, its cached project rows enter the tree but the read did not succeed), the first read can fail wholesale (tree still EMPTY), and a remote failure only falls back to the local tree. A single global snapshot is incomplete in these scenes, and a late host's historical unreads would be misjudged as "new this run" and light up, exactly reproducing the "unclarable old badge on boot" this semantics removes. Under a per-host baseline, the frame a late host's read succeeds, its historical unreads are wholly uncounted (the host has no baseline) and are absorbed when the baseline is established; a host already online that goes offline and back likewise does not false-report, while remote tasks genuinely completed in between (unreadAt change / new key) light the badge as usual.
- Opening a task decrements the number, and the badge disappears at zero. It is not the historical completion total.
- Historical lesson: phase one counted from the renderer session store's `workspace.taskListCache`, but that cache only loads the active workspace's list, so a background workspace had its blue dot lit while the badge showed 0. That path was abandoned (`lib/unreadTaskCount.ts` deleted), and the sync point moved to `ProjectSidebar` (the authoritative tree lives in the `ProjectDirectoryProvider` context, unreachable from Root).

## Unified cross-platform chain

```
[Host] projectService.readTree() → ProjectTree.tasks[].unreadAt (tasks-index SQLite authoritative)
    │  ProjectDirectoryProvider (resident owner, the authoritative tree lives in this context)
    │  host first enters the tree: mergeBaselineForHostsInTree(tree)  ← per-host baseline (process memory)
    │  countUnreadTasksSinceBaseline(tree, baseline)        project-sidebar/view.ts
    ▼
usePlatform().syncWindowUnreadCount(count)                 IPC: spark:sync-window-unread-count
    │  (no-op on web; only fires on tree refresh, no packet when the count is unchanged)
    ▼
[Main] desktopMainIpcPlatform.ts → handleWindowUnreadCountSync
    │  windowUnreadCountMap (per-window counts; cleaned when a window closes)
    ▼
syncApplicationUnreadBadge(map)                     desktopWindowLifecycle.ts
    │
    ├─ darwin / linux → app.setBadgeCount(total)            (existing behavior)
    └─ win32         → call setOverlayIcon on every BrowserWindow (added by this note)
```

The counting and sync chain is shared by all three platforms; only the main process's "last mile" forks per platform.

## Windows implementation

On Windows, Electron supports the taskbar badge through `BrowserWindow.setOverlayIcon(image, description)` (Shell `ITaskbarList3::SetOverlayIcon`). Unlike `setBadgeCount`, **the overlay does not render the number**, so the badge image must be drawn by us.

- **Position**: the system pins the overlay to the taskbar button's bottom-right (the same mechanism as the Windows update shield and Outlook sync status); the API has no position parameter, so a top-right effect cannot be drawn.
- **Look**: the taskbar overlay ships native 1x (16×16) and 2x (32×32) `NativeImage` representations at Windows' fixed display sizes, no longer handing a plain 32px hard-edged circle to the Shell for blind scaling. The dot is pure red, no stroke, 4x supersampled antialiasing, logical diameter about 7px. The same installer picks the canvas center by system build at runtime: Win10 (build < 22000) anchors bottom-right within the canvas to compensate for the old taskbar's overlay landing spot; Win11 (build ≥ 22000) centers within the canvas, avoiding a second offset from re-anchoring after the Shell already placed it on the icon corner. The accessibility description still carries the concrete count (e.g. "3 unread tasks").
- **No badge on the tray**: the Windows/Linux tray (`Tray`, the notification area at the screen's bottom-right) keeps the original icon with no unread dot composited. Removed since 2026-10-30: a tray dot reads as "permanent" to users, conflicting with the notification-area convention of "dot = new message"; unread alerting is carried by the taskbar overlay and the in-app task list blue dot.
- **Multiple windows**: all windows uniformly show the global unread total (consistent with the macOS Dock showing the app-level total, matching the intuition of "show how many sessions finished"). Windows without a taskbar button (CUA indicator, update status window, and other skipTaskbar windows) accept the overlay without side effects and are not excluded separately.
- **Clearing**: at `count = 0` the taskbar gets a `null` image to remove the badge. The baseline dies with the process: after an app restart, old unreads no longer light it (see "Badge semantics").
- **Performance**: the badge only changes on "task completed / user viewed task", so updates are event-rate; badge images are cached in memory by label, and one update is one lookup + one Shell call.
- **Accessibility**: the overlay `description` takes a static English description (the main process has no i18n pipeline, v1 is not localized).

## Platform matrix

| Platform              | Mechanism                                  | Status                                   |
| --------------------- | ------------------------------------------ | ---------------------------------------- |
| macOS                 | `app.setBadgeCount` (Dock red number)      | live; counting follows the new semantics (unreads new to this run) |
| Linux (Unity/KDE etc.) | `app.setBadgeCount` (LauncherEntry D-Bus) | live; counting follows the new semantics (unreads new to this run) |
| Linux (native GNOME)  | no system badge API                        | no badge                                 |
| Windows               | `BrowserWindow.setOverlayIcon`             | added by this note; counting follows the new semantics |

## Testing and verification

- Unit tests: App business unit tests are retired (see docs/testing/unit-test-quality.md), and this chain has no engineering unit tests; the historical cases for main-process pure functions (label parsing, the win32 branch passing null at zero) were removed with them, and behavior is covered by manual acceptance.
- Manual acceptance (Windows): completing a task → a badge appears and counts at the taskbar icon's bottom-right, and the tray icon never carries a dot; opening a task → it decrements; reading all → it disappears; multiple windows show the same total. Baseline semantics: starting with historical unreads → badge 0 (blue dot may be lit); a task completing this run → lights up; a baseline task completing again (unreadAt refresh) → relights; restarting the app → badge zeroes. Host catch-up scenes: a remote workspace with historical unreads coming online late after startup → badge stays 0 (blue dot may be lit); recovery after a simulated first-read failure → badge stays 0; a remote task completing during this run → badge +1.
- E2E: the taskbar overlay is rendered by the OS Shell and WebDriverIO cannot assert it, so coverage is unit tests + manual acceptance (acceptance record in the MR description).

## Boundaries and known limits

- The overlay stays visible when the window is minimized to the taskbar (the target scene); if "close to tray" is ever supported, the overlay is invisible once hidden and would need a separate hint on the tray icon.
- The mobile Web remote-control end has no taskbar concept and does not apply; the desktop badge count includes unread tasks from remote-controlled workspaces (same renderer store).
