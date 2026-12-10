# Fork Session Title Design

## Background (historical issue)

A user reported the forked `sess_0f8d6d7c-d682-49ec-b925-f91552c2fa73` shows as 「新任务」 (new task) in the list title, while a fork child should show as `Fork of <parent title>`. Runtime forensics showed:

- In `~/.spark/cli/db/db.sqlite`, `session.title` is already `Fork of Checkpoint复现目标`, with `title_source=generated`.
- In the `sessions-index` downstream delta of `v4/conversation/frame`, the same session keeps `title: ""`, `titleSource: "default"`.
- Seeing the empty title, the UI falls back by `task.forkedFromTaskId ? taskList.forkedUntitled : taskList.untitled`, so it shows 「新任务」 (new task).

## Root cause

The fork child's persisted title was only written to the session store, never entering the child's own v4 event/projection. The v4 sessions-index live summary derives from `ConversationSnapshot.meta.title`, and `ProductProjection` only updates `meta.title` on a `SessionTitleUpdated` event. After resume the fork child only produced `SessionResumed`, never re-emitting the already-persisted title fact.

Meanwhile, live `getSessionIndexMeta` only returns `createdAt` and `lastActivityAt`, not `parentSessionId`, so the fork relation can also be lost in the live sessions-index summary.

```text
fork parent
  -> create child session in DB
       title = "Fork of <parent title>"
       parent_id = parent session
  -> create child runtime record
  -> child runtime resume
       before: SessionResumed only
       after : SessionTitleUpdated(generated) + SessionResumed
  -> child ProductProjection.meta.title
  -> sessions-index summary.title / parentSessionId
  -> UI task row/header
```

## Design

### Current naming rule (2026-11-12)

- When the CLI creates a fork it only regex-rewrites the parent title: a trailing `(number)` increments, otherwise `(2)` is appended, with no space inserted. For example `任务 → 任务(2) → 任务(3)`, `任务(9) → 任务(10)`.
- No database counting or dedup. Repeated forks of the same parent all get the same title; parentheses in the body and non-numeric suffixes stay as-is, and old `Fork of ...` titles are just ordinary parent titles, with no backfill migration.
- `titleSource=generated`, auxiliary conversation titles and the original title fact sync chain are unchanged.
- Acceptance: the CLI covers suffix parsing and repeated forks; the existing `conversation-session-fork-cold-start-membership.test.ts` covers desktop first/repeated forks, cold-resume titles and the same-name result of repeated phone forks. SSH/WSL and Windows/Linux are not added to this round's required matrix: naming lives on one CLI pure-string path with no platform or delivery branches.

```text
parent title → CLI regex generates child title → session store → sessions-index → desktop/phone
```

### Title fact sync

1. Sync the persisted title into the current runtime event stream on the runtime resume path.
   - When `session.title` is non-empty, append `SessionTitleUpdated`.
   - `source` uses the persisted `session.titleSource`; the `first_input` normalization is still mapped to `generated` by the v4 projection.
   - The event must be appended by the current child runtime itself, avoiding parent runtime events landing on the parent publisher by mistake.

2. Keep the fork parent relation in the bootstrap live record.
   - `ForgeProtocolSessionRecord` gains an optional `parentSessionId`.
   - `createRecord` initializes the field from `params.parentSessionId`.
   - Fork record creation passes `parentSessionId: fork.parentSessionId`.
   - Resuming an old conversation backfills from the session store's `parentID`.
   - The v4 bridge's `getSessionIndexMeta` passes the field through.

3. Tests cover the live sessions-index, not only the DB.
   - New core resume regression: the fork child's persisted generated title must re-emit `SessionTitleUpdated` before `SessionResumed`.
   - Extended v4 cold-resume integration: the fork child is not in the `roots: true` store seed, yet the live sessions-index summary must still include `parentSessionId`.
   - Keep the existing core fork DB title tests.

## Non-goals

- UI fallback copy is unchanged.
- Fork naming logic is not pushed down to the UI.
- The desktop continuous and web remote replayable restore boundaries are unchanged; both ends keep consuming the same v4 event/sessions-index facts.
