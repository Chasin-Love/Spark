# Windows Installer Diagnostics Specification

## Goals

For managed updates produced after this version, users can see identifiable stages and processes in the installer details and the file log, and silent updates still record the same set of stage events. The installer uses `.zcode-install-manifest` to judge the previous version's uninstaller capability instead of relying on numeric version numbers: when the manifest is missing it is treated with the old uninstaller's full-deletion risk; when the manifest exists it is treated with the new uninstaller's selective cleanup.

## Stage Events

After the installer starts, it records in order:

1. `installer-process-started`: records the installer process PID and role (`outer` or `elevated-inner`).
2. `installer-initialized`: records the install mode (`interactive` or `silent`).
3. `install-started`: enters the electron-builder install section.
4. `cleanup-started` / `cleanup-completed`: invokes the previous version's uninstaller and handles its return result.
5. `extract-started` / `extract-completed`: starts/completes app file extraction; the NSIS `File` entries between them are shown one by one in the details area.
6. `shortcuts-started` / `shortcuts-completed`: handles Start menu and desktop shortcuts.
7. `install-finalization-started`: enters the project custom finalization (broken shortcut target repair, launch target setup).
8. `install-completed`: the install section returns successfully.

```text
NSIS .onInit
   │
   ├─ Initialize the log path and write installer-process-started(pid)
   └─ Determine silent/interactive mode and write installer-initialized
          │
          └─ install-started
                  ├─ cleanup-started → cleanup-completed
                  ├─ extract-started → File entries → extract-completed
                  ├─ shortcuts-started → shortcuts-completed
                  └─ customInstall：install-finalization-started → install-completed
```

The interactive installer always shows the NSIS Details area, and at the start of the install section changes the electron-builder default `SetDetailsPrint none` to `listonly`. Therefore every NSIS `File` entry during extraction keeps appearing in the details area; stage events are written to both the details area and the log file. Process-start and initialization events happen in `.onInit`; when the details control is not yet created there is no promise to backfill the page, and the file log is authoritative.

The old uninstaller is run by electron-builder as a separate process; the outer details area first shows cleanup start/completion, and after the process returns, replays the per-entry records from this uninstaller's log; the raw log is still kept at `%TEMP%\\ZCode-uninstaller.log` for checking which files were actually attempted for deletion. Historical-version uninstallers may still show only the native retry copy.

## Log Paths and Security Boundaries

- Default log: `%TEMP%\ZCode-installer.log`.
- The outer installer can specify a path via `/LOG=<path>`, making it easy for support staff to collect logs.
- The UAC elevated inner instance does not accept an inherited `/LOG` path and directly tries writing `%WINDIR%\Logs\ZCode-installer.log`, preventing a low-privilege caller from controlling a high-privilege file path. There is currently no promise to copy the outer `%TEMP%` log to Windir.
- Each log line contains `pid=<decimal PID>`; a log-write failure only affects diagnostics and must not block the install flow.
- The production installer's inner-instance check must use the `UAC_IsInnerInstance` used by electron-builder; it must not default to constant-false, with the inner instance only force-simulated in smoke fixtures. Test replacement is only allowed when an isolated fixture defines it explicitly; the production default behavior must use the real UAC state.

## Uninstaller Capability Detection

- Before invoking the old uninstaller, the installer checks the old `$INSTDIR\\.zcode-install-manifest`.
- Manifest exists: the previous version's uninstaller supports ownership cleanup, so the `.spark` directory protection scan is skipped.
- Manifest missing: the previous version may be the old full-deletion uninstaller, so scan the install directory and subdirectories first; if `.spark` is found, block the install from continuing.
- A missing manifest does not equal an exact numeric version; it could be a historical version, a manually deleted manifest, or a damaged install; the conservative path is taken uniformly.

## Compatibility Boundaries

- Only when the previous version already carries `.zcode-install-manifest` are ownership cleanup and the `cleanup-failed` classification part of this spec's strong guarantee; the manifest-missing path uses old-uninstaller compatibility and `.spark` protection.
- When upgrading from a historical version without a manifest, the electron-builder native uninstaller retry and native error copy are allowed; this round does not take over its backup, restore, or whole-tree cleanup.
- In an interactive managed update, if the old uninstaller's retries are exhausted, show this project's cleanup-failure and exit-code prompt; if the user cancels, restore the deleted files. The real app process check keeps its original prompt, and silent updates rely on exit codes and logs.
- The cleanup-failure prompt uses `/SD IDOK`: interactive mode shows an error box, silent mode automatically takes the default confirmation and returns exit code `2`, without waiting for user action.

## Diagnostics Not Currently Covered

- Reparse point/junction rejection, access budget, cycle detection, and `.zcode-dev` recognition in the directory protection scan.
- The Win32 error code of each Copy/Extract in the electron-builder extraction stage (stages and file entries are already covered).

## Silent Install

Silent mode has no visible page, but it must still record `installer-initialized mode=silent` in `.onInit` and record start and completion events in the install section. Later error classification can use them to correlate installer process and stage.

## Acceptance

- Compile order: when `installer.nsh` loads, it only declares the log-initialization macro that depends on the extension plugin; after electron-builder registers the plugin directory, the function is expanded by `customHeader`, and `.onInit`'s `preInit` still calls the same function. Do not rely on the completion order of `!addplugindir` and the custom include during async header generation.
- Compile regression must register the NSIS extension plugin directory after the custom include, use the real `UAC_IsInnerInstance`, and cover both installer and uninstaller; ordinary smoke no longer replaces the outer check with constant-false, and only the elevated-inner isolation scenario keeps explicit simulation.
- The Windows NSIS smoke fixture can compile and run interactive/silent installs.
- The log contains the stages above and the PID is a positive integer; `/LOG` overrides the default path.
- The elevated-inner test proves the caller-provided log path is not modified.

## Cleanup and Restore Diagnostics

The new installer records `cleanup-backup-completed` before running the manifest-bearing old uninstaller, including the backup path and
`failed`. When the old uninstaller's retries are exhausted it records `cleanup-retries-exhausted exit-code=...`, and no longer shows on this path
“应用无法关闭” ("the app could not be closed"). The real app process check still uses the original prompt.

After a cleanup failure it records `cleanup-restore-completed`; a copy failure records both the relative path and `win32-error`.
A restore failure must keep the backup and show its path to the user. This guarantee only covers the old-uninstaller cleanup stage; it does not mean extraction failure
or power loss can be rolled back, nor does it prove all “应用无法关闭” ("the app could not be closed") reports come from cleanup retries.
