# Background result titles and real-user-turn navigator design

## Goals

A standalone background Agent/Bash completion turn no longer uses the inaccurate "worked for N seconds" as its summary title; it shows the title already determined when the task started. That result is already a model summary and gets no expand/collapse capability. The Conversation Turn Navigator only indexes `realUser` input actively submitted by the user; it must not treat system notifications persisted by the runtime with `role=user` as user queries.

```text
background task terminal
  │ { backgroundSource, workId, title }
  ▼
synthetic provider context ──► idle runtime command ──► TurnStarted
                                                        │
                                                        ▼
                                           TurnHeaderRow.originMeta
                                                        │
                              ┌─────────────────────────┴──────────────────────┐
                              ▼                                                ▼
                    static title + full history                  navigator ignores turn

real user send ──► UserInputRow(origin=realUser) ──► navigator item
```

## Structured data boundaries

- Add unified background result metadata: `backgroundSource: "bash" | "subagent"`, `workId`, `title`.
- The Subagent title uses the description from when the Agent was started; the Bash title reuses the existing `description → command → toolName → workId` resolution.
- The metadata persists with the background notification's synthetic message and reaches `TurnHeaderRow.originMeta` via runtime command, `TurnStarted`, cold hydration and product projection; parsing it from the notification body or back-searching the task by completion time is forbidden.
- Notifications merged directly inside the active loop do not create a standalone `backgroundResult` turn and so get no inserted title. Only a standalone model-only turn from an idle wake uses this display.
- Replayable snapshot/coalesce reuses the row metadata, adding no relay/main business state and not changing the restore boundary between desktop continuous and mobile replayable.

## UI semantics

- The new branch only activates when `turnHeader.origin === "backgroundResult"` and source, workId and a non-empty title are all present.
- The new branch shows the full title as a low-emphasis text heading, allowing natural wrapping; historical rows render permanently in full, with no `Collapsible`, chevron, trigger button or local open state, and no work duration shown.
- Ordinary Assistant turns and old background turns without structured metadata stay as they are; no text guessing or migration on old history.
- A navigator item requires a visible `UserInputRow(origin="realUser")` inside the turn. assistant-only, background result, goal continuation, mailbox and other synthetic role=user inputs are all excluded; guided/queue-drained inputs are kept as long as they project to `realUser`.
- The rule is served by the shared renderer for both desktop and Web; the phone narrow layout shows no rail, but restored rows must keep the same metadata.

## Acceptance and pruning

- Accept: Agent idle wake, Bash idle wake, live/cold isomorphism, title kept after refresh, navigator count and preview coming only from real user turns.
- terminal success/failed/stopped share the same display rule; E2E takes representative paths, with state combinations covered by focused tests.
- Pruned: active-loop title insertion, migration of old sessions without metadata, notification text parsing, phone rail interaction E2E, and the full permutation of terminal states.
- Automation covers at least protocol/runtime metadata conservation, cold hydration, projection, static rendering of both title kinds, ordinary turn collapse regression, legacy fallback and strict navigator filtering.
