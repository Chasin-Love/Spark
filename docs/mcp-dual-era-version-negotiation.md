# MCP Dual-Era client version negotiation spec

> Status: implemented.
> Date: 2026-08-04.
> Protocol basis: MCP `2026-07-28` Versioning and Compatibility, stdio/Streamable HTTP
> Backward Compatibility。

## 1. Goals

The Spark MCP client supports two kinds of server at the same time:

- modern: MCP `2026-07-28` and later, using per-request `_meta` and `server/discover`, and not sending
  `initialize` / `initialized`；
- legacy: MCP `2025-11-25` and earlier, using the `initialize` / `initialized` handshake.

An ordinary MCP server has its era recognized automatically by the client by default; the built-in `node_repl` is fixed to modern
`2026-07-28`, keeping per-call execution stateless and workspace-scoped process sharing.

## 2. Configuration semantics

```ts
protocolVersion?: "legacy" | "auto" | "2026-07-28";
```

| Config | Client behavior | Purpose |
| ------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------- |
| unset, `stdio` / `http`                    | equivalent to `auto` | ordinary third-party MCP, compatible with both eras automatically |
| `auto`                                      | probe modern first; fall back to `initialize` only when it is determined to be legacy | explicitly declare dual-era |
| `legacy`                                    | send no modern probe, go straight to the old handshake | known old servers, avoiding the stdio sibling |
| `2026-07-28`                                | pin modern; fail when the server does not support it, no fallback allowed | built-in stateless `node_repl` |
| unset or any non-modern config, `sse` transport | go straight to legacy; the old HTTP+SSE transport does not carry the MCP `2026-07-28` per-request era | an already explicitly selected deprecated SSE endpoint |

Fixed configuration of the built-in server:

- `node_repl`: `protocolVersion="2026-07-28"`, `isolation="workspace"`; each `js` uses a one-time worker/kernel;
- No separate built-in `browser_use` server is registered any more.

Version negotiation only decides the wire era, and does not change process sharing. Even if an ordinary third-party MCP negotiates modern, it keeps using
the default session isolation; only the built-in `node_repl` explicitly selects workspace isolation.

The config file entry must accept and keep as is the three `protocolVersion` enum values above, covering stdio/http/sse; when omitted, no default is injected.
An illegal enum value or unknown field is still recorded as diagnostics and skipped per single server, and does not affect other servers or plugin configs.

## 3. Connection sequence

```text
普通 stdio/http server（protocolVersion 未配置或 auto）
        |
        v
server/discover + preferred modern version
        |
        +-- DiscoverResult ----------------------> modern
        |                                           |
        |                                           `-- 每个请求携带 modern _meta
        |
        +-- recognized modern error -------------> modern
        |    例如 UnsupportedProtocolVersion         |
        |                                           `-- 按 supported version 修正；不 initialize
        |
        `-- legacy evidence ----------------------> legacy
             stdio: 非 modern error / 合理超时         |
             HTTP: 4xx 且 body 非 modern error         `-- initialize -> initialized

内置 node_repl
        |
        v
pin 2026-07-28 -> server/discover
        |
        +-- 支持 2026-07-28 -> modern / stateless
        `-- 不支持或无法确认 ----> 连接失败；禁止 legacy fallback
```

The stdio `auto` / pin probe is executed by the MCP TypeScript SDK in a disposable sibling process. Spark
must give the probe a bounded budget: no more than 5 seconds, and no more than half of the server's total connection budget; the remaining budget is for the legacy
server's real session child start and `initialize`. The total connection timeout is still controlled by the existing `timeoutMs`.

An HTTP probe timeout means a network fault, and the server must not be judged legacy from it; the SDK should return a connection failure. Fallback is allowed only after receiving a spec-conforming
legacy HTTP response.

## 4. State and cache boundary

- The current connection's negotiation result is exposed as `modern` / `legacy` through `McpServerStatus.protocolEra`, used only for diagnostics and
  control-plane display, and not as a substitute fact for tool catalog readiness.
- The production log event `mcp.server.connected` of every successful connection must record at the same time:
  - `mcpClientName` / `mcpClientVersion`: the MCP client identity sent to the server;
  - `mcpVersionNegotiationMode`: the `auto` / `legacy` / `2026-07-28` policy the config actually adopted;
  - `mcpProtocolEra` / `mcpProtocolVersion`: the actual negotiation result after the SDK handshake completes.
  - `mcpConnectionId` / `mcpIsolation` / `workspaceKey`: the stable connection identifier in the connection pool, the isolation scope and
    the workspace identity; a session isolation connection must also record `sessionId`.
  - `mcpTransportPid`: the direct child process PID of the final stdio session transport; HTTP/SSE do not record this field.
- The config policy is not the negotiation result; when troubleshooting, `mcpProtocolVersion` must be the reference.
- Connection ownership and session leases must be recorded separately. `mcp.pool.lease.acquired` /
  `mcp.pool.lease.released` use the same `mcpConnectionId`, and record `sessionId`, `workspaceKey`,
  `mcpIsolation` and `refCount`. A shared workspace isolation connection must not be recorded on
  `mcp.server.connected` with a forged unique `sessionId`; the multi-session sharing relation should be expressed through lease events.
- `mcp.pool.connection.created` and `mcp.server.closed` must carry the same `mcpConnectionId`, so logs can
  trace creation, reuse and recycling along `sessionId -> lease -> connection -> stdio PID`.
- A client connection's era cannot be switched after connect completes; a reconnect negotiates again.
- A probe negotiation failure (`SdkError(EraNegotiationFailed)` / `UnsupportedProtocolVersionError`) is mapped on
  `McpServerStatus.failureKind` to `protocol_negotiation_failed` (the adapter recognizes it by structured error type,
  not by error text); the settings UI accordingly shows the failure guidance "Switch the protocol version to 'Compatible with old version'" (将协议版本切换为「兼容旧版」), rather than
  the misleading "Network unreachable" (网络不可达). The protocol version can be set by hand in the MCP server edit form (the `protocolVersion` dropdown, hidden for the sse form)
  or in the JSON config.
- Spark adds no cross-session era persistence. The SDK/transport may cache the current connection result internally, but must not reuse one server's
  result for a different server config, workspace identity or remote runtime.
- desktop `desktop-continuous` and mobile `web-remote-replayable` carry only the existing session/tool events; version negotiation
  does not enter the relay, snapshot, queue or owner state.

## 5. Failure and security rules

1. Not all JSON-RPC errors may be treated as legacy. A recognized modern error such as `UnsupportedProtocolVersionError`
   proves the server is modern, and the client can only fix the version or fail.
2. The stdio legacy judgment must not be bound to a single error code; an old server may return `-32601`, `-32602`, close the probe child
   or not respond within a reasonable time.
3. `protocolVersion="2026-07-28"` is a strict pin, and must not silently downgrade for "availability"; this guarantees the shared `node_repl`
   does not fall back to legacy persistent session/kernel semantics.
4. `protocolVersion="legacy"` must stay a byte-compatible old handshake, adding no modern header or `_meta`.
5. Browser Use's broker token, session registry and workspace identity checks are not affected by the negotiation result; modern
   `_meta` only provides host routing context, and cannot by itself, apart from the private child/broker and `requireSession`, become an authorization fact.

## 6. Acceptance cases

| ID | Config/Server | Expected |
| ----- | -------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| MVN01 | ordinary stdio, version unset, modern | default `auto`, negotiates `modern`, sends no legacy initialize |
| MVN02 | ordinary stdio, version unset, legacy | the sibling probe decides legacy, the real child completes initialize, tools available |
| MVN03 | ordinary Streamable HTTP, version unset | default `auto`; a recognized modern error does not downgrade, only a legacy response downgrades |
| MVN04 | any transport, explicit `legacy` | no probe, keeps the old initialize behavior |
| MVN05 | built-in `node_repl` | pin `2026-07-28`, `protocolEra=modern`, connection fails when the server does not support it; the workspace can share the connection |
| MVN06 | explicit legacy / `sse` | fixed legacy, produces no disposable modern probe |
| MVN07 | auto stdio server does not respond to the probe | the probe ends within the bounded budget; after fallback/total connection timeout no sibling process or its derived processes remain |
| MVN08 | any server connects successfully | `mcp.server.connected` includes the client identity, negotiation policy, actual era and exact protocol version |
| MVN09 | session/workspace isolation connection | connection, lease and close logs can be correlated by `mcpConnectionId`; a stdio connection records the PID, and a shared connection correlates sessions through several lease logs |

Focused adapter/process tests prove negotiation and cleanup; the Browser Use bundle smoke test keeps proving the real modern stdio
server. This change does not change the conversation UI/product state, and adds no conversation E2E state combinations.

Also add a Desktop real-process E2E `packages/desktop/test/e2e/settings/mcp/mcp-dual-era-version-negotiation.test.ts`,
which starts modern/legacy stdio fixtures from a real CLI config in an isolated HOME, and reads from the worker-specific
`SPARK_LOG_DIR` the `mcp.server.connected` JSONL. This E2E must lock down all of the following at the same time:

- The modern fixture actually negotiates `2026-07-28`, with no legacy `initialize`;
- The legacy fixture completes `initialize` through the real session child after the disposable probe;
- A separate fixture whose config file explicitly specifies `legacy` is kept, the log policy is `legacy`, and the wire has only the old handshake and no `server/discover`;
- The config policy, era and exact protocol version in the log are consistent with the fixture wire record;
- After the probe child exits, each active consumer keeps only its own real session process; when Desktop has both a settings and a
  draft/session consumer, the E2E identifies the leftover probe by the surviving PID lacking `tools/list` in the wire, and no longer wrongly limits
  the fixture's global surviving process count to 1.

This case sends no provider request; its realism comes from the full product process chain Electron -> Local Host -> Spark Agent -> MCP
client -> stdio server.
