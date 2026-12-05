# Case Catalog → golden test mapping (M0 material)

This note layers the product cases of [conversation-session-case-catalog.md](../conversation-session-case-catalog.md) by **proof means**, as the selection basis for the M2 golden test set. The product semantics source is unchanged (still catalog / product-protocol); only the evidence type changes: most cases sink from "must open a GUI to assert" to "event sequence in, projection assertion out" reducer pure-function tests.

## Layering criteria

| Layer | Criterion | Form |
| --- | --- | --- |
| **L1 reducer golden tests** (new, mainstay) | the case's assertion target is projection content: phase, queue, availability, rows structure, marker, inputRouting | build an event/command sequence → run the ProductProjection reducer → assert the projection; no GUI, no network, millisecond-level, fully enumerable |
| **L2 protocol/transport tests** | the assertion target is delivery semantics: snapshot consistency, coalesce, profile, recovery | pure functions + simulated subscribers |
| **L3 WDIO E2E** (kept, narrowed) | the assertion target must contain real UI interaction or a cross-process chain: button clicks, popups, scrolling, replay networking | rebuilt at [11-deletion-plan](./11-deletion-plan.md)'s E2E disposition pace, testid contract v2 |

Principle: **every catalog case has at least one evidence layer; semantics provable at L1 never re-spend L3 budget**, and L3 only fills "interaction surfaces L1 cannot prove". When the coverage matrix is rebuilt, the evidence column marks the layer (`L1`/`L3` or both).

## Catalog group mapping

| Group | Content | Main evidence layer | Notes |
| --- | --- | --- | --- |
| A first-send and running input | inputRouting three-way (startNow/enqueue/guide), running fork | **L1** | all "state × input → ruling", the core enumeration area of formal-proof; L3 keeps only 1-2 composer interaction smokes |
| B Stop and queue retention | phase/queue/autoDrain after stop | **L1** | stop command → projection assertions; L3 adds one stop button state |
| C Completed success state | available actions after completion | **L1** | availability assertions |
| D Edit User Query | edit rerun, row.removed truncation, editKeepsQueue | **L1** + L3 | truncation semantics L1; edit interaction flow L3 |
| E Fork | stability ruling, child not copying queue/background, E10 merged assistant | **L1** + L3 | canFork row-level computation and child projection content L1; E10-class cross-session content integrity with replay L3 |
| F manual Compact | F01–F09 (including settled F09) | **L1** + L3 | marker state machine and queue retention L1; F09 retry entry click L3 |
| G automatic Compact | G01–G12 (including settled G11/G12) | **L1** mostly | retry/circuit breaker/pendingAction destinations are all runtime semantics, and L1 event sequences can precisely construct scenes like "three consecutive failures" that L3 can hardly reproduce stably, **the group with the largest sink payoff** |
| H Goal | goal state machine, verifier, queue linkage | **L1** + L3 | state machine L1; `/goal` input flow L3 |
| I model and thinking depth | config scoping, N01–N07 crossings | **L1** | switchModelConfig CAS + config snapshot consumption (including settled N06) |
| J multi-Session concurrency | session isolation | **L1** + L2 | two reducer instances not affecting each other L1; subscription isolation L2 |
| K key pruning | 9 reject rules | **L1** | all guard assertions, directly covered by formal-proof |
| M Turn Steer | queue/guide two modes, steerState | **L1** | QueueItem.steerState projection assertions |
| N model-switch crossings | N01–N07 | **L1** | same as I |
| O Tool Cross Product | each tool × compact/fork/goal | L1 + **L3** | the cross product's state semantics L1; tool UI display complexity (summary/failure state/expansion) is L3's home ground |
| P Timeline placement and folding | placement, fold groups | **L1** + L3 | under v4, placement is a direct product of rows total order + turnHeader, so L1 asserting the rows structure suffices; fold interaction L3 |
| Q AskUserQuestion visibility | pendingInteractions lifecycle | **L1** + L3 | appear/disappear/first-come-first-served L1; popup interaction L3 |
| R Composer draft scoping | draft retention/switching | **L3** | pure client-local state (sessionKey scoped), unrelated to projection, the only group with L3 as main evidence |
| environment fault catalog (N/S/D/L/W/X groups) | 37 decision-needed | layered after rulings | fault injection points are provider/network/fs, most can simulate error events at the reducer layer (L1) + replay fault fixtures (L3); X-group isolation assertions go to L1 (see [12-fault-catalog](./12-fault-catalog.md) §3.4) |

## Structural golden tests new in v4 (not mapped from the catalog, from design-review E-03)

These prove **the protocol mechanism itself**, orthogonal to product cases, all L1/L2:

1. **snapshot atomicity**: snapshot at any watermark W mid-running + resuming the stream ≡ full replay (R-03).
2. **late terminal states never resurrect**: assistant/tool/verifier terminal states arriving after stop are rejected (P1-5/P5-7 cases scenarized).
3. **provider out-of-order shaping**: tool_use before the body tail, late thought packets.
4. **profile equivalence**: the same event sequence run in continuous/replayable modes ends byte-identical.
5. **filter closure**: events filtered by the profile must be closed out by an unfilterable event (including subagent summaryText).
6. **duplicate/late frames silently dropped**, resubscription replaces the old subscription (R-01).
7. **guard and projection co-sourced**: no "broadcast precedes state release" window exists (P5-3).
8. **formal-proof full enumeration ↔ actionAvailability consistency** (already listed in 02-projection).
9. **transcript completeness**: `reduce(transcript) ≡ reduce(events)` (plan B's persistence acceptance, design-review §9.2).
10. **fault isolation**: any fault injected into session A leaves session B's projection unchanged (12 §3.4).

## Suggested landing form

- L1 tests live in the same package as the reducer (inside `apps/spark-cli`), with fixtures as **event-sequence JSON**, either extracted from existing e2e replay traces or handwritten minimal sequences; every catalog case id appears in a test name for the coverage matrix audit script to reconcile.
- The formal-proof full enumeration runs in its own test entry (large combination volume, timed separately from per-case tests).
- L3 rebuilding happens after the M3 vertical slice (once testid contract v2 is ready), with selection following this table's L3 column and no wholesale porting of the old 52 specs.
