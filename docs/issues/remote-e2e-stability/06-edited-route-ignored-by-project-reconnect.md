# After editing the SSH address, the sidebar in-place reconnect still uses the old route

Status: done

## Expected

The desktop SSH test guide's "device and connection management" requires address and credential edits to take effect on the next connection, with a blank field keeping the original credentials.
The current connection may keep working; the next reconnect from the original project should use the saved Connection Profile.

## Reproduction and evidence

- Business baseline `a13999a28927f629d0c64080a5096cf8b4f23bae`, with a server-side verified-truth build.
- Case `conversation-session-ssh-remote-connection-management.test.ts`, edit scenario.
- Batches `r3-server-20261009183107835-42af65` and `r3-server-20261009221305938-a3e800`
  both failed the `connection-management` assertion on the new route's actual connection count.
- Open the same device's A/B; in settings change the route name, device name, and SSH port to this case's forwarding proxy, leaving the password blank.
  The original project session keeps its original value and the new proxy's connection count is 0, matching "takes effect next time".
- After actively disconnecting the device, reconnect from the original project. The project reacquires a session, but the new proxy's connection count is still 0.
- The settings writes in the raw Desktop log prove the Profile port was updated; the reconnect log still connects to the original port.
  The old port was later even registered as a second Profile. The failing assertion was not relaxed.

## Static localization from the original regression round

`reconnectRemoteWorkspaceHistoryEntry` creates the reconnect target from `sessionEntry.target`.
`loadSourceServerProfileCredentials` only takes the credentials when reading the historically bound Profile, not the Profile's latest
host/port/auth method as the connection target. So the historical Tab snapshot and the Profile can form two different route facts.

Batch `r3-server-20261009223735233-3b63ee` explicitly waited for the old attachment to be released before rerunning, and the new proxy's connection count was still 0, ruling out async button-completion timing. The business implementation is not modified in this task.
The default route and remove-device scenarios are separate; the rest of the management acceptance must not be skipped because of this failure.

## Root-cause fix (2026-10-10)

Fix starting point `1ed4575f887edcc73ee3924ffd6df85d2e60aafe`; the relevant reconnect business code is the same as the original test baseline.
The current real-module probe has reproduced it: after the Profile updates the port, a reconnect from the original project still passes the old port and produces a second Profile;
connecting by Profile from the settings page uses the new port, and a password-only edit is also picked up by the original project's reconnect.

The fix, at the Renderer reconnect-target resolution, reads the full SSH Profile by the original project's historical binding, keeping the directory, Source identity,
original route selection, and Host lifecycle unchanged. The old session only provides compatibility input for Profile-less history; when there is no new credential reference and
the auth configuration is the same, the old credential reference is kept, never reusing a switched-away private-key passphrase. The sibling-reuse initiator credentials and
the same-device recovery order after directory admission failure are preserved.

```text
Save: the Profile (the connection-config authority) is updated, the current online session is not restarted
Reconnect: project identity + path -> the originally bound Profile -> the latest SSH target + credentials -> the original Host connection entry
Success: backfill the new session / target, the original workspace identity unchanged, no old route added
```

Verification results:

- 8 new reconnect-behavior tests: before the fix 6 failed and 2 normal-control passed; after the fix all pass.
  Covering manual/auto recovery, new address/user, private-key switch, legacy credential compatibility, rejection on missing new credentials, original-bound route selection, and sibling credential reuse.
  The original two tests that only tested the credentials helper have been replaced by public reconnect-behavior tests.
- `pnpm test:unit:affected --base 1ed4575f887edcc73ee3924ffd6df85d2e60aafe`：
  371 Vitest files / 4378 cases and 28 Node audits pass; the root full unit-test run was not executed.
- Root typecheck, E2E typecheck, lint, architecture, and fixture checks pass; lint keeps 81 existing warnings.
  Changed-code format and diff checks pass. The design spec's pre-existing table-format and historical branch-name terminology warnings match the baseline,
  and this round's clauses add no new format or terminology problems.
- macOS Electron → standalone Linux SSH container, `R3_CONNECTION_MANAGEMENT_CASE=edit`:
  `desktop-e2e-20261010-route-fix` **1/1 PASS**. The new port received 1 connection, authentication succeeded with the password left blank,
  the A/B project identities were kept, B got a new session; it is still the original Profile, with the device's active Profile count at 1.
  The original "new proxy actual connection count > 0" assertion is kept, with sibling-recovery and no-new-old-route assertions added.
- That run's `connection-management.json`, `test-results.ndjson`, run logs, and
  `build-source-evidence.json` are kept under `.e2e-artifacts`. The build status is `fresh-stable`,
  and the reconnect module source SHA-256 was verified to match the final workspace; see `route-fix-verification.json` for the check results.

This round's full E2E only reran the edit variant; the default-route/remove lifecycle variants keep their original passing records.
The private-key switch is covered by real reconnect-function unit tests, with no separate real-private-key SSH E2E; the native Windows, Linux desktop hosts, and the mobile relay full link were not rerun.
The WSL/Docker/Server reconnect paths, RPC, Host owner, and continuous/replayable boundaries are unchanged; no manual promotion or CI admission was done.
