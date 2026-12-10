# 05 - CLI MCP spec disagrees with the code

Status: needs-triage

## Symptom

1. The spec says same-name `mcp.servers` deep-merge in source order, so a project can disable an inherited server with `enabled: false`. The code replaces the whole entry by name, user layer over project layer; when the project layer only writes `{ enabled: false }` it lacks `type`, fails validation and is dropped.
2. The spec says `/mcp disconnect` removes the server's tools from later sessions. In code, the disconnect only holds for the current app runtime and is not persisted.

## Evidence

1. `apps/spark-cli/docs/design/v2/mcp.md:152`；代码见 `apps/spark-cli/packages/adapters/src/config/config-factory.ts` 的 `resolveEffectiveMcpServers`。Isolated-HOME probe: user has a complete foo, project only writes `{enabled:false}` → the entry is dropped and foo stays enabled; project 写完整条目加 `enabled:false` → user 层胜出，foo 仍启用。
2. `apps/spark-cli/docs/design/v2/mcp.md:256`; code: `disconnectServer` in `apps/spark-cli/packages/adapters/src/mcp/index.ts`.

## Impact

Users who write config per the spec cannot disable an inherited server.

## Handling Direction (undecided)

Update the spec to actual behavior, or implement per the spec. Decide together with [03](./03-same-name-server-precedence-mismatch.md).

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
