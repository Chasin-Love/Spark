# Status Panel Todo Focus Window Boundaries

## Feature Summary

| Field                 | Value                                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| Change                | restore the original design's Status Panel Todo condensed window, not a fixed first-4 then expand-all                                 |
| User-visible surfaces | the "process" section of V4 `ConversationStatusPanel`                                                                  |
| Existing docs         | `docs/ui/chat-summary-panel.md`、SP case catalog / coverage matrix                                         |
| Existing code owners  | `ConversationStatusPanel.tsx` renderer-local display state; `conversationStatusPanelModel.ts` keeps the full snapshot |
| Out of scope          | CLI TodoWrite, session projection, persistence, desktop continuous / mobile replayable delivery protocol                 |

## Clarification Log

| Round | Question                               | User answer                    | Boundary fixed                                       | Follow-up needed |
| ----- | -------------------------------------- | ------------------------------ | ---------------------------------------------------- | ---------------- |
| 1     | whether to restore "show 4 items"      | confirmed restore                | first found V4 once hard-truncated to 4 items          | no               |
| 2     | whether first-4 + show-more equals the old design | the user pointed out a big difference from the original design | the simplified implementation judged a bug candidate | no               |
| 3     | whether to complete per the original design's interaction | "confirmed, complete with goal" | adopted `>6` focus-3, independent up/down folding, snapshot-update reset | no               |

## Boundary Decisions

| Boundary      | Decision                                    | Includes                        | Excludes / prunes               | Source                 |
| ------------- | ------------------------------------------- | ------------------------------- | ------------------------------- | ---------------------- |
| Condense threshold | only condense when Todo total `> 6`             | 0-6 items fully shown             | fixed 4-item window               | `6f32518d4c` + user    |
| Focus point     | prefer `inProgress`, else first unfinished, else tail | the focused item plus adjacent following context | completed-first reorder       | `5728558169` + user    |
| Default window  | 3 consecutive items in original order; backfill forward near the tail | at least 3 items (total permitting) | always "current + next two" leaves the tail short | `da2360cfa0` |
| Fold groups     | the before/after groups fold and expand independently | in-place animation, count copy    | a single "show more" master toggle | `55f4f6c999` + user    |
| snapshot update | both groups re-collapse after id / content / status changes | renderer-local reset | writing session, store, or protocol | user + legacy behavior |
| Multi-endpoint  | desktop and phone Web reuse the same renderer algorithm | the responsive shell keeps its existing boundary | replayable/continuous business cross product | renderer invariant |

## Domain Scope

| Domain                  | Include?            | Why it can change behavior     | Primary sources                  |
| ----------------------- | ------------------- | ------------------------------ | -------------------------------- |
| Conversation/session UI | yes                 | Todo snapshot drives the visible window | protocol declaration, SP catalog |
| UI shell / responsive   | yes                 | long copy, fold rows, and section scroll heights | `DESIGN.md`, chat summary spec |
| Persistence / protocol  | no                  | no new authoritative state this round | renderer-local invariant         |
| Mobile replay recovery  | representative only | the same snapshot rebuilds the same default window | SP08 boundary                    |

## Concept Map And State Owners

```text
CLI TodoWrite snapshot
        |
        v
ConversationStatusPanelModel.displayItems  (full original order, authoritative UI input)
        |
        v
Todo focus partition                   (pure derivation)
  completed-prefix | focus-window | waiting-suffix
        |                 |
        +---- renderer-local open state ----+
                         |
                         v
              StatusSection scroll viewport
```

| State / fact          | Authority                           | Mirrors / caches                  | Evidence                                   |
| --------------------- | ----------------------------------- | --------------------------------- | ------------------------------------------ |
| Todo content, order, status | V4 `PlanState.items` snapshot | status panel model                | model unit test                            |
| three-segment window boundary | pure partition helper         | none                              | focused unit test                          |
| up/down fold toggles    | `PlanStatusItems` React local state | none                              | component interaction / runtime DOM        |
| delivery profile      | host attachment                     | renderer receives same projection | existing SP08; pruned from business matrix |

## Candidate Combinations And Pruning

| Candidate ID | State                                              | Event                           | Expected effect                      | Status   |
| ------------ | -------------------------------------------------- | ------------------------------- | ------------------------------------ | -------- |
| TFW01        | 0-6 Todo                                           | render                          | all shown in snapshot order, no group toggles | accepted |
| TFW02        | >6, inProgress exists, mid-list                    | render                          | focus 3 consecutive, before/after folded | accepted |
| TFW03        | >6, inProgress at the tail                         | render                          | backfilled from the front, still 3 consecutive shown | accepted |
| TFW04        | >6, no inProgress, has pending                     | render                          | focus the first unfinished item      | accepted |
| TFW05        | >6, all completed                                  | render                          | focus the last 3, prefix expandable  | accepted |
| TFW06        | compact state                                      | expand the up / down groups     | the two groups change independently, without affecting the other group or the original order | accepted |
| TFW07        | any group expanded                                 | snapshot id/content/status update | both groups reset to collapsed and the window recomputes | accepted |
| TFW08        | desktop / mobile, local / remote, provider / model | the same snapshot               | renderer result identical, no business full permutation | pruned   |

Pruning rationale: the Todo focus window only consumes `PlanState.items`, sends no command, and reads no workspace, provider,
delivery profile, or persistence source. Desktop continuous and phone replayable only affect how the snapshot arrives, not
the derived result of the same snapshot; a pure helper + renderer component covers it representatively, and the mobile overlay stays owned by the SP08 track.

## Accepted Cases

| Case ID | Setup                                | Action                      | Assertions                                  | Evidence layers         | E2E status |
| ------- | ------------------------------------ | --------------------------- | ------------------------------------------- | ----------------------- | ---------- |
| SP14    | 6 or fewer mixed-state Todos         | expand the process            | all visible in original order, no fold count row | UI + model              | planned    |
| SP15    | 7+ items with the current item at head / middle / tail | expand the process | the 3-consecutive window positions correctly, tail backfills forward | UI + pure partition     | planned    |
| SP16    | items on both sides of the focus window | click the up/down fold rows independently | the corresponding group expands / collapses, the other group's state unchanged, order unchanged | UI + model | planned    |
| SP17    | any fold group expanded              | Todo id/content/status update | both groups re-collapse, window recomputed from the new snapshot | UI + snapshot signature | planned    |

## E2E Handoff Notes

- Provider fixture: the later formal E2E can use a TodoWrite replay to produce 7 Todos and update a middle status.
- File-system fixture: not needed.
- Timing strategy: pure renderer interaction does not depend on slow SSE; snapshot-update cases use two deterministic projections.
- Review risks: must measure that fold rows stay visible with two-line long copy and that the phone overlay does not overflow horizontally.
- The current implementation stage centers on focused component/model tests and desktop CDP runtime inspection; planned must not be
  misreported as formal E2E covered.
