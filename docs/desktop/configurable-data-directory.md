# Configurable data storage directory

## Overview

App data is stored by default in `~/.spark/v2/` (`~` is `os.homedir()`). The user can change the root directory that `~` corresponds to in 「Settings → General → Data storage path」; the `.spark/v2` suffix cannot be changed.

## Directory structure

```
<dataBaseDir>/.spark/v2/          ← configurable data directory
  ├── logs/
  ├── perf/
  ├── sessions/
  ├── tasks-index.sqlite
  ├── telemetry-state.json
  └── ...

<dataBaseDir>/.spark/workspace/default/  ← real working directory shared by non-project conversations

~/.spark/v2/setting.json          ← Bootstrap pointer (always under the default homedir)
```

## Bootstrap mechanism

`setting.json` always and only exists at the default `homedir()/.spark/v2/setting.json`, and does not follow custom-directory migration. It is the bootstrap entry of the whole path switch:

1. Main process starts → reads `dataBaseDir` from `homedir()/.spark/v2/setting.json`
2. If present → calls `setDataBaseDir(dir)` to switch all subsequent data paths
3. When starting the host process, passes it to the child process via the `SPARK_DATA_BASE_DIR` environment variable

Path resolution priority (`getDataBaseDir()`):
1. the value set by `setDataBaseDir()` (main-process bootstrap)
2. `process.env.SPARK_DATA_BASE_DIR` (received by the host process via env var)
3. `os.homedir()` (fallback default)

## Copy behavior

When the user changes the data directory, data from the old directory is copied to the new one:

| Rule | Explanation |
|------|------|
| **setting.json and its transient files are not copied** | `setting.json` is the bootstrap pointer; `setting.json.lock` and `setting.json.*.tmp` are atomic-write intermediate states, all existing only under the default homedir; copying them would cause migration races or old/new directory conflicts |
| **existing files not overwritten** | `force: false` - if a same-named file already exists in the target directory, the target version is kept. Prevents newly-produced data from being overwritten by the old copy when restoring to the old directory |
| **new files copied normally** | files present in the source but missing in the target are copied over |
| **conversation workspace not yet migrated** | the current `copyDataDirectory()` only copies `.spark/v2`; non-overwriting copy of `.spark/workspace` is target semantics, to be included in data-directory migration after CDD02/follow-up implementation |

### Scenario examples

**Forward migration** (`/Users/a` → `/Users/a/test`):
- all files under `/Users/a/.spark/v2/` (except setting.json) are copied to `/Users/a/test/.spark/v2/`
- the target directory is created automatically if missing

**Restore** (`/Users/a/test` → `/Users/a`):
- files under `/Users/a/test/.spark/v2/` are copied to `/Users/a/.spark/v2/`
- but files newly produced in `/Users/a/.spark/v2/` during this period are not overwritten
- `setting.json` is never affected

## Windows install-directory protection

On Windows, setting the data root directory into Spark's install directory or its subdirectories is forbidden. The reason is that the install directory is managed by the installer and auto-update flow; if `<dataBaseDir>/.spark/v2/` is placed inside, later updates may overwrite or clean user data.

Interception rules:

| Source | Example |
|------|------|
| current desktop app install directory | the parent directory of `process.resourcesPath`, e.g. `C:\Users\{UserName}\AppData\Local\Programs\Forge` |
| Program Files install directories | `%ProgramFiles%\Forge`, `%ProgramFiles(x86)%\Forge`, `%ProgramW6432%\Forge` |
| user LocalAppData install directory | `%LOCALAPPDATA%\Programs\Forge` |

`packages/desktop/src/main/desktopRuntimeEnv.ts` passes the current install directory to the host process via `SPARK_WINDOWS_APP_INSTALL_DIR` in Windows packaged mode. `packages/services/src/paths.ts` does a case-insensitive "equals or is under" check per Windows path rules at the service layer, and `packages/services/src/setting/settingService.ts` runs this validation before copying data. The UI only shows the error hint and is not the sole security boundary.

### Installer blocking protection

The Windows installer does not forbid choosing an arbitrary install directory. To cover users of historical versions who already put data inside the install directory, the NSIS assisted installer checks the final install directory and its subdirectories for `.spark` after the user picks the directory and before files are actually written:

1. compute the final install directory per electron-builder assisted installer directory-completion rules
2. if the user chose a parent directory, electron-builder installs into `$INSTDIR\Forge`, so check `$INSTDIR\Forge` and its subdirectories
3. on a hit, show the blocking page, warning that the install directory or its subdirectory contains `.spark` data, and continuing install or update would let the installer clean historical sessions and config
4. the blocking page disables "Next", widens the "Back" button and changes its copy to 「重选目录」 (Reselect directory)
5. after the user clicks 「重选目录」 (Reselect directory), they return to the directory-selection page and must choose another install directory to continue
6. the user can still cancel and exit the installer; no "ignore and continue" entry is provided
7. a silent install hitting `.spark` exits with failure directly, preventing automated installs from bypassing data protection

This blocking protection only targets the installer flow and does not replace the settings page data-migration validation.

## UI interaction flow

1. the read-only path box shows the current effective path by default (the configured path or homedir)
2. click 「选择文件夹」 (Choose folder), pick a new root directory through the system directory dialog
3. after confirming, click 「保存」 (Save)
4. the button shows a loading animation, the choose button disables, and the hint "正在复制数据，请勿关闭应用…" (copying data, do not close the app...) shows
5. copy completes → the hint "数据已保存，重启应用后生效。" (data saved; takes effect after restarting the app) shows
6. copy fails → the hint "数据复制失败，路径未更改。" (data copy failed; path unchanged) shows (red); reselect and retry
7. on Windows, if the Spark install directory or its subdirectory is chosen → the hint "不能选择 Spark 安装目录作为数据存储路径" (the Spark install directory cannot be chosen as the data storage path) shows, and the path is not written to config
8. the new path takes effect after the user restarts the app

## Confirmed migration boundaries

The user confirmed the following target semantics on 2026-08-10:

1. App `.spark/v2` and non-project-conversation `.spark/workspace` migrate together.
2. Migration may only be initiated while the current conversation is idle.
3. After a successful save, enter the restart-pending state; the target product state should block further writes to the old App data directory.
4. When the target directory already has Spark data, reject the migration; no per-file or SQLite merging.
5. After a full cold restart, pre-migration task history is still visible, and the conversation can continue in the same task.
6. `dataBaseDir` only changes the App data directory; CLI user resources still use `<HOME>/.spark/cli`, and in-project
   `.spark/*` keeps its original paths.

The first automation case `CDD01` does not change the above product behavior yet; it only verifies the representative path currently safe to execute: Desktop
local `desktop-continuous`, task already idle, target directory empty, no business operation after save, and an immediate full
restart of Electron, Host and Agent.

```text
old App root + idle task
          |
          | choose empty target + save
          v
restart-required UI
          |
          | no more writes in the old process
          | immediate full cold restart
          v
new App root
          +--> old task history is visible
          +--> same task accepts a follow-up
          +--> App task-index writes stay under the new root
          +--> CLI stays under <HOME>/.spark/cli
```

`CDD01`'s idle and immediate-restart are test precondition/timing constraints; they do not mean the current product already mechanically blocks busy migration or post-save
continued writes; non-empty-target rejection is also not proven by this case. The current `copyDataDirectory()` only copies `.spark/v2` and has not yet
implemented the `.spark/workspace` migration this spec requires, so the workspace assertion is recorded separately as a bug candidate, and
`CDD01` passing must not be interpreted as fully satisfying item 1.

## Related code

| File | Responsibility |
|------|------|
| `packages/services/src/paths.ts` | `setDataBaseDir` / `getDataBaseDir` / `getAppConfigDir` / `copyDataDirectory` / Windows install-directory validation |
| `packages/services/src/setting/settingService.ts` | `updateDataBaseDir()` - validate + copy + persist |
| `packages/services/src/setting/setting.ts` | `ISettingService` interface definition |
| `packages/shared/src/protocol.ts` | `AppSettings.dataBaseDir` type |
| `packages/shared/src/validation.ts` | zod schema |
| `packages/desktop/build/installer.nsh` | the Windows installer blocks installs where the install directory already contains `.spark` before writing files |
| `packages/desktop/src/main/index.ts` | main-process bootstrap read |
| `packages/desktop/src/main/desktopRuntimeEnv.ts` | `buildHostProcessEnv` passes environment variables |
| `packages/ui/src/settingsPageHelpers.tsx` | UI input box + save state management |
| `packages/ui/src/SettingsPage.tsx` | page-level state + service calls |
