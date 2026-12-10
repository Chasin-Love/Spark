# 03 - Same-name MCP server precedence: settings page and CLI disagree

Status: needs-triage

## Symptom

- Settings page: for same-name servers, the workspace layer wins over the user layer.
- CLI: the MCP server discovery rule is user layer overriding project layer (whole-entry replacement by name).
- With the same name, the entry the settings page shows may not be the one the session actually runs.

## Evidence

- Settings page: `packages/ui/src/store/mcpStoreHelpers.ts:167-171` (`getServerPriority`).
- CLI startup path: `resolveEffectiveMcpServers` in `apps/spark-cli/packages/adapters/src/config/config-factory.ts`, with a comment saying "user config shadows project config".
- CLI dynamic load path: `apps/spark-cli/packages/adapters/src/mcp/config-loader.ts`, also project first, user after.

## Impact

The entry the user sees and edits on the settings page may not be the entry the session actually connects to.

## Handling Direction (undecided)

Define one global rule first, then have the settings page and CLI share it (it can live in a pure function in a shared package).

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
