# 06 - When a lifecycle operation fails but the connection is alive, the device shows "连接失败" ("Connection failed")

Status: needs-triage

## Parent

[01 - Stop and restart the remote service on the device card](01-stop-restart-remote-service.md)

## Problem

When an update or restart fails before the old remote process exits (e.g. the remote service is unresponsive), the online connection is still usable. Host follows the update-failure path and restores the state to
`online` with an error attached. The five-state display model projects "not offline / absent but carrying an error" as "连接失败" ("Connection failed")
(the failed branch of `packages/ui/src/lib/remoteConnectionPresentation.ts`), so the device card shows "连接失败" ("Connection failed") while the connection is actually usable,
and it does not enter auto-recovery either.

- Update failure: pre-existing behavior, present before this feature.
- Restart failure: #04 follows the same path and behaves identically.

## Open

- What the device should show when an operation fails but the connection is alive; whether the error only surfaces via toast, operation log and failure details, or stays on the connection state.
- Whether update and restart are handled uniformly.

## Comments

2026-10-21: confirmed in the 01 implementation review that this round makes no change; a separate ticket tracks it.
