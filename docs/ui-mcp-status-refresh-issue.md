# MCP servers settings page: the refresh button does not refresh MCP connection status

> Type: Bug (connection pool + UI)
> Impact: `packages/ui` settings page → Plugins → MCP servers; `apps/spark-cli` MCP connection pool
> Status: Fixed (see the "Fix" section)

## Symptoms

1. Settings page → Plugins → **MCP servers** tab, an MCP server shows "已连接并可用" (connected and available)
2. Stop that MCP server process/service
3. Click the **refresh button** in that tab's toolbar
4. **The status still shows "已连接并可用"**, and never changes no matter how long you wait or how many times you click

The only reliable manual recovery: toggle that MCP server (off → on), or restart the app.

## Root cause: the process-level lease hits connection-pool reuse, and connect mode never re-probes

Chain (before the change):

1. `apps/spark-cli/packages/bootstrap/src/forge-protocol-entrypoint.ts:115` - the
   `mcpPort` the settings page uses is a **process-level** single lease: `acquireLease({ leaseId: "protocol-settings" })`.
2. In `apps/spark-cli/packages/adapters/src/mcp/pool.ts`, `connectionKey` =
   `serverName + leaseId (default session isolation) + stableStringify(config)`.
   Same lease + unchanged config ⇒ **the key is always equal**.
3. When `acquire` hits an existing entry it only does "clear closeTimer, add ref", then
   `return await entry.connecting` - returning **that long-since-resolved promise of the first connection**:
   no close, no reconnect, no probe, no log.
4. Although the settings page's `mcp/list` calls `connectConfiguredServers`, it goes through the **pool lease's implementation**,
   not the one in `McpAdapter` that "closeRecord first, then reconnects". That is to say,
   "connect mode really reconnects" holds only for the direct adapter, not for a pooled lease.
5. The snapshot comes from `entry.adapter.status()`, i.e. the adapter's records. A dead stdio child process has the
   `client.onclose` fallback (`adapters/src/mcp/index.ts`) that flips it to `disconnected`;
   **when an HTTP/SSE service is stopped there is no close event at all**, and the record stays at `connected` forever.

A second defect of the same shape stacks on top: after a stdio service dies and onclose marks it `disconnected`, clicking refresh also just gets back
that stale `disconnected`, **and never retries the connection**.

"Known session-side failures don't flow back into the settings page" is also a result of the same key rule: the session lease uses its own leaseId,
and gets a different entry and a different adapter.

### Measured evidence

Log `~/.spark/cli/log/forge-<date>.jsonl`, `sess=-` being the settings page's `protocol-settings` lease:

```text
08:40:04.732  mcp.server.connect.started   sess=-   plugin:official-tools:server
08:40:04.778  mcp.server.connected         sess=-   plugin:official-tools:server   ← 46ms，HTTP 特征
（之后停服务并多次点刷新，零条新 MCP 事件）
```

"Zero events" is exactly the signature of the entry reuse path: the pool reuse branch logs only when `previousKey !== key`,
`mcp.pool.lease.acquired`, and on a reuse hit produces no log at all. Also every refresh click clears closeTimer,
so the entry never even reaches the 30s idle reclaim - and so the status freezes permanently.

The UI's "已连接并可用" (connected and available) comes from `settings.mcp.plugin.connectedDescription`
(`zh-CN.ts`, "该插件 MCP 服务器已连接并可用。" (this plugin's MCP server is connected and available.)), i.e. that stale snapshot from 08:40.

## One item already fixed upstream and no longer a cause

Early analysis held that the refresh button was bound to `refreshAfterPluginChange()` in `PluginsSection.tsx` (which only refreshes the plugin list).
This no longer holds after `f876db289e feat: settings page upgrage` (2026-08-14):
the button at `PluginsSection.tsx:508` belongs to the **plugins tab** (rendered inside `PluginList`),
while the mcps tab renders `McpSettingsSection`, which has its own header actions and calls
`requestMcpServerStatusList()`. Dispatch per tab was already done.

## Fix

### ① Connection pool supports liveness validation (P0, root cause)

- `contracts/src/interfaces/mcp.port.ts`: `McpConnectOptions` gains `revalidate?: boolean`;
  `McpPort` gains an optional `pingServer?(name, { timeoutMs })`.
- `adapters/src/mcp/index.ts`: implement `pingServer`, using the MCP base protocol's `client.ping()` (5s cap).
  A transport-level failure (`REQUEST_TIMEOUT` / `CONNECTION_CLOSED` / ... SdkError with a string code) judges it dead,
  flips the record to `disconnected` and logs `mcp.server.ping.failed`;
  when the server replies with a JSON-RPC error (numeric code, e.g. ping not implemented) it is judged alive, and a usable connection must not be torn down on that basis.
- `adapters/src/mcp/pool.ts`: when `acquire` hits an existing entry and `revalidate` is true, it first runs `revalidateEntry`:
  - `connected` → ping, reuse if alive (`mcp.pool.connection.revalidated`);
  - `connected` but ping judges it dead, or already `disconnected` / `failed` / first connect failed →
    reconnect **in place on the same entry** (`mcp.pool.connection.stale`). Keeping the entry identity is the key:
    other leases sharing that connection won't drop into `MCP server is not leased by this session`;
  - `connecting` (including OAuth awaiting authorization) / `disabled` / `untrusted` → returned as-is, not disturbing an in-progress handshake,
    otherwise the authorization URL already open in the browser and PKCE/state would be invalidated.
  - Concurrent refreshes share the same validation (`entry.revalidating`), with no duplicate ping / duplicate reconnect.
- `bootstrap/src/forge-protocol/mcp.ts`: default/connect mode passes `revalidate: true`;
  `mode: "status"` (OAuth 1s polling) stays read-only and pays no ping cost.

### ② Manual refresh no longer fails silently (P1)

`packages/ui/src/settings/McpSettingsSection.tsx`：

- `requestMcpServerStatusList` gains `trigger: "auto" | "manual"`, and the guard is consolidated into the testable
  `resolveMcpStatusListRefreshSkipReason`. All workspace consistency checks are kept (A's config must not be sent to B),
  but an empty `serverStatusListKey` only blocks auto refresh; when there are only host/plugin built-in MCPs and no user MCP,
  that key is an empty string, and when the user clicks refresh a request must actually be sent.
- When skipped, log `[mcp] manual status refresh skipped` + reason, so a reproduction can tell from the log whether
  "no request was sent" or "a request was sent but stale state was read".
- `handleManualRefresh`: first `loadMcpFromUserDirectory`, and when the config is not ready add one
  `ensureLoadedForWorkspace` (and also sync-write the refresh input ref, otherwise a request in the same tick is still skipped by
  `config-not-ready`), then trigger the refresh as manual; the button enters a loading state meanwhile.
- On request failure show the `settings.mcp.refreshFailed` toast.

### Regression tests

- `apps/spark-cli/packages/adapters/tests/mcp-connection-pool.test.ts`: ping alive no reconnect /
  dead reconnect in place / already disconnected reconnect directly without ping / OAuth handshake undisturbed / no ping capability treated as alive /
  no ping when revalidate not requested / concurrent refreshes share one validation.
- `apps/spark-cli/packages/adapters/tests/mcp.test.ts`: ping success keeps connected;
  transport failure flips to disconnected and warns; JSON-RPC error judged alive; unknown server judged dead.
- `apps/spark-cli/packages/bootstrap/tests/mcp-protocol.test.ts`: connect mode carries `revalidate`,
  status mode does not trigger `connectConfiguredServers`.
- `packages/ui/test/mcpSettingsSectionStatusList.test.ts`: manual is not blocked by an empty key,
  the workspace consistency guard still applies to manual.

## Not done (can be opened separately)

- **Passive freshness**: `McpSettingsSection` still has no timed refresh aimed at connection status;
  the focus / visibilitychange refresh is gated by `!pendingMcpOAuthAuthorizationRefreshKey`,
  so it does not work for MCPs without an OAuth flow. Options: while the settings page is visible run a connect-mode refresh at low frequency (e.g. 60s),
  or have the agent push a notification when MCP status changes and the settings page subscribe (more accurate with no polling overhead).
  Note that connect mode will incidentally reconnect dead servers (stdio will respawn the process); this is a product trade-off.
- The auto-refresh `serverStatusListKey` is still computed only from the servers/plugins **list**, and is insensitive to connection status changes.
  Manual refresh already bypasses it; passive refresh needs to be designed together with it.
