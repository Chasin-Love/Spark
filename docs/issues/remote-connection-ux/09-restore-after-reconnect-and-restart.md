# 09 - Return to where you were after reconnect or restart

Status: done

**Parent spec:** [远程连接交互与视觉体验优化 (Remote connection interaction and visual experience optimization)](./01-remote-connection-ux-optimization.md)

**Blocked by:** [08 — 断线体验与原地重连 (Disconnect experience and in-place reconnect)](./08-disconnect-experience-and-in-place-reconnect.md). The placeholder and banner shown before reattach completes come from 08.

**Behavior to deliver:**

- **After reconnect**: return to the conversation open before the disconnect. If that conversation no longer exists, open the project's new task page.
- **After an app restart**: restore the last active project and conversation.
  - Before the remote project finishes reattaching, show only a "connecting" placeholder.
  - If the reattach ends up "not connected" or "failed", stay on this tab and show the banner instead of auto-jumping to a local project.
- **Scope**: these changes only affect the desktop continuous restore; the phone replayable restore stays unchanged.

Corresponds to the "回到原处" (return to where you were) part and the sequence diagram in the parent spec's 「重连与恢复」 (reconnect and restore) section.

Scope:

- **Who owns the restore target**: reuse the existing tab persistence to record the restore target; no new owner.
- **Reattach gate**: rules are not relaxed; no remote conversation content renders before reattach completes.
- **Before starting**: first check the [Renderer 挂回门禁文档 (Renderer reattach gate doc)](../../remote/desktop-remote-session-renderer-reattach.md), then write the sequence diagram, owner and event order into the [导航规格 (navigation spec)](../../remote/project-first-remote-navigation-spec.md).

Acceptance criteria:

- [x] The navigation spec has the sequence diagram, the restore target's owner and the event order written in, consistent with the reattach gate doc.
- [x] Reconnect returns to the original conversation; when it no longer exists, the project's new task page opens. Needs tab persistence tests and E2E coverage.
- [x] Restart restores the last active remote project and conversation; only the placeholder renders before reattach completes. Needs reattach tests and E2E coverage of the cold-start reconnect case.
- [x] On reattach failure the app stays on the original tab and shows the banner, never auto-jumping to a local project.
- [x] Regressed both the desktop continuous and phone replayable restore paths; all existing phone remote-control tests pass.
- [x] Committed locally only after all of these passed: `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, affected unit tests, affected E2E.


## Implementation and verification log (2026-09-28)

- Navigation restore keeps reusing TabStore's project/active position and Layout's existing pane selection persistence. Cold start keeps the original remote focus; background backfill and Source reattach never steal focus; when the original conversation no longer exists it falls back to the project's new task page.
- The restore query reads the remote authoritative task-index only at startup restore or attachment reattach boundaries; a new task ACK lands before the index write and does not join deletion judgment. RPC errors keep the target; navigation/attachment generation changes cancel stale queries. Reconnect carries the restore selection intent; ordinary directory picking keeps its original semantics.
- Tab persistence, same-path identity isolation, pane restore, query cancellation, phone disabling and new-task index race regressions went red then green; the original Renderer readiness tests verify the remote data layer is not mounted before reattach. Issues from the local-spec and spec dual review tracks are fixed and re-reviewed.
- `pnpm typecheck`, `pnpm lint` (0 errors, 64 pre-existing warnings), `pnpm architecture:check --changed` (0 violations), E2E typecheck and two affected fixture checks all pass.
- Real SSH cold-start E2E PASS: `r3-server-rdux09-cold-20260928-03`, covering in-place reconnect, the original B conversation after a full Electron/Main/Host restart, the original-tab banner and no-remote-content placeholder with auto-reconnect off, and the new task fallback for a stale conversation ID.
- Mixed project restore E2E PASS: `r3-server-rdux09-mixed-20260928-01`, covering original remote focus, active-first backfill, open set with no loss/duplication, independent sibling reattach and resuming the original task.
- Phone real relay + SSH E2E PASS: `r3-server-rdux09-mobile-20260928-01`, covering linked restore of desktop continuous and phone replayable; the test page was built from the current branch source. All used macOS Electron → an isolated local Linux Docker SSH target, phone as a Chrome viewport; no physical phone or cross-machine WAN verification.
- The first SSH round was blocked by an online notice, so per the recording evidence these two navigation cases were wired to the existing account mock; the second round's first run exposed a new task index timing issue, fixed and verified by regression tests and later real SSH PASS. The first full unit test run raced with the build and was deliberately aborted under memory pressure; it eventually ran alone, and the abort is not counted as a pass.
- E2E stays in manual-review/pending, with no manual promotion or Docker CI admission.

- The full unit suite finally ran complete: `SPARK_TEST_POOL=forks pnpm test:unit --maxWorkers=2 --reporter=dot`, 2,031 files / 18,683 tests passed, 2 files / 14 tests skipped per config, 3 files / 25 tests failed. 22 failed because the layout tests' old mock lacked the newly read selector/resolver interface; after filling it in, 24 layout assertions passed; the other 3 came from untouched updater tests (timeout and abnormal follow-up call counts) and the 256 MiB slow upload standalone-process test. In the end all failing files and this change's tests were rerun serially: 7 files / 217 tests all passed, with no change to updater or upload implementation/tests. The full first-run exit code was never described as a pass; afterwards only test doubles changed, and the full suite was not repeated.
- Required verification, reruns of failures and the diff self-check are done; committed locally on the current branch per the implementation convention, not pushed.
