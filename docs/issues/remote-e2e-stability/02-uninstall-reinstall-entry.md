# Missing Confirmation Entry for Identity Replacement After Uninstall and Reinstall

Status: done

> Historical verification baseline: 2026-09-25. The confirmation-entry fix in this doc is still valuable, but the premise that "a data-preserving reinstall necessarily produces a new identity"
> was superseded by the 2026-10-10 user decision in [Issue 08](08-reinstall-history-visible-in-new-device.md).
> A same-device reinstall now keeps identity and history; only an independent data-environment replacement verifies confirm/cancel/archive. The old batches below do not represent a pass under the new semantics.

## Current Evidence

Business baseline `54ece08f23f79ae54aea1f51e0d941497d627392`. Server batch
`r3-server-20260924033117390-ff1bf4`'s `uninstall` once reported PASS, but its
[run facts](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/uninstall-full05.json) record another path:

1. First installed via the formal wizard, then uninstalled by a double CLI DELETE; run files deleted, config and user-data sentinels preserved.
2. Reconnecting prompted that the identity replacement needs confirmation, matching the [Source Install Identity Boundary](../../architecture/r3-source-server-remote-architecture.md).
3. The settings page's "Reinstall and Connect" was clicked. After 30 seconds the directory panel still existed, the original project button was disabled, with no error explanation.
4. The old test then deleted all connections, created a new SSH connection, got a new installationId, and only then judged PASS.

Step 4 proves a fresh install works, but cannot prove the recovery entry of step 3 works. The old case therefore masked the problem with that entry.

## Test Correction and Pending Verification

`conversation-session-r3-uninstall.test.ts` has been changed to directly wait for that entry to finish installation, select the original directory and restore the session.
On failure it keeps the directory panel and install facts and FAILs directly; it no longer deletes the device, takes another path and reports a pass.

Round 10, `r3-server-20260924063933344-38f7b4`, waited until timeout at wizard step 1, with the remote already having a new installationId.
Further code checking found: the settings page calls `onCreateConnection` without a Profile, which only opens the wizard; what actually submits the connection is the
wizard device card's `onSelectProfile(preferred)`. That round missed selecting the saved route, so the timeout cannot be directly judged a business defect.
That action is now added. Round 11, `r3-server-20260924070140735-f6bd8f`'s
[run facts](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/uninstall-recheck11.json)
confirm both the settings entry and the saved route were clicked, then during link establishment it again prompted "Please confirm the identity replacement in Connection Management".
The remote `current.json` and the new installationId already existed, and the config and user-data sentinels were still preserved; the failure point is restoring the connection,
so it cannot be described as the install not having run at all.

The supplementary evidence batch `r3-server-20260924091134245-eb60d2`, after receiving the identity error again, actually closed the wizard and returned to connection management.
[Run facts](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/uninstall-coverage-next.json)
show the page still marked "Remote Uninstalled", with only "Reinstall and Connect" and "Remove All Connections" visible, and no identity-replacement confirmation entry.
This is consistent with the source code, where the confirmation button sits in the Profile route list and that list is hidden when `installState === "uninstalled"`.
The recovery flow requires identity confirmation, but the designated page has no usable entry; run evidence obtained, product implementation unmodified.

Acceptance should keep the allowlist, preservedPaths,
new installationId and user-data reconciliation of [R3A-UPG-09](../../testing/r3-remote-automation-case-matrix.md), and verify the settings page's recovery action itself works. Business implementation unmodified.

## Root-Cause Fix and Verification (2026-09-25)

This section supersedes the "business implementation unmodified" state during the investigation above. The user has explicitly authorized fixing this issue.

The root cause is in [SourceServerManagementPanel](../../../packages/ui/src/settings/SourceServerManagementPanel.tsx):
the confirmation button only exists on route rows, an uninstalled Source hides routes, and the preferred route is not among the collapsed other routes, so when the Host
has already reported `identity-change-pending` there is still no confirmation entry. The Host's identity protection and atomic-replacement contract themselves need no change.

Now the device card prioritizes showing the confirmation action of the actually pending route, and multiple pending routes are directly visible. All entries reuse the original confirmation
dialog and `management.confirmIdentityChange`; cancel does not change the binding, failure shows the error and keeps the entry, success consumes the snapshot
returned by the Host. The safety boundary is not circumvented by changing `installState`, deleting the old device, auto-accepting the new identity or retrying.

```text
Before: new installationId → Host identity-change-pending → UI hides confirmation → cannot recover
Now: new installationId → device card confirm → user accepts → Host atomic replacement → choose a directory from the new device
```

The regression tests first proved 5 items failing on the original component, with the existing 18 passing; after the fix, multi-route coverage was added, and related UI, Host
directory, connection management and service items total 125 passed. Cancel, in-request disabling, no auto-retry on failure, preferred and non-preferred routes, and
installed/uninstalled all have behavior assertions. Typecheck, E2E typecheck and the architecture check passed; lint has 0 errors.

The real test uses a dedicated test server and a standalone Linux SSH container, business baseline
`54ece08f23f79ae54aea1f51e0d941497d627392` plus this fix. Valid batch
`r3-server-20260925030830182-0375bb`'s `uninstall`, `devicerow` and `uipairwise` all PASS;
the full input manifest SHA-256 is `55c831c21489c120f7a3e82ba8346c389892bade3121890c39d2b8e69263d596`.
`uninstall` verified cancel not changing the original route, the old route archived with old history preserved after confirmation, the new installationId,
the new session, config/user-data preservation, and selecting the original directory from the saved new route. The no-device-deletion case takes the first-connect path.

The same input version passed once more in the fresh containers of `r3-server-20260925031220129-dab784` and
`r3-server-20260925031504324-c14318`, for three full PASSes in total,
taking about 203, 158 and 158 seconds respectively (the first round ran concurrently with an adjacent case).

The first candidate batch `r3-server-20260925030033171-139169` got past identity confirmation, but the E2E's new menu
DOM click did not trigger the Radix menu, and the overall FAIL is kept. After switching to a WebDriver click per the existing SSH helper,
the full batches above passed; no business fallback was added for that test-operation error.

The scope is only the desktop connection-management UI; `SettingsPage`'s `isDesktop` gate keeps the phone replayable path from using
this panel. No protocol, identity persistence, Host/CLI or data-migration rules changed. Rollback only needs reverting this UI fix; it produces no
data-format change needing back-migration, but it would re-expose the original missing-confirmation-entry problem.

## 2026-10-20 New-Baseline Replay

staging `52cd1bc1d3`'s `r3-server-pending-52cd-a-isolated-identity-replacement` completed cancel,
new-identity confirmation and old-route archiving, then failed because the test entered a blank "New Connection" form looking for the retired saved-device card.
`uninstall.json` saved the identity-replacement facts, and the failure video shows a blank connection form. This failure is not a recurrence of this doc's confirmation-entry defect.

The test was changed to reuse `openSSHSourceDirectory`, selecting the new device of the unarchived route from the project form, without refilling the connection
or deleting the old device. `r3-server-pending-52cd-b-{isolated,default}-{uninstall,identity-replacement}`
all four rounds passed 1/1, with no skips or framework retries. The new environment is empty, old history is preserved in the sealed directory, the new session matches the new install identity,
and the original preserved-data reinstall branch also passes; the business implementation stays baseline-unchanged.
