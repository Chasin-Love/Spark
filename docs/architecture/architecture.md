# Spark early layered architecture (historical)

This doc records the layering background from when the project started as shared UI + Channel RPC + service interfaces. It no longer describes the current Host count,
remote topology, Root props or conversation data flow; for current facts read
[Z Code code architecture overview](./forge-code-architecture-overview.md).

## Design principles still in effect

- Desktop, Web and mobile remote reuse `packages/ui`, with platform differences handled through dependency injection.
- The UI depends on service/protocol interfaces, never calling Repo, Node implementations or Electron main directly.
- `packages/rpc` provides only channel, transport, proxy, event and logging middleware, owning no business semantics.
- `packages/services` defines the Host business interfaces and Node implementations; `packages/client` creates the service proxies.
- `packages/desktop` / `packages/web` handle platform assembly, never leaking platform objects back into the shared UI.
- A new service should still register its descriptor, implementation, accessor and client proxy, keeping browser-safe type imports.

## Early assumptions no longer valid

Early docs described the system as "one server + three entries: HTTP/WebSocket/stdio", and had the renderer assemble chat state
from task/session events itself. Those assumptions have been replaced by the following implementation:

```text
Old: Renderer reducer -> task state -> UI
New: Spark CLI ProductProjection -> V4 topic -> read-only UI store

Old: one abstract server carrying every deployment form
New: a per-window Host/service graph + workspace-scoped CLI + remote attachment
```

Other content equally invalidated:

- `Root` assembling platform capabilities directly through `credentialStore` / `onConnectRemote` props;
- The UI using `window.forge` or service concrete singletons;
- Credentials exposed to the renderer directly through the platform bridge;
- The task list, conversation rows, queue and stop/fork availability uniformly owned by the renderer store;
- Remote workspaces identified by `workspacePath` alone.

## Current dependency direction

```text
packages/shared  <- schema / platform contracts
packages/rpc     <- transport / channel mechanics
packages/services<- Host service interfaces + Node implementations
packages/client  <- typed service proxies
packages/ui      <- hooks + V4 projection consumers
desktop/web      <- platform composition
apps/spark-cli   <- Agent runtime + V4 authority
```

Cross-domain code may depend only on the other side's public Types/contracts. New conversation protocol changes land first in
`packages/shared/src/forge-protocol-v4/`, then sync to the CLI, Host transport and multi-end consumers.

## Current entries

- [Code architecture overview](./forge-code-architecture-overview.md)
- [Message Flow](./message-flow.md)
- [RPC architecture](./rpc.md)
- [Spark Protocol](../forge-protocol.md)
