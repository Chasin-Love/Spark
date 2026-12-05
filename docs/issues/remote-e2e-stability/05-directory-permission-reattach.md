# A directory whose permissions were revoked still reattaches as a usable remote session

Status: done

## Expected

The desktop SSH guide's "single directory failure" requirement: when a directory does not exist, becomes a file, or is inaccessible to the current account, only that project
fails with a directory-unavailable notice; the device and other projects still recover. No automatic directory recreation or history deletion.

## Current evidence

- Business baseline: `a13999a28927f629d0c64080a5096cf8b4f23bae`, server build, standalone Linux SSH target.
- case：`conversation-session-ssh-remote-directory-resilience.test.ts`，`R3_DIRECTORY_FAILURE_CASE=denied`。
- Batch: `r3-server-20261009170002590-cabde7`, task `directory-denied`.
- Steps: open A/B/C on the same device, save real A/B conversations; switch back to B and disconnect actively; change A's permissions to `000`; reconnect B.
- Result: B/C recovered, but A's `remoteSessionId` was still non-empty instead of staying disconnected as "directory unavailable".
  The original assertion failed while verifying A unavailable; the assertion was not relaxed.
- Static basis: `prepareRemoteWorkspaceIdentity` only calls the remote `FileService.stat` and checks the type is directory.
  On Linux, a successful stat of the directory itself does not prove the current account can traverse or read its contents, so this check cannot cover a leaf directory
  whose permissions were revoked.

## Run identity re-check (2026-10-10)

- Batch `r3-server-20261009221305938-a3e800`, task `directory-denied`.
- `directory-resilience.json` records the SSH user UID as 1000, and the Core `/proc/<pid>/status` real / effective /
  saved / filesystem UIDs are all 1000; not running as root.
- For the same SSH user, `test -r` / `test -x` on A is `INACCESSIBLE` and `ls` is `READ_DENIED`.
- After reconnecting B, A's `remoteSessionId` was still non-empty, and a rerun on a second independent target showed the same behavior.
  B kept its original activation path, and A was not isolated in a directory-unavailable state. The actual denials and the session reattach are recorded in the same
  case's artifacts, ruling out a misjudgment from test-account privilege.

## Pending items from the original regression round

A business fix needs to check the relationship between directory accessibility and the recovery gate; a directory's own `stat` success alone cannot count as usable.
This task does not modify the business logic. The failing assertion is kept as-is, and the same independent failure case can re-verify later.

This round only recorded as required, without modifying business logic. Permission restoration was done by the case's finally; all faults occurred in
that case's independent target.

## Root-cause fix (2026-10-10)

The sections above keep the evidence from the original regression batch. The fix is based on `5516284630ccff3552f37466266de270af661188`,
whose relevant business code is identical to the original test baseline.

The Host's `prepareRemoteWorkspaceIdentity` now uses the existing remote `FileService.readdir` to read `directory/.`.
Readable directory metadata does not mean the directory contents are accessible; the trailing `/.` additionally requires the target directory to be traversable, avoiding a read-only
`0400` empty directory passing a plain `readdir(directory)`. The identity is bound only when the check succeeds, and the check path does not change the original project identity.
Errors keep mapping to the original directory-unavailable error, failing only that project; no new RPC, no Server update required, no directory writability required.

Regression covers manual/auto recovery under real `000`, `0400`, `0100` permissions, isolation of other projects on the same device, retry after restoring permissions,
and a `0500` directory that is readable and traversable but not writable. Before the fix, 6 permission-recovery assertions failed; after the fix, 32 targeted unit tests pass,
including protection for real File RPC and late results after cancellation.

Final verification:

- `pnpm test:unit:affected --base 5516284630ccff3552f37466266de270af661188`: 405 Vitest files, 4911 cases, and 28 Node audits passed.
- Root typecheck, E2E typecheck, lint, architecture check, fixture check, and changed-file format check pass; lint keeps 81 existing warnings.
- macOS Electron → standalone Linux SSH container, `R3_DIRECTORY_FAILURE_CASE=denied`:
  `desktop-e2e-20261010-directory-fix-denied-serial` 1/1 passed. Non-root UID 1000 genuinely cannot read/traverse A;
  A is kept with an empty session, B/C get new sessions; the directory-unavailable notice, in-place retry after restoring permissions, continuing the original task, and sentinel retention all pass.
  `directory-resilience.json`, screenshots, run logs, and source/build digests are saved under that run's `.e2e-artifacts`.
- The earlier round `desktop-e2e-20261010-directory-fix-denied`, run in parallel with the affected unit tests, timed out waiting for Server ready on first install,
  never reaching the permission fault; the logs also record a local `ps` startup timeout. The failure evidence is kept; after the unit tests finished, the same fixed build
  with a fresh HOME and a new SSH target passed on a standalone rerun, and the first round was neither recorded as passed nor deleted.
- The first round's build is recorded as `fresh-stable`; the standalone rerun reused the build, recorded as `unverified-reused-build`.
  All 5286 artifact digests of both rounds were additionally cross-verified as identical, and the first round's admission module source digests match the current fix files;
  the verification result is saved as the rerun artifact's `source-reuse-verification.json`, without rewriting the original build state.

This round's full E2E only reran the failed permission variant; the delete/becomes-file variants are covered by the original full E2E records and this round's real filesystem/RPC unit-test comparison.
Native Windows, the full mobile relay chain, and Linux desktop hosts were not re-verified; no manual promotion or CI admission was done.
