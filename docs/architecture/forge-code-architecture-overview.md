# Z Code code architecture overview (current facts)

> This document is the current entry point for the process and layering architecture. Historical proposals and migration plans do not override this document's account.

## One-sentence model

Z Code can run multiple workspace windows; each window has exactly one Window Host, and each workspaceKey has at most one chat CLI. The Renderer accesses capabilities only through the service/protocol boundary; the CLI holds the authoritative conversation state. Connections and scoped services of remote workspaces are also managed by the same Host of that window.

```text
Electron App
├─ Main Process（调度/原生能力/attachment 中转）
└─ Workspace Window（每个窗口独立一组）
   ├─ Renderer
   └─ Window Host（唯一 PID）
      ├─ LocalSource
      │  ├─ workspaceKey A ── stdio ── forge-cli A
      │  └─ workspaceKey B ── stdio ── forge-cli B
      ├─ RemoteConnectionRegistry
      │  ├─ SSH / WSL pooled connection
      │  ├─ Docker / Server dedicated connection
      │  └─ remoteSessionId -> workspaceKey scoped services
      ├─ ControllerProjection（workspace/task 列表事实）
      └─ AttachmentRegistry
         ├─ desktop-continuous
         └─ web-remote-replayable
```

Windows, Hosts, connections, and workspaces are not the same layer: a window Host isolates local CLIs by workspaceKey and maintains remote connections and logical sessions in-process. SSH shares one connection and one remote `forge-server` within the same window and same normalized target; WSL shares connections by normalized distro/user and keeps the existing 60-second idle TTL/running-task protection; Docker and Server keep dedicated connections. All transports still keep an independent `remoteSessionId`, attachment, and workspaceKey; connection reuse does not mean workspace identities merge.

## Process responsibilities

### Main Process

Only platform orchestration: window lifecycle, native dialogs, external URLs, OAuth callbacks, supervision of the single per-window Host Process, remote connection control requests, thin forwarding of MessagePort/broadcast/remote-control attachments, and log intake. Main owns no connection pool, logical session lifecycle, task projection, row, stream, queue, snapshot, goal, or interaction state; `remoteSessionId` is assigned by the Window Host.

### Renderer

Owns the React UI, routing, layout, and local state such as drafts/scroll/focus; sends intents through hooks/service proxies and the V4 transport; subscribes to snapshots/deltas to render projections. The Renderer never calls Repo/Node/CLI directly and maintains no second authoritative conversation.

### Host Process

Initializes window-local services via `createLocalServices({ parentPort })` and maintains `RemoteConnectionRegistry`, `ControllerProjection`, and `AttachmentRegistry` in the same process. The Host picks or starts a local CLI per workspaceKey, or routes a scoped facade to the remote authoritative service; list membership, online/running/waiting facts and list write routing are held by the Controller, but the Host never assembles conversation rows, stream, permission, or runtime snapshot for the CLI reducer.

A window registers exactly one realtime `hostId`. Each attachment independently holds a trusted `clientMode`, subscription, seq, backpressure, and dispose; closing one attachment does not destroy a connection that still has other owners. On remote disconnect, the last trusted task projection is kept and marked offline, all IO/mutations fail closed, and falling back to local is forbidden; after reconnect, a new source snapshot atomically replaces it.

Real window close, app quit, and update install wait only for that window's single Host; inside the Host, attachments, the remote registry, and local services are released with bounds. A mobile attachment disconnect only releases the attachment and never enters the Host shutdown barrier.

### forge-cli

Each workspaceKey has at most one chat CLI process. The CLI hosts the session/core runtime, V4 command inbox, idempotency/CAS arbitration, ProductProjection reducer, conversation topics, queue, goal, interaction, tool, and model runtime state.

## Workspace Identity

```text
workspaceKey = workspaceIdentity?.trim() || workspacePath
```

- Identity/isolation uses workspaceKey: CLI mapping, session binding, caches, queues, persistence, and cross-process correlation.
- File execution uses workspacePath: cwd, file reads/writes, Git, and path display.
- SSH/WSL/Docker must carry `workspaceIdentity`; remote control also threads `remoteSessionId` throughout.

Never derive identical workspace identity from identical remote paths, and never hand-write remote identity formats in business code.

## Monorepo layering

| Module              | Responsibility                                           |
| ------------------- | -------------------------------------------------------- |
| `packages/shared`   | Cross-process types, V4 schemas, workspace identity, platform contracts |
| `packages/rpc`      | Channel RPC, MessagePort/WebSocket transports, log middleware |
| `packages/services` | Host business service interfaces and Node implementations |
| `packages/client`   | Service proxies and client transport assembly            |
| `packages/ui`       | Platform-agnostic React UI, hooks, V4 projection store   |
| `packages/desktop`  | Electron main/preload/renderer/host shell                |
| `apps/spark-cli`    | Agent core, commands, projection, and app-server         |

```text
UI -> hooks/types -> service/protocol contracts
Host services -> adapters/interfaces -> runtime implementations
Desktop/Web shells -> dependency injection -> shared UI
```

The UI must not call Repo directly, Services must not reference concrete Runtime implementations, cross-domain imports of non-Types modules are forbidden, and circular dependencies are forbidden.

## Conversation data flow

```text
UI command
  -> Host transport
  -> workspace CLI command inbox
  -> core events
  -> ProductProjection
  -> snapshot/delta
  -> SessionDataLayer
  -> ConversationProjectionStore
  -> UI rows/status/composer
```

Desktop and mobile share this fact chain. The difference is only the delivery profile: desktop is continuous; mobile is replayable and restores from snapshots on gaps. relay/Main must not sink business state.

## Platform abstraction and UI rules

- The UI accesses platform capabilities such as directory picking and external links through `IPlatformService`.
- Components obtain dependencies through hooks like `useServices()` and `usePlatform()`, never using `window.forge` or service singletons directly.
- Desktop/Web/Mobile differences are handled by assembly and dependency injection, never hard-coded platform branches in shared components.

## Current-facts entry points

- [通信协议分层](./communication-protocol-layers.md) (Communication protocol layers)
- [Spark Protocol](../forge-protocol.md)
- [Message Flow](./message-flow.md)
- [Web Remote Control Architecture](../web-remote-control/web-remote-control-architecture.md)
- [Task Realtime Sync](../web-remote-control/task-realtime-sync.md)
- [Chat Message Queue](../ui/chat-message-queue.md)
