# Manual restart after a desktop crash

## Scope and decision

The user confirmed lightweight recovery: when the main business window's renderer process crashes or a root-level React error page appears, offer "restart the app". No watchdog process is added, and there is no promise to recover unsaved content or continue running tasks. Native main-process crashes, being killed by the system, and machine restarts are out of scope.

The change is presentation / commit-effect / recovery. The main process is the sole owner of the restart action and the native dialog. Existing ordinary quit, menu restart, update install, local error boundaries, and built-in web page recovery keep their contracts.

## Entries and impact

| Scenario                 | Entry and display owner | Check                                                     | Commit action / authority                                 | Mode and isolation                                     |
| ------------------------ | ------------------ | ------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------ |
| Main window renderer terminated abnormally | Main native dialog | Exclude normal quit, zero-exit-code killed, app quitting; at most one dialog app-wide | Main `restartAppAfterCrash`                | Only watches business windows, not web guests, the file manager, or the recording window |
| React root-level exception | `AppErrorBoundary` | Only hosts injected with `onRestart` show the button        | Desktop platform → existing desktop command IPC → `RestartAfterCrash` | Does not depend on Providers inside Root; all Desktop root boundaries are injected |
| Web / mobile error page  | The same root boundary | No restart capability injected                             | Existing retry / reload page                              | Cannot restart the connected desktop Host              |

The shared restart command executes `app.relaunch()` exactly once, then `app.exit(0)`. It does not wait for the renderer, the Host cleanup barrier, or quit confirmation. After the old process exits, Electron starts a new instance with the original launch arguments and the existing cold-start recovery. An abnormal exit may lose content not yet persisted; the hint says so explicitly. No config, credentials, or history is deleted, and no recovery state file is added.

```text
主窗口 render-process-gone → Main 排除退出中 / 合并弹窗 → 重启 / 稍后
React 根边界 → 用户点重启 → desktopPlatform → 桌面命令 IPC ─┤
                                                        ↓
                           Main 重启去重 → relaunch → exit → 新实例冷启动
Web / 手机根边界 → 原有页面刷新
```

The native dialog uses the current UI language when shown; the system owns theme and platform appearance. If the window is closed or the app starts quitting while the dialog waits, the stale response no longer triggers a restart. Multiple crashes do not queue dialogs or auto-restart. The root error page button reuses the existing Button, theme tokens, and independent language resolution.

## Impact check

- must-inspect: `main/index.ts:createWindowInstance`, `desktopCommandHandlers.ts`, `desktopCommandIpc.ts`, `shared/src/platform.ts`, `renderer/src/main.tsx`, `ui/src/ErrorBoundary.tsx`. Scan depth is entry → two layers into main-process commit; this workspace has no codegraph index, so the source was confirmed directly.
- should-inspect: quit cleanup and `before-quit`, confirming an urgent restart is not blocked by a broken renderer; the original crash archiving keeps working.
- invariant-only: guest recovery, Web/mobile refresh, ordinary quit and update; task/session owner, workspace identity, and the continuous/replayable protocols are unchanged.
- evidence-only: the real Electron and browser acceptance below. No new App business unit tests.
- The graph had no such capability before; this adds a lightweight crash-recovery entry and a Main owner. No open product questions.

## Cases and coverage matrix

| ID   | Setup / action                                       | Required assertions                                                  | Status           |
| ---- | ---------------------------------------------------- | -------------------------------------------------------------------- | ---------------- |
| CR01 | Isolated Electron main window actually `forcefullyCrashRenderer()` | Crash log, one native recovery dialog, clicking restart enters relaunch → exit; cancel does not quit | covered (D + N) |
| CR02 | Normal quit, zero-exit-code killed, auxiliary window actually crashing | No app restart dialog                                              | covered (D)      |
| CR03 | Real React subtree throws, desktop root boundary shows | Original retry/refresh visible; the restart button calls the injected capability; accessible in zh/en/ja/ru/ko and light/dark themes | covered (B) |
| CR04 | The same error page at Web/mobile width              | No restart-desktop button; refresh still reloads the current page    | covered (B)      |
| CR05 | Desktop root boundary enters the error page, button clicked | Real preload / IPC to Main; the ordinary-quit barrier is skipped     | covered (D)      |
| CR06 | Isolated Electron restart command actually executed  | Old PID exits, new PID loads; starts only once                       | covered (N)      |

The dimensions keep only fault entry, exit status, confirmation action, platform capability, language, and theme. Main process already dead, seamless continuation of running tasks, remote-control auto-recovery, and the full platform matrix are pruned: each needs a watchdog process or a separate business-recovery design, and none is a confirmed requirement.

Candidate E2E stays in `ui-shell/recovery/manual-review/pending/`, and browser acceptance stays in UI browser pending; no model requests or Provider fixtures needed. Not promoted or added to the Docker preset without human review. Evidence is updated in this table after runs; platforms not actually tested do not count as passing.

## Verification record

- D: `packages/desktop/.e2e-artifacts/desktop-e2e-20261112065919390-p36483-4c8fad1c74682bfb`, candidate desktop E2E 1/1 pass. Real main-window and auxiliary-window process crashes; the native dialog boundary auto-selects "later". The error page's actual button reaches Main via preload / IPC, `relaunch/exit` is intercepted, and call order plus single execution on repeated clicks are asserted; this interception is not passed off as a full App restart.
- B: `packages/desktop/.e2e-artifacts/crash-restart-browser`, browser acceptance 12/12 pass; a real React child component throws, covering five languages, light/dark themes, and mobile-width Web refresh. Screenshots reviewed.
- N: `packages/desktop/.e2e-artifacts/crash-relaunch-native/result.json`. The recovery function extracted from the current source file ran in an isolated Electron entry; after a real renderer crash it auto-selected restart; old PID 85585 exited and new PID 85617 finished window loading. A handler intercepting ordinary quit was deliberately registered, and the urgent restart still completed. This probe verifies Electron process replacement, not full release-package recovery acceptance.
- Measured: Electron 44.7.0 on this machine reports `forcefullyCrashRenderer()` as `killed / exitCode=2`, so only zero-exit-code killed is ignored; non-zero exit codes still get recovery.
- Root typecheck, desktop E2E typecheck, Lint, and architecture checks pass. Lint keeps 671 pre-existing warnings, with no diagnostics on the files changed this time. Affected engineering checks: 51 files pass, 359 checks pass, 1 skipped; format and diff checks pass.
- The first round's default capture lacked model-service config and no tests ran; after switching to `E2E_PROVIDER_HTTP_MODE=replay`, no model requests were needed. Later it was found that ChromeDriver keeps a crashed target after the renderer has reloaded, so the second half of acceptance switched to driving the real DOM through the Main debug channel; the product gained no test branch.
- This round was a macOS Electron dev build plus browser acceptance. Windows/Linux desktop, real mobile devices, release installers, automated clicking of real system dialog buttons, and seamless recovery of running tasks are unverified; no guest was injected separately, and only business windows got listeners this time.

Re-run the candidate cases:

```sh
SPARK_E2E_MANUAL_REVIEW=1 E2E_PROVIDER_HTTP_MODE=replay \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json \
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/ui-shell/recovery/manual-review/pending/desktop-crash-restart.test.ts'
node --test packages/ui/test/browser/manual-review/pending/crash-restart.test.mjs
```
