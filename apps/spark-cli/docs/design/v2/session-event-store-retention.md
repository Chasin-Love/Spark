# Session Event Store retention policy (turn-window eviction of the in-memory event store)

Status: **confirmed, implement per this spec**

## Problem

Each Spark Protocol session record holds an in-process `InMemorySessionEventStore`. It does two things:
assigns a `sequenceNumber` to every `SessionEvent` (the sole source of truth for the order of live / replay / snapshot), and provides
event reads for legacy replay, V4 cold resume, and rewind / fork / checkpoint.

The problem is that it keeps transient events at the same frequency as the message stream, such as `model_streaming` (per token) and `tool_call_progress`, resident permanently,
and `append` also copies in full with `[...events, e]` every time. While the session is resident, memory grows linearly with tokens, and GC pressure grows
as O(n^2); the desktop legacy `session/subscribe` also keeps the session resident and never reclaimed, and the two together are the "bigger the longer it is used".

## Conclusion

Change only the **retention policy**: do not change the `SessionEventStorePort` interface, do not change where sequence numbers are assigned, and do not change the objects received by the live sink.

1. `append` does an in-place `push`; `getLatestSequenceNumber` is returned by an independent monotonic counter, and no longer takes "the last event still resident".
2. Transient events (`TRANSIENT_SESSION_EVENT_TYPES`) are bucketed by `turnId`. After a turn ends (`turn_complete` / `turn_error`)
   they are **not** evicted immediately; when the next `turn_started` arrives, the transient buckets of all ended turns are evicted (one turn of lag).
3. Time fallback: if an ended turn has no successor turn within `SEALED_TURN_TRANSIENT_GRACE_MS = 120_000`, the protocol server borrows the existing
   60s resource sampling beat to call `pruneSessionEventStores()` for eviction. The reason is that a subagent child session has only one turn and never waits for
   the next `turn_started`; on a real device one child session once left about 10 thousand delta entries until the record was reclaimed by the pool. A turn in progress is not affected.
4. Non-transient events keep their count, but when a sealed turn is evicted, its `model_request` gets a **metadata slimming** (see the next section), and the other non-transient events are kept permanently as is.
5. `deleteSession` is called when the session record is released (`session/close`, creation failure, idle deactivation).
6. The retention mode is a constructor argument: `turn-window` (default) and `unbounded` (rollback / comparison tests).

### model_request metadata slimming (revised 2026-09-30)

The original item 4 said "the number of non-transient events is of the same order as messages, and itself has a compact boundary", which proved untrue in measurement: `model_request.payload.messages`
is the **complete context** sent to the model on every request, one per tool iteration, and compact only truncates the context of later requests, and does not reclaim old events already resident.
In the same session over 214 turns (99 compacts), the measured CLI heap after GC grew linearly from 102MB to 264MB, the event store's resident growth was about 150MB,
and the bulk was the messages of these historical requests.

`messages` has no reader in the in-memory store:

| Reader | Fields used |
| --- | --- |
| `bootstrap/src/forge-protocol/session-mapper.ts mapModelRequestPayload` | uses only `messages.length` (and the comment states explicitly that the full context is not pushed to the desktop) |
| `core/src/runtime/methods/usage-observability.ts` | uses only the timestamp |
| `tui/src/app-events.ts` | only sets state |
| `server-operations.ts` title filter | uses only `querySource` |
| debug analyzer (`packages/debug/server`) | reads the JSONL written by the event sink, **does not read the in-memory store**; the live sink still receives the complete event |
| rewind / fork / checkpoint / V4 projection | does not consume `model_request` |

Rule: when the `turn-window` policy evicts a sealed turn (same-turn lag / time-fallback beat), the resident copy of that turn's `model_request`
is replaced by a new object whose `payload` drops `messages` and adds `messageCount` (`slimRetainedModelRequest`); the event itself,
`sequenceNumber` and the other payload fields are unchanged, and the object `append` returns to the live sink is unchanged. A turn in progress and the `unbounded`
mode keep the complete messages (test doubles and comparison tests depend on it to assert the request trace). `mapModelRequestPayload` reads `messageCount` first,
and stays compatible with the old complete payload.

### Why lag by one turn

`appendEvent` first does `eventStore.append`, then writes the message to sqlite, then notifies the live sink. Right after a turn ends the message may not yet be on disk;
for an unpersisted turn, V4 cold resume falls back to assembling text from in-memory transient events. When the next turn starts (the user sent another message), the messages of the previous
turn must already be persisted, and eviction is safe at that point and does not need to feed the persistence result back to the store. The cost is that memory always keeps the transient events of
one more completed turn, which is a bounded constant.

## Timing

```text
turn 1 started ──► delta ×N ──► model_complete ──► turn_complete ──► turn 2 started ──► ...
     │               │                                   │                 │
     │  retain       │  retain (turn 1 open)             │ seal turn 1     │ evict turn 1 transient
     │               │                                   │ (still retained) │ open turn 2
seq  1               2..N+1                              N+3               N+4 (counter never goes back)
```

## Contract (dependencies verified one by one before implementation)

| Dependency | Source | Constraint |
| --- | --- | --- |
| single source of seq | `core/src/runtime/methods/events.ts` `appendEvent`; `v4-gateway.ts normalizeRuntimeEventSequence` drains continuously by raw seq | transient events still get their seq via the store and are handed to the live sink as is |
| `getLatestSequenceNumber()+1` appends a new event | `assistant-feedback-persistence.ts`, `v4-bridge.ts` | the sequence number comes from an independent counter, and eviction does not roll it back |
| V4 cold resume cursor | `v4-bridge.ts loadPersistedEvents`: originally `max(events.sequenceNumber)` | changed to take `getLatestSequenceNumber` in sync with `getEvents` (`Promise.all`, no await between the two calls, a consistent snapshot) |
| legacy protocol seq | `server-operations.ts getProtocolEventSeq` uses the record-level `seqBySourceEventKey / lastSeq` | the protocol seq of an evicted event is still kept on the record, replay just skips them, and seq stays continuous and monotonic |
| V4 projection | `product-projection.ts` consumes `model_streaming` only in `isRunning()`; `cold-event-merge.ts` lists `model_streaming / model_complete` as transcript-derived, and completed turns are synthesized from messages by `transcript-hydration.ts synthesizeEventsFromMessages` | a turn in progress must be kept; the transient events of a completed and persisted turn are redundant |
| `model_complete.content` carries the full text | `contracts/src/events/session.events.ts` | the text of a completed turn does not depend on deltas |
| reducer / rewind / fork / checkpoint / file-changes / subagent child sessions | each consumer only filters low-frequency types | not affected |
| legacy replay `session/events` / `session/subscribe afterSeq` | `server-operations.ts readProtocolSessionEvents` | **behavior change**: the batched `model.streaming` of completed turns is no longer replayed; legacy text always comes from snapshot messages / `session/messages`, and `ModelComplete` itself is not mapped to a protocol event |

## Transient event set

`TRANSIENT_SESSION_EVENT_TYPES = { model_streaming, tool_call_progress, streaming_tool_ledger_updated, model_network_status }`，
Single source is `@spark/contracts`. When a new event type is added, if it is at the same frequency as the message stream it must be added to this set at the same time, with a reducer-ignore assertion added.

## Independent release boundaries for call and replay caches

- When the V4 raw event cache is stored it reuses `slimRetainedModelRequest`, keeping the ID, sequence number and messageCount, and does not modify the complete live input. The EventStore replacing an object cannot release old objects already held by other caches, so every holder must slim on its own.
- Every model call owns a releasable status sink. On success, exception or cancellation leaving the scope, the runtime, events and callback references are cleared. An ALS copy may keep the sink shell, but cannot extend the lifetime of turn data. Late states after release are no longer written; operations that entered publish before release may complete.
- Ordinary calls, compact, titles, goal verification, workspace text generation and sampling use the same release boundary.
- Regressions cover raw cache isolation from live input, continuous sequence numbers, late states after the end, and that events/runtime can be GC-reclaimed while the sink shell is retained.

## Observability

`getStats()` returns `sessions / events / evictedEvents / retainedTransient`, together with the in-process memory local diagnostics log
(repo root `docs/monitoring/memory-diagnostics-log.md`) it writes `eventRows / eventEvicted / eventTransientRetained`,
so the online effect of the policy can be verified directly.

## Implementation

- `packages/contracts/src/events/session-event-retention.ts`: transient set + pure state machine policy
- `packages/contracts/src/events/in-memory-session-event-store.ts`: the store implementation (`@spark/adapters/storage` keeps re-exporting the factory of the same name)
- `packages/bootstrap/src/forge-protocol/server-types.ts`: the `deps.createSessionEventStore(sessionId)` injection point, default turn-window
- `packages/bootstrap/src/forge-protocol/server-operations.ts` / `session-residency.ts`: record release calls `deleteSession`
- `packages/bootstrap/src/forge-protocol/v4-bridge.ts`: the cold resume cursor now reads the counter
- `packages/core/tests/test-event-store.ts`: the test double now reuses the contracts implementation (`unbounded`), eliminating double drift

## Acceptance cases

| Case | Setup | Assertions |
| --- | --- | --- |
| RET-001 | turn-window policy | transient events of a turn in progress are retained; no eviction after `turn_complete`; `turn_started(T+1)` evicts T; non-transient events are never evicted; `rewind_triggered` does not trigger eviction |
| RET-002 | store append and eviction | `getLatestSequenceNumber` does not go back; the seq returned by `append` is strictly increasing; `getEvents` is ordered by seq |
| RET-003 | store | `getEventsAfter` contains only the transient events in the window plus all non-transient events; after `deleteSession`, `getStats` returns to zero |
| RET-004 | unbounded and turn-window run the same event sequence | non-transient events and seq are exactly the same, only the transient count differs |
| RET-005 | 50 turns x 200 deltas | `getStats().events <= non-transient + the transient events of 2 turns` |
| RET-006 | protocol server + fake app | the injected `createSessionEventStore` is used; after `session/close`, `deleteSession` is called |
| RET-007 | protocol server, two turns | the first `session/events` contains the turn 1 delta; after turn 2 starts the replay does not contain the turn 1 delta, seq is strictly increasing, and `eventSeq` does not go back |
| RET-008 | policy: sealed turn with no successor | `collectExpired` is empty within grace, and after grace hands over that turn exactly once; when the successor turn arrives first it is no longer handed over again |
| RET-009 | store: one-shot session | `pruneTransientEvents` evicts its transient events after grace, the sequence number does not go back; a turn in progress is not affected |
| RET-010 | protocol server: turn ends with no successor | `pruneSessionEventStores(now + 3min)` evicts the delta of that turn, and the `session/events` replay no longer contains `model.streaming` |
| RET-011 | store: turn-window, two turns | after turn 2 starts, the `model_request` of turn 1 has no `messages`, `messageCount` equals the original length, and the other fields and seq are unchanged; the `model_request` of turn 2 still contains the complete messages; the object returned by `append` contains the complete messages; the unbounded mode does not slim |
| RET-012 | session-mapper | the `messageCount` mapped from the slimmed payload is the same as from the complete payload |
