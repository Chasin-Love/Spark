# Electron 44 Upgrade Implementation Plan

> **Implementation requirement:** execute in order, first prove the regression fails, then change the minimal implementation and verify.

**Goal:** upgrade to Electron 44.7.0, accept against the user-narrowed direct compatibility risks and key feature scope, and update the existing report.

**Architecture:** package.json owns the single version. Dev and native-module preparation share the async install entry; Main owns the screenshot and clipboard IPC. Keep the existing state, protocol, and remote Node.

**Tech Stack:** Electron 44、Node 24.14.0、pnpm 10.33.2、Vitest、WDIO、electron-builder。

---

### Task 1: Spec and failing regression

Spec: `docs/electron/electron-44-upgrade.md`.
Modify `packages/desktop/test/electronBuilderSecurity.test.ts`; add runtime preparation and image-copy tests.
Extend the native-copy regression of `packages/desktop/scripts/mcp-apps-host-fixture/main.ts`.
Run the targeted Vitest and the real Electron fixture, confirming the old implementation does not satisfy the new contract.

### Task 2: Runtime and dependencies

Add `packages/desktop/scripts/ensure-electron-runtime.mjs`, wired into dev and node-pty preparation.
Precisely update desktop/package.json, the lockfile, builder, and the Linux CI version reads.
Install the target runtime, record the actual version, and check native loading.

### Task 3: Clipboard and compatibility

Migrate the PNG write in pluginSandbox/host.ts and update CONTRACT.md.
Run Task 1's regression; verify production IPC and the clipboard with real Electron.
Fix compatibility blockers by actual runtime/typecheck evidence, adding no unverified fallbacks.

### Task 4: Closeout verification and delivery

On 2026-10-14 the user asked to narrow the scope. The "closeout acceptance scope" of `docs/electron/electron-44-upgrade.md` governs: six groups of runtime/dependencies, clipboard/IPC, native modules/terminal, one core-session representative chain, production package/update, and the macOS floor. Reuse existing pass evidence without rerunning root and CLI full suites or the 177 desktop files; do not keep fixing all generic E2E failures, background telemetry, and unrelated pendings.

The earlier full runs, targeted failures, and generic test changes are kept as follow-up work. Subagent cache, Browser plugin artifact cleanup, permission origin, and the plain-exit install product fixes stay independent scopes. The boundary of macOS 13+ using 44 and 12 keeping the old version is unchanged.

Only fill the evidence gaps of the selected chains, finish the final code gates and diff closeout, then update the existing HTML/Feishu report. Confirmed new Electron 44 regressions must be closed; shared failures and release items lacking an environment are listed honestly. After this round's necessary verification is satisfied, commit the upgrade-related changes; update the existing Draft MR targeting staging as previously authorized, without auto-merging or releasing.

### Final closeout result

The 49 files of generic test maintenance are saved as-is in the `test/electron44-validation-followups` worktree, and the keyboard-replay credential fix was withdrawn from the upgrade diff. Only the Gen UI real-fixture async clipboard adaptation with 5 regressions and the existing spec/plan updates are kept. Final typecheck, Lint, architecture checks, and 149 direct unit tests across 12 files pass; affected was skipped per contract because the official selection covers the whole root suite, and does not count as a new full pass.

Production package source `b1fdac4d12`; the final branch's product code, dependencies, and build config match that source. Reuse the run evidence of native modules, terminalService, the explicit 41→44 update, the macOS floor, Gen UI, and the core-session representative chain. Historical full-run and generic-case failure records are kept, and independent fixes are not mixed into the upgrade scope.

## Adaptations found during full verification

The exact ChromeDriver download for Chromium 152.0.7977.130 on Linux returns 404. First add same-build
available patch selection and offline cache identity tests, then change the container driver prefetch. Using official release data, it actually selects
152.0.7977.82 and passes the installer-returned real path to offline WDIO. Keep the path when the exact driver exists,
never take another version across builds, and never bypass the pending admission.

## 2026-10-15 remaining verification results

The historical Gen UI clipboard CR was fixed by `0da54aa1e3`, confirmed by the latest review; the isolated worktree's 8
unit tests and the full real Electron 44 Gen UI fixture pass again with no new product changes. Additional verification finished
Developer ID signing and strict/deep validation, current production config/release manifest queries, and the complete row-hash
comparison of the 41 legacy task/session SQLite. Notarization credentials are not configured, and the future 44 manifest and old-system force-update
policy still need release verification.

Chromium profile forward reads pass; directly sharing the profile downgraded to 41 hits an unknown IndexedDB schema
and it gets rebuilt; reads pass after restoring the pre-upgrade backup. This risk and the rollback boundary are already written into the existing upgrade spec, without changing
product migration logic. Database reads and synthetic-profile verification do not replace historical restore of the full product UI.

## Confirmed IndexedDB downgrade limits

On 2026-10-15 the user confirmed no dedicated business rollback package can be produced, and the profile-
copy scheme that occupies extra storage is not adopted. The user judged the scenarios rare and decided to leave the IndexedDB downgrade risk unhandled this round, adding no dedicated
rework or verification; the purchase page and rewards page are not in the dedicated scope. The previously kept plan of a business rollback package on the 44 kernel is no longer
executed, and no backup, isolation, reverse-conversion, or auto-cleanup logic is added. The evidence of passing upgrade reads and failing direct downgrades
stays, with no claim of lossless downgrade; the exact boundary follows the upgrade spec.

Additionally, one old-version task restore in a real Electron 44.7.0 signed production package was completed: the old list, real clicks,
the original session, and user messages and replies display correctly; after refresh, the DOM assertions on the same session and historical text pass.
The message / part contents and order of that session in the copy stay consistent. The first-open screenshot confirms it; the refresh screenshot is still the
launch page and does not count as refresh visual acceptance; this is not expanded into a full historical migration or a real-vendor continuation pass.
