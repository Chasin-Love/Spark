# 02 — Preparatory refactor: unify "stop and wait", generalize lifecycle-operation flights

Status: done

## Parent

[01 — Stop and restart the remote service from the device card](01-stop-restart-remote-service.md)

## What to build

A behavior-preserving preparatory refactor, paving the way for the later stop and restart.

- The remote Server CLI had two nearly identical "stop the existing Supervisor and wait" logics: the stop step of the update handoff, and the stop step of `serve --daemon`
  during fallback→service migration and `stop-failed` cleanup. The two merge into one function: read the pre-stop baseline, send stop to control,
  and wait until the data-root lock is released and status is a `stopped` newer than the baseline. A missing or stale lock counts as stopped. All existing callers switch to it.
- The Host connection manager's update in-flight set only served upgrades. It is generalized into a typed "lifecycle-operation flight", currently with only the `update` kind.
  The "expected disconnect" decision on online connection close, the abort on explicit disconnect and connection removal, and the cleanup on dispose all switch to judging by lifecycle-operation flight.
- No new commands, states, error codes or UI.

## Acceptance criteria

- [x] The CLI keeps only one "stop the Supervisor and wait for the stop to finish" implementation, called by both the update handoff and `serve --daemon`.
- [x] The connection manager judges "expected disconnect" only by lifecycle-operation flight, no longer maintaining a separate update set.
- [x] An online connection closing during an upgrade still only invalidates the connection, with no retry queued; explicit disconnect and connection removal can still abort an in-flight upgrade.
- [x] The Server CLI package and connection manager's existing tests pass with assertions unchanged.
- [x] `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` passed.

## Blocked by

None (can start immediately)

## Comments

### 2026-10-20 completion record

- Commit：`029e231c1f` refactor(remote): unify supervisor stop wait and lifecycle flights
- Implementation: `shutdownWait.ts` adds `stopSupervisorAndWait`, called uniformly by the update handoff and `serve --daemon` (fallback migration, `stop-failed` cleanup);
  the connection manager's `updateFlights` is generalized into `lifecycleOperationFlights` (`kind` currently only `update`, keeping the Set semantics of multiple flights per Source).
  Added `packages/spark-server-cli/test/shutdownWait.test.ts` (4 cases, red then green); existing test assertions unchanged.
- Verification: `pnpm typecheck` passed; `pnpm lint` passed (0 errors, all warnings pre-existing); `pnpm architecture:check --changed` 0 violations;
  `pnpm test:unit:affected` passed (10 files / 176 cases); all server-cli tests plus the connection manager and update-cancel targeted tests passed (35 files / 315 cases);
  `check-competitor-terms` 0 hits.
- `pnpm fmt:check`: the whole repo fails, with the same 1985 pre-existing files non-conforming on integration baseline `9547d7c901`; the files changed here pass `oxfmt --check` individually.
- Behavior detail: the `serve --daemon` stop step adds a lock precheck; when the Supervisor exits between reading status and sending stop, it now counts as stopped instead of erroring;
  an unreadable lock fails before stop is sent; the pre-stop verification failure message is unified as `Cannot verify Server status/lock before <operation>`.
- Unverified: no E2E run (this ticket changes no interaction or UI).
- Left for #04: online connection close still calls `invalidateOnlineConnectionForUpdate` (projection `updating`, invalidation reason `update`),
  and the reconnect-after-removeProfile recovery still only checks `updating`; when the `restart` kind is added, distinguish by flight kind.
