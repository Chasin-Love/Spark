# Conversation Product State Space

Goal: combine the features of the conversation product, such as compact, fork, goal, the message queue and query editing, into an executable product state-space model. The model first enumerates the next steps a user may take in the GUI, then prunes them with product rules, and finally outputs trace cases that can be reviewed by hand and turned into E2E tests.

For the basic concepts declared by the protocol, see [Conversation Behavior Protocol Declaration](./conversation-protocol-declaration.md). This document first defines node types, input events, decisions, rules, invariants and the case review semantics; the visualization page is only one view of this protocol after expansion.

## Why this is not an ordinary flowchart

The conversation GUI is not a single line of flow. At any moment the user may keep typing, trigger `/compact`, set a goal, fork a turn, edit a query or click a historical turn, while the system may also finish a run, finish a compact, enter goal verification or return an async error.

So the basic shape of the model is:

```text
产品上下文 × 用户动作 × 目标对象 × 系统阶段 -> guard -> effect -> 下一产品上下文
```

Auxiliary conversation parameter commands are parent-scoped creation actions, not ordinary input to the parent:

```text
parent composer `/btw <text>`
  -> App command parser (text-only, CLI same-name wins)
  -> createSelectionSideSession(parent, firstInput=<text>)
  -> child registration + child startNow
  -> open child tab
  -> parent active turn/queue unchanged
```

This is not a pure mathematical Cartesian product. The Cartesian product only exposes candidate combinations; guards and effects are the product requirements themselves.

## First-version modeling scope

State dimensions. `compacting` and `goalVerifying` are no longer top-level phases; they are sub-states inside `running`
completion-blocking active work：

| Dimension         | Values |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| runPhase          | draft、prewarming、running、completed(success/interrupted)、error                               |
| activeWork        | none、primaryTurn、foregroundSubagent、compact、goalVerifier、goalContinuation、turnSteer       |
| queue             | empty、text、goal、compact、mixed                                                               |
| queueAutoDrain    | true、false                                                                                     |
| queueAuthority    | cliCommandInbox (shared by desktop/mobile; other values are pruned as invalid) |
| followupDelivery  | queue、guide、guideFallbackQueue                                                                |
| deliveryProfile   | desktopContinuous、mobileReplayable                                                             |
| forkTarget        | completedSuccessFinalAssistant、middleAssistant、streamingPartial、failedPartial、nonAssistant  |
| compactMemory     | never、compactable、justCompacted、notNeeded                                                    |
| canCompactAgain   | true、false                                                                                     |
| goal              | none、active、paused、budgetLimited、complete                                                   |
| verifierTerminal  | none、explicitPass、failOpenPass、failedContinue、manualCancel                                  |
| selectedTurn      | latest、old                                                                                     |
| toolShape         | none、singleReadonlyTool、parallelTools、activeTool、completedTool、failedTool、interactionTool |
| toolResultBatch   | none、pending、committed                                                                        |
| modelConfig       | native、customProvider、sameModelDifferentProvider                                              |
| modelMarkerSource | adjacentTurnSwitch、explicitSourceLessBoundary、none                                            |
| collaborationMode | build、edit、plan、yolo                                                                         |

User actions:

| Action        | Target |
| ------------- | ------------------------- |
| sendText      | current input box |
| slashCompact  | type `/compact` in the current input box |
| setGoal       | goal control or prompt |
| compact       | compact button/command |
| fork          | latest turn、old turn     |
| editQuery     | latest turn、old turn     |
| sendQueuedNow | queue item                |

System events:

| Event | Applicable phase |
| ------------------ | --------------------------------------- |
| assistantComplete  | running                                 |
| compactComplete    | activeWork=compact                      |
| compactNoop        | activeWork=compact                      |
| goalVerifyPass     | activeWork=goalVerifier                 |
| goalVerifyFail     | activeWork=goalVerifier                 |
| goalVerifyFailOpen | activeWork=goalVerifier                 |
| goalVerifyCancel   | activeWork=goalVerifier                 |
| toolBatchComplete  | activeWork=primaryTurn/goalContinuation |

## First batch of product rules

These rules come from the current product expectations. In the model they are not comments but executable guards.

| Scenario | Result |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| running + sendText | enters the message queue |
| running + `/compact` | enters the CLI FIFO as a compact maintenance intent, without interrupting the current active work |
| running + setGoal | enters the message queue |
| running + fork completedSuccessFinalAssistant | allow, conversation-only fork; the parent keeps running, and the shared workspace is not rewound |
| running + fork middle/streaming/failed/nonAssistant | reject, the target is not a stable logical turn boundary |
| running + edit latest query | allow, first stop the current active work, then rerun from the last turn's query |
| running + edit old query | reject, only the last turn's real user query may be edited |
| completed + fork                                                | allow                                                                                                                                                                    |
| completed + compact | allow, enters compacting |
| completed + compact after fork                                  | allow                                                                                                                                                                    |
| activeWork=goalVerifier + compact | enqueue; wait for the whole goal completion chain to end, then execute in FIFO order |
| activeWork=goalVerifier + fork stable | allow, an earlier stable history can be forked; the verifier is not copied |
| activeWork=compact + compact | reject, a compact is in progress |
| activeWork=compact + sendText/setGoal | enqueue to the CLI FIFO, without interrupting the compact |
| activeWork=compact + fork                                       | reject，compact operation lock                                                                                                                                           |
| justCompacted + compact + canCompactAgain | allow, enters compacting |
| justCompacted + compact + !canCompactAgain | reject, hint that it was just compacted and needs no compaction |
| completedTool + compact | allow, the tool history takes part in the compacted context as an ordinary completed assistant turn |
| completedTool + fork | allow, the fork point should include the tool call block and the tool result projection |
| completedTool + setGoal | allow, a goal update does not rewrite the existing tool history |
| activeTool + sendText/setGoal | enqueue, the current tool call belongs to the original active turn |
| sameModelDifferentProvider + session switch | allow, restore the provider + model identity per session, and do not echo by model name alone |
| running + apiRetry | consume `control.apiRetry` only at the bottom of the current live turn; `attempt<=2` counts as ordinary loading, and only `attempt>=3` shows the retry count and replaces loading; effective progress or a terminal state clears it, and a CLI cold start does not restore it |
| modelMarkerSource=explicitSourceLessBoundary | an explicit `∅→X` produces a source-less `modelChange`; a fresh child persists this boundary, while an ordinary Main first turn and an old child do not produce it |
| desktop/mobile busy + accepted input | enters the same FIFO in CLI serial admission order; there is no dual-queue race |
| guide ineligible/attachment/compact/verifier | keep the complete Submission (including ModelSelection) and fall back to the CLI queue; compact does not enter a guided row; model/provider do not take part in eligibility |
| guide + ordinary queue nonempty | the guide enters the current active turn; the ordinary queue stays as the FIFO of future turns, and is not a guide eligibility guard |
| guide + toolResultBatch=committed | all sibling tool results are first persisted as facts, then all waiting guides are consumed inline at once in FIFO order; the same product turn continues, and the Session Selection and the next model step's Active Model switch to the Selection of the last Submission |
| accepted guide + current visual work segment | close the previous segment and open a new segment with a guided user entity in the same product turn; adjacent guides consumed together share one segment; each segment's work time and folding are independent |
| guide + parallelTools + toolResultBatch=pending | not consumed; a single sibling finishing first cannot form a guide boundary |
| guide + turn terminal + toolResultBatch=none | the same intent falls back to the queue in place; IDs, payload and admission order are kept |
| ordinary queue + session ready + goal=none/complete + autoDrain | promote one queue head in FIFO order and execute it by its original text/goal/compact kind |
| ordinary queue + goal=active/paused/budgetLimited | keep the complete FIFO; neither a verification marker nor an assistant terminal may consume it early |
| verifierTerminal=explicitPass/failOpenPass | first target→complete, then re-evaluate the ordinary queue guard |
| verifierTerminal=manualCancel | target→paused, autoDrain=false; the queue is not consumed automatically |
| activeWork=goalVerifier + stop | cancel the same goal execution by the `foregroundExecutionId` carried by the projection; a verifier→continuation phase switch does not change the execution identity; noop when it has switched to an unrelated new execution |
| CLI restart + admitted nonterminal input | explicit discarded; `queue/guide` settle silently, and only `startNow`/`unknown` that never entered the transcript prompt for confirmed resend; no automatic replay |
| `sendText`/`editUserQuery` accepted input ACK + projection silent | after a grace period, single-flight resync on the currently owned subscription; closes once the authoritative queue/user row arrives; even when the edit has committed a branch cut, no UI fact is invented, the old branch is not restored and nothing is resent automatically |
| edit/retry preflight passed + branch cut committed + Registry changed | Core does not repeat the mutable directory admission; when model creation fails, the replacement `TurnStarted`/user row is persisted first through the ordinary turn lifecycle, then `TurnError(model_creation)`; if persisting fails the original creation error is still reported, Stop is `completed(cancelled)`, and hook interception is handled as an ordinary turn; a guide falls back to the queue; the workspace rewind may be kept, but the replacement must not be lost |
| `/compact` + Registry changed | do not publish `TurnStarted`, do not persist the `/compact` user row; publish `TurnError(model_creation)` directly |
| sendQueuedNow | reserve -> stop barrier -> promote; remove only on success, and on failure keep it in place |
| collaborationMode=plan + goal command | UI admission reject; toast; keep the composer's original text; no session is created and no command is sent |

The transport dimension is not a free variable of the product guards. The host injects the profile trustworthily from the attachment and routes by the connection-owned
subscription:

```text
desktop attachment / continuous ── sub-a ──┐
                                            ├─> same terminal projection
mobile attachment  / replayable ── sub-b ──┘

slow/gapped sub-b -> resync sub-b only -> sub-a unchanged
```

The final invariant is: every committed input must land in exactly one of `queue / guided row / transcript /
explicit rejected|failed|discarded`, and keep the original `sourceCommandId` along the whole chain.

The state hierarchy of guide and the ordinary queue cannot be collapsed into one generic round-trip drain:

```text
Guide inline path
  admitted -> wait complete tool batch -> drain waiting guides (turn-steering.md「Drain 边界」) -> same product turn
       \-> no batch before terminal -> same intent becomes ordinary queue

Ordinary queue path
  queued -> autoDrain -> session ready -> target absent/complete -> future turn
                                      \-> target noncomplete -> stay queued
```

`deliveryProfile` only affects how facts reach the client. Desktop continuous and mobile replayable no longer do a full business permutation with
`followupDelivery × toolResultBatch × goal`; a live/cold equivalence test over the same CLI terminal projection
represents this dimension.

Model/provider do not take part in guide eligibility, and no model-name allowlist or provider cross product is built. ModelSelection belongs to the
Submission: after a guide is accepted, the runtime appends user history at the model-step boundary, updates the Session Selection, and
creates the matching Model for the next ordinary provider request; a request already sent before acceptance keeps the original Model.

A combination not covered by any rule must go to `undefined`, and a person decides whether it is a new requirement, an invalid state, an ignorable path or a bug.

## Review output

Every leaf case contains at least:

- Initial context.
- User action or system event.
- The guard hit.
- effect：allow、reject、enqueue、system-transition、undefined。
- Next context.
- Suggested E2E assertions.

Manual review states:

| Status    | Meaning |
| --------- | ------------------------ |
| accepted  | the product expectation is correct, and it can become a test |
| undefined | the product definition needs to be filled in |
| invalid   | this combination should be pruned from the product entry |
| ignored   | the combination exists but is not covered for now |
| bug       | the current implementation does not match the expectation |

## Vite visualization

Run:

```sh
pnpm --filter @spark/formal-proof dev
```

Open:

```text
http://127.0.0.1:4176/
```

The page uses a canvas-first layout: the fixed left panel carries parameter enumeration, semantic statistics and rule hits; all the remaining space on the right is used for the state-space graph and its toolbar. Node details do not take a separate column; after a node is clicked they show as an overlay on the canvas, so the visible area of the graph is not squeezed.

The visualization no longer uses an ordinary mind map, but a layered state-space DAG:

- It expands horizontally as `State -> Action -> Guard -> Effect -> Case/Next State`, and the next round of enumeration keeps appending the same semantic columns to the right.
- `State`, `Guard` and `Effect` nodes are merged by equivalent semantics, and `×N` on a node means N traces hit the same semantic node.
- User actions and system events are both shown in the `Action` layer, and system events use the same protocol entry, to avoid hiding async long tasks in comments.
- The `Guard` layer shows product-rule pruning, the `Effect` layer shows side effects or state transitions, and the `Case` layer keeps the leaves that need manual review or can become E2E.
- `Reject`, `Undefined`, `Queue`, `Allow` and `System` can still be filtered by rule and result; what is highlighted is the protocol path, not the layout branch.
