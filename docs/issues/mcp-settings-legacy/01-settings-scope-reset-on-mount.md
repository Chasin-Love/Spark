# 01 - The workspace scope passed at settings page mount is reset to User

Status: needs-triage

## Symptom

- The settings page's plugins section and MCP section share `PluginsSection`. When mounted with a workspace `initialScopeKey`, the fallback effect immediately switches scope back to `"user"` and pops a "target workspace unavailable" notice.
- Cause: the workspace list loads asynchronously, so on first render `workspaceTabs` is empty and the fallback effect decides the selected workspace does not exist.

## Evidence

- Fallback effect: `packages/ui/src/settings/PluginsSection.tsx:1099-1113`.
- Initial value: `packages/ui/src/settings/PluginsSection.tsx:1005`.
- The plugins section passes `initialScopeKey`: `packages/ui/src/SettingsPage.tsx:2104`; the MCP section does not (`:2118`), so the MCP section always enters as User.
- jsdom probe (isolated HOME, rendering the real `PluginsSection(mode="mcp")`): mounted with a workspace scope, both first render and after load finish show `"user"`.

## Impact

- When the plugins section returns from the market and enters with a workspace scope, it may be wrongly switched back to User with an unavailable notice. Needs a repro confirmation in the plugins section.
- If the MCP section is ever to default into the current session's workspace, this issue must be fixed first.

## Direction (undecided)

Run the fallback check only after the workspace list finishes loading, not on the first render when the list is empty.

## Source

Found during the 2026-10-26 dynamic MCP branch review. Already present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
