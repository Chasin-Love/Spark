# 01 - Desktop Host subagent snapshot omits agents under additional directories

Status: needs-triage

## Symptom

- A desktop local session using the Host's subagent snapshot only reads `<workspace>/.spark/agents`.
- When the CLI scans on its own (remote, Web, standalone CLI), it also reads agents under `additionalDirectories`.
- With the same config, a desktop local session misses the agents in the additional directories.

## Evidence

- Host：`packages/services/src/subagents/subagentRuntimeConfig.ts:200`。
- CLI scan: `apps/spark-cli/packages/bootstrap/src/subagents.ts:60`.

## Impact

Custom subagents the user placed in additional directories are unavailable in desktop local sessions.

## Handling Direction (undecided)

Have the Host snapshot additionally scan the session's additional directories; or solve it when subagents move to unified CLI watching.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
