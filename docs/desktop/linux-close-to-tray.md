# Linux close-window tray residency (close-to-tray) Spec

## Background and goals

Windows already supports "hide to tray on window close" (the `closeToTrayOnWindows` setting, default on). Linux's current behavior on close goes "confirm quit → `app.quit()`", which doesn't fit Spark's product intent as a long-running background app (preventing accidental closes from interrupting agent sessions).

macOS's "close without quitting" relies on the system-level app lifecycle model (Dock residency + running indicator), which Linux desktops lack; the only residency mechanism with a visible entry on Linux is the system tray (StatusNotifierItem). So Linux aligns with the **Windows tray mode**, not the mac mode.

Tray support across Linux desktop environments is not uniform:

- KDE / XFCE etc. natively provide a StatusNotifierItem host
- GNOME removed the system tray by default since 3.26, requiring the user to install an AppIndicator-type extension
- Electron `new Tray()` on a host-less GNOME **succeeds but renders nothing and reports no error**, a silent failure

Therefore the core design principle: **residency capability depends not on whether the tray was created successfully, but on whether the tray can actually be rendered; if that can't be detected, degrade to the existing "confirm quit" path, and the user is never stranded**.

## Behavior matrix

| Platform / environment | Setting toggle | Default | Close-window behavior | Tray |
| --- | --- | --- | --- | --- |
| Windows | operable (unchanged) | on | hide-to-tray (unchanged) | persistent |
| Linux + tray available | operable | **off** | after the user enables it: hide-to-tray | created after capability detection passes |
| Linux + tray unavailable | **greyed out, locked off** | — | the existing "confirm quit" path, same as today | not created |
| macOS | setting not shown | — | system default (close doesn't quit, Dock keeps alive) | none (unchanged) |

Recovery entries from hidden residency: the tray icon (click/double-click to recall, menu includes quit) + the existing `second-instance` recall (clicking the pin icon/desktop icon, already implemented, no change needed).

## Tray capability detection

### Detection signal

Whether the `org.kde.StatusNotifierWatcher` name on the session DBus has an owner:

- has owner → SNI host exists (KDE/XFCE natively; GNOME after installing an AppIndicator extension) → tray available
- no owner / query failure / timeout → treated as "unavailable" (safe default)

**No hardcoded desktop-environment list is maintained** (no "if GNOME then unsupported" judgment); one signal naturally covers every desktop environment, and future desktops need no code change.

`XDG_CURRENT_DESKTOP` containing `gnome` (case-insensitive) → marks `gnomeLike`, used only to decide whether the greyed-out copy appends the "install an AppIndicator extension" hint.

### Detection implementation

Zero new dependencies: try system tools in order to query `org.freedesktop.DBus.NameHasOwner` on the session bus:

1. `gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.NameHasOwner org.kde.StatusNotifierWatcher` (standard on GNOME-family, outputs `(true,)` / `(false,)`)
2. `busctl --user call org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus NameHasOwner s "org.kde.StatusNotifierWatcher"` (standard on systemd-family, outputs `b true` / `b false` (boolean unquoted; the parser also accepts quoted variants))
3. `qdbus org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.NameHasOwner org.kde.StatusNotifierWatcher` (QT-family, outputs `true` / `false`)

Any tool giving a definitive result returns immediately; tool missing/execution failure/timeout (about 1.5s) → treated as unavailable. The three tools cover mainstream distros; an extreme environment missing all of them falls to the safe default, behaving like the GNOME default (no residency), and never loses contact.

### Caching and refresh (monitor)

The close-window path `handleDesktopWindowCloseRequest` is a synchronous callback and cannot await a probe; so the main process maintains a **synchronous cache**:

```
createCloseToTrayCapabilityMonitor
  ├─ getSync(): Linux 返回缓存值;启动后未完成首次探测时返回 null(视为不可用,走安全路径)
  └─ refresh(): 异步探测并更新缓存
```

Refresh timing (no periodic polling, avoiding a resident child process):

- first probe after app ready
- when the settings page queries via IPC (re-probe if the cache is stale beyond 10s), so a user who just installed the extension sees the toggle un-greyed on opening the settings page

Startup timing note: in autostart scenarios Linux's StatusNotifierWatcher may come up later than Spark; the first probe is false, and when the user later opens the settings page it re-probes and corrects; meanwhile close-window takes the safe path (confirm quit), which is acceptable.

### Tray creation timing and "hide capability" merge (CR-01)

- Windows: created after app ready, with `trayReady` set by the creation result
- Linux: **created after capability detection passes** (not created on probe failure, avoiding registering a DBus name nothing renders); tray creation follows capability, not the setting toggle (same semantics as Windows: the setting only controls whether closing the window resides, not tray persistence); if a settings-page IPC query finds the capability newly available while the tray isn't built, it's built then
- The Linux tray icon uses PNG (dev: `build/icon.png`; packaged: `resources/icon.png`, already unconditionally packed via extraResources, no packaging-config change needed); Windows keeps using `tray_icon.ico`

**Final ruling on hide capability (`resolveCloseToTraySupported`)**: the DBus watcher existing only proves the desktop may have a host, not that the Electron `Tray` instance was created successfully (a missing icon, a not-ready session etc. can make `new Tray()` throw). Before hiding the window, the final user entry must be verified to really exist:

```
win32:  trayReady
linux:  trayReady ∧ DBus 能力探测通过
其它:   不可隐藏
```

Both the close-window branch and the settings-page capability query (IPC) read this merged result; if either is unsatisfied they take unavailable handling (confirm quit / greyed out), eliminating "hidden and unrecoverable when DBus is available but Tray creation failed".

## Close-window path

The hide-branch condition of `handleDesktopWindowCloseRequest` is generalized:

```
关窗请求
  ├─ (win32 或 (linux 且 closeToTraySupported)) + 设置开 + 非强制退出/显式退出
  │     → win.hide() 驻留(现有 Windows 分支行为)
  ├─ darwin / 非最后窗口 → 系统默认
  └─ 其余(Linux 无托盘、或设置关)
        → 现有"最后窗口确认退出"路径(生产环境 + 运行中会话时弹确认框)
```

`closeToTraySupported` reads the monitor's synchronous cache (empty counts as false, the safe default). Setting on but capability unavailable at the close moment → no residency, takes confirm-quit, never "hidden with nowhere to recover".

`window-all-closed` needs no change: `win.hide()` only hides without destroying the window and won't trigger it.

## Settings item

### Storage key compatibility

Keep the `closeToTrayOnWindows` storage key and schema (avoiding migration cost for existing settings), only extending the semantics to Linux. Internal names such as function parameters change to the semantically neutral `closeToTray`.

### Linux default-value migration

Problem: existing Linux users have already had `closeToTrayOnWindows` normalized to `true` by `migrateCloseToTrayOnWindowsDefault` (shared has no platform concept), and Linux previously had **no settings entry** (UI shown on Windows only), so an existing true cannot be a Linux user's explicit choice.

Plan: add the marker field `closeToTrayLinuxMigrationInitialized` (schema default false); when the main process bootstrap loads settings:

```
Linux && !closeToTrayLinuxMigrationInitialized
  → closeToTrayOnWindows 强制 false(归位默认关)+ 写入 initialized=true
Linux && 已初始化 → closeToTrayOnWindows ?? false(尊重用户显式选择)
非 Linux        → 现状不变(closeToTrayOnWindows ?? true,标记字段不读)
```

Newly installed Linux users complete the normalization on first launch, defaulting to off.

**Persistence timing (CR-02)**: the migration write must `await` completion before startup continues (before window creation/renderer reads settings), ensuring the settings page always reads the migrated value; local JSON write cost is negligible. **On write failure** (disk full/read-only etc.): the in-memory value falls back to the persisted file's current value (`resolveCloseToTrayRuntimeValue`), keeping "the file is the only source of truth", so main behavior and settings-page display stay consistent (both the file value), avoiding dual data sources; the migration retries on next launch, and during the failure Linux users keep the pre-migration old behavior.

### Channel (state hierarchy)

```
main 进程(唯一数据源)
  closeToTrayCapabilityMonitor ──缓存──→ 关窗分支(getSync)
  mainSettingService(设置持久化)──closeToTrayOnWindows──→ 关窗分支
        │ ipcMain.handle(GetCloseToTrayCapability)
        ▼
preload bridge(window.forge.getCloseToTrayCapability)
        ▼
renderer desktopPlatform(IPlatformService 适配)
        ▼
SettingsPage(置灰判断;Web/远控无桥不实现,设置项本就仅桌面显示)
```

Returned DTO: `{ supported: boolean; gnomeLikeWithoutTray: boolean }` (the latter = gnomeLike && !supported, deciding the copy).

### Settings page UI

- display condition widened from `isWindowsDesktop` to `isWindowsDesktop || isLinuxDesktop`
- on Linux, while `capability` is querying/unavailable → Switch greyed out (`disabled`)
- greyed-out description copy: "当前桌面环境未提供系统托盘,无法启用关闭驻留" (the current desktop environment provides no system tray, so close-to-tray cannot be enabled); when `gnomeLikeWithoutTray`, append: "GNOME 用户可安装 AppIndicator 类扩展后重启应用启用" (GNOME users can install an AppIndicator extension and restart the app to enable it)
- Windows doesn't query capability; the toggle is directly usable (unchanged)

## i18n

- reuse the existing `settings.closeToTrayOnWindows` (its copy "关闭窗口时隐藏到托盘" (hide to tray when closing the window) is platform-neutral)
- add `settings.closeToTrayUnavailable` and `settings.closeToTrayGnomeHint` (zh/en)

## Limits and follow-ups (out of scope)

- **Tray icon assets**: the colored app PNG is only moderately recognizable at Linux tray 22~24px; later produce monochrome symbolic-style icons (one per light/dark theme)
- **Dynamic capability listening**: could subscribe to DBus `NameOwnerChanged` to sense the watcher coming online/offline in real time and build/destroy the tray dynamically; this round covers the main scenario with "settings-page query refresh"
- **Real-machine verification items** (CI containers have no desktop session and cannot cover): KDE/XFCE tray interactions, GNOME before/after installing the extension, the four package formats AppImage/deb/rpm/pacman; listed on the MR for verification
- left-click behavior on GNOME depends on the AppIndicator extension's implementation (it may pop a menu instead of triggering `click`); `double-click` and the menu entry are the fallback

## Test requirements

- capability probing: mock the child-process executor, covering gdbus/busctl/qdbus output parsing, missing tools, timeout and non-Linux passthrough
- close-window branch: matrix unit tests of linux + supported/unsupported × setting on/off (added to the existing `desktopWindowLifecycle.test.ts`)
- Linux default-value normalization: unit tests after extracting a pure function (uninitialized forces false; initialized respects the explicit value; non-Linux untouched)
- monitor: cache refresh, stale semantics
