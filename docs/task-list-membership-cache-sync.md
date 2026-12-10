# Task List Membership Cache Sync

## Background

After the user archives, unarchives, pins, unpins or deletes a task, the sidebar or remote-control task list does a full-table refresh. The reason: these operations broadcast `workspace_task_list_changed`, but the UI had no unified local membership-change handling path, so on receiving the event it could only invalidate the query cache and re-request the list.

## Goals

- On the desktop `desktop-continuous` main path, archive / unarchive / pin / unpin / delete task never triggers a full-table refresh.
- When phone remote-control `web-remote-replayable` receives a shared-host push, it keeps syncing list membership from the broadcast events, without bypassing replayable's task snapshot restore boundary.
- Caches like search results that cannot judge membership precisely from task meta alone may be marked stale, but the visible list is not cleared.
- tasks-index metadata that sessions-index does not carry (currently `unreadAt`, historical terminal states, manual titles and `cronAutomationId`) must be backfilled through the unified join, avoiding losing unread dots, states, titles or the scheduled-task clock icon after switching the list's data source.

## Plan

- The service explicitly broadcasts the `task_deleted` reason when deleting a task, so the UI never misjudges a deletion as a plain `task_meta_changed`.
- When the UI receives `task_archived` / `task_unarchived` / `task_pinned` / `task_unpinned` carrying `taskMeta`, it infers the old membership from the task's current list in the query cache, then uses the existing `applyTaskQueryCacheMutation` to move it to the target list.
- On `task_deleted` the UI removes the task from all query caches by `workspace + taskId`, cleaning the workspace task list cache / optimistic meta in sync.
- `workspace_task_list_changed` is handled by one event-level coordinator shared by the global list and workspace rows; a membership / delete broadcast executes only one query cache mutation, and later subscribers reuse the first refresh decision, so an already-handled delete event is never misjudged as a hidden-item deletion.
- Plain meta / status broadcasts do not join the coordinator dedup; these writes are idempotent, and reapplying is safer than swallowing consecutive title, error detail or summary updates within 2 seconds.
- A delete event hitting the currently visible query cache triggers no full-table refresh; hidden/paged items missing the visible cache cannot infer membership from `taskId`, so the refresh fallback stays to correct `total` / `hasMore`.
- The refresh fallback stays only when the event lacks necessary task info, or the deleted item missed the visible cache.
- `task_meta_changed` rotates the membership join cache generation; once an existing session first gains a `cronAutomationId`, the workspace, grouped, timeline and pinned/archived lists must all see that identity in the same refresh round.
- tasks-index's `deleted=1` is a persistent negative membership. Membership reads must explicitly return the deleted task id set, and every sessions-index-derived list excludes it uniformly before kind judgment; "not present in archivedIds" must not infer a task is still an ordinary member.
- Besides immediately removing the visible query cache, `task_deleted` must also rotate the membership join cache generation. This way later live sessions-index upserts, App/CLI cold starts and mobile replayable restores never revive the tombstoned task even if they see the still-existing CLI session again.

## Deletion tombstone boundary rulings

| boundary | ruling | pruning rationale |
| --- | --- | --- |
| data ownership | the CLI session store keeps owning session content; tasks-index `deleted` owns task-list invisibility | deleting an archived task does not equal physically erasing session storage, avoiding a wider data-destruction scope |
| list surface | regular, pinned, archived, timeline, workspace, grouped all exclude deleted | `deleted` is the negative guard ahead of every list kind, not re-implemented per kind |
| archive contrast | `archived=1, deleted=0` still shows only in the archive list | prevents the fix from hiding normal archived items too |
| session type | interactive, fork, workflow parent share the same deleted guard; side chat/subagent/workflow child stay excluded by the task-type guard | task type decides whether it can become a task, deleted decides whether a formed task stays visible; the two dimensions are orthogonal |
| client/delivery | desktop continuous and mobile replayable converge on the same final membership | delivery only changes how facts arrive, never creating a second deleted state |
| workspace | reads and events keep using `workspaceIdentity?.trim() || workspacePath` | remote workspaces with the same path must not cross tombstones |

Confirmation trail: the user reported "archived-then-deleted conversations all came back after restart" and confirmed a direct fix. The chosen plan keeps CLI session content and adds a deleted membership field; no physical deletion.

## Verification points

- Local desktop archive/pin/delete must not make the workspace row or global list fully re-fetch.
- After a remote-control side starts a membership change, the desktop list should sync incrementally through events.
- After deleting an archived task, the archive list should remove the target item at once, never restoring it to the regular list.
- After an App/CLI restart or mobile replayable restore, a deleted task, even if still in the CLI session store, must not appear in any task list; an ordinary archived task in the same scope stays in the archive list.
- When tasks-index has persisted `cronAutomationId` but the sessions-index summary lacks the field, every list should still show the clock icon left of the time.
