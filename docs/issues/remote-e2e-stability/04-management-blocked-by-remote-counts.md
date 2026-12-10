# Device Management Page Cannot Show Existing Devices or the Disconnect Entry While a Remote RPC Is Stalled

Status: fixed; real SSH E2E verified (2026-09-26)

## Expected vs Actual

While a remote request has not returned, the user still needs to manually disconnect via the saved device record.
On the current branch, entering the 「远程连接」 (Remote Connections) settings page shows only connection preferences and the new-connection button; the existing device list is empty and existing Sources cannot be disconnected.

This problem blocks R3A-PRV-13's real "disconnect while sync has not returned" acceptance; releasing the withheld response before clicking disconnect, or bypassing the UI to call an internal command, cannot be judged as passing that path.

## Actual Evidence

- Business baseline: `54ece08f23f79ae54aea1f51e0d941497d627392`, business implementation unmodified.
- Batch: `r3-server-20260924172343371-384821`, test source manifest `0fa28903814184a7dedf86882691a963d75096178722f4369add693a7f858462`.
- The Source really deleted the specified Provider; the Desktop product's SSH response was withheld by the proxy at 11772 bytes, while the model replay tunnel and control probes used independent direct connections.
- Main's sync result count was 7 before and after the commit, having not received this result yet; the original remoteSessionId was still bound.
- After opening device management, the saved device's 「断开」 (Disconnect) entry was not found within 30 seconds; the test failed.
- The [video frame about 20 seconds before the failure](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-management-stalled.png) shows the device area empty. That frame precedes the cleanup action and is not the empty state after `clearAppData`.
- The [original video](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-failure-smoke-01.webm) and the [controlled injection facts](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-failure-smoke-01-facts.json) preserve the failure process.
- The independent batch `r3-server-20260924181553216-617c6a` (test manifest `dd76d5be828b2dc4014c4fafc7b4c44630a963ecb1ad7b02ffeb7068d634964b`) first proved existing devices and the disconnect button work on a healthy chain. Then 17200 bytes were withheld and Main's result count stayed 18; it failed again after 31.247 seconds. The failure scene confirmed the local Source record still existed while the page had only connection preferences and new connection left.
- The [healthy-chain page](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-management-before-hold.png) and the [page after stalling](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-management-pending-failure.png) were both captured by the case directly before cleanup; the [complete facts](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/provisioning-failure-smoke-03-facts.json) also prove the PRV-12 write failure only warned, and the local success feedback, connection retention and post-recovery re-save all completed.

## Code Location

1. `packages/desktop/src/host/sourceServerManagementService.ts:getSnapshot` first reads the local directory, then waits on `readMigrationCounts`, and only afterwards returns the whole snapshot.
2. `readMigrationCounts` waits on two remote RPCs, `getFailedPathCount()` and `getAbandonedPathCount()`, for online Sources; this read has no independent deadline or degraded result.
3. `packages/ui/src/hooks/useSourceServerManagementSnapshot.ts`'s initial snapshot is null, showing data only after the whole `getSnapshot()` completes.
4. `SourceServerManagementPanel`'s existing devices and disconnect buttons are generated from the snapshot, so they are blocked together with the migration statistics' unfinished requests.

The call chain above matches the observed empty list; the current run had only one Source, and the impact range with multiple Sources is not yet verified.

## Fix Boundary and Acceptance

The local directory and connection state should stay readable, and unavailable remote migration statistics should not block manual disconnect. The statistics state needs to explicitly express that no data was obtained, and must not fake zeros.
After the fix, rerun the controlled-withholding case keeping the precondition that the Source is committed and Main has not received the result, then disconnect through the real UI and verify old RPC release, offline modification and the latest config after reconnect.

## Root-cause Fix and Verification (2026-09-26)

After the user explicitly authorized the root-cause fix, `getSnapshot()`'s wait on remote statistics was removed. The Host management service first returns
a consistent snapshot of the local Directory and Manager; the [statistics projection](../../../packages/desktop/src/host/sourceServerMigrationCounts.ts)
reads counts independently per current physical connection, and `loading` / `unavailable` / `requires-connection` all carry no faked zero values.
Only `available` contains schema-validated real counts, and the top-level totals only aggregate these known items.

```text
Directory / Manager → local consistent snapshot → device list and disconnect button
current connection's statistics RPC → completes independently → check connection and projection still valid → generation / directory event → fill in statistics
```

At most one statistics request group per connection is in flight; one failing still waits for the group's other item to settle. In-flight invalidations merge into one subsequent read,
so pending requests do not accumulate across consecutive directory events. Old results after re-generation, deletion or dispose are not published; directory changes and migration
retries/abandons invalidate the counts. Explicitly entering or refreshing the page requests updated statistics, while event-triggered refreshes only read the existing projection, avoiding
feedback polling. The optional request parameter and return status are strictly validated in the shared contract.

The fix does not change Provider apply, identity persistence, the remote Server/Agent protocol or desktop continuous /
mobile replayable routing. The statistics projection exists only in Host memory, adding no persistence format or migration; a rollback must revert the Host implementation, the shared
management contract and the UI hook together, and would restore the original remote-statistics blocking risk.

Verification evidence:

- The valid-UUID fixture ran against the old management service and all 4 regressions failed; after the fix, the related 10 test files, 121 tests pass.
  Coverage: a slow Source not blocking another Source, manual disconnect, read merging, error states, explicit refresh, in-flight refresh merging,
  connection re-generation, Source removal, dispose and late results. Earlier failures caused by the invalid-UUID fixture do not count as root-cause evidence.
- Type checks, E2E type checks and architecture checks pass; lint has 0 errors and 65 pre-existing warnings.
- The final version ran with business baseline `362a5dd23304d1aed78d8e961bc12e3205123909` plus the fix patch; the input manifest
  SHA-256 is `bd8b2ccd0a86748a035cb2c7794df41ce3d25512c616035141158c529aa9c22c`.
  Batches `r3-server-20260926013327721-60bf25`, `r3-server-20260926014117100-b67658`,
  `r3-server-20260926014430621-fefb7b`'s `provisioning` all PASS, taking about 215, 187 and 184 seconds respectively.
  The first batch also verified `devicerow` and `uninstall`, both PASS.
- All three rounds confirmed the Source committed, Main's result count unchanged and the proxy still withholding about 17 KB of response; then a manual disconnect
  through the original UI. The original cases did not change assertions or release the withheld response early; offline modifications not being pushed, two modifications synced on reconnect, A/B workspace
  recovery and PRV-12 write-failure recovery all completed.

The real E2E covers one Source's two workspaces; multi-Source mutual isolation is proven by unit tests of the real management service.
After a logical disconnect the proxy may still forward previously buffered encrypted SSH bytes, so it cannot be described as "all transmitted bytes are dropped";
the old RPC rejection lifecycle contract is covered separately by the real-connection tests of `serverRemoteConnectionLifecycle.test.ts`.
This fix does not claim other business problems or native-editor platform coverage are complete.
