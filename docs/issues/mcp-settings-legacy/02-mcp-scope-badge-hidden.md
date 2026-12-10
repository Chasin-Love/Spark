# 02 - MCP list scope badge does not render at runtime, disagreeing with the spec

Status: needs-triage

## Symptom

- The spec requires each MCP server row to show a User / Workspace scope badge next to the name.
- The runtime MCP list passes `hideMetadata`, so the badge never renders.
- Existing unit tests only check source text, so they never caught this gap.

## Evidence

- spec：`docs/settings-mcp-list.md:3-8`。
- Hidden at: `packages/ui/src/settings/McpSettingsSection.tsx:1518`, `packages/ui/src/settings/McpServerList.tsx:125`.
- Unit test: `packages/ui/test/settingsMcpScopeBadge.test.ts` (source-text assertions, not render assertions).
- jsdom probe: the badge is empty on rows in both the User and Workspace views.

## Impact

The user cannot tell which config layer a server comes from.

## Handling Direction (undecided)

Pick one: show the badge per the spec and add a render test; or update the spec to say the MCP list shows no badge.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
