# Auto-update: a downloaded package superseded by a newer version

## Background

The desktop uses the `electron-updater` generic feed. The running client version can lag behind a version already downloaded but not yet installed; for example the current process is `3.1.2`, `3.1.3` is downloaded, and the user has not clicked restart-to-install yet.

The old state machine pinned the menu to "restart to update" after `update-downloaded`, and background polling could only start from `idle`. So when the stable feed later advanced to `3.1.4`, the same running process would not check again and would not replace the installable package with `3.1.4`. The same kind of gap existed when a version was only discovered, not yet downloaded: once the state sat at `update-available`, neither polling nor the menu's "check for updates" requested the manifest again, so the user could only install the first version seen.

## Target semantics

- The server's latest version is the target; the local package is a separate fact. While `update-available`, `download-progress`, or `update-downloaded` is displayed, a background recheck must not switch the UI to `checking`.
- Check once immediately at launch. With no visible update, recheck every 15 minutes; while an update entry is present, recheck every 2 minutes. When a download completes or is cancelled, check again immediately if no check is in flight. A download failure, whether from the download Promise or an error event, triggers another check; if the failure arrives before the current check settles, wait for it to settle first. A failed forced update is not rechecked. A completed or cancelled in-flight check does not queue another; the short poll takes over.
- The menu's "check for updates" re-requests the manifest at `update-available`, never replaying the old version from memory. While downloading, it only reports the download in progress; when downloaded and still equal to the target, it proceeds to install.
- When a recheck finds a higher version, replace the target's version, channel, and release notes. With auto-download on and no download in flight, download this new version; otherwise stay in the discovered state and wait for user confirmation.
- A recheck equal to the current target does not re-download. Below the current target, or when that version was skipped, stay at ready if a ready package exists, else return to idle.
- When the downloaded package's version equals the current target, the user clicking "restart to update" installs that package. When the target has moved higher and the new package is not ready yet, "restart to update" does not install the old package; an ordinary quit never triggers installation under any version state.
- If the replacement download fails and the old ready package still exists, the menu returns to the old ready state so the user does not lose the update entry they could have installed.

## Implementation constraints

- Downloads are triggered explicitly by the main process: `electron-updater`'s `autoDownload` is off, and the `update-available` event decides whether to call `downloadUpdate()` based on the ready version. A higher target may be remembered while a download runs, but no second download starts concurrently.
- Version comparison uses semver coercion, tolerating strings like `v3.1.4`; when unparseable, a download is considered needed only if the strings differ.
- Automatic polling starts from `idle`, `update-available`, and `update-downloaded`. `checking` and a real `download-progress` are still skipped to avoid concurrent downloads. An ordinary quit on any platform never triggers installation; only the user explicitly choosing "restart to update" enters the install flow, and the ready package must equal the current target.
- The single install state is held by main's `quitAndInstallState`, in order `idle → preparing → installing`, entering the terminal `recovering` after failure with a controlled restart. Confirming install immediately locks the ready package; background manifest requests play no part in install admission; late check results and check failures must not modify the locked package or be misread as native install errors.
- Download events are first recorded on the corresponding CancellationToken; ready is only published after the download Promise settles successfully. Installation does not wait on network work: a pending download is not ready yet, and an existing ready does not depend on background checks finishing; a cancelled/failed download must not publish a stale ready.
- Once `preparing` begins, no new checks, downloads, or update results are accepted. Host/Agent cleanup cannot be undone; preparation failure, staging errors during preparation, and native install failure after handoff all lead to a controlled restart, never back to the old window whose services are destroyed. Recovery runs only once; repeated errors do not repeat restarts.
- `quitAndInstall()` returning does not mean installation finished; after a successful handoff it stays `installing`, the native `before-quit` is allowed through, and duplicate install commands do not re-enter. Real install errors and errors carrying a check origin are handled separately; the current menu is never used to guess the origin.
- This fix only changes the desktop main update lifecycle; it does not modify the Host/Agent quit barrier, mobile shared-host attachments, or the desktop continuous / web remote replayable message boundaries.

```text
下载 Promise 成功收口 → ready → 显式确认安装/锁定包 → preparing → installing → 退出
                                  后台检查不参与等待   │          │
                                                      └─失败─────┴→ recovering → 重启恢复
```

## Regression verification

- Expected behavior: an ordinary quit in the ready state on macOS/Linux/Windows performs no install preparation, calls no installer, and schedules no relaunch. Even if a new process after an install failure rediscovers the same pending package, an ordinary quit should finish normally; this recovery path must be accepted separately through the real launch recovery entry and cannot be replaced by the ready-state injection scenario below.
- deb regression reuses the dependency-pinned `DebUpdater`, verifying install success, privilege-escalation failure, and recovery through an isolated command-execution boundary; no real package manager runs on the dev machine. The privilege-escalation UI, file replacement, and version upgrade of a real Ubuntu deb need separate on-machine acceptance.
- The current Electron smoke covers a pending check not blocking a ready install, new-version events and duplicate IPC during preparation, and native error recovery. Install and Host/Agent cleanup each hand off only once; the historical App unit tests are retired and do not count as current coverage.
- The Electron process-level smoke uses a real `MacUpdater.quitAndInstall()`, renderer IPC, and `app.before-quit`, controlling the native staging callback to arrive after the install call returns; it asserts install starts only once and the process exits normally. The native updater uses fixtures and neither replaces the user's app nor performs a real ShipIt install.
- ShipIt file replacement and auto-restart of the signed release package still require pre-release verification; smoke does not substitute.

### Quit-intent regression entry

`node packages/desktop/scripts/auto-update-install-reentry-smoke.mjs` runs real Electron, the production updater module, and the pinned electron-updater in an isolated userData:

- Default / `--pending-check` / `--preparing-download-failure`: Mac async install handoff, pending check, and duplicate commands during preparation.
- `--native-install-error`: a Mac staging failure recovers with only one restart.
- `--ordinary-quit`: a downloaded Mac package does not intercept an ordinary quit.
- `--linux-deb`: the real DebUpdater still calls pkexec when non-root with `isAdminRightsRequired=false`; only the command-execution boundary is replaced.
- `--linux-deb --native-install-error`: simulate privilege-escalation failure; after service cleanup, recover with only one restart.
- `--linux-deb --ordinary-quit`: after updater init, inject the ready state via the `update-downloaded` event, then verify an ordinary quit neither installs nor relaunches. The fixture prepares no persisted pending data and does not go through `hydratePendingPostUpdateReleaseNotes()`, so it does not cover the path where a new process recovers state from a pending package.

Running the Linux updater branch from macOS Electron locally does not mean real Linux authorization dialogs, package managers, or install version changes have been verified.
