# Web Remote Control Task Snapshot In-Flight Dedupe

## Background
When mobile remote control restores its first screen, several UI hooks call `forgeTaskService.getTaskSnapshot(...)` concurrently.
With large tasks, this makes the host return several oversized snapshots in a row and resend big payloads through the relay.

## Change
Add concurrency dedup for `getTaskSnapshot` in `packages/ui/src/hooks/useForgeTaskService.ts`:
- Key: `workspacePath + workspaceIdentity + taskId + messageLimit + byteBudget + toolLimit + clientMode`
- Behavior: concurrent requests with the same key share one Promise, firing a single RPC
- Lifecycle: removed from the in-flight map as soon as the request completes

`clientMode` must be part of the key. Desktop `desktop-continuous` and mobile `web-remote-replayable` have different snapshot restore semantics: mobile may carry runtime restore, active prompt stitching, replayable command state and byte budget, while desktop keeps the old full continuous semantics. Old callers that pass no `clientMode` are treated as `desktop-continuous`.

## Effect
- Reduces duplicate `getTaskSnapshot` RPCs at the same moment
- Directly reduces duplicate large messages over the remote-control relay
- Keeps the existing interface unchanged, transparent to callers
