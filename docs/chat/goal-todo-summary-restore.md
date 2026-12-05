# Goal todo summary restore and flicker fix

Recorded: 2026-06-10

## Background

When a restored historical goal task keeps sending new messages, the summary panel can briefly show the current 5 todos as
20+ historical todos. Field logs show the session store's current todos were still 5 at restore time,
but the snapshot merge after sending a new message produced a local streaming assistant with `goalIteration=none`,
and the plain todo summary flattened all `session` todoGroups into one list.

## State sources

- `session_target` is the goal's authoritative persisted state.
- `todo` is the authoritative persisted state of the current session's short-term todo list; `TodoWrite` replaces that list wholesale.
- `todoGroups` is not independently persisted state; it is projected at snapshot read time from historical messages, the current todos,
  the current goal target and the verification timeline.

So the UI must not treat multiple `session` todoGroups as an accumulated "current todo list".

## Design

The summary panel's plain todo fallback shows only the newest `session` todoGroup:

- With a live/runtime `plan`, keep preferring `plan`.
- Without a `plan`, pick the newest `source: "session"` group from `todoGroups`.
- Never `flatMap` all session groups open again, avoiding historical TodoWrites ballooning into a cumulative list when the goal target changes
  or the restore boundary is briefly lost.

Snapshot metadata backfill must tolerate index misalignment caused by UI-only timeline messages:

- When the current message and the snapshot message share index and role, backfill along the original path.
- If the current list holds UI-only messages like synthetic timelines, align by the visible order of non-timeline messages.
- Backfill still only tops up display metadata and fuller snapshot fields, never changing the replayable/continuous transport boundary.

## Boundaries

- Never modify the `todo` / `session_target` table structure.
- No new protocol fields.
- Never persist goal iteration grouping results.
- Desktop `desktop-continuous` keeps direct streaming as the main chain.
- Phone `web-remote-replayable` still recovers via snapshot/gap semantics, never bypassing the replayable boundary.
