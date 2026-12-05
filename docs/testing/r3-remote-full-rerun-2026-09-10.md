# R3 remote connection full rerun record (2026-09-10 ~ 09-11)

> Background: after the R3 merge the code changed a lot, so the remote connection e2e was rerun in full (49 cases: standard 37 + special 10 + soak 2).
> Principle: **environment-type false failures must be fixed and eliminated, real product defects must not be hidden, and likewise product defects must not be misattributed to test defects.**
> For detailed evidence per round see `.e2e-artifacts/r3-rerun-20260910/ANALYSIS.md` (§1-§61; this document is its sanitized summary).

## How it was run

- Unified runner (`run.mjs`): each case gets its own container and its own home; a FAIL is automatically rerun once; on failure the container and home are kept (docker stop preserves the filesystem scene), on success they are cleaned up
- Self-healing controller (`recover-all.sh`): idempotent queue polling, completion check = the console `[rec] <case> exit=` marker (note: `exit=` is the runner process exit code and is always 0, **the PASS/FAIL criterion must read the status in results.json**, a trap that once made the deleter misjudge, see the addendum in §54)
- Environment gate (mem_gate, corrected 0911 version): a new case starts only when the memory pressure level = normal and the reclaimable headroom ≥ 3000MB (swap used is a monotonically non-decreasing cold-page counter, only logged and not used as a gate, §44); 5 memory killer events happened during the test (§43/§44), and the controller can resume from the breakpoint
- All credentials are injected through environment variables; passwords are redacted (redactText/redactDir); this document contains no key material

## Result summary (historical final state, fully closed at 0911 12:48)

| Batch                               | Total  | PASS   | FAIL                       | BLOCKED |
| ----------------------------------- | ------ | ------ | -------------------------- | ------- |
| standard (single-container replay)  | 37     | 34     | 3                          | 0       |
| special (docker/live/systemd/mobile) | 10     | 7      | 3 (incl. 1 counted as BLOCKED) | 1       |
| soak(reconnect/dual)                | 2      | 2      | 0                          | 0       |
| **Total**                           | **49** | **43** | **6** (of which 1 is really BLOCKED) | **1**   |

> FAIL 6: r3-install-faults / r3-live-bigmodel-team (=BLOCKED) / r3-provisioning-gui / r3-settings-scopes / r3-terminal / ssh-remote-project-conversation-scope. The historical final state is kept; after review, 2 are concluded as product defects, 2 as test defects (r3-install-faults, ssh-remote-project-conversation-scope, both later rerun PASS), 1 is a product suspicion (terminal), and 1 is an expired environment material (BLOCKED).

The soak batch is closed: soak-reconnect 50 rounds all green; soak-dual 56 rounds (the 5-minute final round) all green: desktop/phone two-way echo incremental reconciliation had 0 missing, 18 network-recovery rounds all passed, no leaks. **Zero defects on the product side, and every root cause was a test code defect** (DOM virtualization reconciliation mode fixed, §55).

## FAIL root cause classification

### 1. Product defects (concluded, kept as FAIL and filed)

| case                                  | Defect                                                                                            | Evidence                                | Analysis section |
| ------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------- | ------- |
| r3-provisioning-gui                   | Disconnecting mid-sync did not reject the old RPC, and the Provisioning lane blocked the reconnect attachment; fixed, full rerun PASS at 0911 16:15 | Real connection probe and GUI rerun, see the fix record below | §19/§25 |
| r3-settings-scopes                    | Creating an agent with scope "用户" (User) wrote the file to the remote home (ownership ambiguity / wrong write) | The kept container proves the file is on the remote | §42     |

> Later status: the original defect of `r3-settings-scopes` stands; after the 2026-09-11 fix the GUI regression PASSED, see the review record at the end of this document. The table above and the 49-case summary keep the historical basis.

### 2. Product defects (suspected, issue filed for investigation, kept as FAIL)

| case                     | Suspicion                                                                                                                                                                                                  | Analysis section |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| r3-terminal              | The remote terminal PTY data stream is intermittently interrupted (output had zero data for 45s / input echo failed entirely for 32s, one kind in each of the two rounds); the SSH layer is ruled out; suspect commits 6a1de7485c / 9b56031ac2 / 13c82d12e1                                                                     | §57         |
| r3-uninstall (guidance part)   | After uninstall the wizard error guidance says "请在连接管理确认身份换代" (Please confirm the identity generation change in connection management), but connection management actually only has the "重新安装并连接" (reinstall and connect) entry: **the guidance text does not match the actual entry**                                                                                          | §56         |
| r3-uninstall (silent reconnect group) | After uninstall all three UI reconnect paths lock up silently: ① the first-connect identity generation error guidance is invalid ② the device row attach is silent (§52) ③ after clicking "重新安装并连接" (reinstall and connect) a directory quick-pick panel pops up, its entries are always disabled, and the main side takes zero connection actions for 10min (§58 evidence: main process blank 12:05:40-12:15:52) | §52/§53/§58 |

### 3. BLOCKED (expired environment material, not a product problem)

| case                  | Cause              | Handling                                  |
| --------------------- | ----------------- | ------------------------------------- |
| r3-live-bigmodel-team | live credential material expired | Log in to BigModel again in the local app, then rerun |

### 4. Test defects (fixed, all closed with PASS)

| case                          | Original defect                                                                                                                                                         | Fix                                                                                            | Status                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------- |
| r3-install-faults             | The fault corrupted the x64 package but the target is ARM64; B's online reused session did not enter validation                                                                                                                 | Pick the package per target architecture, restore in finally; B explicitly disconnects and switches back to a local draft                                      | **PASS (rerun 0911 14:43)** |
| ssh-remote-project-conversation-scope | The first conversation connection missed the install confirmation embedded in the wizard; the original log timed out before the project scenario ran, so the §26/§40 product attribution was withdrawn | Call the shared waitForSSHDirectoryStep first, then keep the original conversation/project isolation assertions | **PASS (rerun 0911 16:32)** |
| r3-uninstall (business assertion part)    | A fresh container has no first install → the if branch is never entered; the identity generation contract did not follow the product flow; the seven-step case hits the directory quick-pick panel (a silent product defect)                                                                              | Eight-step version: first install → uninstall reconciliation → silent evidence sampling → remove all connections → fresh first connect and reinstall → installationId assertion       | **PASS (round 36)**        |
| r3-subagent                   | agent process cwd filter basis (cwd is actually the daemon home /home/dev, proven by the §59 evidence)                                                                    | The assertion changed to an args-match existence basis (≥1 ≤2), and cwd is left as a facts observation                                             | **PASS (round 37)**        |
| r3-ui-pairwise                | The same install confirmation hang as §32 (the boundary catch swallowed the error)                                                                                          | Insert waitForSSHDirectoryStep before waitForSSHConversation                                             | **PASS (round 38)**        |
| ssh-remote-provisioning-ready | The same as §32 (the 90s waitUntil only recognizes ConfirmDialog and misses the inline button) + §60: the model-selection contract was removed as a whole by provider-refactor-m2 (b10e5e5d80), and both local and remote now land in provider_config.json | Insert waitForSSHDirectoryStep after submit; the remote + local reconciliation changed to provider_config existence (the content contains credentials, redacted and not read) | **PASS (round 42)**        |

## Test-side takeaways (methodology)

1. **spec validation**: esbuild single-file transpile does not validate cross-module exports (waitForWorkspaceApp incident, addendum to §56); you must run `tsc --noEmit --ignoreConfig` + grep `TS2305|TS2724|does not provide`
2. **wdio loader timing**: the worker reads spec/helper at startup, so a change made after the process started reads the old version: after changing a spec you must confirm the next wdio start time is later than the time it was written to disk (recorded in §55)
3. **DOM virtualization reconciliation**: the full end-of-run reconciliation necessarily fails at high round counts; per-round incremental reconciliation (marking that the message just sent must be at the bottom of the window) + wait-style echo (tolerating network-loss round remounts) is the correct pattern (§55)
4. **Controller exit= trap**: the exit value of the completion marker is the runner process code, always 0, and PASS/FAIL must be judged by reading results.json (addendum to §54)
5. **Deleter pattern**: wait for `[rec] <case> exit=` (until grep -q, do not compare counts with `grep -c`: with zero matches zsh's `$()` captures two lines and the integer comparison loops forever) → sleep 5 → read the results.json status → delete the marker only on FAIL → controller reschedules; leave PASS alone; delete the marker with a **full rewrite** (open w + replace, same path and same inode, so tail monitoring does not lose it; in-place single-byte writes with r+ seek proved unreliable in tests, addendum to §59)
6. **Keep the FAIL scene**: wdio.conf `onComplete` used to delete the case home unconditionally, and was changed to keep it when `exitCode!==0 && SPARK_E2E_KEEP_HOME_ON_FAIL=1` (§47)
7. **ssh2 noise**: a REQUEST_FAILURE right after a keepalive ping is sshd rejecting a global request, which is harmless and must not be misjudged as a connection failure (§57)

## Environment-side fix history (false failure elimination)

- mem_gate: polling pauses when swap > 7500MB, which eliminated the chain of memory killer kills (5 times, §43/§44)
- docker exec -i sends the CLI uninstall confirmation (stdin in chunks, the SSSH exec channel swallows early-arriving chunks, §51)
- Container x64 emulation starts slowly → the probe/install wait windows were widened; the test directory moved to adapt to a noexec environment (the three install-environment cases)
- Failures in high-swap periods (19:0x/01:5x) were all rerun and verified, and are not used as a basis for classification

## Product defect issue list (filing suggestions)

1. Silent remote entry must be verified separately by root cause: §19 confirmed and fixed it as the low-level RPC not being closed out, which blocked the Provisioning publish barrier; it can no longer be attributed to openRemoteConversationWorkspace. The §26/§40 product filing is withdrawn: the project scenario was in fact never reached, and after the first-install confirmation test was fixed the full rerun PASSED. §52 and §53 keep their own evidence and are not merged by root cause because the UI symptoms look alike.
2. Group of silent UI reconnect path failures after uninstall: §56 (guidance text does not match the entry) + §58 (zero connection actions after clicking "重新安装并连接" (reinstall and connect), 10min blank main-side evidence)
3. Withdraw the filing of the install fault silent hang: §35 was disproved by the original success log, see the review below
4. scope ownership wrong write: §42 (the "用户" (User) scope wrote to the remote home)
5. Remote terminal PTY data stream intermittent interruption: §57 (suspected, with the list of suspect commits)

## r3-install-faults review and test fix (2026-09-11)

Conclusion: the original "install failure silent hang" was a misjudgment. The spec hardcodes corrupting the linux-x64 package, but the runner uses a linux/arm64 container; run.log:6081 records an intact uploaded ARM64 package, 8953 records remote-connected, 9239 records workspace-context-bound, and only 9413 is dialog-gone. df13428b is device B, the control installed before the fault, not a half-registered device left over from the failure; an exception in a telemetry batch cannot replace the connection result.

The corrected contract is in the BLD-04/06 addendum of `r3-remote-automation-case-matrix.md`: pick the package per remote architecture, restore in finally after injection, and keep the strict failure and install reconciliation assertions. A new real run found that B is still online after its first install, so it reuses the session and skips package validation; the test now adds the precondition of disconnecting through the device menu and waiting for the same identity to go offline. After the disconnect it explicitly switches back to the local draft. **Full GUI E2E PASS 2026-09-11 14:42:13-14:43:49 (Beijing time)**, test body 66.984s, and the historical 49-case result keeps its original record.

Verification: the new fixture regression and real resolver unit tests passed 14/14; the currently modified focused TypeScript check, architecture:check (0 violation), oxfmt and lint (0 errors; 59 existing warnings) passed. `pnpm typecheck` and `pnpm --filter @spark/desktop typecheck:e2e` were run but blocked by 7 existing ProviderAccessConfig/nullability type errors in `r3-docker-transport.test.ts:72-74` and `r3-live-zapi.test.ts:61-64`; this change does not modify those two files.

Full new evidence: result.json, test-results.ndjson (last entry passed=true), install-faults.json and install-cancel.json under `packages/desktop/.e2e-artifacts/r3-install-faults-fix-final-20260911/cases/r3-install-faults/`. All four A faults are error/none/null; the B fault clearly errors and the SHA is unchanged; after cancel it is none/null; all Host reconciliations show a single Local Host. The install SHA after the last package restore matches the corresponding A descriptor, and the project opened successfully.

Verification scope: macOS arm64 Desktop → two Linux arm64 containers; x64/Darwin package selection normalization is covered by unit tests, and real GUI verification on those platforms is not claimed. Verification is based on the current workspace (including existing E2E helper changes). This change only fixes tests and docs, and does not change the product remote/session state logic.

## r3-settings-scopes fix and regression (2026-09-11)

The original §42 was a real product defect: after Subagents selected User, it still inherited the path/identity of the active remote workspace,
which made the user config be written to the remote home. The fix pins the base Host service of the ordinary User at the Subagents scope target,
and plugin initialization uses only the available local workspace; saving User refreshes the existing
subagent context of the same service authority, avoiding a missed local cache refresh when the remote is active or there is no workspace, and protecting remote loads still in progress during a switch.
Remote Workspace and explicit Source User keep using their own services. Model Provider provisioning, Host
topology and the desktop continuous / mobile replayable chains are unchanged.

The test first observed 4 related failures and then verified the fix; the newly added refresh race also first got a failing assertion. The final related unit tests
passed 107/107, including User/remote same-path scope, offline and no local workspace, explicit Source injection and
cross-authority cache isolation. The E2E now selects the same-named workspace by identity and checks files on both local and remote; the
default of a remote conversation is the workspace, and the wrong basis of "pick the last default to pose as the remote User" was removed.
The GUI entry of explicit Source User and the reads and writes of other settings sections are not counted in this pass scope.

**Final real GUI E2E PASS: 2026-09-11 15:18:44-15:20:34 (Beijing time)**.
Independent home / Linux arm64 container, macOS arm64 Desktop rebuilt; the User file exists locally, the
same-named file on the remote is empty, the conversation file is only in the remote backing workspace, the project file is only in the remote project,
the local user/project have no same-named file of the remote project, and the window Host reconciliation is unchanged. The first fix build also PASSED;
the final round covered the version after the cached code converged.

Verification: `pnpm architecture:check --changed` 0 violation; `pnpm lint` 0 errors, 59 existing warnings;
oxfmt and diff check on the changed files passed; `pnpm exec tsc -b packages/ui` and this case's focused E2E type check passed.
`pnpm typecheck` and Desktop `typecheck:e2e` were both run, and are still blocked by the existing `r3-docker-transport.test.ts:72-74`
and `r3-live-zapi.test.ts:61-64`, 7 ProviderAccessConfig/nullability errors in total; this change did not touch those two files.

Final evidence: `packages/desktop/.e2e-artifacts/r3-settings-scopes-fix-final-20260911/`, containing
`verification.md`, the check logs, `result.json` and `settings-scopes.json` of `cases/r3-settings-scopes/`,
and `test-results.ndjson`. The original failed container and historical report were not overwritten. Windows/Linux Desktop, the phone
and all theme combinations were not actually run; this UI change involves no style or copy, and the other platforms keep consuming the existing service injection.

## r3-provisioning-gui root cause fix and rerun (2026-09-11)

Conclusion: the original product defect stands, and after the fix the full GUI E2E PASSED. The root cause is in the physical connection lifecycle of `ServerRemoteConnection`: only closing the socket/agent did not dispose the ChannelClient, so a disconnect mid-sync left the old RPC pending forever, the Main Environment lane could not finish, and later connections were blocked by the initialSync publish barrier; this case never reached openRemoteConversationWorkspace.

The fix makes the connection own the RPC client and protocol uniformly, releasing them idempotently on active disconnect, socket close/error and handshake failure, reusing the existing sync failure closeout and the back-online sync flow; no delay or retry is added, and the first-sync barrier is not bypassed. For the spec see "Physical connection close and sync request closeout" (物理连接关闭与同步请求收口) in `../remote/provider-provisioning.md`.

The tests disproved first and fixed afterwards: 4 new real network regressions (WebSocket/Duplex × active disconnect/peer close) all failed before the fix and all passed after; they also cover a new Environment sync while the old response has not returned, a late response, repeated release and a call after close. Connection, Source auto-recovery, Main attachment, phone shared-host/relay and low-level RPC related tests total 179 passed.

The first full GUI run passed project/conversation recovery and the latest config sync, and then exposed a test precondition defect hidden by the old fault: B-05 created the draft only after task A's Composer had switched to a temporary Provider, and then deleted that Provider, which invalidated A's resume selection. In the evidence round the provider/model/thought of `resumedModelConfig` were empty. The test now creates the B-05 draft first and then switches the model, and finally verifies explicitly that A still holds the original model and thinking level. The delete-complete criterion is also limited to the provider navigation: a name remaining elsewhere on the page cannot overturn a delete RPC and remote file reconciliation that already succeeded. All business assertions are kept.

**Full GUI PASS 2026-09-11 16:14:13-16:15:45 (Beijing time)**. facts: initialContainsSeeded, onlineSave, b05ExistingAgentRefresh, deletePropagated, offlineEditsNotSyncedWhileOffline, afterReconnectHasBothOfflineEdits all passed; project/conversation both recovered with different sessions, the original task selection was lifecycle model/disabled, and the resume send completed successfully. Evidence: `packages/desktop/.e2e-artifacts/r3-provisioning-fix-verified-20260911/cases/r3-provisioning-gui/`. The first fix verification rebuilt the current Desktop source, and later E2E-only adjustments reused the same build; the historical failure artifacts are kept in a separate directory, and the original 49-case results.json was not overwritten.

Verification: focused type checks of Host/Main and the new lifecycle tests passed; Lint 0 errors (59 original warnings), architecture 0 violations. `pnpm typecheck` and `pnpm --filter @spark/desktop typecheck:e2e` were run and are still blocked by the original 7 type errors in r3-docker-transport:72-74 and r3-live-zapi:61-64. It was not rerun on a real Windows/WSL machine; the phone boundary is covered by focused shared-host/relay tests, and the phone GUI was not run.

Automatic recovery supplementary test: `r3-transport-loss` PASSED on the same fix build, covering the A/B same-group session generation change after a disconnect during a run, the remote task continuing, and a permission-blocked run completing after recovery across the disconnect with the sentinel executed only once. The permissionDialogId samples before and after in this case were both null, so request ID continuity cannot be proven from it. Evidence: `packages/desktop/.e2e-artifacts/r3-provisioning-fix-verified-20260911/cases/r3-transport-loss/`.

## ssh-remote-project-conversation-scope review and test fix (2026-09-11)

Conclusion: withdraw the product finding of §26/§40 that "clicking the conversation entry from a project is silent". The failure stacks of all four original run logs stop at line 55 of the unmodified spec, the initial conversation first connection; the project and the task + are at lines 64-74 later, not yet executed. All 1201 polls of the last round were `dialogOpen=true`, the opposite of the `false` described in §40; an empty project history cannot prove that the project bind lost history.

The test's `waitForRemoteConversationTab` handled only the old ConfirmDialog and missed the "安装并继续" (install and continue) button embedded in the SSH wizard. First the original polling script from the historical logs was run against the current real connection step component: the confirm button was not clicked, and the state stayed dialogOpen=true/tabs=[]; the shared helper can click on both Chinese and English labels, and the isolated probe passed 3/3. The fix calls the existing `waitForSSHDirectoryStep` after `connectSSHConversation` submits, handling the install/boundary confirmation, and then runs the original conversation identity/session/activation assertions; the independent project/conversation session or single Host contract was not loosened, and no product code was changed.

**Full GUI E2E PASS 2026-09-11 16:31:12-16:32:14 (Beijing time)**, test body 26.505s, no retries. A fresh Linux arm64 container and independent home, with Desktop rebuilt from the workspace based on `9267b534287a1248a32dfb03feeea0e9d3cf9fff`. run.log:4324 records the embedded install button and 7600 records the wizard closing; then the project and the new conversation attachment each completed bind, and the assertions of the original independent remoteSessionId, the currently active tab and an unchanged Window Host all passed.

The new evidence is in verification.md of `packages/desktop/.e2e-artifacts/r3-project-conversation-fix-20260911/` and result.json, test-results.ndjson and run.log under `cases/ssh-remote-project-conversation-scope/`. The original failure logs, container and 49-case results.json are kept. The historical app bundle was cleaned up and the manifest did not record the SHA, so this pass proves only the current workspace above; the historical failure stage was checked against the kept original script and stacks.

Verification: fixture check, focused E2E type check, oxfmt, architecture (0 violation) and lint (0 errors, 59 existing warnings) passed. `pnpm typecheck` and Desktop `typecheck:e2e` were run and are still blocked by the unchanged 7 existing type errors in r3-docker-transport:72-74 and r3-live-zapi:61-64. Windows/Linux Desktop and the phone GUI were not run; this change only fixes the test precondition, and the product implementation of desktop-continuous and phone shared-host/replayable is unchanged.
