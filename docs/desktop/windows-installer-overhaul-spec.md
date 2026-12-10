# Windows Installer Overhaul Spec

## Goals

This spec constrains four user problems of Windows NSIS overwrite installs:

1. Managed updates must not delete unrelated files in the install directory because of NSIS's default full-tree cleanup; historical upgrades without a manifest are outside this round's guarantee.
2. For update chains generated after this version with an ownership manifest, insufficient disk, insufficient permissions and file cleanup failures must show the real stage and reason, and cannot be uniformly disguised as "Spark is running". Historical-version uninstallers are not in this round's compatibility commitment.
3. The installer needs to show checkable stage steps and keep an offline log.
4. After an update, the Start Menu, desktop shortcuts and Windows AUMID must stay consistent; shortcuts the user actively deleted must not be silently rebuilt.

## Scope and Invariants

- Keep using `electron-updater` for download/verification, and keep NSIS for the Windows target; this round does not migrate to Squirrel or MSIX.
- The install directory is the execution directory of app files, not a data directory; only when the previous version is detected to have no ownership manifest and could still be fully deleted by the old uninstaller does `.spark` data hitting the install directory or its subdirectories block the overwrite install. A manifest-capable new uninstaller only deletes declared files, no longer blocking because of `.spark`.
- Only files the current version explicitly declares as app-owned may be deleted; unknown files are kept by default, and conflicts resolve in favor of the new version's app files.
- manifest cleanup must reject absolute paths, `..` escapes and the uninstaller's own entries; reparse point/junction hardening and access budgets of the interactive directory-protection scan are follow-up convergence items.
- The installer best-effort logs implemented stages; log write failures must not block installation, and logs must not record full raw command lines, user data content or credentials.
- Shortcuts are only repaired in place when "present but with an invalid/inconsistent target"; absent shortcuts keep respecting the user's deletion.
- The packaged main-process AUMID must equal the electron-builder `appId`; the dev state keeps a separate AUMID.
- macOS/Linux do not enter the Windows install handoff branch; desktop continuous and phone web-remote replayable state chains do not bleed into each other.

## Version Boundary and Forward Convergence

- `.forge-install-manifest` is the capability marker between old and new uninstallers, not requiring numeric version comparison. Before an update calls the old uninstaller, the installer first checks whether this file exists in the old install directory: present means manifest cleanup, not triggering the `.spark` protection scan; missing means treating it as a legacy full-cleanup risk, running the `.spark` protection scan first.
- On the first upgrade from a historical version without a manifest, continuing to use electron-builder's old uninstaller flow is a known limitation: the old uninstaller may fully clean the install directory, use native retry copy, or fail to return a classifiable error reason. This round adds no backup, restore, rollback or custom uninstaller compatibility layer for this path.
- When a user's historical-version upgrade fails, they can finish the upgrade by uninstall-reinstall or manually migrating files; this does not change the reliability goal of updates between new versions.
- Each follow-up version only converges failures the current version can still observe, not aiming to be compatible with all historical install states at once. New guarantees must be covered by real installer/uninstaller smoke before being written into this spec.

## Install States and Timing

```text
update-downloaded
      |
      v
prepare app exit ----(failure/timeout)----> updater error (keep button retryable)
      |
      v
launch NSIS
  CHECK_APP_RUNNING
      |
      v
  Check the old install directory's manifest capability
      |
      +----(no manifest)----> `.spark` protection scan
      |                           |
      |                           +----(data)----> blocked
      |                           |
      |                           v
      |                      legacy best-effort (native retry/error copy allowed)
      |
      +----(with manifest)----> ownership cleanup (skipping the `.spark` scan)
                                  |
                                  +----(lock/ACL/space)----> restore deleted files + cleanup log
      |
      v
extract new files -> repair existing shortcuts -> write AUMID/notify Shell
      |
      v
installer-completed (log queryable, completion page directly launches `$INSTDIR\\Forge.exe`)
```

## File Ownership and Migration

### New Version

The packaging stage generates an installer-readable ownership manifest recording app files relative to `$INSTDIR` (directories not listed separately). The manifest ships with the installer package for the next update; the recovery boundary on cleanup failure is in "Windows Update: Install Directory File Retention Spec", not promising a complete filesystem transaction for the extract stage or power loss. `customRemoveFiles` only handles entries declared in the manifest; unknown entries are not deleted.

### Upgrading from an Old Version (Follow-up Incremental Design)

When the old version has no manifest, the target plan is to move entries not provable as app-owned into a separate temporary backup before calling the old uninstaller; after the new version finishes installing, only entries absent in the new version are restored. The backup directory is not placed in `$PLUGINSDIR`; on rollback failure the path is kept and written to the log. This round has not yet taken over electron-builder's outer `uninstallOldVersion` call, so it cannot change the old uninstaller's full-tree cleanup behavior on "first upgrade from a manifest-less version"; the current implementation takes effect for subsequent updates between new versions, see "Windows Update: Install Directory File Retention Spec" for details.

### Failure and Rollback

- A manifest cleanup Delete failure must record the cleanup stage, failure reason and uninstaller PID, and return a non-zero exit code; unprocessed files stay untouched; the new installer best-effort backs up managed files before calling the old uninstaller, and only with a complete backup success does it restore deleted files when the old uninstall fails. A backup failure is treated as no backup, logged, and installation continues; a half backup must not be used for restore. Backup directory deletion failure only logs the path, without a dialog blocking installation.
- For updates between managed versions, non-zero returns from old uninstallers on the SHELL_CONTEXT and HKCU paths both make the outer installer show a cleanup-failure message; electron-builder's five retries are kept, but when retries are exhausted it shows cleanup failure, retry/cancel prompt; with a complete backup, cancel restores the deleted files; when the backup failed and was discarded, cancel only exits the installation, and the prompt must clearly state automatic recovery is impossible, must not promise a nonexistent recovery, and no longer shows "The application cannot be closed".
- Historical uninstallers without a manifest are not required to return classifiable errors, nor to execute backup/restore/rollback.
- The fine-grained Win32 error chains of extract, copy and directory protection are follow-up convergence items; they must not currently be written as implemented strong guarantees.

## Diagnostics and Step Display

- This version's interactive installer always shows the Details area (overriding electron-builder's default `nevershow`), and changes the install section's `SetDetailsPrint none` to `listonly`. Install details show in order install start, cleanup stage, extract stage, per-item NSIS `File` entries, shortcut stage and completion finishing; process startup and initialization events happen in `.onInit`, with the file log authoritative.
- The previous version's uninstaller is a separate process; the outer details first show cleanup start/finish, and replay this uninstaller's log after the process returns; the current version's uninstaller writes each relative path actually attempted for deletion in the manifest to `%TEMP%\\Forge-uninstaller.log`.
- A silent update shows no UI but writes `%TEMP%\\Forge-installer.log`; the UAC-elevated inner layer directly tries writing `%WINDIR%\\Logs\\Forge-installer.log`. There is currently no "outer temp log copied to Windir by permission" implementation; an unwritable log must not block installation.
- Log markers use numeric PIDs and stage enums, not writing `$CMDLINE`. The install stages are `install-started`, `cleanup-started/completed`, `extract-started/completed`, `shortcuts-started/completed`, `install-finalization-started` and `install-completed`; managed cleanup's file deletion failures record the relative path and the immediate Win32 error code, no longer fixed as `permission-or-disk-space`. Old install process consolidation records path matching, end/wait/recheck stages and PID; the old uninstaller's non-zero exit keeps the original exit code. Fine-grained diagnostics of `reparse-point` and `extract` are follow-up convergence items.
- Interactive managed updates keep at most 5 old-uninstaller retries; after exhaustion they use this project's cleanup-failure and exit-code prompt, differentiated by whether a complete backup exists: with a backup, promise cancel restores deleted files; without, clearly state cancel only exits the installation and cannot auto-recover. The real app-process check still uses the original "The application cannot be closed" prompt; the silent path is governed by exit codes and logs.
- The cleanup-failure error box carries `/SD IDOK`; interactive mode shows the prompt, silent mode auto-confirms and returns exit code `2`, and must not block unattended updates.

## Shortcuts and AUMID

- Start Menu/desktop `.lnk` with correct targets are kept as-is (including arguments).
- When the target is wrong but the `.lnk` exists, repair in place, then set the stable AUMID and send `SHChangeNotify(SHCNE_UPDATEITEM)`.
- User-deleted `.lnk` files are not rebuilt; the completion page directly launches the exe of the new install directory.
- `app.setAppUserModelId()` uses the production/Preview-corresponding `appId` in packaged state, and `cn.aminer.forge` in dev state.

## Acceptance Cases

| Case                      | Scenario                               | Must observe                                                             |
| ------------------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| WIN-INSTALL-OWNERSHIP-001 | `notes.txt`/custom directory exists before update | Files still present after update, app files fully replaced                                     |
| WIN-INSTALL-OWNERSHIP-002 | Old version has no manifest              | Not this round's guarantee; the old uninstaller may keep native behavior, migration support added later only with clear benefit |
| WIN-INSTALL-DIAG-001      | managed cleanup hits lock/permission/disk errors | cleanup log has stage, classification and numeric PID; outer returns non-zero and shows cleanup failure |
| WIN-INSTALL-RECOVERY-001  | Old uninstaller deletes the main program first, then fails on file occupation | Main program restored byte-for-byte, locked and unrelated files kept, exit code non-zero |
| WIN-INSTALL-RECOVERY-002  | Backup source file exclusively opened, handle released after backup | Backup failure recorded, half backup discarded, new payload still written after old uninstall success, exit code zero |
| WIN-INSTALL-RECOVERY-003  | A same-named directory appears where the main program was deleted | Cannot declare recovery success, keep the backup and report the path |
| WIN-INSTALL-RECOVERY-004  | Old uninstall succeeds after a complete backup, but backup deletion fails | Log keeps the backup path, no dialog, new payload still written, exit code zero |
| WIN-INSTALL-RECOVERY-005  | Old uninstall also fails after backup failure | Half backup not used for restore, old uninstall failure exit code kept, old version not claimed intact |
| WIN-INSTALL-PROCESS-001   | A Forge.exe process in the old install directory is alive | Path verified via handle and exit confirmed after termination; same-named processes outside the old install directory keep running | <!-- spark-brand-keep: old install dirs really contain Forge.exe; migration spec -->
| WIN-INSTALL-PROCESS-002   | Candidate processes in the old install directory cannot be queried or ended | Backup and uninstall not started; log has stage and PID, old-version files untouched |
| WIN-INSTALL-DIAG-003      | Old version has no manifest or the extract stage fails | Not this round's fine-grained diagnostics guarantee; native installer results kept, converged step by step per real problems |
| WIN-INSTALL-DIAG-002      | Silent `/S` update                         | No UI but stage logs, log PID is numeric and no raw command line                       |
| WIN-INSTALL-SHORTCUT-001  | Correct/invalid/deleted shortcuts        | Correct items keep arguments, invalid items repaired, deleted items not rebuilt        |
| WIN-INSTALL-AUMID-001     | Production and Preview packaged runs     | Main-process AUMID equals the NSIS `appId`, correctly indexable/pinnable by Shell            |

## This Round's Implementation Boundary

This round guarantees ownership cleanup, stages and the extract file list in install details, per-file cleanup records in the uninstaller log, and shortcut/AUMID consistency, covered by real NSIS smoke. Complete install transactions, reparse-safe directory scanning, extract Win32 error codes, Windir log copying and cross-version manifest migration are all follow-up convergence items; these unimplemented capabilities must not be written as current-version guarantees.
