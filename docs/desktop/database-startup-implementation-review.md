# Global Database Startup: Implementation Re-review

Date: 2026-09-14. Branch: `codex/fix-database-migration-startup`.
For scope and recovery rules see the [spec](./database-migration-startup-gate-plan.md); for the execution checklist see [Todo 145](../working-memory/provider-refactor/steps/todo-145-global-database-startup-loading.md).

## Implemented

- Host single-attempt coordinator; independent Main/preload control and snapshot channels; the Renderer shows the real phase, duration, error, copy diagnostics, exported logs and exit outside the business Root. No automatic migration retry.
- Host-owned Workers serially prepare the tasks-index original migration / original Repo post-fixes, then prepare the session database via the companion CLI bundle's storage-dedicated entry. Both exit with the Host; no full Provider/MCP/business Agent is started.
- Ready is published only after service assembly succeeds; the Main scheduler starts delayed, and attachment requests queue during preparation. New business Repo connections still verify the real ledger and cannot trust only the in-process prepared path.
- Original SQL, migration IDs, checksum inputs and single-database transaction boundaries are kept; the original exception is never overwritten by a second exception from rollback/close.
- Host async statfs runs every 2 seconds with at most one query in flight, summarizing the observed peak free-space drop; failures reuse the cache, a missing baseline is not reported as 0, and scopes are not summed together.
- ARMS phase/terminal durations, security errors and disk summaries; HTTP responses are checked along the SDK reporter's original request, explicit failure capped at 3 retries, and requests still in flight after 15 unacknowledged seconds are not duplicated.

## Corrections in This Re-review

1. The standalone CLI child process could outlive an abnormal Host exit; changed to Host-owned Workers; the real bundle verifies virtual stdio and the relative sessionDbPath.
2. The import of Main's startup relay must sit after the early data directory, Chromium config and ARMS bootstrap, avoiding reading old paths.
3. Service assembly failure forbids re-creating services in place, prompting exit and reopen; database failure can still be manually retried and reads the actual ledger.
4. A failure snapshot is generated even when the Host exits before any first state; reload supplements the snapshot, and old sequence numbers and concurrent/old-attempt retries are rejected.
5. The Worker closes the SQLite connection after completion before publishing done; the preparation-result handoff still verifies the ledger, so swapping in an empty file cannot fake ready.
6. Node SQLite loads in the Worker bundle via the existing createRequire approach, avoiding the bundler rewriting it into a nonexistent npm sqlite.

## Verification Record

- Root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` pass; lint has warnings but no errors, and architecture has no new violations.
- The CLI sub-workspace's `pnpm typecheck` did not start because this environment lacks turbo; tsc sequential checks of adapters, bootstrap and cli were used instead and pass.
- tsup (including the tasks Worker), CLI `build.mjs --desktop-agent` and the Vite renderer builds pass.
- The original migration diff/rollback/lock/crash/Reader suites pass: 7 files, 56 cases; then the 3 incremental files covering first-cause preservation pass: 12 cases.
- Final full run: 1710 files pass, 2 files fail, 2 skipped; 14996 cases pass, 2 fail, 26 skipped. The two failures are unmodified provider-node file-watching and CUA socket timing assertions; rerunning those 2 files alone, 38 cases all pass, and those two also passed in the first full round; the flaky-failure record is kept and the full command is not claimed all-green. All new startup cases pass. The first round's 3 old mock/return-value adaptation problems were fixed and regression-verified.
- Running the final tasks Worker and CLI bundle Worker directly under Node: 3 task ledger entries; the session relative path lands in the passed real cwd, the completion frame comes after close, both exit 0. The probe only touches an isolated temp directory.
- The extra per-project main/preload/renderer tsc still fails: rootDir/shared imports, browser types, Window.forge and CSS declaration errors exist; not counted as passing. The new coordination/sampling/telemetry files produce no such diagnostics.

Test entries: desktop's databaseStartup / databaseStartupDisk / databaseStartupRelay / databaseStartupTelemetry / hostDatabaseStartup / storagePreparationProtocol / storagePreparationWorker / startupTelemetryDelivery; services' tasksStartupPreparation / sparkStorageStartupGate; UI's globalDatabaseStartupLoading.

## Release Acceptance Not Yet Passing

- Electron GUI: even an isolated minimal BrowserWindow exits with 133 before window creation (Trace/breakpoint trap); WDIO returns `session not created: Chrome instance exited`. The new cases stay manual-review/pending and GUI is not claimed passing. Log `/tmp/forge-global-startup-e2e.log`; report `packages/desktop/.e2e-artifacts/desktop-e2e-20260914-144856-843/summary.md`.
- Windows/macOS packaged Workers, theme/window interaction, phone shared-host and real remote regression have not been run; Node Worker tests cannot replace those platform results. The phone keeps its existing connection state during preparation; no phone database phase page was added.
- ARMS actual backend ingestion was not verified with production events; HTTP receipt acknowledgement does not equal backend queryability. There is no cross-restart outbox / periodic checkpoint; a full-app force-kill, offline state or disabled SDK may lose terminal states.
- No 20 GB performance commitment is made, and the original migration's peak resource demand is not reduced; no tests were run against real user databases.
- The codegraph tool is unavailable: no automated impact-surface scan was run; controlled context and manual source review were used; full static call-graph proof is not claimed.

Logs are kept on this machine under `/tmp/forge-global-startup-*`; this file records reviewable conclusions and temporary logs are not committed. The GUI and target-platform acceptance above must be completed before merge/release.

## Commit Status

Code and docs stay in the working tree. The repo requires interactive-change E2E to pass before committing; this time the GUI environment is blocked, so no commit or push has been created yet. No verification hook was bypassed, and no pending case was marked passing.

## 2026-09-15 Two Review Issue Fixes

1. Fixed the old Host's ready replay: the startup ID Main assigns to a Host enters InitLocal, the Host snapshot and the local ServicePort together; the Renderer only lets through when both match the same generation. A new Host binding removes the old listener; after exit, the old snapshot becomes a lost-connection failure and late messages of the old generation do not update the window. A surviving Host reload still reuses the same ID.
2. Fixed a historical-project anomaly expanding into a global failure: the plain Agent and the preparation entry share the async cwd selection function. ENOENT, ENOTDIR, EACCES, plain files etc. are handled by the existing fallback-directory rules; when no fallback directory is usable or a custom command.cwd does not meet the fallback condition, the original path is kept. Real database errors still fail; SQL/checksum were not changed, and there is no empty-database fallback.
3. The async cwd preflight sits before the final admission/destroy/generation checks, avoiding spawning an Agent after an exit during directory probing. Only the desktop local startup port gains the ID; phone scoped attachment, remote workspaceIdentity and continuous/replayable semantics are unchanged.

Verification: the new regressions were run first and failed on the old implementation; after the fix, port-arrival ordering and cross-generation cases were strengthened separately, and the final 8 files, 87 tests all pass (`/tmp/forge-startup-fixes-verified-tests.log`). Root typecheck, desktop typecheck:e2e, lint (45 warnings / 0 errors), architecture (0 violations), tsup and Vite builds pass. The extra Main/preload/renderer tsc still has the earlier baseline problems (compared against the September 14 log) and is not counted as passing; the new ID/admission/cwd files produce no diagnostics.

The new GLOBALDB-27/28 E2E entered the original pending spec. The actual WDIO run failed before the cases: `session not created: Chrome instance exited`; a minimal Electron BrowserWindow loading no project also exits with SIGTRAP. Report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260915-030844-230/summary.md`; logs `/tmp/forge-startup-fixes-e2e.log`, `/tmp/forge-startup-fixes-minimal-electron.log`. Environment failure is not marked as GUI acceptance passing.

This round continues to honor the requirement of committing only after interactive E2E passes; the fixes stay in the working tree, uncommitted/unpushed.

## 2026-09-15 Second Review and Delivery

- After the read-only second review, the related 12 test files, 35 tests pass; log `/tmp/forge-startup-second-review-tests.log`.
- The isolated event probe confirmed two unhandled boundaries: the exit button before Host binding has no listener receiving it; closing the window during migration removes the Host terminal-state telemetry listener, missing this interruption's report and the cached disk summary. An actual fork creation failure has not been reproduced, so the button-receive probe cannot be treated as process-creation-failure evidence. The window period of a normal startup before the Host exists likewise has no exit receiver.
- On 2026-09-15 the user explicitly asked to commit and push the current code and provide the MR link; this delivery is made under that authorization, keeping the boundary issues above without expanding implementation scope. The earlier "uncommitted/unpushed" record described the state at that time; after this delivery, Git and the MR are authoritative.
- The MR stays Draft; the Electron GUI environment block, target-system packaging and phone remote-control real runs, and ARMS backend ingestion verification are still unfinished and not marked passing. Commit and push hooks run normally, with no verification bypassed.

## 2026-09-15 Todo 146: Silent Startup by Real Migration Need

For execution details and the verification record see [Todo 146](../working-memory/provider-refactor/steps/todo-146-silent-database-startup.md). The executor only reads the pre-check ledger and reports kind / executedCount / committedCount; the Host aggregates by database and clears them per retry; the Renderer derives its display from facts, and phase names do not directly trigger upgrade copy.

- With nothing to execute (or not yet confirmed), only the Logo is kept throughout; no body timer is mounted, and no text is shown because of entering original maintenance/service assembly. Errors still get hints and the existing manual recovery entry.
- Once the need is confirmed, the initializing/upgrading hint stays; intermediate database commits and maintenance do not announce global saving/completion; when the last database truly commits, saving may be shown, and final ready/service assembly shows startup complete. Phases that pass too fast are naturally skipped, with no artificial delay or percentage.
- A single Host preparation reuses the real session database path that has been successfully closed; retries/new Hosts do not reuse it; the constraint that the old Host's ready and port must be of the same generation is kept.
- ARMS gains migration-need kinds and executed/committed counts, keeping known facts on failure; no sampling or network periodic task is added. No migration does not mean zero IO or no lock waiting.
- The frozen SQL, checksum inputs, migration IDs and single-database transaction boundaries are unchanged. Code review and run tests are complete; the GUI environment still fails before entering the cases, and target-platform, GUI and phone-chain verification continues before release.
