# Memory leak fix plan: retention policy for the CLI in-memory event store

Status: **implemented** (spec at `apps/spark-cli/docs/design/v2/session-event-store-retention.md`; the user confirmed one-turn-lagged eviction. This document is kept as the record of the decision process)

Related: audit report `docs/analysis/memory-leak-audit-2026-09-03.md`; observability `docs/monitoring/memory-diagnostics-log.md` (landed; the `eventRows` counter is the before/after evidence for this item).

## 1. Audit hazards reviewed, with priorities

| Priority | Process | Hazard | Growth pace | Why it ranks here |
| --- | --- | --- | --- | --- |
| **1** | agent CLI | `InMemorySessionEventStore` keeps every `ModelStreaming` (per token) and `ToolCallProgress` event forever, and append does `[...events, e]` full copies; nobody calls `deleteSession` | **one entry per token**, only growing for the session's resident lifetime | The only point that grows at token frequency; every long session and every user hits it; and the desktop legacy `session/subscribe` pins sessions against recycling, so the two compound into "grows the more you use it" |
| 2 | main | `will-download` listener attached to defaultSession, cleanup skipped on window close | +N closures per closed window | One-line fix, standalone MR |
| 3 | main | `TaskRealtimeBus.streamBatches` not deleted for non-terminal runs, and replayed to new windows | +1 per interruption/disconnect (up to 512KB) | A few lines, standalone MR |
| 4 | renderer | shiki `tokensCache` has no eviction, one entry per streaming Edit chunk | +N per Edit tool output | Add an LRU, standalone MR |
| 5 | renderer | task snapshot memory cache unbounded | +1 per opened task | Apply the limits the persistence layer already has |
| 6 | host | bots per-task subscriptions are only released by in-stream terminal events | +1 per remote disconnect/crash | Extract `releaseTaskWatch` |
| 7 | agent CLI | subagent child session publisher has no parent→child mapping | +1 set per subagent | Needs the parent-child mapping |
| 8 | host/services | RPC disconnect does not reclaim pty / fs.watch; session close does not clear mirrored tables | per disconnect / per session | Structural, needs a unified boundary |

Items 2-5 are small changes and can each get their own MR in parallel with this item; this document only plans item 1.

## 2. Fix goal and the contracts that must hold

The fix changes only the **retention policy**: no interface changes, no change to where sequence numbers are allocated, no change to what the live sink receives. Every item below is a fact read from the code; if any one breaks, the trimming cannot ship.

```text
                        AgentRuntime.appendEvent (core/src/runtime/methods/events.ts:101)
                                       │ eventStore.append → assigns sequenceNumber
                                       │ persistDurable → sqlite messages
                                       │ notifyEventSinks (live: V4 gateway / legacy sink)
                                       v
   ┌──────────────── InMemorySessionEventStore (adapters/src/storage/index.ts) ────────────────┐
   │ eventsBySession: Map<sessionId, SessionEvent[]>                                             │
   └──┬──────────────┬──────────────────┬──────────────────┬───────────────────┬────────────────┘
      │ getEvents    │ getEvents        │ getEvents         │ getEvents          │ getLatestSequenceNumber
      v              v                  v                   v                    v
 legacy replay    V4 cold resume      rewind/fork/         file-changes/       assistant-feedback /
 readProtocol-    v4-bridge:1506      checkpoint          subagent child       v4-bridge:457
 SessionEvents    sourceEventSeq =    only filters        only filters        (+1 appends new event)
 (server-ops:715) max(seq) ←risk     ModelComplete /      ToolCallResult /
 for ModelStreaming                    RewindTriggered /    CheckpointCreated
 into model.streaming                 CheckpointCreated
```

| Contract | Source | Constraint on the fix |
| --- | --- | --- |
| Single source of seq | `events.ts:79-82` comment; `v4-gateway.ts:2375+ normalizeRuntimeEventSequence` drains by contiguous raw seq | Transient events **must still get their seq from the store and be handed to the live sink unchanged**; the store cannot be bypassed |
| `getLatestSequenceNumber()+1` generates new events | `assistant-feedback-persistence.ts:53`, `v4-bridge.ts:457` | The sequence must come from an independent monotonic counter, not "the last still-resident event" |
| V4 cold-resume cursor | `v4-bridge.ts:1506-1516` uses `max(events.sequenceNumber)` as `sourceEventSeq` | After trimming this value runs low → change to `getLatestSequenceNumber()` |
| legacy protocol seq | `server-operations.ts:800 getProtocolEventSeq` replays all events to take lastSeq | Change to reading `lastSeq` directly from the record (already present at `server-types.ts:63`) |
| V4 projection's dependence on streaming events | `product-projection.ts:463` consumes `ModelStreaming` only while `isRunning()`; `cold-event-merge.ts:138` lists `ModelStreaming/ModelComplete` as TRANSCRIPT_DERIVED, and a completed turn is re-synthesized from persisted messages by `transcript-hydration.ts:1480 synthesizeEventsFromMessages` | Transient events of an **in-progress turn** must be kept; transient events of a **completed and persisted** turn are redundant |
| `ModelComplete.content` carries the full text | `contracts/src/events/session.events.ts:566` | A completed turn's text does not depend on the deltas |
| reducer / rewind / fork / checkpoint | `contracts/src/events/event-reducer.ts` has no `ModelStreaming/ToolCallProgress` handler; each consumer only filters the low-frequency types | Unaffected by trimming |
| usage stats `firstTokenAt` | `usage-observability.ts:373` uses the per-turn `events` array | Unaffected |
| legacy replay behavior change | `readProtocolSessionEvents` loses the `model.streaming` batching of completed turns | Must confirm the `session-mapper.ts` mapping of `ModelComplete` carries the full text (first thing before implementing) |

## 3. Phased plan

### Phase 1: zero semantic change (can ship alone)

- `append` becomes an in-place `push`, removing the O(n) copy; `getEvents` keeps returning a copy (callers have the `[...events]` habit, not worth the risk).
- `getLatestSequenceNumber` becomes an independent monotonic counter `latestSeqBySession`.
- `eventStore.deleteSession(sessionId)` is called when a session record is released: on `session/close`, on creation failure, on idle deactivation and on process exit - four paths (`bootstrap/src/forge-protocol/server.ts` / `session-residency.ts`).
- `v4-bridge.ts:1506`'s `sourceEventSeq` and `server-operations.ts:800`'s `getProtocolEventSeq` switch to the counter / `lastSeq` (behavior-equivalent now, changed first to pave the way for Phase 2).
- Acceptance: all existing tests green; `eventRows` returns to zero after session close.

### Phase 2: turn-window retention policy (the real memory fix)

- New pure module `adapters/src/storage/session-event-retention.ts`:
  - `TRANSIENT_SESSION_EVENT_TYPES = {ModelStreaming, ToolCallProgress, StreamingToolLedgerUpdated, ModelNetworkStatus}` (single source, referenced by the store and the docs).
  - State machine: `onAppend(event) → { retain: boolean; evictTurnIds: string[] }`. Rules: transient events are bucketed by `turnId`; when `TurnStarted(T+1)` is observed, the buckets of `T` and earlier turns that already have `TurnComplete/TurnError` are evicted (**one-turn lag**, leaving time for sqlite persistence); when `RewindTriggered` arrives, no bucket is evicted (turn ownership during rewind is complicated and left to `deleteSession`).
  - Non-transient events are kept forever (their count is on the order of messages and is bounded by compact itself).
- `InMemorySessionEventStore` accepts `retention?: SessionEventRetentionPolicy`, defaulting to the turn window; the `unbounded` mode keeps the current behavior for rollback and control tests.
- `getStats()` gains `evictedEvents` and `retainedTransient`, written to disk with the memory diagnostics log as production evidence of the effect.
- The only observable behavior change: legacy `session/events` / `session/subscribe afterSeq` no longer replays token deltas of **completed turns**; the current turn and the just-finished previous turn still replay. Written into the spec and `docs/conversation-product-protocol.md`.

### Phase 3 (optional)

Cap transient events within a single turn too (guarding against one runaway turn), batching the earliest deltas into one entry past the cap; decide after Phase 2 ships, from the `retainedTransient` distribution.

## 4. How to test

### Unit (written first)

| Case | Assertions |
| --- | --- |
| retention state machine | transient events retain while their turn is in progress; after `TurnStarted(T+1)` the `T` bucket is evicted; the `T+1` bucket is kept until `T+1` ends; non-transient never evicted; rewind triggers no eviction |
| store: seq monotonic | `getLatestSequenceNumber` never regresses after eviction; `append` returns strictly increasing seq |
| store: read paths | `getEvents/getEventsAfter` return non-transient ∪ in-window transient, seq-ordered; `getStats` returns to zero after `deleteSession` |
| store: performance | 10^5 appends stay linear (guarding against returning to O(n²)), using the existing `SPARK_PERF_REPRO=1` gating style |
| Port contract test | `describeSessionEventStoreContract(factory)` runs in both unbounded and turn-window modes, keeping interface semantics identical |

### bootstrap integration (existing + new)

- Must-run existing: `forge-protocol.test.ts` (including its 5 `model.streaming` replay/seq assertions), `v4-gateway*.test.ts`, `v4-cold-resume.test.ts`, `cold-event-merge.test.ts`, `transcript-hydration.test.ts`, `product-projection*.test.ts`, `session-resident-pool.test.ts`.
- New:
  1. while a turn is in progress, `session/subscribe afterSeq` still replays the current turn's deltas;
  2. after two consecutive turns, replay contains only messages and low-frequency events, with protocolSeq contiguous and gapless;
  3. after eviction, the cold-resume `sourceEventSeq` equals the latest seq and gap backfill is correct;
  4. raw seq arriving out of order (N+1 before N) still drains correctly after eviction;
  5. after eviction, rewind / fork / checkpoint results are byte-identical to unbounded mode (both modes run the same script and compare).
- Baseline known-unrelated failures: `v4-gateway.test.ts` "old revision retry", `forge-protocol.test.ts` "three kinds of v4 subscribe response"; confirm their status on a clean baseline before fixing, to avoid misjudgment.

### Memory regression (new)

`bootstrap/tests/session-event-store-retention.perf.test.ts`: `SPARK_PERF_REPRO=1` gated, `--expose-gc`, runs N turns × M deltas, asserting `getStats().events ≤ non-transient count + 2 turns' transient count` and bounded `heapUsed` growth; the same script in unbounded mode serves as the control output.

### Manual / E2E

- Desktop connected to a local CLI, run a >30-minute streaming long session, and watch the `eventRows` curve of `memory_sample` in `~/.spark/cli/log`: before the fix it rises linearly with tokens; after the fix it falls back between turns.
- V4 pane and legacy bot stream subscribed at the same time, with network drop/reconnect replaying through `afterSeq`; replay again after rewind / fork / compact.
- Run `pnpm test:e2e:container:conversation` (the conversation verification suite covers streaming / replay semantics).

## 5. How to keep the other modules' changes testable

1. **Dependency injection instead of hardcoded construction**: `server-operations.ts:3493` and `:2883` call `createInMemorySessionEventStore()` directly. Add `context.deps.createSessionEventStore?(sessionId)` (`ForgeProtocolAgentDependencies` in `server-types.ts`), defaulting to the turn-window store; tests can inject a spy store to assert append / delete calls, or inject the unbounded store for A/B comparison. `create-app.ts:558` already has the `options.eventStore` opening; reuse it.
2. **Policy separated from the container**: the eviction rule is a pure state machine with no IO, unit-tested exhaustively; the store only "calls the policy and maintains the Map". Future rule changes touch neither the store nor any consumer.
3. **One Port contract test**: `describeSessionEventStoreContract` lives in `adapters/tests`; the existing handwritten stand-in `core/tests/test-event-store.ts` (same O(n) copy as the production implementation) is deleted, and core's 40 tests switch to the real store, eliminating the "stand-in drifting from production behavior" class of false greens.
4. **Single-source constant**: `TRANSIENT_SESSION_EVENT_TYPES` is exported from contracts, and the store, the spec and `readStreamingDeltaBatchableEvent` (`server-operations.ts:382`) reference the same set; a new event type changes one place, and a test asserts the set matches the reducer's ignore set.
5. **Consumers follow the seq contract, not array length**: inferences like `max(events.sequenceNumber)` are uniformly changed to `getLatestSequenceNumber()` / `record.lastSeq`, with a "still correct after eviction" case added for each consumer; then no future retention-policy change can silently break a cursor.
6. **Runtime assertions**: `getStats()`'s `events / evictedEvents / retainedTransient` go into the memory diagnostics log, so production can directly verify the policy took effect; the perf test uses the same `getStats()` to assert the upper bound.
7. **Rollback-able**: the retention mode is a constructor parameter; if something goes wrong, switching the default back to `unbounded` rolls it back with no consumer revert.

## 6. Delivery order

1. `docs`: this document becomes the spec at `apps/spark-cli/docs/design/v2/session-event-store-retention.md`, with `docs/design/v2/session-idle-deactivation.md` (`deleteSession` on record release) and `docs/conversation-product-protocol.md` (legacy replay behavior change) updated in sync.
2. `refactor(cli): in-place event append, seq counter, deleteSession on release` (Phase 1 + consumers switched to the counter + DI seam + contract tests + stand-in deleted).
3. `feat(cli): turn-window retention for transient session events` (Phase 2 + new integration/perf cases + getStats extension).
4. Parallel small MRs: main `will-download` / `streamBatches`, renderer shiki / snapshot LRU.

## 7. Points that need your decision

- Whether one-turn-lagged eviction is acceptable (cost: one completed turn's deltas always stay in memory; benefit: no dependence on persistence timing).
- Whether desktop replayable / the bots side anywhere depends on legacy `session/events` replaying a completed turn's `model.streaming` to render historical text (before implementing, check the `ModelComplete` mapping in `session-mapper.ts` and the consumer at `packages/services/src/spark-agent/forgeAgentService.ts:5640`).
