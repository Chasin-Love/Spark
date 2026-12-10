# 02 - In Server / Web mode the Host builds a subagent watcher nobody reads

Status: needs-triage

## Symptom

- In `standalone-server` mode, when the Host launches the CLI it still runs `prepareRuntimeState`, building the subagent watch.
- In that mode the workspace identity is the remote form, the CLI does not read the Host snapshot, and the watch has no consumer.

## Evidence

- Only `desktop-attached-remote` is skipped: `packages/services/src/node.ts:2337`.
- The Server Host uses `standalone-server`: `packages/services/src/node.ts:3242`.
- Whether the CLI reads the Host snapshot: `packages/services/src/spark-agent/forgeAgentService.ts:2510-2515` (false for remote identity).
- Remote identity prefix: `packages/shared/src/remote-workspace-identity.ts:25`.

## Impact

Server / Web mode wastes watch resources and a full read at startup. (That identity is always the remote form under `standalone-server` is an inference, to be confirmed.)

## Handling Direction (undecided)

Make `prepareRuntimeState` and `subagentRuntimeConfigEnabled` share one check.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
