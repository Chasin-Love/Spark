# Status Panel Todo Hover Preview Boundaries

## Feature Summary

| Field | Value |
| --- | --- |
| Change | Switch the hidden Todo groups from in-panel click-to-expand to a left-side HoverCard preview |
| User-visible surfaces | The V4 Status Panel's "n completed / n pending" entries |
| Existing reference | Goal iteration Todo hover preview: `028be830cd` through `ff372381e1` |
| State owner | renderer-local HoverCard open state; the Todo snapshot is still authoritatively provided by the plan model |
| Out of scope | Todo ordering, the three-item focus window, protocol, session/store persistence |

## Clarification Log

| Round | Question | User answer | Boundary fixed |
| --- | --- | --- | --- |
| 1 | Keep expanding in-panel on click? | No, shows on the left after hover | Details no longer enter the Status Panel document flow |
| 2 | Visual and interaction reference | The earlier Goal item hover card | Reuse the HoverCard's delay, direction, spacing, size and scroll contract |
| 3 | Completion method | Complete as a goal | Spec, implementation, tests, runtime evidence and commit all count toward acceptance |

## Boundary Decisions

| Boundary | Decision | Includes | Excludes |
| --- | --- | --- | --- |
| Desktop pointer | opens on hover / focus, closes after leaving trigger and card | the path from entry to card is traversable | inserting details inside the panel |
| No-hover input | clicking the entry opens the same HoverCard | mobile Web, touch, keyboard focus | building mobile-specific UI |
| Placement | `left + start + 4px`, handed to Radix collision when space runs out | same position as the Goal card | fixed screen coordinates |
| Content | shows the before/after-window position buckets in original order, each item at most two lines; "completed/pending" is used only when a bucket's status is pure, "earlier/later" when mixed | scrolling inside the card | model truncation, reordering, or misreporting status via position buckets |
| snapshot | after id / content / status changes, close the old card and recompute grouping | renderer key rebuild | persisting the open state |

## State And Event Flow

```text
plan snapshot
    |
    +--> getStatusPanelTodoFocusWindow()
            |
            +--> focusItems ----------> the Status Panel's fixed three items
            |
            +--> completed/waiting ---> HoverCard trigger
                                            |
                           hover/focus/click
                                            v
                                      the left preview card
                                      (independent scroll)

snapshot signature changes
    --> PlanStatusItems remount
    --> HoverCard open state reset
```

## Accepted Cases

| Case ID | Setup | Action | Assertions | Evidence |
| --- | --- | --- | --- | --- |
| THP01 | hidden items only before the window | hover / focus the upper entry | the full completed group shows on the left; panel height and the three-item window unchanged | component + CDP |
| THP02 | hidden items only after the window | hover / focus the lower entry | the full pending group shows on the left, content scrollable | component + CDP |
| THP03 | hidden items both before and after, with a mixed status in either position bucket | hover the two entries in turn | at most one matching preview at a time, groups never chained; a mixed bucket uses neutral position copy | component + CDP |
| THP04 | no-hover input | click the entry and outside | a click opens the same preview without in-panel expansion; closes on blur | component + mobile follow-up |
| THP05 | preview already open | Todo snapshot updates | the old preview closes; entry and content recompute from the new snapshot | component key + CDP |

## Pruning

- `desktop-continuous` and `web-remote-replayable` only share the renderer projection; the protocol state combinations are not extended.
- theme / locale are guaranteed by the HoverCard, semantic colors and existing i18n copy, with no full permutation.
- workspace identity, provider and runtime state do not affect the pure renderer-derived preview.
