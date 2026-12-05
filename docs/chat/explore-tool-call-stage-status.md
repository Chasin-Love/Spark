# Explore tool grouping stage status

## Release status

The feature is currently on by default in user settings. Settings' "Group explore tools" persists as the app-level
`toolGroupingExploreEnabled`; when absent, `ENABLE_EXPLORE_TOOL_CALL_GROUPING=true` is the fallback. When off,
Read/Search and read-only Shell keep their original standalone tool rows; tool classification, lifecycle, protocol, and session persistence are all unchanged.

## Feature Summary

| Field                 | Value                                                                               |
| --------------------- | ----------------------------------------------------------------------------------- |
| Change                | The Explore parent group changes from "aggregating child tool states" to "visible stage boundaries + current work segment state" |
| User-visible surfaces | The shared v4 conversation renderer of desktop `desktop-continuous`, regular Web, and mobile `/remote` |
| State owner           | The V4 projection holds the raw rows and turn header; the renderer only derives the Explore parent's display state |
| Out of scope          | No change to child tool states, Execute state, protocol, runtime, snapshot, replay, or persistence |

## Problem

A single read-only tool keeps its original tool row; the Explore parent group forms only after a second consecutive read-only tool arrives. Once the parent exists, if all current
children have completed and the next read-only tool has not appeared, the old implementation briefly flipped from "exploring" to "completed", then back to
"exploring". Explore expresses a stretch of the model's exploration stage; the parent must not misread a model-side gap between child tools as the stage ending.

```text
Read completed
     |
     +-- work segment still running + no visible boundary --> Explore in_progress
     |
     `-- visible non-Explore boundary / segment terminal ----> Explore completed
```

## Boundary Decisions

| Boundary         | Decision                                                                   | Includes                                                        | Excludes / prunes                       |
| ---------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------- |
| Group threshold  | A parent group forms only with at least two consecutive Explore-compatible rows; a single item keeps its original tool row | Consecutive runs of Read/Search/readonly Shell | A hollow parent group with only one child |
| Running          | Explore sits at the tail of the current visible work chunk, and that chunk is still the tail of a running segment | A model-side gap with all children completed | No child is required to be running |
| Completed        | Any visible non-Explore row appears after Explore, or the segment reached a terminal state | Execute, Write/Edit, Agent/Todo, assistant text, visible reasoning | A hidden non-first reasoning does not form a boundary |
| Child lifecycle  | Each child keeps showing its own pending/running/success/error/cancelled | Failure details, approvals, output | Child state no longer decides the Explore parent's running |
| Stopped fallback | When terminal Explore children include cancelled, the parent may show stopped | No running segment exists | No separate turn-stop protocol field is added |
| Execute symmetry | Execute derives its parent state with the same visible stage boundaries | running tail, visible boundaries, segment terminal state | Tool classification and summaries stay independent |

## State And Event Flow

```text
visible assistant work rows
          |
          v
collect consecutive Explore rows
          |
          +-- next visible row is non-Explore ------> completed
          |
          +-- group is chunk tail, but a later flow
          |   item/text ends the visual stage ------> completed
          |
          +-- group is true segment tail
          |   && segment state is running ----------> in_progress
          |
          `-- segment terminal ---------------------> completed/stopped
```

Callers must explicitly tell the row builder whether the current chunk is the "real tail of a still-running segment". Passing only
`segment.workStatus.state === running` is not enough, because an assistant history chunk may already be followed by assistant text,
following rows, or other flow items.

## Accepted Cases

| Case ID | Setup                                                       | Action           | Assertions                                                                | Evidence         | Status       |
| ------- | ----------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------- | ---------------- | ------------ |
| ETS01   | Two consecutive completed Reads at the real tail of a running segment | Build work items | After the second arrives, Explore forms and the parent stays in_progress | UI unit          | covered-unit |
| ETS02   | Execute/Write/another visible tool appears after Explore    | Build work items | The previous Explore is completed                                         | UI unit          | covered-unit |
| ETS03   | assistant text or visible reasoning appears after Explore   | Build flow/chunk | Explore is completed                                                      | UI unit          | covered-unit |
| ETS04   | Only a hidden non-first reasoning sits between Explore children, segment still running | Reasoning off | Explore still groups and stays in_progress                                | UI unit          | covered-unit |
| ETS05   | A child is still running but a non-Explore boundary already appeared after it | Build work items | The Explore parent is completed; the child itself stays running           | UI unit          | covered-unit |
| ETS06   | Explore sits at the tail of a terminal segment              | cold/live render | Parent completed; stopped when a cancelled child exists                   | UI unit          | covered-unit |
| ETS07   | Execute children running/completed                          | Same-change regression | Execute uses the same stage boundaries; classification and details stay independent | UI unit          | covered-unit |
| ETS08   | desktop/replayable get the same rows and segment terminal fact | renderer build | Same Explore parent state; delivery/recovery unchanged                    | shared invariant | partial      |
| ETS09   | A running Shell row whose command has not arrived is received after Explore | Stream-completing the command | The unclassified stage is fully transparent; readonly merges into the original Explore; Explore ends only after execute appears | UI unit          | covered-unit |

## Pruning Decisions

| Decision ID | Pruned combinations            | Guard/invariant                              | Representative coverage       |
| ----------- | ------------------------------ | -------------------------------------------- | ----------------------------- |
| ETS-P01     | Full permutation of Shell/Read/Search tool names | The existing `isExploreToolCall` owns classification | Read + readonly Bash representative |
| ETS-P02     | theme/locale/OS/workspace types | State derivation has no copy, theme, or platform branches | focused UI unit               |
| ETS-P03     | continuous/replayable network permutations | Use already-projected rows/turn facts, no transport changes | shared renderer + existing STIP03 |
| ETS-P04     | Full permutation of Execute tool types and states | Execute reuses the stage-boundary function; classification/summaries verified independently | Execute representative unit   |

## E2E Handoff

- The first version uses deterministic row/chunk builder focused tests.
- Formal E2E can use a controlled stream: complete Read and Grep consecutively to form Explore, then delay a third read-only tool,
  asserting Explore does not show completed during the gap; then send a non-Explore Bash and assert Explore settles.
- Real mobile gap/snapshot behavior keeps being proven by the existing replayable case, not replaced by a desktop fixture.
