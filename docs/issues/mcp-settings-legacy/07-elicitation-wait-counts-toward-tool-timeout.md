# 07 - While an MCP-server-initiated elicitation waits, the tool timeout keeps counting (to reproduce)

Status: needs-info

## Symptom (inferred)

- The MCP tool timeout defaults to 30 s. When a server initiates an elicitation during a tool call and waits for the user's answer, the tool deadline does not pause.
- If the user answers after more than 30 s, the tool call fails with a timeout.

## Evidence

- Timeout: `apps/spark-cli/packages/core/src/mcp/index.ts:49` (`MCP_TOOL_TIMEOUT_MS = 30_000`).
- `ToolDeadline`'s `pause` (`apps/spark-cli/packages/core/src/tool/executor/timeout.ts:37`) is driven only by model-request queue events; the tool handler cannot reach the deadline.
- Elicitation endpoint: `apps/spark-cli/packages/adapters/src/mcp/index.ts:158`.
- The above are code-reading conclusions, not yet reproduced at runtime.

## Impact

MCP tools that need the user to fill in information fail when the user answers slowly.

## Handling Direction (undecided)

Reproduce first. Once confirmed, give the tool handler a "waiting for user" hook that pauses both the executor and adapter timers during the wait.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
