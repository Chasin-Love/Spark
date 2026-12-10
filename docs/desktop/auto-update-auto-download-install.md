# Auto-Download and Install Updates

## Background

The Electron auto-update dialog needs to support the user choosing "auto-download and install updates from now on". This preference must persist to global settings and stay consistent with the same-named switch on the settings page. The standalone update window does not attach the full workspace service, so it cannot depend directly on the UI layer's `settingService`.

## Behavior

- New setting `autoDownloadAndInstallUpdates`, off by default.
- In the "not downloaded" state, the update dialog shows a left-aligned checkbox above the bottom buttons: `以后自动下载并安装更新` (auto-download and install updates from now on).
- The same switch shows in the settings page's general group.
- When this setting is on and an available update is detected, the main process automatically invokes the current download flow.
- While downloading, the main update entry shows progress/loading and can still be clicked to reopen the same update window. Closing the small window only ends the display, never canceling the background download; window rules are in [Service Manifest Auto Update](auto-update-service-manifest.md).
- After the download completes and the user clicks "restart to update":
  - If no Agent session is running, execute the existing `quitAndInstallUpdate()` directly.
  - If tasks are running, first warn that the app will exit and restart and running tasks will be interrupted; the update runs only after user confirmation.

## Architecture

- Settings persistence keeps using `AppSettings` and `settingService`.
- The main process `autoUpdater` reads the setting in the `update-available` event and triggers the auto download, avoiding any dependence on whether a renderer window is open.
- The standalone update window reads and writes the auto-update preference through a narrow platform interface, never exposing the full setting service.
- The pre-restart task check reuses the existing `IPlatformService.getDesktopSessionActivity()`, so the UI layer never reads the task store directly or reaches service implementations across layers.

## Verification

- Unit tests cover:
  - the settings schema default and patch.
  - with the preference on, a detected update starts downloading automatically.
  - the dialog checkbox writes the setting and triggers a download when an update is currently available.
  - while downloading, the main update entry can reopen the current progress.
  - with tasks running, the restart button asks for confirmation first.
- `pnpm typecheck` and `pnpm lint` still need to run.
