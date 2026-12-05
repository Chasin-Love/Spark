# 01 — After a background plugin UI page is revoked by disabling, reopening it after re-enabling still shows the error state

Status: needs-triage

## Symptom

1. Open the plugin UI panel in a session, then close the tab. The page is kept in the background by the window-level owner, still running.
2. Disable this plugin in plugin management (happens at both User and current-project scope).
3. Re-enable the plugin, then open the same panel from the marketplace or plugin management.

The panel shows "MCP App connection is no longer available" and a 「重试」 button, and the sandbox never handshakes. It recovers only after the user clicks 「重试」.

```mermaid
sequenceDiagram
  participant UI as panel page (renderer)
  participant Agent
  UI->>UI: close the tab, the page stays in the registry (running)
  Note over Agent: disable the plugin → plugin reloads, MCP connection invalidated
  Agent->>UI: pluginUi.instanceClosed
  UI->>UI: onInstanceClosed → suspend + closeInstance，phase=error
  Note over UI,Agent: re-enable the plugin
  UI->>UI: open the same surface key, usePluginUiHost reads the same error page
  UI->>UI: ensure() returns immediately on phase=error, never rebuilding
```

## Evidence

- Agent: `onMcpAppConnectionInvalidated` in `apps/spark-cli/packages/bootstrap/src/zcode-protocol/mcp-ui/protocol.ts` closes the instance and emits `PluginUiInstanceClosed`.
- UI: `onInstanceClosed` in `packages/ui/src/plugin-ui/adapters/pluginUiManagedPage.ts` sets the page to `error` while it stays in the registry; `ensure()` returns immediately on `phase === "error"`. `usePluginUiHost` fetches this page back with the same surface key.
- Runtime (PLM-UI-001 remote run `desktop-e2e-20261113093800335-p61934-02894b31e50a6f53`, temporary forensics log since deleted):
  - 17:39:12: the page still running after the tab closed.
  - 17:39:16: `closeInstance` appears after the project-level disable.
  - 17:39:32: on reopen the first frame is `lease:true, rows:6, presentation:true, phase:"error"`, with no `preparing` for the next 60 seconds.
- The passing run after narrowing 15d, `desktop-e2e-20261113100430717-p85049-e23b805eae0cb952`, whose 15d screenshot likewise shows "MCP App connection is no longer available" and "Reload".

## Impact

A user who disables a plugin and re-enables it sees a connection error when opening the panel, and must click 「重试」 manually. Config writes and cold-start opens are unaffected.

## Possible directions (undecided)

The page's ownership after instance revocation needs deciding first. Two directions:

- Remove the page from the registry on revocation, rebuilding it on next open.
- Keep the error page, but auto-rebuild it when the user reopens the panel.

After deciding, update the plugin UI lifecycle spec first, then change the implementation, and restore the sandbox handshake assertion in PLM-UI-001's 15d.

## Source

Found on 2026-11-13 while fixing the plugin marketplace toggle scope (`fix/plugin-market-toggle-user-scope`): the newly added PLM-UI-001 15d step exposed this problem. It already exists on the release baseline, not introduced by that branch. That branch's 15d only asserts the User write and the panel tab opening, never waiting for the sandbox handshake.
