# Connection Wizard Case Misused the Project Creation Entry

Status: done

## Cause and Fix

Under business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, creating in the project area goes through `ProjectConnection`
which only picks a Host, then enters `RemoteProjectPicker`. The settings page's "new connection" is the standalone wizard that keeps the three-screen directory steps.
The old `boundary` case connected through the shared project entry but kept waiting for the old wizard's `remote-boundary-hint`, so it falsely reported the hint as missing.

The recordings of batches `r3-server-20261011101534847-c8a52a` and `r3-server-20261011102656782-52518d` both show
the "add remote project" list, not the directory page this case verifies. The fix makes the wizard case explicitly choose the settings entry and continue along the real
directory selection, project save and in-project new-task flow; ordinary SSH business cases keep the project entry.

## Re-verification and Boundaries

- The regression test first proved the old helper ignored the entry choice and still took the project path; it passes after the fix.
- `r3-server-20261011104332183-3a0c00`'s `boundary-ack.json` actually records the first-run explainer text, project A identity,
  `secondProjectHintAbsent=true`; the onboarding version stays at 2.
- The originally missing hint was not a business defect of the settings connection wizard. Whether the new project path should also carry the same explainer is a separate product discussion;
  this round does not change business behavior or delete the hint assertion based on the old case's entry mistake.
- The full case still FAILs: the saved connection lacks credentials after a cold restart, see [issue 11](11-ssh-credential-missing-after-restart.md).
  Do not describe the first half passing as the whole case PASSing.
