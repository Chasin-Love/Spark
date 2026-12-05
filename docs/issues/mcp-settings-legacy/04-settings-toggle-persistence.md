# 04 - Settings page MCP toggle persistence and displayed state are unreliable

Status: needs-triage

## Symptom

1. A failed disk write only logs a warn, and the toggle flips anyway. The UI shows disabled while the disk still says enabled.
2. The in-memory `enabledStates` beats the on-disk value. After another process or a manual edit changes the config, the UI still shows the old state.
3. Editing a disabled server and saving writes the old field `enable: false`, not `enabled: false`.

## Evidence

1. `packages/ui/src/store/mcpStore.ts:413` (still updates `enabledStates` after `persist MCP enabled override failed`).
2. `packages/ui/src/store/mcpStoreHelpers.ts:123`。
3. `packages/ui/src/settings/McpSettingsSection.tsx:1291`。

## Impact

The toggle state disagrees with the real config; a server the user thinks is disabled may still run, or the reverse.

## Handling Direction (undecided)

- Flip the toggle only after the disk write succeeds; tell the user on failure.
- Make the disk the only source of truth for displayed state.
- Always write the `enabled` field on save.

## Origin

Found 2026-10-26 during the dynamic MCP branch review. Present in release baseline `2a04205f08`, not introduced by that branch; that branch does not fix it.
