# Session Resident Pool (hybrid resident pool inside the app-server process)

## Document positioning

This document defines the implementation contract of the session resident pool inside the Spark Protocol app-server. For the product boundary and the renderer lifecycle see
the repo root `docs/session-idle-deactivation.md`.

## Goals

Each CLI process uses the idle TTL as the main reclaim policy, and limits the burst resident count with high and low water marks:

```ts
DEFAULT_SESSION_RESIDENT_TARGET_COUNT = 8;
DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT = 16;
DEFAULT_SESSION_RESIDENT_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
```

after an eligible session has been idle longer than the TTL it is deactivated regardless of the resident count; when
`context.sessions.size > highWater`, without waiting for the TTL, it is reclaimed by LRU down to the target. If the number of protected sessions
exceeds highWater, the excess is allowed, no task is cancelled, no new session is rejected, and no hard RSS limit is introduced.

## Core invariants

`DEACTIVATED` must be equivalent to "the current CLI process has never loaded this session":

- `context.sessions` has no record;
- the persistent session, messages, entries and task sqlite index are kept;
- the V4 publisher, hydration, attachment cache and in-memory event store are released (the record release path explicitly calls
  `eventStore.deleteSession`; for the eviction of transient events while resident see `session-event-store-retention.md`);
- `session.removed` is not sent;
- when V4 uses it again, the entry explicitly judges whether activation is needed, and then enters
  `gateway readyFlights -> ColdSessionResumeCoordinator.ensureResumed -> activateSessionForResume -> projection hydration`；
  `hydratePublisher` itself still only responsible for projection hydration. Legacy resume keeps the original activation/snapshot entry.

## Components

### `SessionResidentPool`

Location: `bootstrap/src/zcode-protocol/session-resident-pool.ts`.

Host narrow interface:

```ts
interface SessionResidentPoolHost {
  listSessionIds(): string[];
  readResidencyFacts(sessionId: string): SessionResidencyFacts | null;
  deactivate(sessionId: string): Promise<void>;
  onDeactivated?(sessionId: string): void;
  onError?(sessionId: string, error: unknown): void;
}
```

Responsibilities:

- save `sessionId -> lastTouchedAt`;
- save `sessionId -> eligibleSinceAt`;
- save the process-wide operation lease count and the per-session lease count;
- save `sessionId -> deactivation Promise`, as the cold resume gate;
- when a protection fact exists or the session is touched, clear `eligibleSinceAt`, and when it becomes eligible again for the first time start
  a new TTL from the current time;
- first reclaim the fresh eligible sessions whose TTL has expired;
- if the remaining resident count exceeds highWater, then choose by
  `max(lastTouchedAt, record.updatedAt)` ascending as LRU, and reclaim down to the target;
- re-read facts before each execution, to prevent new work from appearing after the candidate was chosen;
- a single close failure is only reported and does not block other candidates.

### `SessionResidencyFacts`

```ts
interface SessionResidencyFacts {
  persisted: boolean;
  hasResidencyBlockingWork: boolean;
  hasPendingInteractions: boolean;
  hasQueuedCommands: boolean;
  hasSubscribers: boolean;
  hasLegacySubscriber: boolean;
  lastActivityAt: number;
}
```

eligible must satisfy:

```text
persisted
&& !hasResidencyBlockingWork
&& !hasPendingInteractions
&& !hasQueuedCommands
&& !hasSubscribers
&& !hasLegacySubscriber
&& pool.operationLeaseCount(sessionId) === 0
```

`deliveryKind !== undefined` must not be used as a protection condition. It is not a subscription reference count, and read operations may also write.
The old `session/subscribe` has no unsubscribe RPC, so it sets
`record.legacyStreamSubscribed` only on a real subscribe, and uses this field to conservatively protect the replayable/bot stream until the CLI process ends.

### Authoritative runtime facts

`AgentRuntime` exposes a synchronous, read-only interface:

```ts
hasResidencyBlockingWork(): boolean
```

It uniformly aggregates:

- runtime command drain；
- runtime command queue；
- active turn；
- active turn start reservation。
- the running background Bash, Agent, Workflow and MCP monitor in the runtime task registry;
- the runtime-owned detached work count, including session title, goal title (including fallback persistence) and
  MCP startup, background-notification ledger write and goal heartbeat;
- the pending/running work of the project-memory extraction scheduler;
- the project-memory recall prefetch not yet settled.

The runtime-owned detached work must add to the count when the Promise is started synchronously, and decrement the count in the `finally`
of the same Promise. When a new detached sidecar is added the same tracker must be used, and it must not be guessed one by one in the pool adapter layer.

bootstrap also has to OR:

- `record.activeAbortController !== undefined`, as the active defense line of the protocol adapter layer;
- `record.residencyFinalizationCount > 0`, covering the command fact, ensure-model, snapshot and broadcast wrap-up that are still executing
  after a background prompt, compact or goal continuation released the active lock.

The finalization lease is registered when the background runner starts, and released in the `finally` after all state-mutation wrap-up is done.
It cannot be replaced by delaying the clearing of `activeAbortController`, because the latter is the ready lock of input admission.

```text
runtime sidecar start ──sync +1──> blocking
      promise finally ───── -1───> eligible candidate

protocol background start ─ +1 finalization
      active work complete ─ clear activeAbortController
      mutation complete ──── -1 finalization
```

automation, scheduled/off-peak tasks, browser use, goal continuation and compact do not establish a bypass criterion:
they must all land on the prompt/runtime/finalization owner chain above. SSH/WSL/Docker only change the location of the CLI
process running the pool, and do not change the source of the facts.

## Operation lease

`ZCodeProtocolAgentServer.handleRequest` acquires the lease before dispatch, and releases it after the whole async dispatch completes:

```text
handleRequest(request)
  -> pool.acquireOperation(sessionIdFromRequest)
       -> process-wide operationCount++
       -> wait for the in-flight deactivation of the same session
       -> session operationLeaseCount++
  -> touch(sessionId) and reset the idle TTL
  -> dispatchRequest(request)
  -> release
  -> touch(sessionId) and reset the idle TTL
       -> session operationLeaseCount--
       -> process-wide operationCount--
       -> rebalance()
```

`sessionIdFromRequest` reads:

- the top-level `sessionId` of ordinary params;
- the `conversation/<sessionId>` topic of V4 conversation subscribe/resync/unsubscribe;
- the `sessionId` of each command key in `v4/commands/query`;
- a workspace/global request with no sessionId holds only the process-level lease.

The process-level lease prevents cross-session await operations such as the provider registry from running concurrently with a sampler reclaim; the per-session lease
also enters the eligibility facts, to make testing easy and express ownership.

## Rebalance

Trigger points:

1. every protocol request lease release;
2. the low-frequency fallback of the existing process resource sampler `onSample`.

Algorithm:

```text
rebalance()
  if globalOperationCount > 0: return
  resident = host.listSessionIds()

  for each resident
    facts = read fresh facts
    if !eligible(facts)
      eligibleSinceAt.delete(sessionId)
    else if no eligibleSinceAt
      eligibleSinceAt.set(sessionId, now)

  expired = eligible candidates where now - eligibleSinceAt >= idleTimeout
  for candidate in expired ordered by eligibleSinceAt then LRU
    fresh = readResidencyFacts(candidate)
    if eligible(fresh) and TTL still expired
      executeDeactivation(candidate, reason=idle_timeout)

  remaining = host.listSessionIds()
  if remaining.length > highWater
    candidates = remaining fresh eligible ordered by lastUsedAt
    for candidate until remainingCount <= target
      fresh = readResidencyFacts(candidate)
      if !eligible(fresh): continue
      executeDeactivation(candidate, reason=high_water_lru)
```

Sorting uses sessionId as the stable tie-breaker for the same timestamp. The TTL is based only on the in-process `eligibleSinceAt`, and does not take the very old disk
`record.updatedAt` as the idle starting point of a just cold-resumed session. `touch` and protection state transitions reset the
TTL; the LRU touch and `record.updatedAt` only decide the order of high-water candidates.

Both the protocol request release and the existing 60-second process resource sampler call rebalance, and no new timer is added.
Therefore the default TTL executes about 10-11 minutes after becoming eligible.

The server assembly layer resolves the compatibility config by the following contract:

- legacy `sessionResidentTargetCount` expresses only low-water, and does not override high-water;
- when only `targetCount` is passed, the assembly layer must resolve an effective high-water not lower than the target, and must not let
  the default high-water being smaller make the whole Agent CLI throw at construction;
- an illegal high/target combination passed explicitly is still left to the `SessionResidentPool` construction validation to reject.

## Deactivation execution surface

The first synchronous execution slice of `deactivateSessionRecord(context, sessionId)`:

```text
record = sessions.get(sessionId)
v4Gateway.assertSessionRuntimeDeactivatable(sessionId)
record.unsubscribe()
v4Gateway.deactivateSession(sessionId)
sessions.delete(sessionId)
promise = record.app.close()
```

`assertSessionRuntimeDeactivatable` is a pure check, and must be before the first side effect. If the check rejects, the record,
the runtime event subscription and the gateway runtime state all stay usable; `app.close()` is the asynchronous wrap-up after detaching,
and a failure is recorded as faulted by the [session lifecycle owner](session-runtime-lifecycle.md), and is not included in the rollback-able synchronous pre-check transaction.

`deactivateSession` reuses the runtime cleanup of `disposeSession`, but
`notifyIndexRemoved=false`. It cleans the publisher, hydration, flush state, projection waiter, attachment
cache, raw sequence, telemetry normalization state, and the per-session settled LRU of `CommandInbox` and
admission sequence number, and does not call `indexPublisher.removeSession`. If `CommandInbox` still has an in-flight/live pin,
the fresh facts must block deactivation; the execution surface also rejects again before tearing down the publisher.

The in-flight map of the pool only tracks policy tasks; the real release and resume mutual exclusion belong to the session lifecycle owner.
A close failure is logged as a warn via `onError`, and after the policy gate ends, the lifecycle still keeps faulted; cold resume explicitly returns
recoveryRequired, and a new instance must not be created just because the pool's log handling has completed. The reclaim of other sessions continues.

## Detached subagent child publisher

A running subagent child reuses the external event sink of the parent runtime and has no bootstrap record of its own, but the raw child
event builds an independent conversation publisher in the V4 gateway (`ingestDetachedLiveSession`). It is not in
`context.sessions`, so neither the resident pool above nor the deactivation execution surface can manage it.

Root cause of the bug: the child is a one-shot session with only one turn, and after the publisher is built it has neither a record release path nor
a successor turn; on a real device every run of a subagent leaves one more publisher (complete projection + up to 2000 log entries) resident until the
CLI process exits (the `v4.detachedLive` counter only grows and never shrinks).

Lifecycle contract:

1. The gateway records the child -> parent ownership in `ingestDetachedLiveSession(childId, event, parentSessionId)`.
2. When the parent record is released (`session/close`, creation failure, idle deactivation) via `cleanupSessionRuntime(parent)`,
   all its detached child publishers that **have no record of their own** are released together; if the child already has a record (explicitly resumed),
   it is handed to the child's own record lifecycle.
3. Time fallback: the child's `turn_complete` / `turn_error` records the terminal time; the protocol server borrows the existing 60s resource sampling beat
   to call `pruneDetachedChildPublishers()`, and a child whose terminal time exceeds `DETACHED_CHILD_PUBLISHER_GRACE_MS = 120_000`,
   which currently has no conversation subscriber, and has no record, is released together. A child's `turn_started` again revokes the terminal record.
4. Being subscribed again after release goes through the existing cold resume: the child is persisted in the session store as `subagent_child`,
   and when `hasLiveConversation` returns false it is resumed as a historical session, and no second resume chain is added.
5. Release does not send `session.removed`: a detached child is not in the sessions-index.

## Renderer

This implementation does not modify the protocol schema and adds no notification. After the last pane lease is released, the renderer's `SessionDataLayer`
follows the existing keep-warm timer to execute:

```text
unsubscribe -> ConversationProjectionStore.close -> entries.delete(topic)
```

This unsubscribe makes the `hasSubscribers` of the CLI become false. The CLI pool and the renderer cache connect naturally through the existing subscription
lease, and neither holds the other's lifecycle state.

## Test-first checklist

### Core

- an idle runtime returns the unified protection fact false;
- when any of active/queued/reserved/draining exists, `hasActiveOrQueuedTurnWork` is true;
- running background work in the runtime task registry makes the unified protection fact true, and the terminal state restores false;
- when any of the detached tracker, MCP startup, title fallback, memory extraction/recall is unfinished, the unified protection fact is true.

### Bootstrap pool

- the default idle TTL is 10 minutes, highWater is 16, and target is 8;
- after the TTL expires, reclaim happens even when resident is below the target, and touch/protection state resets the TTL;
- with highWater 4, target 2 and resident 5, reclaim by LRU down to 2;
- when protected sessions exceed highWater, the excess is allowed;
- runtime owned work / protocol finalization / pending / queue / subscriber / draft / operation lease
  single-item protection;
- a legacy stream subscribe protects, and the `deliveryKind` of an ordinary `session/read` is not used as a lease;
- after candidate sorting, a change in fresh facts skips it;
- an operation lease blocks the sampler rebalance, and converges immediately after release;
- a deactivation close in-flight blocks new operations of the same session;
- after a close reject the gate is released, and the other candidates continue;
- Deactivation clears the `CommandInbox` settled/admission memory, and an in-flight/live pin rejects the cleanup.

### Integration

- Real sqlite session: after subscribe + unsubscribe the TTL starts, and a timeout triggers deactivation;
- the sessions-index has no `session.removed`;
- re-subscribing creates a new app, and the snapshot rows contain both the persisted user and assistant text;
- before the close gate is released, re-subscribing does not materialize a new record;
- an active runtime and a running background runtime stay registered when capacity is exceeded.
- after a legacy and V4 background prompt/compact/goal continuation clears the active lock, it stays registered until the state mutation
  completes.

## Non-goals

- A global pool across CLI/workspace;
- a hard byte limit on RSS/heap;
- memory pressure adaptation;
- user settings or new environment variables;
- renderer reclaim notification;
- changing the desktop continuous or mobile replayable resume semantics;
- pushing session/task business state down into the Host, Desktop main or relay.
