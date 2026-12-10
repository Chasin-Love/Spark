# 03 - Stop the remote service (end to end)

Status: done

## Parent

[01 - Stop and restart the remote service from the device card](01-stop-restart-remote-service.md)

## What to build

The user clicks 停止远端服务 (stop remote service) in the "More" menu of a device card under Settings > Remote devices; after confirming, the remote service truly exits, the device shows "not connected",
and the local machine does not auto-relaunch it afterwards. When the user clicks "Connect" again, the remote service starts as usual. The contract is in the parent ticket and
[R2 §8.1](../../architecture/r2-server-cli-and-daemon.md#81-stop---wait-与整棵进程树-restart2026-10-20)、
[R3 main spec](../../architecture/r3-source-server-remote-architecture.md) section 8.4.5,
[Connection UX RDLC-01](../../architecture/remote-device-connection-ux-spec.md#停止与重启远端服务rdlc-01).

- **Remote CLI**: `forge stop --wait` uses #02's stop-and-wait function, returning the final ServerStatus only after the lock is released and status is stopped.
  It succeeds immediately when the daemon is not running. When the Supervisor enters `stop-failed` it returns `source-server-stop-failed`; a control timeout returns
  `source-server-control-unresponsive`. Both error codes join the public error-code table and have UI copy.
- **Host**: the connection manager gains the ability to stop by device. It first fully runs the explicit-disconnect wrap-up (deleting the recovery intent), then executes
  `stop --wait --json` through the transport. Routing matches update: the online connection → the default connection → a recent connection whose credentials can be silently obtained; when none works, return
  `credentials-required`. Success and failure both stay offline. Update and stop on the same device are mutually exclusive.
- **Management service**: new `stopSource(sourceServerId)`, with a strict schema, open only to the desktop Renderer. One device-operation log entry each for start, success, and failure.
- **Device card**: the "More" menu gains a divider-separated group between 复制设备 ID (copy device ID) and 移除设备 (remove device), holding the destructive-styled 停止远端服务 (stop remote service).
  - Availability is computed per the parent ticket's table, and the availability function also leaves room for #04's 重启远端服务 (restart remote service).
  - Version gate: when the latest handshake's remote version is below this contract's first-version constant or unknown, the menu item is disabled with the hint "available after updating the remote service".
  - Clicking pops a destructive confirmation, focused on cancel by default, Enter does not execute. This ticket carries only the generic interruption notice; the task list and other impact notes are in #05.
  - After confirmation, reuse the same-device mutex; success and failure both get a toast, and the failure toast can open failure details.
  - Chinese and English copy uniformly say "remote service".

## Acceptance criteria

- [x] CLI tests: `stop --wait` does not return before the lock is released; succeeds immediately when the daemon is not running; `stop-failed` and control timeout return their respective public error codes, and no process is killed.
- [x] Connection manager tests: the recovery intent is deleted before the remote command executes; after the online connection closes, no retries are scheduled and no offline probing starts; the result is offline; an offline device executes through the default connection; `credentials-required` is returned when credentials cannot be silently obtained; stop is rejected while an update is in flight.
- [x] Device card tests: available when connected, not connected, and connection failed; disabled while connecting and updating; hidden when action is needed; disabled with the hint on a low or unknown version; canceling the confirmation does not call the service; success and failure toasts are correct.
- [x] Desktop E2E (R3 daemon test environment): after stopping from the device card's "More", the remote Supervisor and Core processes exit, the device shows "not connected", and it is not relaunched after a full auto-retry cycle; clicking "Connect" again restores it.
- [x] Chinese and English i18n keys agree; the menu item and confirmation dialog are legible in light and dark themes.
- [x] The case catalog and coverage matrix gain the new case in sync.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, and affected unit tests pass.

## Blocked by

- [02 - Pre-refactor: unify "stop and wait", generalize the lifecycle-operation flight](02-prefactor-stop-wait-and-lifecycle-flight.md)

## Comments

### 2026-10-21 completion record

- Commit：`c69d406a95` feat(remote): stop remote service from device card
- Implementation: CLI `stop --wait` (reusing `stopSupervisorAndWait`, new `stop-failed` fails immediately); control timeouts uniformly return
  `source-server-control-unresponsive`; public error codes add `source-server-stop-failed` and `source-server-control-unresponsive`;
  Host `stopSource` (first `disconnectSource`, then `stop --wait --json`, registering a `stop`-type flight for the mutex, with the failure reason written on the selected connection's
  `offline` state); `directory.resolveSourceLifecycleRoute` offline routing; management service `stopSource`; operation log adds `stop`;
  device-card "More" grouping with the destructive 停止远端服务 (stop remote service), the availability function `resolveSourceServerLifecycleActionAvailability`, and the version gate;
  the non-public mutex code `source-server-operation-in-progress`; the `settings.source.error.credentials-required` copy; the terminology check adds daemon/Supervisor/Core.
- Version-gate constant: `SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION = "3.16.2"` (`packages/shared/src/source-server/compatibility.ts`),
  taking the root `package.json` current version as a placeholder; the released 3.16.2 remote does not support `stop --wait`, **so at release time it must be changed to the version that actually first ships this feature**.
  Changed to `3.16.3` on 2026-10-21, see [01 completion record](01-stop-restart-remote-service.md#2026-10-21-完成记录);
  changed to `3.17.0` on 2026-10-27, see [01 version gate changed to 3.17.0](01-stop-restart-remote-service.md#2026-10-27-版本门禁改为-3170).
- Verification: `pnpm typecheck` and `pnpm --filter @spark/desktop typecheck:e2e` pass; `pnpm lint` 0 errors; `pnpm architecture:check --changed` 0 violations;
  `pnpm test:unit:affected --base 272d9f8f87` passes (1487 files / 16731 cases, 6 skipped); server-cli, Host, and UI targeted tests pass;
  `e2e:fixture:check` and `pnpm audit:conversation-session-coverage` pass; changed files pass `oxfmt --check`; `check-competitor-terms` 0 hits.
- E2E: `conversation-session-r3-stop-remote-service` (R3A-BLD-10, pending), macOS Desktop + local Docker remote (OrbStack linux/arm64,
  remote 3.16.2), run `local-docker-20261020155045-31aaa6` passed: remote processes 2→0, still 0 after a full auto-retry cycle, and after clicking "Connect" again
  Supervisor pid 135→506, Core pid 146→517; light/dark theme menu and confirmation-dialog screenshots reviewed manually. The 1st failure was case timing (fixed to wait for the success toast first);
  the 2nd and 3rd failures were in the first-connect directory-picking precondition ("remote workspace route has no available renderer attachment yet"), overlapping with concurrent unit tests on the same machine, suspected to be an existing first-connect timing issue under load, **root cause unconfirmed**.
- Not verified: the server queue `r3-server-qa-stopservice`; WSL / Docker transports; Windows / Linux desktop; the E2E English UI (Chinese/English key consistency is unit-test covered).
- Behavior impact: the control-timeout code applies to all control commands, and the update-apply timeout hint changes from "connection timed out" to "remote service not responding";
  `stopSupervisorAndWait`'s two new rules (the new `stop-failed` fails immediately; when status is already stopped and control is closed, only the lock release is awaited) also apply to
  update handoff and `serve --daemon`; the failure toast's "view details" prefers opening the `failed` connection, otherwise the most recent connection with an error (the same applies to update-failure jump-back).
- The existing copy `remote.sourceServerInstallDescription` contains "background daemon"; the terminology test explicitly exempts that key, pending a decision on whether to rewrite it.
