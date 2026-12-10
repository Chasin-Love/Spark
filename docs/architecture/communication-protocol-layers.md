# Z Code Communication Protocol Layers (current facts)

> This document gives the simplest mental model for understanding the current process communication. It is a three-layer mental model of the project architecture, not a requirement that every link strictly passes through the same protocol stack.

## Remember the three layers first

```text
Layer 3: content - what to do
Layer 2: envelope - how to describe, number and match messages
Layer 1: transport - which pipe messages travel through
```

Think of it like sending a package:

```text
The item in the package = business content
The shipping label and packaging = message protocol
Trucks, roads, planes = transport channels
```

When sending, you pack from layer 3 downward; when receiving, you unpack from layer 1 upward.

## Layer 1: Transport

The transport only moves bytes or structured messages; it does not understand chat, files, Git or other business.

The current project's transports include:

- `MessagePort`: the local port between Renderer and Window Host.
- `stdio`: standard input/output between Host and `forge-cli`, and between `forge-server` and its Agent subprocesses.
- `WebSocket`: connects to an existing `forge-server`, or to the phone remote-control Relay.
- Electron IPC: platform calls between Renderer and Main.
- UtilityProcess `postMessage`: process control messages between Main and Window Host.

This layer answers: **"Which pipe does the message take?"**

## Layer 2: Envelope (Message / Call Protocol)

This layer wraps content into processable messages, solving:

- Is this a request, a response or an event?
- What is the request number?
- Which service and which method is called?
- Which request should a response match?
- How is the data serialized?

There are three main forms today:

### `@spark/rpc`

A generic Service call protocol supporting `call`, `response`, `listen` and event notifications. It is mainly used for:

- Renderer ↔ Window Host；
- Window Host <-> remote `forge-server`.

### Spark Protocol JSON envelope

The JSON request/response/notification envelope used between Host and `forge-cli`, with a typical structure like (some identity fields omitted for readability):

```json
{
  "id": 42,
  "method": "v4/command",
  "params": {
    "commandId": "cmd-123",
    "clientId": "desktop-client",
    "sessionId": "session-1",
    "type": "sendText",
    "payload": { "text": "你好" }
  }
}
```

These JSON objects are usually transported over stdio as NDJSON (one JSON per line).

### Typed IPC / `postMessage`

Main's control messages do not go through the generic `@spark/rpc`; they are structured objects with a `type` sent directly, for example:

```ts
{
  type: "attach-service-port",
  attachmentId: "...",
  clientMode: "desktop-continuous",
}
```

Here the `type` itself is the message routing information.

## Layer 3: Content (Business Meaning)

This layer defines the business meaning a message really expresses.

### V4 conversation protocol

V4 handles Agent sessions and conversation facts, for example:

- Commands: `createSession`, `sendText`, `stop`, `compact`, `switchModelConfig`;
- Command ACKs: accepted, rejected, expired, duplicate, etc.;
- conversation topic：snapshot、delta、`seq`、`revision`；
- Subscriptions, disconnect recovery, resync;
- `desktop-continuous` and `web-remote-replayable` delivery semantics.

V4's final source of truth and command arbiter is the workspace's `forge-cli`, not the Renderer, Main or Relay.

### Service API

Service API is the capability the Host exposes to the outside, for example:

- `fileService.readFile`；
- `terminalService.create`；
- `gitService.status`；
- `forgeAgentService.sendConversationCommandV4`；
- `forgeAgentService.subscribeConversationV4`。

Service API can carry V4, and can also carry non-V4 capabilities such as files, terminal and Git.

### Host control messages

What passes between Main and Host is process and connection control, for example:

- Initialize the Host;
- `ConnectRemoteWorkspace`；
- `AttachServicePort` / `DetachServicePort`；
- Re-bind the attachment after a Renderer reload.

These are not V4 conversation commands.

## Link-by-link mapping

| Link | Layer 3: content | Layer 2: envelope | Layer 1: transport |
| --- | --- | --- | --- |
| Renderer → Host | Service API, V4 commands/queries/subscriptions | `@spark/rpc` | `MessagePort` |
| Renderer → Main | platform operations | Electron IPC channel | Electron IPC |
| Main → Host | Host control messages | typed `{ type, ... }` | `postMessage` |
| Host → local CLI | V4, a few legacy operations | Spark Protocol JSON | stdio NDJSON |
| Host → `forge-server` | remote Service API, params may carry V4 | `@spark/rpc` | SSH stdio or WebSocket |
| `forge-server` → remote CLI | V4, a few legacy operations | Spark Protocol JSON | stdio NDJSON |
| Phone → Relay → Main | remote-control Service/V4 calls | relay envelope + `rpc-frame` | WebSocket |

Phone remote control also enters an existing Window Host through a shared-host attachment; Relay and Main only handle auth, pairing, heartbeat, frame passthrough and attachment scheduling, and do not hold conversation/task/stream business state.

## The full path of a remote `sendText`

```text
Layer 3: V4 sendText command
        │
        ▼
Renderer
  Layer 2: @spark/rpc calls sendConversationCommandV4(...)
  Layer 1: MessagePort
        │
        ▼
Window Host
  Layer 2: remote @spark/rpc Service call
  Layer 1: SSH stdio / WebSocket
        │
        ▼
forge-server
  Layer 2: Spark Protocol JSON, method = "v4/command"
  Layer 1: subprocess stdio
        │
        ▼
remote forge-cli
  CommandInbox arbitrates and executes sendText
```

The same V4 command can be carried by multiple "calls", but "command" and "call" are not the same concept:

```text
V4 command = a concrete business intent, such as sendText
V4 call = calling the Service API to deliver this command to the next hop
```

So the more precise wording for "Host → forge-server: V4 call" in the screenshot is:

> **A remote Service RPC whose params carry a V4 command or V4 query.**

## Related implementation entries

- [Code architecture overview](./forge-code-architecture-overview.md)
- [Message Flow](./message-flow.md)
- [`@spark/rpc` layered implementation](../../packages/rpc/src/index.ts)
- [V4 command schema](../../packages/shared/src/forge-protocol-v4/command.ts)
- [V4 transport schema](../../packages/shared/src/forge-protocol-v4/transport.ts)
- [Remote RPC connection](../../packages/server/src/remote/connect.ts)
- [forge-server stdio RPC server](../../packages/server/src/stdio.ts)
- [Agent Spark Protocol client](../../packages/services/src/spark-agent/forgeProtocolClient.ts)
