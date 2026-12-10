# Process Topology: Connection Isolation and CLI Authoritative Facts

> Current facts (V4 wire v3): desktop and phone share the same session/runtime fact source, but have mutually isolated connection, subscription and delivery policies. relay, desktop main and the renderer are not conversation fact sources.

## 1. One Fact Chain, Two Delivery Boundaries

```text
Desktop renderer / SSH/WSL/Docker window
  attachment A
  { connectionId=A, clientMode=desktop-continuous }
  profile=continuous
          │
          │ owned subscriptions only
          v
┌──────────────────────── Host process ────────────────────────┐
│ connection-scoped service facade                            │
│   A registry: sub-a1, sub-a2                                │
│   B registry: sub-b1                                        │
│   route(frame) -> attachment port of owner(subscriptionId)   │
│                                                              │
│ owner / lease / stale-run: only routes cross-host commands and blocking requests │
│ relay/main: auth, pairing, heartbeat, payload/congestion-signal passthrough           │
└──────────────────────────┬───────────────────────────────────┘
                           │ stdio / @spark/protocol-v4
                           v
┌──────────────────────── CLI runtime ─────────────────────────┐
│ event log -> Projection -> per-subscriber publisher          │
│ CommandInbox FIFO -> queue/guided row/transcript             │
│ transcript / marker / child metadata: sourceCommandId        │
└──────────────────────────────────────────────────────────────┘
                           ^
                           │ shared-host attachment (no separate runtime)
Mobile / Web remote        │
  attachment B             │
  { connectionId=B, clientMode=web-remote-replayable }
  profile=replayable
```

The same session can be subscribed by A and B at the same time. The intermediate frames each end sees may differ by profile, but the final projection must match field by field; either end's slow consumption, resubscription or closing must not replace or pollute the other.

## 2. Trusted Connection Context

Each RPC attachment gets an unforgeable connection context created by the host when it is established:

```ts
interface TrustedConnectionContext {
  connectionId: string;
  clientMode: "desktop-continuous" | "web-remote-replayable";
  deliveryProfile: "continuous" | "replayable";
}
```

The mapping is a fixed product boundary, not guessed from UI parameters or the underlying socket type:

| attachment                            | trusted `clientMode`       | profile      |
| ------------------------------------- | ----------------------- | ------------ |
| local desktop window                          | `desktop-continuous`    | `continuous` |
| SSH / WSL / Docker desktop window           | `desktop-continuous`    | `continuous` |
| phone `/remote` shared-host attachment | `web-remote-replayable` | `replayable` |
| Web remote / relay WebSocket          | `web-remote-replayable` | `replayable` |

`forge-server /ws` fixedly uses replayable for all ordinary connections; even if the caller carries the old
`x-forge-rpc-client-mode` header, the connection cannot be upgraded to continuous. The desktop
server-remote Node host must first request, under the protection of the existing server auth middleware,
`POST /api/rpc-host-capability` for a short-lived, one-time random capability, then place it in the
Node-only header and connect to the dedicated `/ws/host`. The server establishes the continuous
trusted relay attachment after consuming the capability, and still assigns a new `connectionId` to that attachment. An open/no-token
server follows the same explicit request-and-consume-once flow; forging a role header alone or replaying a capability cannot obtain
trusted role。

```text
Desktop Node host
  │ POST /api/rpc-host-capability (reusing server auth)
  v
short-lived capability ── first consumption ──> GET /ws/host ──> continuous trusted relay
       │                              │
       └─ expired / replayed: rejected          └─ server generates the connectionId

Browser / any ordinary client
  └─ GET /ws (old mode header ignored) ──────────> replayable terminal
```

`hello/clientHello` only completes wire v3 negotiation, connection identity confirmation and telemetry identity registration. The client may report a stable `clientId`, version, and a display-purpose `clientKind`, but cannot override the host-injected `connectionId/clientMode/profile`. UI-facing `subscribe` no longer accepts `deliveryProfile` or `clientMode`.

Remote workspace connection, subscription, commands and caching keep flowing through `workspaceIdentity` and `remoteSessionId`. The identity key is always `workspaceIdentity?.trim() || workspacePath`; file I/O and process cwd use `workspacePath`.

## 3. Connection-Level Subscription Registry

The host builds an independent registry per attachment, with a minimal index of:

```text
connectionId -> subscriptionId -> { topic, profile, visibility, state }
subscriptionId -> owning attachment port
```

Normative rules:

1. A resubscription to the same topic on the same connection only replaces that connection's own old subscription; different connections never replace each other.
2. A CLI downstream frame can only be written to the port owning that `subscriptionId`. Broadcasting workspace-wide first and letting the phone drop desktop frames by subId is forbidden.
3. When an attachment port closes, the handshake fails or the connection is reclaimed, the facade must unsubscribe all subscriptions of that registry in one pass and release fragment assembly and buffers.
4. When the attachment is rebuilt or the CLI runtime epoch changes, the client automatically resubscribes with the current legal base; on epoch mismatch it goes through snapshot.
5. `onSaturated/onDrained` are connection-level flow-control signals. The phone link can pass them through relay/main to the owning attachment, but relay/main does not interpret topic, seq, queue or snapshot.
6. Pending ownership is established before subscribe is sent; the server puts the initial frame into a request-scoped
   post-response outbox, and the connection fixedly writes NDJSON in `response -> initial notification` order. Even if the two lines
   sit in the same read, early frames before the host/UI/task-index ACK can only enter bounded staging; once the ACK binds the
   `subscriptionId` they are released in original order to the single owner, and close / stale generation clears references. task-index
   overflow clears that generation's staging and marks recovery-needed; the fault semantics of host/UI physical staging overflow
   stay in 04B. The UI transport must also wait for the store to write `subscriptionId` and explicitly activate before delivering.
7. unsubscribe must generate a complete
   `{ topic, subscriptionId, connectionId }` route from an owned registry entry; the CLI publisher only deletes subscriptions matching all three exactly, never broadcasting
   by bare `subscriptionId` across multiple topics.

## 4. Ownership of Authoritative State

| State                                    | Sole authoritative location                                         | Other layers' responsibilities                               |
| --------------------------------------- | ---------------------------------------------------- | ---------------------------------------- |
| session event log / projection          | CLI                                                  | host only routes and boundedly buffers; UI applies          |
| committed busy/running input                | CLI `CommandInbox` / runtime queue                   | UI only keeps an optimistic overlay             |
| uncommitted drafts, scroll position                    | current client                                           | does not enter protocol facts                           |
| command idempotency results                        | CLI LRU + transcript/marker/child + discarded ledger | UI 24h pending registry for reconciliation         |
| subscription buffer / fragment assembly | per-connection/subscriber volatile state                    | dropped on close, recovered by resync                 |
| owner / lease / stale-run               | host routing layer                                          | ensures single owner, blocking responses and correct cross-host commands |

Phone V4 no longer goes through the host runtime command queue. All committed input, from desktop or phone, enters the same `CommandInbox` FIFO in CLI serial admission order. owner/lease cannot be removed because the shared-host main path exists: remote workspace, bot/proxy, cross-host fallback and blocking requests still rely on it, but it no longer owns a second conversation queue.

## 5. Fork Process Boundaries

When running, forking an earlier stable assistant only copies the stable transcript, the fork-point config and the goal state before the fork point inside the CLI:

```text
parent runtime (keeps running) ── stable boundary ──> child transcript
shared workspace             ── no rewind / no checkpoint copy ──> shared as-is
parent queue/active/background/continuation ──X──> child
```

The existing workspace checkpoint behavior of completed/idle fork is not expanded this round. A running fork does not enter the legacy bridge with `ensureNoActiveTurn`.

## 6. Three Implementation Gates

This closed loop is delivered in dependency order; a later gate must not go live by bypassing an earlier one:

1. **Connection, subscription, frames and recovery**: trusted attachment context, owned routing, 1 MiB physical frames, subscriber buffer and automatic resync.
2. **Authoritative input, queue and idempotency**: unified CLI FIFO, `ConversationInputIntent`, `commands/query`, `sourceCommandId` and discarded reconciliation.
3. **Stable assistant fork**: single target resolver, running conversation-only fork and duplicate-child closeout.

Final invariant: every committed input must be in exactly one of `queue / guided row / transcript / explicit rejected|failed|discarded`; there must be no "UI cleared, but the CLI authoritative layer has no record".
