# Uninstall-Reinstall with Data Kept Should Keep the Original Device Identity and History

Status: done

## Original Test Expectation

The desktop SSH guide's "Remote Machine Reinstalled" flow requires that, after confirmation, a new device is established, the old connection archived and the old history kept,
without mixing the old history into the new device.

## Real History Reproduction

- Business baseline `a13999a28927f629d0c64080a5096cf8b4f23bae`.
- Case `conversation-session-r3-uninstall.test.ts`, batch
  `r3-server-20261010001224807-40c41f`, task `uninstall`.
- After the first install, a real turn was completed in the original project, yielding the task
  `sess_3b24f10d-ee85-48b9-b8ab-803cfbbff229`。
- Original install identity `2a4c7471-3337-4631-a43c-6129aa1ed4b6`. After running a real CLI uninstall,
  the reinstall required identity confirmation; canceling kept the old record, and confirming archived the old Profile and created a new one.
- The new identity is `c518b19a-5e27-4da8-b96a-3f57a0f5466b`. After actually picking the new device and the same directory,
  the visible task list of the project for the new device contained the old task above, failing the `not.toContain` assertion.
- `uninstall.json` records the original task/identity, the confirmation result, the kept database rows and
  `newInstallationTaskIds`; history verification is not replaced by just a file sentinel or old App cache.

## Data Model Boundary

The Server keeps the legacy canonical key for compatibility fallback; this round's database rows still use the original SSH route key.
`SourceServerWorkspaceAliasRepo` finds the existing canonical by directory; the App's device identity change does not isolate
the visibility of existing tasks in that Server user directory. The original test treated an uninstall-reinstall with kept data as an independent device, but the remote side is still the same user data. User data must not be deleted,
nor may an install UUID be used to assert the existing storage format.

## Post-Confirmation Semantics and Fix Goal (2026-10-10)

The user confirmed: an uninstall-reinstall with data kept must keep the original device identity, connection and project, with the original history visible and continuable.
This version is not yet live, so no legacy compatibility for lost identity or duplicate devices is needed. This round's starting point
`1229463da32f09989cc474e0a8641c7f5b183d40`。

The root cause is the uninstall allowlist deleting `install.json`, which made the reinstall generate a new UUID, with the App archiving the original connection and creating a separate device;
history reading itself matched the keep-data semantics. The fix keeps the existing identity marker at the Server uninstall boundary, reusing the current atomic creation,
ownership validation and uninstall startup protection, without changing canonical history or the App's identity routing.

The original case now verifies same-device recovery; confirm/cancel/archive/history isolation switched to a truly independent data-environment variant.
For the spec see [R3 identity lifecycle](../../architecture/r3-source-server-remote-architecture.md#保留数据的卸载重装2026-10-10).

## Implementation and Verification

- The formal uninstall keeps `install.json`; the other runtime asset cleanup and `uninstalled.json` startup protection are unchanged.
  The App keeps using the existing connection/project recovery path of the same sourceServerId, without changing the history canonical key.
- The identity-change prompt now refers to the connection target's identity change; an ordinary install confirmation is no longer called a "new device"; Chinese and English are synced.
- The CLI regression went red first, then green: the old implementation did not list `install.json` in `preservedPaths`; the new implementation verifies the identity file is kept
  verbatim, re-initialization does not change the ID, and the uninstall marker stays until install completes. The related 4 files / 78 items pass.
- Affected root tests (starting point `1229463da32f09989cc474e0a8641c7f5b183d40`): 631 Vitest files /
  6272 items and 28 Node audit items pass; the final install-confirmation-copy-related 4 files / 15 items pass; the full unit suite was not run.
- Typecheck, E2E typecheck, lint, architecture, fixture and the 105-item queue contract audit pass; lint keeps
  81 pre-existing warnings. The terminology scan only hit existing branch names in the current spec, no new hits.
- macOS Electron → standalone Linux arm64 SSH container,
  `desktop-e2e-20261010-reinstall-fix-preserve-data-r2` **1/1 PASS**: formal uninstall, clicking from the original project's
  install confirmation, real install, original source/Profile/project kept, original task visible and actually continued; the connection session regenerated.
  `uninstall.json`, `preserved-history.png` and `build-source-evidence.json` preserve the evidence; the build is
  `fresh-stable`, and the actual Linux archive's uninstall manifest was verified to be the fixed content.
- The keep-data first round verified a real uninstall keeps identity, but the case called the
  error-page wait helper without clicking the install confirmation on the original project's handoff page, failing with "install confirmation required first". After adding the real user install confirmation and waiting for the error page to exit, the rerun passed,
  without modifying business logic or relaxing the identity/continuation assertions; the first round's failure artifact is kept.
- `desktop-e2e-20261010-reinstall-fix-replace-environment` **1/1 PASS**: after fully sealing the original `.spark`,
  an empty-data environment was installed on the same SSH entry; the new UUID triggered a confirmation, canceling kept the original Profile, confirming archived the old connection and
  created an independent Profile. The original task is reconcilable in the sealed database, the new device's visible task list is empty, and the current session and body
  do not mix in old tasks. `identity-confirmation.png`, `new-environment-empty.png`, `uninstall.json`
  and the `fresh-stable` build evidence are kept in the corresponding run directory.
- Both E2Es rebuilt Desktop, using Server/Agent archives regenerated from this source;
  the final Server CLI runtime files and the archive's corresponding files used by the E2E match by SHA-256, saved as
  `final-runtime-check.json`. The temporary target containers were all cleaned; screenshot inspection found no occlusion or state-copy inconsistency.

Both variants stay in `manual-review/pending`, with no manual promotion or CI admission. The historical batch's original FAIL is kept;
its "a data-keeping reinstall shows no old history" expectation is superseded by the semantics the user confirmed this round. Native Windows/Linux
desktop hosts, WSL/Docker product connection methods or the full phone relay chain were not verified; this change does not touch the Host/protocol and
continuous/replayable boundary.
