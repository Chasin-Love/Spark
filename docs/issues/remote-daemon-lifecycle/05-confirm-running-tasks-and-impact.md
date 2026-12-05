# 05 - Confirmation dialog: running-task list and impact statement

Status: done

## Parent

[01 — 在设备卡上停止和重启远端服务](01-stop-restart-remote-service.md) (01 - Stop and restart the remote service from the device card)

## What to build

After the user clicks "Stop remote service" or "Restart remote service", the confirmation dialog first lists the running tasks that will be interrupted, then fully explains the operation's impact,
so the user can judge whether it can stop now. Rules: see
[连接 UX RDLC-01](../../architecture/remote-device-connection-ux-spec.md#停止与重启远端服务rdlc-01) (Connection UX RDLC-01).

- **Host**: the connection manager gains a per-device ability to read running tasks, executing `running-tasks --json` over the transport, with the same routing and credential rules as #03.
  When the output is `null`, the command fails, or the schema mismatches, return "list unavailable", never treating it as no tasks.
- **Management service**: add `getSourceRunningTasks(sourceServerId)` with a strict schema, open only to desktop.
- **Device card**: after the menu item is clicked, read the tasks first, then open the destructive confirmation. While reading, the menu item enters same-device mutual exclusion to avoid duplicate clicks. The dialog explains, in order:
  1. This will interrupt all running tasks on this device, and tasks will not resume automatically;
  2. Task list: reuse the force-update list display; when unavailable, show "设备未提供任务清单" (device provided no task list);
  3. Spark on other computers connected to this device may restart the remote service;
  4. Only for stop, when "auto-reconnect on startup" is on: the next Spark launch will restart the remote service.
- When credentials cannot be obtained silently, show the same supplementary-credential prompt as update during the read phase, without opening the confirmation dialog.
- Chinese and English copy are filled in together.

## Acceptance criteria

- [x] Connection manager tests: returns the list; `null`, non-zero exit, and schema mismatch all return "list unavailable"; an offline device is read via the default connection; when credentials cannot be obtained silently it returns `credentials-required`.
- [x] Device card tests: the stop and restart dialogs have correct copy in the three cases "has tasks", "no tasks", "list unavailable"; the "auto-reconnect on startup" hint only appears for stop with the toggle on; when the read fails with `credentials-required` the dialog does not open and the supplementary-credential prompt shows; no repeated triggering while reading.
- [x] Chinese and English i18n keys match; the task list is readable and scrollable in light/dark themes and narrow windows.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, and affected unit tests pass.

## Blocked by

- [03 — 停止远端服务（端到端）](03-stop-remote-service.md) (03 - Stop remote service (end-to-end))
- [04 — 重启远端服务（端到端）](04-restart-remote-service.md) (04 - Restart remote service (end-to-end))

## Comments

### 2026-10-21 completion record

- Commit：`ce7e66f994` feat(remote): list running tasks before stop or restart
- Implementation: Host read-only `getSourceRunningTasks` (routed like `restartSource`; `null`, non-zero exit, execution exception, and schema mismatch all return "list unavailable";
  it changes no connection state and writes no operation log; the update flow's list read now uses the same function); shared `sourceServerRunningTasksResultSchema` (list / unavailable, one of two);
  management service `getSourceRunningTasks` (open only to desktop); the device card reads tasks before confirming, with read, confirm, and execute under the same `source:<id>` mutual exclusion;
  the explanation order is interruption note → task list (shared `formatSourceServerRunningTasks`, one new key each for empty list and unavailable) → other computers may restart the remote service →
  the hint for stop-only with auto-reconnect on startup enabled; `credentials-required` opens no dialog and shows the supplementary-credential prompt; ConfirmDialog gains an optional
  `scrollableDescription` (height-capped scrolling, callers that do not set it are unaffected).
- Verification: `pnpm typecheck` and `typecheck:e2e` pass; `pnpm lint` 0 errors; `pnpm architecture:check --changed` 0 violations;
  targeted tests: 12 files / 202 cases pass (10 new Host cases, 11 new device-card cases); `pnpm test:unit:affected --base 9442e3fff9` passed 1490 files with
  1 failure: the file-watching case in `packages/services/test/subagentRuntimeConfigWatcher.test.ts`, an area untouched by this change; rerun alone, all 27 cases pass,
  judged a pre-existing flake under load; changed files pass `oxfmt --check`; `check-competitor-terms` 0 hits.
- E2E (macOS Desktop + local Docker remote, not concurrent with unit tests): stop R3A-BLD-10 run `local-docker-20261020172600-b21ce3` passes
  (new assertions: the four explanation sections; when the remote outputs `[]`, show "此设备当前没有运行中的任务" (no running tasks on this device); in a 480×640 narrow window a long list scrolls, long paths do not overflow horizontally, and buttons stay in the viewport;
  light/dark theme × narrow/wide window screenshots reviewed by hand); restart R3A-BLD-11 run `local-docker-20261020173010-b7488c` passes; both `e2e:fixture:check` cases pass;
  `pnpm audit:conversation-session-coverage` passes.
- Unverified: the server queue; WSL / Docker transports; Windows / Linux desktop; English-UI E2E; list rows in E2E when the remote has real running tasks (only unit-test coverage).
- Known behavior: for about 10 seconds after the remote service becomes ready, `running-tasks --json` outputs `null` (the Supervisor only learns the list from Core heartbeats and does not report immediately at ready),
  so the dialog shows "设备未提供任务清单" (device provided no task list), matching the spec; when the remote is unreachable, the read phase waits for the transport timeout and the menu stays disabled meanwhile (`exec` does not respond to abort while running).
