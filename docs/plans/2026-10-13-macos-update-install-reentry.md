# Auto-update install quit-reentry fix plan

**Goal:** From `v3.15.2`, fix the hang caused by duplicate installs during native quit, while keeping failure-retry capability.

**Architecture:** the main updater solely holds the install lifecycle flag. It reuses the existing install command, error handling, and Host/Agent quit barrier, adding no timers or new state copies.

**Tech Stack:** TypeScript、Vitest、Electron、electron-updater、Playwright。

## Execution steps

1. Update `docs/desktop/auto-update-superseded-ready-package.md` to pin down successful install handoff, failure retry, and multi-client boundaries.
2. In `packages/desktop/test/autoUpdaterReadyState.test.ts`, first add macOS/Linux async-quit, duplicate-command, and sync/async install-failure retry cases; run them and confirm the old implementation fails.
3. Add `packages/desktop/scripts/auto-update-install-reentry-smoke.mjs`, using an isolated Electron process to click the renderer IPC install entry, run the real MacUpdater's async staging / quit callback, and record install count and quit status; confirm the old implementation cannot pass.
4. Modify `packages/desktop/src/main/autoUpdater.ts`: a successful call keeps the flag, a sync throw or a valid failure clears it, and failures keep flowing into the existing error handling; add a Chinese root-cause comment.
5. Run targeted unit tests, Electron smoke, `pnpm architecture:check --changed`, `pnpm typecheck`, `pnpm lint`, and changed-file format/open-source checks; record actual results and the signed-release-package verification limits.
6. Review the diff and commit as a Conventional Commit; this task does not push or create an MR.

## Verification record

- Old implementation: the macOS/Linux quit-allow unit test failed; Electron smoke observed `before-quit` being blocked and install preparation called repeatedly.
- After the fix: 93 targeted unit tests passed across updater state, Linux four-package downloads, forced update, app menu, and renderer message entries; Electron smoke recorded the order prepare, install entry, native staging, native install, quit, with exactly one install call and exit code 0.
- `pnpm typecheck`, `pnpm lint`, architecture check, and changed-file format/competitor-word checks passed. Lint has 68 pre-existing warnings.
- The first `SPARK_PRE_PUSH_BASE=v3.15.2 pnpm verify:pre-push` expanded related tests to 2077 files: 19808 passed, 3 failed, 13 skipped. The failures belong to provider build and runtime update integration, missing CUA's `broker/helperConstants` / `broker/server` modules; the local desktop/services dependency link pointed at an old workspace directory that does not provide those entries. The failing files are unchanged relative to the tag, and rerunning the provider build cases alone reproduced the same missing-module error.
- While preparing the MR, the installed CUA package's manifest was verified to match the pinned producer commit, and only the wrong local dependency link was restored; the producer pin and the repo dependency declarations did not change. The 3 failing cases above all passed on an independent rerun, and the full gate reruns normally at push time.
- Electron smoke replaces the native installer, so ShipIt file replacement and restart with a signed release package still await pre-release verification; the full product flows on phone and Windows were not rerun. This change does not touch their communication or quit-preparation implementation.

## MR 2906: CR-01 fix boundary

- Original review commit: `95ed60e166abd70b4d0318d55ff3bba07df8240a`. The reviewer graph's sourceCommit / graphCommit match that commit; affected files are the updater source, ready-state unit tests, and Electron smoke. impactedNodes / relatedTests are empty, and the three testGaps are candidate gaps to be verified against real tests.
- Cause: a background newer-version download failure unconditionally released the install flag while the old install call was still waiting on the quit-preparation Promise; a repeated IPC or quit event could then create another install call.
- Fix: main's single phase state holds the install lifecycle. The `preparing` phase is not released by generic errors; once preparation completes, the original call re-checks the original package against the current target and closes out itself; the `installing` phase is not released by background download failures. A valid install failure still allows retry.
- Scope: `autoUpdater.ts`, `autoUpdaterReadyState.test.ts`, `auto-update-install-reentry-smoke.mjs`, the existing update spec, and this plan. The old graph was not reused as the post-change snapshot; the next round only accepts a review/graph for the new commit.
- Regression evidence: before the fix, quit-prepare/install counts were 2/2; after the fix, 1/1. Unit tests cover download failure during preparation, repeated IPC/quit events, and target changes on macOS/Linux/Windows; Electron smoke added a `--preparing-download-failure` scenario, verifying the same order through renderer IPC.
- Verification: 97 unit tests across the updater and call entries passed; both Electron smokes (normal path and download failure during preparation) passed; typecheck, typecheck:e2e, lint, architecture, format, and open-source-word checks passed. Lint still has 68 pre-existing warnings.
- This round was default mode, handling Critical Issues only; SG-01 / SG-02 suggestions and real-release-package/cross-platform real-device verification remain open.

## MR 2906: second-round CR-01 / CR-02 fix boundary

- Pre-fix commit: `316628224442d5de50799b7a1cdffb7c43e94950`. The new reviewer / graph both correspond to this commit: affectedFiles still 3, impactedNodes / relatedTests 0, testGaps up from 3 to 4, still only candidate gaps.
- CR-01 root cause: quit preparation irreversibly shuts down services, so re-checking the target and cancelling the install only after preparation leaves an invalid window. CR-02 root cause: install and background download share the updater context, so the download state in the current menu cannot identify the source of an async native error.
- Fix: a new `admitting` admission phase blocks new checks and waits for accepted checks, async results, and download Promises to close out; the target is confirmed before service cleanup, and once preparation begins the update result and download entry are locked. Install errors no longer overlap with downloads at this point, so the install state can be cleared; a native staging failure during preparation recovers services via a controlled restart after cleanup finishes.
- Test first: 8 new regressions failed on the old implementation; after the fix, 105 targeted unit tests passed, covering pre-cleanup rejection / post-cleanup target lock on all three platforms, admission with an existing download, synchronous cached ready, native error ordering, and duplicate events. Related existing tests now wait for lifecycle completion instead of assuming a fixed microtask count.
- Both isolated Electron smokes passed; new-target events during preparation are locked, repeated renderer IPC does not re-enter, the real MacUpdater install call and service preparation each happen once, and the process exits normally. The `--preparing-download-failure` flag is kept for historical call compatibility; the current case verifies a concurrent download cannot start after the target is locked.
- Scope is still updater / unit tests / smoke / the two existing docs. Real signed-package replacement, Linux/Windows real-device, and full phone regression still await manual verification; default mode did not handle Suggestions.
- Verification: `pnpm typecheck`, desktop `typecheck:e2e`, lint (68 pre-existing warnings, 0 errors), architecture (0 violations), format and open-source-word checks passed. An extra standalone `tsconfig.main.json` check reports 77 pre-existing errors; comparing via the TypeScript compiler host with the pre-fix updater source shows the current error count and content are identical, so this change adds no type errors.

## MR 2906: third-round CR-01 / CR-02 fix boundary

- Pre-fix commit: `cf09013d43a6ebd476a47ecb45e12158239aeb94`; the reviewer / graph both correspond to it. The second round's two Criticals were confirmed resolved, but native error recovery after install handoff and pending network admission raised new blockers. affectedFiles still 3, impactedNodes / relatedTests 0, candidate testGaps 8.
- Locked dependency check: BaseUpdater install reads downloadedUpdateHelper, and MacUpdater install reads the established native staging / proxy; the manifest check only updates updateInfoAndProvider and does not directly replace the downloaded installer. checkForUpdates error events carry a source note; native errors do not.
- Removed `admitting` and the network Promise wait set; confirming an install locks ready immediately, and no late check event, async settings read, or failure of an already-issued check can rewrite that package. A real download's ready event binds to the existing CancellationToken and is published only after a successful close-out; failure/cancel is not published. Install does not depend on network work finishing and introduces no timeout synchronization.
- Failures after service cleanup begins uniformly enter `recovering`, and a controlled relaunch / exit restores Host/Agent and remote-control services; the terminal state filters duplicate errors and never retries in the stale window of destroyed services. The new process can download and install again.
- Red tests: 11 failures on the old implementation, covering pending checks on all three platforms, ready before download end, and the invalid window after a native error. After the fix, 79 updater unit tests passed; related entries plus Linux downloads total 109.
- Four Electron smokes: normal quit, target change during preparation, never-finishing background check, and native staging error recovery, all passed; install/prepare happen only once, native error recovery only once, exit code 0. Real signed-package replacement and multi-client real-device verification are still pending.
- Verification: project typecheck, E2E typecheck, lint (68 pre-existing warnings), architecture, format, and open-source-word checks passed. The standalone main typecheck still shows the same 77 historical errors as before the fix, 0 new. Default mode did not extend into non-blocking Suggestions.
