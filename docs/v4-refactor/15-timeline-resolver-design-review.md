# Timeline Resolver Design — Architecture/Logic Review

> Status: **historical pre-review record**. The review conclusions have since been converged and implemented by
> [16-timeline-authority-plan.md](./16-timeline-authority-plan.md); the paths and finding descriptions below reflect the baseline at review time.

> Reviewed document: [`15-timeline-resolver-design.md`](./15-timeline-resolver-design.md)
> Nature of the review: architecture/logic review only; no code changes, and the reviewed document is not modified.
> Method: read through the design document + projection/hydration/persistence code + case catalog + coverage matrix, and verify key empirical judgments at code level.

## Conclusion first

The direction is right: upgrading the CLI from a "row append reducer" to a "timeline authority" is the correct answer.

But **the design document stakes authority on the constraint graph / resolver layer, while the least authoritative layer, and the one most likely to keep swallowing messages, is the "semantic normalization + entity identity" layer upstream of it**. Today that layer has two separate implementations on the live and cold paths, persisted anchor coverage is ~2%, and the design document gives it only a field list, with no normalization algorithm and no identity derivation rules.

The 10 findings below are ordered by severity, followed by the invariants that must be frozen, the mental-model ruling and the E2E additions.

## One judgment in the reviewed document to correct first

**Fork copying the transcript does not bypass sequence writing.** `copySessionMessagesForFork` (`apps/spark-cli/packages/core/src/runtime/methods/workspace-checkpoints.ts:51-93`) goes through `persistMessage/persistPart` → `sessionStore.saveMessage/savePart` (`.../methods/message-persistence.ts:331-364`), and saveMessage/savePart always allocate a sequence (`apps/spark-cli/packages/adapters/src/storage/session-store/repositories/messages.ts:32-35,73-77`). So the document's guess that paths like "fork/copy bypass the unified saveMessage" does not hold for the current main fork path (see F5).

---

## Findings (ordered by severity)

### F1 — [Blocker, hits Q1] Cold-restore hydration is a "crippled reverse mapper": goal verify / model change / session_entry facts are dropped wholesale on every cold restore

**Problem.** `synthesizeEventsFromMessages` reverse-synthesizes only text / reasoning / tool / timeline (**compact only**) / subtask (`transcript-hydration.ts:627-651`; `synthesizeCompactPart` returns true only for `context_compaction`, `165-198`). A timeline part with `timelineType = goal_verification / model_change` falls to `synthesizeCompactPart` returning false and then **no branch consumes it**; `session_fork` is handled separately by the message-level `isForkTimelineMessage`. More importantly: in real data goal verify lives mainly in **`session_entry` (1,402 rows, mostly `target_completion_verification`)**, while hydration reads `messages()` (message+part) and never touches session_entry.

**Why it swallows messages / drifts markers / makes old data unrecoverable.** The direct consequence: **on every desktop refresh restore and web remote replay, the goal verify marker and model change marker disappear** (they exist only in the live event stream, and the cold path does not rebuild them). This is not an edge case; it is a general regression for every session that contains a goal / model switch. Moreover the conservation criterion of `eventsCoverTranscript` (`transcriptFootprint`, `807-862`) counts only compact/subagent/fork and **does not check goalVerify/modelChange at all**, and it is a `>=` subset cover (`footprintCovered`, `907-917`), so it judges a "snapshot missing goal verify" as covered: the conservation check is blind to these two marker kinds.

**Suggested fix.** This confirms item 7 of the design's section "Persisted fields and database relationships". But the document must explicitly **list session_entry and the goal_verification/model_change timeline parts as input sources of the Event Normalizer**, and add to the L1/L2 golden "cold restore of a transcript containing goal verify + model change ≡ live snapshot". Until the resolver lands, this is the most certain and most widespread root cause of lost markers in the current stack.

### F2 — [Blocker, hits Q1/Q6] queue drain and background wake land in the "current runtime turn" live, but cold splits them by real-user: the two paths behave oppositely, which is exactly the mechanism of "the previous assistant is swallowed"; and the design lacks an algorithm for "how to split productTurns inside the same runtimeTurn"

**Problem.** Runtime-side verification: `drainPendingInput` (`.../methods/steering.ts:712-751`) emits `TurnSteerDrained`, and it is called **inside the active turn loop** at `.../methods/turn-loop.ts:39`; the drained input is fed as `drainedSteerForNextRequest` into the next provider request of the same turn, so **drain produces no new TurnStarted**. On the projection side, `onTurnSteerDrained` (`product-projection.ts:879-903`) accordingly appends the drained userInput row to `turnIdOf(event)` = **the current turnId**, building no new turnHeader and no new productTurn. Cold restore, however, starts a new turn for every real user via `isRealUserTurnStarter` (`transcript-hydration.ts:708,714-728`). Hence:

- **live**: Q1/A1/Q2(drained)/A2 are all under one turnId T1 → if the UI takes latestAssistantText by turnId, A1 is folded into history (the design's Case A);
- **cold**: Q2 is a real user starter → starts hydrate-turn-2, A2 belongs to T2 → the structure is inconsistent with live.

Background wake is the same: a model-only user is not a real-user-starter (`isRealUserTurnStarter` → false), so cold restore merges the A2 that handles `<task-notification>` into the previous turn T1, while live may build a model-only turn. **The two paths give different turn structures for the same facts**, which is the structural source of "misplacement / swallowed messages".

**Why the design has not really solved it yet.** The design sections "Queue Drain" / "Background Bash" argue that drain/wake must split a new `productTurnId`, which is the right direction. But **the design declares only cause edges and turn edges, and gives no rule for "when several productTurns share one runtimeTurnId, how to assign the AssistantSegments in the linear event stream to which productTurn"**. A2 and A1 share the same turnId and the same runtime turn; on what basis does the resolver assign A2 to T2? The only usable criterion is `eventSeq`: assistant segments after the eventSeq of the drain/wake UserIntent, within the same runtimeTurn, belong to the new productTurn. This rule is the core of Case A, yet it is missing from the document.

**Suggested fix.** Write this split rule as a first-class invariant: *within the same runtimeTurnId, productTurn boundaries are drawn by the eventSeq of trigger-type UserIntents (drain / model-only continuation / background wake); all AssistantSegments / WorkActivities after a boundary and before the next boundary belong to that productTurn*. And require both live and cold to go only through this rule (that is, live must also produce a productTurn boundary at drain, not just append a userInput row).

### F3 — [Critical, hits Q5/Q2] Entity identity cannot be derived from persisted facts: rowId is a volatile counter, and UserIntent (especially drained/model-only) has no messageId at all → the input conservation invariant cannot be keyed

**Problem.** `rowBase`'s `rowId = this.nextRowId++` (`product-projection.ts:1612-1619`) is an in-process auto-increment, and cold restore renumbers from the start, so **rowId is not a stable business identity**. And `messageIdByRowId` is written only for assistant rows (`openTextRow`, `597-599`); `buildUserInputRow` (user/drained/model-only) **never registers a messageId**.

**Why conservation becomes unenforceable / old data unrecoverable.** The first item of the design's section "Conservation invariants", "every visible inputId must be in either a QueueItem or a UserIntent", is keyed on a stable `inputId`, but currently UserIntent has no usable stable id (rowId is volatile, messageId is missing, `sourceCommandId` exists only on the queue item, `onTurnSteerQueued:859`). The `rowIdForMessageId` reverse lookup for fork/edit (`303-309`) is therefore valid only for assistant, and a user row with "no messageId yet" is simply abandoned in `onRewindTriggered` (`287-289`). The result: the core input conservation, fork target counting, and the either/or ruling of "does drained text go into history or stay in the queue" **all lack a keyable entity identity**.

**Suggested fix.** The design must give a deterministic derivation of `entityId` for **every kind of entity**. Priority: a UserIntent's entityId should be derived from the persisted **user message id** (the runtime-side `persistUserPrompt` already has a `messageID`, `message-persistence.ts:44`); drained/queue use `sourceCommandId`; assistant uses assistantMessageId; compact uses operationId; goal verify uses `targetId+iteration`; fork uses `parentSessionId+targetMessageId`. An entity without a stable id must not carry a conservation judgment. If this is not pinned down, the conservation checks of F1/F2 are castles in the air.

### F4 — [Critical, hits Q6 goal verify] Current goal verify uses verificationId as identity, with no targetId and no anchor — exactly the anti-pattern the design forbids

**Problem.** `onTargetVerification` uses `goalVerifyMarkerRowIdByVerificationId.set(payload.verificationId, …)` (`product-projection.ts:1398,1430`) as identity; the marker payload carries only `iteration + outcome` (`1396`), **no targetId and no anchor of any kind**, and the marker is appended directly at the end of the rows of `turnIdOf(event)` (`1393-1397`).

**Why it misplaces.** (a) A retry of the same iteration carries a **new verificationId** → produces a **second marker** (design section "Goal Verify": `verificationId` can only be an alias); (b) with no anchor → when the event is late or the trace turnId ≠ the verified assistant's turnId, the marker lands at the tail of the wrong turn (the design's Case C); (c) a new target's iteration resets from 1, so iteration alone collides across targets. The storage document's section "Update rules" already fixes identity as `targetId + goalIteration`, and `GoalVerificationTimelinePart` in the contract also has `targetId/goalIteration/anchorMessageId`: **the design is right; the current reducer lags behind the contract**.

**Suggested fix.** In the resolver, the goal verify identity must be `targetId + goalIteration`, with `verificationId` demoted to a single-attempt alias; placement must follow `anchor = anchorAssistantMessageId || anchorTurnId || explicit fallback` (design section "Goal Verify"). And write this as a conservation rule: *the same targetId+iteration has only one boundary entity*.

### F5 — [Major, hits Q4] sequence NULL does not come from the main runtime/fork path (verified), but from a not-yet-located side path; and the on-conflict semantics make a NULL row "drift to the queue tail when saved again"

**Problem and verification.** Two main write paths were verified: runtime persist and fork copy **both** go through saveMessage/savePart, which always allocate a non-null sequence with `coalesce(max(sequence),-1)+1` (`messages.ts:32-35,73-77`), and on conflict `coalesce(existing.sequence, excluded.sequence)` keeps the old value. So the document's judgment that "NULL is old-data baggage + a suspected fork/copy side path" **does not hold for the main fork path**. But the document's observation of 1,690 NULL messages / 331 sessions / still growing after migration is a real signal → it means **another, not yet located write side path** exists (raw SQL / import / repair script / migration tool) that bypasses saveMessage.

**Hidden risk (worth pinning separately).** The on-conflict branch `sequence = coalesce(existing.sequence, excluded.sequence)` (`messages.ts:41-44` / `84-88`): if an **existing row with NULL sequence** is saved again by saveMessage (an assistant is saved a second time after it completes), `existing.sequence` is empty → it takes `excluded.sequence` = that session's `max+1` = **the queue tail**. That is, any NULL-sequence historical row gets moved to the end of the timeline once it is re-saved → misplacement. This is a concrete data-movement vector.

**Suggested fix.** (1) First, per item 2 of the design's section "Migration suggestions", audit and seal the side path, and add a DB invariant (NOT NULL / trigger) to stop new NULLs from being produced; (2) at resolver read time **always keep a deterministic tiebreak** (the current read order `sequence is null, sequence, time_created, rowid`, `messages.ts:117`, is right, but the design's promise that "hydrating the same session several times gives the same order" must also hold when NULLs are mixed in, which needs a golden to pin down); (3) fix the on-conflict so that "re-saving a NULL row" does not change its relative position.

### F6 — [Major, hits Q8 "looks advanced but fails when landed"] The constraint graph + global topological sort is over-design for a nearly total-order problem; snapshot.resync granularity conflicts with windowing; fallback row placement is undefined

**Problem.** The skeleton of the ordering problem is actually **nearly a total order**: `(branchEpoch, eventSeq)` already gives most of the order, and only a handful of boundaries (late goal verify, fork notice) need "non-tail correction". The design section "Authoritative ordering" nevertheless argues for "deterministic topological placement" over five kinds of edges. **The risk of general topological sort**: once an edge is missing or forms a cycle (late event + retry + fork copy easily create implicit cycles), it fails very covertly, and the determinism of "use entityOrdinal at the same position" depends on every entity getting a stable ordinal, which goes back to F3's identity problem.

Second, the design section "Delta and Resync" says "when a visible entity's orderKey falls in the middle of the already-sent window → snapshot resync", but `rows.window` is **windowed** (26,942 messages / 96,112 parts cannot all stay resident). The document does not define: is resync the whole session or only the window? Where to place an anchor that falls **outside the unloaded window**? Late goal verify is very common → frequent full resyncs would cause noticeable screen flooding in long sessions.

Third, the diagnostics fallback row in item 7 of the migration suggestions is good, but **it does not define the fallback row's orderKey/productTurn ownership**: a row that "cannot be grouped" still needs a position to render, and the fallback only pushes the placement problem back.

**Suggested fix.** (1) Express ordering as "`(branchEpoch, eventSeq)` as the primary total order + a set of **bounded local anchor re-parents**" instead of general graph solving; an anchor only affects "which productTurn tail this boundary hangs on" and does not change the global topology. (2) Define resync as a **scoped resync per productTurn subtree**, and state the behavior "anchor outside the window → expand the window or defer placement". (3) State the fallback row placement as = end of the known timeline + a visible diagnostic marker + counted in the conservation failure counter, never silent.

### F7 — [Major, hits Q2] Four layers are not enough: branchEpoch (branch identity), delivery/snapshot revision, and visibility/semantics are all stuffed into other layers

**Problem.** `eventSeq / runtimeTurnId / productTurnId / visualPlacement` cover "arrival order / runtime ownership / logical turn / visual position", but:

- **branchEpoch** (rewind truncation, which linear history one is on after a fork) appears only in `TimelineOrderKey` and is not lifted into a first-class "order layer". Rewind rewrites history (`onRewindTriggered:275-301` removes from the turn's first row wholesale via `row.removed`), and the same productTurnOrdinal means something different before and after rewind → branch must be the outermost layer of the sort key.
- **delivery/snapshot revision** is mixed with timeline order. `visualPlacement` carries lane, anchor and order all at once; and "which version the client has received" (revision/epoch; `attachRevision:181-192` already has a revision) is a delivery dimension, orthogonal to visual ordering, and should be listed separately.
- **visibility/semantics** is an independent normalization dimension (visible / modelOnly / stateOnly), but is currently implied in the lane. Lane is "which swimlane to put it in", visibility is "whether to put it into rows.window"; the two are orthogonal (see F8).

**Suggested fix.** Expand the order model explicitly to: `branchEpoch` (outermost) → `productTurnOrdinal` → `laneRank` → `entityOrdinal` → `lifecycleOrdinal`, and write `visibility` and `deliveryRevision` into the snapshot contract as two independent dimensions orthogonal to "order".

### F8 — [Moderate, hits Q6 modelChange + rows.window purity] The implementation has no stateOnly lane at all: every marker is a row in rows.window; modelChange does not appear at all after cold restore

**Problem.** `onTurnStarted` `row.appended`s modelChange straight into rows.window (`product-projection.ts:388-403`); in the projection compact/goal/fork/model are all `timelineMarker` rows, and **there is no stateOnly channel at all**. The design sections "Model Change" and "Conservation · render conservation" require "if modelChange is not visible in the transcript it should be stateOnly and not enter rows.window", but the current structure cannot express stateOnly. In addition, cold restore synthesizes neither ModelSelected nor a model_change timeline part (F1), while the modelChange marker is derived from live `lastTurnModel` vs `config` comparison (`381-410`) → **model change has neither a config change event nor a timeline reverse synthesis on cold restore → it never appears**.

**Why it misplaces.** Once hidden/modelOnly/stateOnly entities enter the window as rows, they pollute virtual scrolling, turn grouping and history folding (the design section "Lane and Placement" names this explicitly). Currently model-only is handled case by case only in "skip the visible userInput row" (`416-421`), with no structural guarantee.

**Suggested fix.** Introduce a real `stateOnly` classification, and make "stateOnly/hidden must not enter rows.window" and "hidden/modelOnly triggers must not affect the visible user turn count" hard checks at the materializer exit. The modelChange timeline part must also be included in the cold-restore reverse synthesis (merged into F1).

### F9 — [Moderate, hits Q3 persistence judgment] The three-layer storage judgment holds overall, but session_entry is the real authoritative source of goal verify, and must be merged into the normalizer and deduplicated against the new timeline part

**Problem / affirmation.** The document's positioning of the three stores (CLI `db.sqlite` = transcript authority; app `forge.db` = metadata/notifications; `tasks-index.sqlite` = list/search, not an order source) matches the storage document, so the judgment holds. But the document itself lists `session_entry` (1,402 rows, mostly `target_completion_verification`) as goal verify facts, while the section "Read path" and the migration suggestions give session_entry's read status little weight, and hydration does not read it at all (F1). In real data `timelineType=goal_verification` has only 10 rows while session_entry is the bulk → **goal verify currently lives mainly in session_entry**.

**Suggested fix.** List session_entry explicitly as a first-class input source of the Event Normalizer; the goal verify dedup key = `targetId+iteration`, merged across `session_entry` (legacy) and `timeline/goal_verification` (new). On the fork side, `copyGoalVerificationEntriesForFork` already rewrites the anchor to the child message id (`session-fork.ts:282-354`), which shows session_entry's anchor semantics are already in use and the resolver cannot ignore it.

### F10 — [Moderate, hits Q7] desktop continuous and web replayable can "share a resolver" only after F1/F2/F3 are unified; the current "equivalence" criterion is a subset, unordered, and cannot prove convergence

**Problem.** Design goal 6 argues that the two profiles share an authoritative snapshot and delivery affects only intermediate frames. Architecturally, live (`applyEvent`) and cold (`synthesize→applyEvent`) do reuse the same `ProductProjection`, and this is right. But the "sharing" is nominal for now: the classification mechanism forks (live uses `TurnStarted.inputVisibility`/event payload; cold uses `getConversationMessageProjectionPolicy` + `isRealUserTurnStarter`), and equivalence is guaranteed only by the footprint of `eventsCoverTranscript`, which is a `>=` subset, order-insensitive, and blind to goal/model (`907-941`). So it can pass "coverage" but cannot stop the structural forks of F1/F2.

**Suggested fix.** (1) Make the Event Normalizer the **only** classification entry, with both live and cold first normalizing to the same typed semantic event before entering the ledger; (2) upgrade the equivalence criterion from the footprint subset to **node-level golden equivalence** (productTurn structure, segment order within each turn, boundary anchor and visibility must all match); delivery profile differences may appear only in the "number of intermediate frames", never in the final snapshot.

---

## What is right & the invariants that must be frozen

Direction approved: raw facts → **semantic normalization** → semantic ledger → constraint (suggest weakening to anchor local re-parent) → resolved snapshot → UI. For it to truly "not guess / not fill in / not swallow", the following invariants must be frozen before implementation (✅=already in the design, needs landing; ➕=missing from the design):

1. ✅→land **Input conservation**: every visible inputId is in exactly one of QueueItem or UserIntent — **provided F3 gives UserIntent a stable entityId**.
2. ➕ **productTurn split rule**: within the same runtimeTurnId, productTurn boundaries are drawn by the eventSeq of trigger-type UserIntents, and assistant segments after a boundary belong to the new productTurn (F2).
3. ✅→land **Single goal verify identity**: `targetId+iteration` is unique, verificationId is only an alias, and an anchor is required (F4/F9).
4. ➕ **visibility orthogonal to lane**: stateOnly/hidden structurally cannot enter rows.window; hard check at the materializer exit (F8).
5. ➕ **live≡cold node-level equivalence**: both profiles go through the same normalizer, with node-level golden equality rather than a footprint subset (F1/F10).
6. ➕ **Identity derivable from persistence**: entityId is entirely derived from messageId/partId/operationId/targetId+iteration/sourceCommandId, and must never depend on nextRowId++ or DB lexicographic order (F3/F7).
7. ✅→land **No silent drops**: a visible message/part that cannot be grouped must go into the diagnostics fallback and be counted as a conservation failure (F6).
8. ➕ **Layered order primary key**: `branchEpoch` is the outermost layer, rewind/fork change the epoch, and it is not mixed with productTurnOrdinal (F7).

---

## Mental-model ruling: which layer is least authoritative and most likely to keep swallowing messages

**The least authoritative is the "semantic normalization + entity identity assignment" layer**, not the constraint graph:

- **Today it has two implementations** (live event payload vs cold projection policy), and the cold path is crippled (F1: goal/model dropped wholesale, session_entry not read), so the same persisted facts yield different typed entities through the two paths; however refined the downstream ledger/graph/resolver is, the semantics fed into it have already forked.
- **The persisted anchor coverage it depends on is extremely low**: `semantics` 569/26,942, `anchor` 432/26,942, goal_verification timeline only 10 rows. For normalization to judge visible/modelOnly stably and to find anchors for boundaries, the underlying fields are not there yet.
- **Entity identity is not pinned down** (F3), so the conservation invariant cannot be keyed and the resolver's determinism is out of the question.

The constraint graph is in fact the layer that should be made heavy last (F6): the ordering skeleton is nearly a total order, and the real difficulty is **upstream, normalizing every fact into a typed entity with stable identity, an anchor and visibility**. The landing order should be: first make the normalizer the only entry + complete the session_entry/goal/model reverse synthesis + pin down entityId + add writes of the 4 kinds of semantic fields, **then** talk about the resolver's placement.

---

## E2E / coverage matrix items to add (hits Q9)

Current state: A09/E06/E08/F07/H08 missing, E10 failing, G01–G04 partial. The resolver-specific work also needs new items (land L1/L2 golden first, then pick representative L4):

**L1/L2 golden (reducer/materializer, under `LC`/a new abbreviation):**
- **QD-node**: queue drain over two turns → productTurn split golden: A1 belongs to T1, A2 belongs to T2, and both are visible; assert that **the live≡cold productTurn structure is consistent** (F2/F10).
- **GV-identity**: a verifier retry with the same targetId and same iteration (two verificationIds) → a single boundary (F4); iteration reset across targets does not collide.
- **GV-late-anchor**: `TargetCompletionVerification` arriving late, after the next turn's start → falls back to the original turn's tail by anchor (Case C; the current `P03` only covers "marker arrives before the final assistant").
- **MC-cold**: after cold restore of a transcript containing model_change, the marker is still there (F1/F8).
- **GV-cold / session_entry**: when goal verify exists in session_entry, cold restore can rebuild it (F1/F9).
- **coverage conservation extension**: the `eventsCoverTranscript` footprint adds goalVerifyCount / modelChangeCount and changes to an **order-sensitive equivalence** (F1, `807-941`).

**L4 representative:**
- **BG-wake-turn**: background completion → model-only wake builds an independent productTurn, A2 belongs to it, with no user bubble (the current `BG05` only asserts "no notification bubble").
- **multi-segment**: one turn of A1.1 + tool + A1.2 → one ProductTurn with both AssistantSegments fully kept, and fork/retry attach only to the last segment (the current `E10` is failing, `FM` covers fork but lacks node assertions).
- **modelChange stateOnly**: if the product rules modelChange as stateOnly, assert it does not enter rows.window and does not affect turn count / virtual scrolling (F8).
- **fork/null-sequence**: for a fork child containing a NULL sequence or a re-save path, cold restore order is stable and does not drift to the queue tail (F5).
- **resync-scope**: scoped resync behavior when the anchor falls in the middle of the already-sent window / outside the window (F6).

---

## Appendix: code/document anchors read by the review

| Layer | Path |
| --- | --- |
| Design document | `docs/v4-refactor/15-timeline-resolver-design.md` |
| Projection reducer | `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/product-projection.ts` |
| Cold-restore reverse synthesis | `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/transcript-hydration.ts` |
| message/part repository | `apps/spark-cli/packages/adapters/src/storage/session-store/repositories/messages.ts` |
| Migration 0014 | `apps/spark-cli/packages/adapters/src/storage/session-store/migrations.ts` |
| drain/turn runtime | `apps/spark-cli/packages/core/src/runtime/methods/steering.ts`, `turn-loop.ts`, `turn.ts` |
| fork copy | `apps/spark-cli/packages/core/src/runtime/methods/workspace-checkpoints.ts`、`session-fork.ts`、`message-persistence.ts` |
| Storage contract | `docs/chat/conversation-transcript-storage.md` |
| case catalog | `docs/conversation-session-case-catalog.md` |
| coverage matrix | `docs/testing/conversation-session-e2e-coverage-matrix.md` |
