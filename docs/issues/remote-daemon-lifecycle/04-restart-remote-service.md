# 04 — Restart Remote Service (End to End)

Status: done

## Parent

[01 — Stop and Restart the Remote Service on the Device Card](01-stop-restart-remote-service.md)

## What to build

The user clicks 「重启远端服务」 (Restart Remote Service) in the device card's 「更多」 (More) menu; after confirmation, both the remote Supervisor and Core are replaced with new processes, the device automatically returns to "Connected",
and already-open remote projects and sessions re-attach and can keep sending. It can be initiated from Connected, Disconnected and Connection Failed states; a remote in `crash-loop-stopped`
can also be rescued. For the contract see the parent ticket and
[R2 §8.1](../../architecture/r2-server-cli-and-daemon.md#81-stop---wait-与整棵进程树-restart2026-10-20)、
[R3 main spec](../../architecture/r3-source-server-remote-architecture.md) §7.1 and §8.4.5.

- **Remote CLI**: `forge restart` becomes a whole-process-tree restart coordinated by the CLI that issued the command:
  - when the daemon is running, stop the existing Supervisor with #02's stop-and-wait function; skip when not running or the Supervisor is already dead (a leftover lock is reclaimed as stale);
  - run `serve --daemon` on the current release and wait for ready, printing the new ServerStatus;
  - keep the original startup mode: an OS service stays managed by the service manager, and environments that skip service registration keep the detached fallback;
  - can recover from `crash-loop-stopped`, `stop-failed` and `pid:null`; the new Supervisor resets the crash budget;
  - a control timeout returns `source-server-control-unresponsive`;
  - remove the Core-only `restart` operation and its branches from the Supervisor control protocol.
- **Transport Adapter**: for non-SSH `restart`, carry the same skip-service-registration environment variables as `serve --daemon`.
- **Host**: the connection manager adds a `restart` type for lifecycle operation flights.
  - At start, clear the recovery timer and show the device as "Connecting"; no new Host state.
  - While a flight exists, an online connection closing counts as an expected disconnect: only invalidate the connection, no retry scheduled.
  - After the command succeeds, run the existing connection flow and emit reconnect so the Registry re-generations the open workspaces, then remove the flight.
  - On failure, follow the update-failure closing rule: when there was a recovery intent and the state is non-terminal, auto-recover from the first tier; otherwise `failed`.
  - Update, restart and stop on the same device are mutually exclusive; explicit disconnect and device removal abort an in-flight restart.
  - Routing and credential rules same as #03.
- **Management service**: add `restartSource(sourceServerId)` with a strict schema, desktop-only, writing a device operation log.
- **Device card**: in #03's group, add 「重启远端服务」 (Restart Remote Service) before 「停止远端服务」 (Stop Remote Service). Availability states and the version gate reuse #03; confirm dialog and toast rules same as #03.

## Acceptance criteria

- [x] CLI tests: run `restart` from each of ready, not running, `crash-loop-stopped`, and Supervisor dead with a leftover lock; every case ends with a new Supervisor and Core ready and the crash budget reset; no service is registered in skip-service-registration environments; a control timeout returns the public error code and does not kill processes; the control protocol no longer accepts `restart`.
- [x] Adapter tests: under WSL and Docker the `restart` command carries the skip-service-registration environment variables; under SSH it does not.
- [x] Connection manager tests: an online connection closing during restart schedules no retry; after the command succeeds a connection is initiated and reconnect emitted; a failure started from online enters first-tier auto-recovery, one started from offline becomes `failed`; update, restart and stop are mutually exclusive; disconnect and device removal abort the restart.
- [x] Device card tests: the display, disabled, hidden and version-gate behavior of 「重启远端服务」 (Restart Remote Service) same as #03; confirmation calls `restartSource`; success and failure toasts are correct.
- [x] Desktop E2E (R3 daemon test environment): after restarting from the device card's 「更多」 (More), both Supervisor and Core pids change, the device returns to "Connected", and open sessions can keep sending.
- [x] Case directory and coverage matrix gain the new case in sync; the phone side reuses the existing disconnect-recovery case, nothing new.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and affected unit tests pass.

## Blocked by

- [02 — Preparatory refactor: unify "stop and wait", generalize the lifecycle operation flight](02-prefactor-stop-wait-and-lifecycle-flight.md)
- [03 — Stop the Remote Service (End to End)](03-stop-remote-service.md)

## Comments

### 2026-10-21 Completion Record

- Commit：`ad37cd0289` feat(remote): restart remote service from device card
- Implementation: CLI `restart` has the issuing CLI process coordinate the whole-process-tree restart (unified stop-and-wait → `serve --daemon` startup logic, error classification consistent with it),
  removed `restart` from the Supervisor control protocol; non-SSH `restart` carries the skip-service-registration environment variables; the Host `restart`-type flight projects "Connecting" during restart,
  invalidation events gain `reason: "restart"` (the Host wrapper treats closures other than `profile-removed` as recoverable); management service `restartSource`;
  device card 「重启远端服务」 (Restart Remote Service), the shared interruption-description key changed to `settings.source.remoteServiceInterruptionDescription` (shared by stop and restart).
  The Host fixed two races: after the remote command returns, the old connection's close may not have arrived, so the old connection is invalidated before connecting; when the user connects via another connection while
  the offline-route credentials are being read, then deletes the connection the restart used, auto-recovery starts from the first tier. Both fixes were mutation-checked by confirming the tests fail without them.
- Verification: `pnpm typecheck`, `typecheck:e2e` pass; `pnpm lint` 0 errors; `pnpm architecture:check --changed` 0 violations;
  `pnpm test:unit:affected` passes (1490 files / 16756 cases, 6 skipped); CLI real-process `restartIntegration.test.ts` (ready, not running,
  Supervisor dead with leftover lock and socket) and in-process `cliRestart.test.ts` (`crash-loop-stopped`, `stop-failed` with `pid:null`, control unresponsive,
  OS service kept, control protocol rejecting `restart`), Adapter, Host (12 cases) and device card tests pass; `e2e:fixture:check`,
  `pnpm audit:conversation-session-coverage` pass; changed files pass `oxfmt --check`; `check-competitor-terms` 0 hits.
- E2E: `conversation-session-r3-restart-remote-service` (R3A-BLD-11, pending), macOS Desktop + local Docker remote,
  run `local-docker-20261020164304-74afb1` 1/1 pass: device card Connected → Connecting → Connected; Supervisor pid 147→349, Core pid 158→360;
  the session kept sending successfully after the `remoteSessionId` re-generation.
- Not verified: server queue `r3-server-qa-restartservice`; WSL / Docker transports; Windows / Linux desktop; English-UI E2E;
  the phone side reuses RDUX-08 and was not rerun; the restart menu item was not screenshotted in light/dark themes (ordinary menu item style); `crash-loop-stopped` was not run with real processes (backoff totals 31 seconds),
  covered by an in-process real Supervisor + mock fork.
- Known limitation: `restart` does not take `run/update.lock`; mutual exclusion with update is guaranteed only by the desktop Host per device (concurrent terminal restart and update not covered).
  On 2026-10-21, per 01's review decision, it was changed to take the lock and fail directly when the lock is held; see R2 §8.1.
- To confirm: when a restart fails before the old process exits (e.g. control unresponsive) and the online connection is still up, the update-failure rule recovers it to online-with-error,
  and the current display model shows it as "Connection Failed", consistent with today's update-failure behavior; unchanged.
