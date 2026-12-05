# Server Remote Workspace Connection

> **Status (2026-09-13)**: direct `kind:"server"` connection is still a dev-only entry and uses an ingress token (main spec §6.1, §15 item 5); this document's description of the Server interface, service ownership and Realtime boundary remains applicable. The process model described here as "SSH and WSL pool connections inside the Host, while Docker/Server use a dedicated connection" belongs to the pre-R3 old main path; SSH/WSL/Docker now uniformly use the Source Server main path, see `docs/architecture/r3-source-server-remote-architecture.md` §4.

## Background

The Desktop App already supports creating remote workspaces over SSH / WSL / Docker / Server. Each BrowserWindow has its own
Window Host, and the local and remote workspace tabs in the same window share that process; SSH and WSL pool connections inside the Host, while Docker/Server
use the dedicated connection of the corresponding logical session. The Host exposes the service/CLI scope of the corresponding workspaceKey to the
renderer, and the registry is not shared across BrowserWindows.

A remote server in Web mode already exposes `/ws` and hands the `ServiceCollection` to the Web UI through `ChannelServer`. This capability can be reused by the Desktop App, but it is not the same link as SSH remote: Desktop should not deploy or start another remote runtime; it should connect to an already-running Spark server and use the App UI to manage that server's workspaces, tasks, files, git and terminal.

## Goals

- Add a new remote target: `server`, meaning connecting to an already-running Spark Web/HTTP server.
- The Desktop App can open a server remote workspace just like it opens an SSH remote workspace.
- The remote server keeps owning the workspace runtime, Spark session/task, agent runtime, filesystem, git, terminal and workspace-level capability state.
- Desktop locally only owns the window, UI shell, server credentials, connection lifecycle and workspace tab/session binding.
- Do not change existing SSH / WSL / Docker remote workspace behavior.
- Do not spread mobile `/remote`'s replayable recovery semantics into the Desktop App's continuous main path.

## Non-goals

- Do not start a new Spark Agent runtime on the Desktop machine for server remote.
- Do not let Desktop main parse or store Spark task/session/stream business state.
- Do not treat the current bare `/ws` as a production interface that can be exposed on the public network long-term.
- V1 does not promise that locally queued messages survive a disconnect; sending is disabled while disconnected, and the UI realigns with the remote snapshot after reconnect.
- V1 does not support the Desktop App creating a new SSH / WSL / Docker session and then nesting it into a remote server; server remote only connects to an existing server.

## Process model

After R1 the Server connector runs inside the window's single Host and does not create an extra connector Host process. The remote server wire contract stays unchanged.

```text
Desktop renderer
  -> RemoteWorkspaceSessionStore
  -> MessagePort
  -> Window Host / remote-scoped attachment
      -> RemoteConnectionRegistry / dedicated server connection
      -> Node WebSocket wss://<server>/ws
      -> SocketProtocol
      -> ChannelClient
      -> RemoteServiceAccess
  -> remote Spark server
      -> ChannelServer
      -> ServiceCollection
      -> Spark task/session/agent runtime
      -> remote filesystem / git / terminal
```

The connector stays in the Node Host instead of a direct renderer connection, because:

- WebSocket auth headers, system proxy, TLS/certificates and network diagnostics fit better on the Node side.
- The renderer keeps consuming only `IServiceAccessor`, consistent with the existing remote workspace UI structure.
- main only thinly forwards connection control requests and the MessagePort; it does not carry RPC frame details or the reconnect state machine.

## Connection sequence

```text
User selects "Connect server"
  -> renderer validates form
  -> main forwards ConnectRemoteWorkspace to Window Host
  -> Window Host allocates remoteSessionId and creates dedicated connection
  -> connector calls GET /api/server-info
  -> connector opens wss://server/ws with auth
  -> connector creates RemoteServiceAccess
  -> Window Host exposes scoped MessagePort; main transfers it to renderer
  -> renderer registers remote session
  -> UI loads workspace state from remote services
```

Disconnect and reconnect:

```text
WebSocket close
  -> connector reports disconnected
  -> renderer marks remote workspace disconnected
  -> UI disables send / terminal write
  -> connector reconnects or user clicks reconnect
  -> new ChannelClient is created
  -> renderer re-registers services
  -> UI calls list/read snapshot APIs to converge
```

## RemoteTarget and Workspace Identity

New target type:

```ts
type ServerRemoteTarget = {
  kind: "server";
  url: string;
  name?: string;
  tokenRef?: string;
  workspacePath?: string;
  serverId?: string;
};
```

Identity isolation keeps following the existing rules:

```text
workspaceKey = workspaceIdentity?.trim() || workspacePath
```

A server remote `workspaceIdentity` must be built through the unified `buildRemoteWorkspaceIdentity()`, in the format:

```text
remote:server:<serverId>:<workspacePath>
```

`workspacePath` keeps expressing only the actual execution path on the remote server; tab dedup, session binding, cache key, queue key and persistence key use the `workspaceIdentity` fallback rules.

## Server interface

The existing `/ws` can stay as the RPC entry, but production-grade bootstrap and auth need to be added:

```text
GET /api/server-info
  -> serverId
  -> version
  -> protocolVersion
  -> authRequired
  -> workspaces[]

GET /api/health
  -> ok

GET /ws
  Authorization: Bearer <token>
```

The bare `/ws` used for deployment verification today only suits a controlled intranet or temporary debugging. The production entry must enable a token or equivalent auth, and logs must not record the raw token.

## Service ownership

Server remote cannot fully reuse SSH remote's service merge strategy. SSH remote still has much app-global state authoritatively managed by Desktop locally; server remote is more like connecting to a complete running remote Spark instance, and workspace/runtime-related state should be server-authoritative.

Recommended V1 ownership:

```text
Local Desktop authority:
  - theme / locale / window state
  - server target list
  - server token credential
  - desktop-only platform actions

Remote server authority:
  - file / git / terminal / file watcher
  - sparkTask / sparkSession / sparkAgent
  - skills / plugins / MCP / commands for remote workspace
  - model provider registry used by the remote runtime
  - workspace-level settings and task/session persistence
```

This requires a new `buildServerRemoteWorkspaceSessionServices()`; do not directly reuse SSH's `buildRemoteWorkspaceSessionServices()`.

## Realtime and queue boundary

When the Desktop App connects to a server remote it is still a Desktop continuous client:

```text
Desktop server remote:
  clientMode = desktop-continuous
  deliveryKind = continuous
  reconnect recovery = read snapshot / list tasks

Mobile /remote:
  clientMode = web-remote-replayable
  deliveryKind = replayable
  reconnect recovery = mirror gap + snapshot watermark + pendingCommands
```

V1 send policy:

- connected and task ready: go directly through the remote `zcodeTaskService` / `zcodeAgentService` existing send paths.
- disconnected: disable sending; do not pile up in a local renderer queue.
- A running task's stream is owned by the remote server; a Desktop disconnect does not kill the remote runtime.
- After reconnect, align the UI with the remote session/task snapshot.

If the product later requires that "prompts submitted while Desktop is disconnected are not lost either", switch server remote desktop sending to a host-accepted command queue separately, and make clear it does not affect the local Desktop continuous main path.

## UI entry

Add a `Server` type to the existing Remote Connection dialog, but currently open it only to the local development runtime:

```text
Remote Connection
  - SSH
  - WSL
  - Docker
  - Server
```

Display boundary:

- Local Vite dev start, or the Desktop platform explicitly marks `isLocalDevelopmentRuntime = true`: show the `Server` type card.
- production-mode packaged Desktop (both release and preview builds): do not show the `Server` type card, even if the product environment is configured as `test`.
- The gate uses only the local development runtime, not `SPARK_ENV` or intranet probing results; the display rules of SSH / WSL / Docker are unaffected.

Server form fields:

- Server URL
- Display name
- Token / credential
- Workspace selector (from `/api/server-info`; if there is no workspace list, allow typing the path manually)

After a successful connection, the sidebar shows it as a remote workspace. Disconnect state, reconnect button and error logs reuse the existing remote workspace UI patterns, but the copy distinguishes "Server connection" from "SSH connection".

## Verification plan

- Unit: `ServerRemoteTarget` schema, workspace identity construction, URL normalizer, token redaction.
- Unit: connector host reconnect state machine.
- Unit: server remote service merge does not misuse the SSH merge strategy.
- Integration: mock `/api/server-info` + `/ws` ChannelServer, verify the renderer can register a remote session and read workspace state.
- Integration: after WebSocket close the UI marks disconnected, and after reconnect it re-reads the snapshot.
- E2E: Desktop connects to a local test server, sends a prompt, and the task stream displays normally.
- Regression: SSH / WSL / Docker remote connection unaffected.
- Regression: mobile `/remote` still attaches to an existing host and adds no independent runtime.

## Current implementation status

- `RemoteTarget` / settings snapshot now have `kind: "server"`, and the server token is persisted through a credential key.
- The Server HTTP entry adds `GET /api/server-info`, returning `serverId`, version, protocol version, workspace list and the desktop continuous capability flag.
- The Desktop host connects to an existing server's `/ws` through a Node WebSocket and relays RPC with `RemoteServiceAccess`, without entering the SSH/WSL/Docker backend deploy path.
- Desktop server remote does not enable `relay_bridge` and keeps desktop continuous semantics; mobile `/remote`'s replayable recovery boundary has not spread to server remote.
- The renderer uses server-authoritative service merge for server remote; SSH/WSL/Docker keep the original local-global services + remote workspace services policy.
- The server remote runtime Provider Registry stays server-authoritative; the Desktop model settings page only edits
  the Local Environment, and the first-connection `onlyIfMissing` Provisioning is the only automatic copy entry, with no
  manual Local → Server sync action while running.
- The UI remote connection wizard has added the Server type and the URL / name / token / default directory fields in the local development runtime; production-mode packages do not show the type.

## Open questions

- Should server remote allow only HTTPS/WSS, or allow HTTP/WS in development.
- Can one server expose multiple workspaces; if so, the workspace list permission and refresh policy need to be defined in `/api/server-info` or a separate `/api/workspaces`.
- When multiple Desktop Apps connect to the same server at the same time, should the task owner, permission and elicitation UX show the current owner/client information.
