# V4 conversation architecture: current state and doc navigation

Updated: 2026-07-15

The V4 conversation main chain has landed: the CLI maintains canonical facts, the command inbox, and the product projection;
Host/relay forward connections and topics; renderer/web subscribe to the projection, send commands, and keep only local UI state.

This directory mixes two kinds of docs:

- Current specs: schema, recovery, fault, sessions-index, and others still constrain the live code;
- Implementation trail: phasing, review, deletion/parity record the migration rationale; legacy paths, line numbers, and "to be implemented" in the body
  only reflect their state at the time.

For product semantics read [Conversation Product Protocol](../conversation-product-protocol.md) first; for the system overview read
[Spark Protocol](../zcode-protocol.md) and [Message Flow](../architecture/message-flow.md) first.

## Current topology

```text
Electron / Web / mobile remote
  |-- SessionPane + read-only projection stores
  |-- command(commandId, clientId, baseRevision, payload)
  `-- local draft / scroll / focus / optimistic overlay
          |
          | @spark/rpc MessagePort / remote attachment
          v
Host connection scope
  |-- trusted clientMode / connectionId
  |-- owned topic subscription routing
  |-- runtime generation / stale subscription cleanup
  `-- no conversation reducer or second queue
          |
          | @spark/shared/zcode-protocol-v4 over stdio
          v
Spark CLI
  |-- transcript + session metadata + goal facts
  |-- V4 command inbox / durable input admission
  |-- ProductProjection + SessionsIndexProjection
  |-- topic publisher: snapshot / delta / seq / logEpoch
  `-- runtime config, queue, interaction and active/background work
```

Phone `/remote` connects through a shared-host attachment to the desktop's existing Local/Remote Host carrying the target workspace scope. relay and
desktop main only do authentication, pairing, heartbeat, and frame/app payload passthrough; they never own session, queue, snapshot, or
projection.

## Current invariants

- The conversation UI renders from projection rows and never re-derives turn, timeline, endedness,
  or action availability from a flat message array.
- Commands use the `commandId` idempotent identity and an optional `baseRevision`; ACK and later projection have a clear split of duties.
- Every attachment/subscription has independent ownership, generation, seq, and recovery; downstream frames are only delivered to the owner port.
- desktop is continuous online delivery; mobile remote is replayable recovery. Both ends share the CLI facts,
  but a recovery frame must never spread into the desktop online main chain.
- Snapshots replace atomically; deltas must be contiguous; a gap/epoch change triggers resync, and while a recovery is in flight a late online frame must not overwrite it.
- The session queue and interaction pending state live in the CLI; Host, relay, and renderer never build a second accepted queue.
- identity/cache/topic isolation uses `workspaceIdentity?.trim() || workspacePath`; path execution still uses
  `workspacePath`, and the remote chain also carries `remoteSessionId`.
- `tasks-index` owns the persistent task row set plus organizational state like pin/archive/group/unread; `sessions-index` only owns
  list liveness and real-time detail summaries; the client does a field-level join with the task row as the left table.

## Current code entry points

| Layer | Entry point |
| --- | --- |
| V4 schema | `packages/shared/src/zcode-protocol-v4/` |
| UI transport/store | `packages/ui/src/v4/agentConversationTransport.ts`、`conversationProjectionStore.ts`、`sessionDataLayer.ts` |
| UI pane/commands | `packages/ui/src/v4/SessionPane.tsx`、`ConversationComposer.tsx` |
| Host/service route | `packages/services/src/spark-agent/zcodeAgentConnectionScope.ts`、`zcodeAgentService.ts` |
| CLI gateway | `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/v4-gateway.ts` |
| CLI projection | `product-projection.ts`、`sessions-index-projection.ts` |
| CLI commands | `apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/` |

## Doc index

| Doc | Current role |
| --- | --- |
| [01-topology.md](./01-topology.md) | topology and responsibility design; read with the current overview |
| [02-projection.md](./02-projection.md) | projection design and decision rationale |
| [03-commands.md](./03-commands.md) | command/ACK/inbox spec and open items |
| [04-sync-and-recovery.md](./04-sync-and-recovery.md) | topic subscription, seq, snapshot, recovery constraints |
| [05-transport-and-backpressure.md](./05-transport-and-backpressure.md) | transport/wire/backpressure spec |
| [06-ui.md](./06-ui.md) | V4 UI design and implementation trail |
| [07-persistence.md](./07-persistence.md) | canonical facts, projection rebuild, and migration |
| [08-phasing.md](./08-phasing.md) | historical phasing and cleanup trail, not the current progress board |
| [09-protocol-schema.md](./09-protocol-schema.md) | early schema design; on field conflicts, code and 10 win |
| [10-protocol-spec.md](./10-protocol-spec.md) | V4 field-level master spec |
| [11-deletion-plan.md](./11-deletion-plan.md) | historical deletion execution checklist |
| [12-fault-catalog.md](./12-fault-catalog.md) | fault/reason code vocabulary |
| [13-golden-test-mapping.md](./13-golden-test-mapping.md) | case-to-reducer/protocol/WDIO evidence mapping |
| [14-sessions-index.md](./14-sessions-index.md) | sessions-index current spec and implementation entry |
| [design-review.md](./design-review.md) | pre-migration code audit and risk trail |
| [review-meeting-brief.md](./review-meeting-brief.md) | historical review input, not a current-state summary |
