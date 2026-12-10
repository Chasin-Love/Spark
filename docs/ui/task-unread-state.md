# Task Unread State

## Current Constraints

- The single source of truth for task unread is the tasks-index membership `unreadAt`
- The UI blue dot, the Dock badge and the read clearing after a task is selected all work only around `unreadAt`
- The task query row consumes `unreadAt` through the membership join; the old `taskUnreadByTaskId`, `taskListCache` and
  `optimisticTaskListByTaskId` are no longer used as the basis for sidebar decisions
- `lastActivityAt` is responsible only for Updated sorting, and takes no part in unread derivation or clearing

## Unread View (2026-10-20)

- The sidebar filter adds "Unread", placed after "Recently updated", using the Bell icon and the original single-select check.
- The unread set shares the Host `ProjectTree` selector with the system badge: it collects only non-archived tasks with `unreadAt`;
  it includes cross-project pinned, local unclassified, and tasks of undeleted projects. It excludes other orphans, deleted projects
  and remote unclassified tasks. De-duplicated by `hostId + (workspaceIdentity || workspacePath) + taskId`.
- Reuses the rows, date headings and 20/+20 pagination of recently updated, sorted by CLI update time, and not re-sorted by unread time or pin.
  With no result it shows "No unread tasks". The notification switch controls only the system badge and does not affect this list.
- The view preference follows the existing client storage and same-origin window sync; switching does not change the current task, project/group collapse or task organization state.
- Opening a task follows the read flow of desktop and phone. After the Host commits, the list automatically removes the read row; a late clear still obeys
  the `expectedUnreadAt` CAS. The current chat is not closed because it disappears from the filter result.

```text
Host tasks-index.unreadAt → shared ProjectTree → common unread selector → unread list / system badge
Desktop or phone opens task → existing read command (CAS)→ Host commit → shared tree refresh → list update
```

SBV07: desktop verifies the menu, update time order, pagination, reload preference, read removal and empty state;
phone shared-host verifies touch filtering, opening a real task clears unread, the empty state after returning, and no added Host.
Selector unit tests cover archive, project visibility, pin, full remote identity and de-duplication; GUI stays pending.

## Key Paths

### Actively Marking Unread

- Entry: task context menu, Header more menu
- Action: calls `forgeTaskService.setTaskUnread(..., true)`
- The renderer applies only a `{ unreadAt }` field overlay to the query row; after success it reconciles with the tasks-index membership,
  and must not let the returned whole task meta overwrite session activity/status

### Passively Marking Unread

- Entry: a live completion signal explicitly carrying `background_terminal` from the Host; ordinary status, history reads and replay do not create unread. Only `completedSuccess` (with the Goal verified/no Goal) and `error` produce this signal; `completedInterrupted` means the user actively stopped, interrupted by sending a new message, or the old execution was interrupted when a new conversation was created, and produces no unread reminder.
- Action: the sole directory writer of desktop base judges the viewing state, then writes tasks-index through the original mutation route; after persistent success the tree is refreshed, and no UI-only unread is created first.
- After the v4 sessions-index refactor, background run state is no longer held by the old renderer monitor; the host
  `taskIndexSyncer` is only responsible for converging the phase terminal state into `task_status_changed`, and does not judge whether some renderer
  is currently viewing that task.
- The viewing state accepts the full desktop navigation address, or the same task actually shown in the foreground of a connected Web. Home, background, drafts, covered chats and disconnects do not count; activeTaskId or the last navigation position alone is not enough.
- The transient `mobileTaskView` of Main is pushed event by event after verification by connection generation, sequence number and bridge identity; wide and narrow screens share the report, and Web does not become a second automatic writer. `mobileViewState` is kept for navigation restore.
- The completion write and the new viewing read/CAS of the same task are serialized inside the sole writer: an in-flight write uses the marker it returns itself, and if the write has ended the marker is read exactly from the owning owner and then CAS. A slow read cannot clear a new completion after leaving; a repeated valid viewing state does not erase a manual unread. For the detailed timing and owner generation contract see [Task list refresh semantics](../task-list-refresh-semantics.md).
- `task_status_changed` itself still does not trigger a membership re-pull; only what the following `setTaskUnread` emits,
  `task_meta_changed`, drives the task-index membership join to re-pull `unreadAt`.
- Leave backfill and auto clear for foreground completion: when the completion signal arrives while the user is viewing (full desktop navigation address or valid Web foreground),
  unread is not written immediately, and only that "foreground completion" is recorded; when the window loses focus, is minimized or the page is hidden unread is backfilled, so the taskbar bubble,
  tray red dot and blue dot light up after the user leaves (covering the "watch the task finish → minimize and walk away" scenario). When the user returns to the window
  (refocus/visible again) and the task is still in front, it is cleared automatically by the exact marker returned by the backfill—the blue dot must not get stuck on
  the task that is open, forcing the user to click away and back; if the user looked at another task while away, the unread is kept as a reminder to handle on return.
  Never backfilled while focused; after backfill, opening the task clears per the existing read contract. Known boundary: reopening the same task before backfill and then leaving,
  backfill still happens on leaving; an in-flight backfill before closing the whole app is best effort and not guaranteed to be persisted. Implementation see `useProjectUnreadSignals`.

### Clearing Read After Viewing a Task

- Desktop entry: `useWorkspaceTaskNavigation`
- Action: first activate the target tab, then resolve the exact service instance by the `remoteSessionId` of the currently active tab
- Read `unreadAt` from the current task query row; when present, first apply a `{ unreadAt: undefined }` field overlay, then call
  `forgeTaskService.setTaskUnread(..., false)`
- After success reconcile by tasks-index membership and remove the overlay; on failure remove the overlay, re-pull membership, and allow the blue dot to come back
- Desktop scheduled-task execution sessions reuse the same read contract: while the user stays on the Automations route, a scheduler background terminal state marks the execution session carrying
  `cronAutomationId` as unread; an automation that explicitly chooses 「不在项目中工作」 (Do not work in a project) must put the execution session in the
  "Tasks" section of the canonical conversation workspace. Clicking the blue dot or the task row must read
  `unreadAt` from the clicked query row and clear by the exact `workspaceKey + taskId`, must not depend on the current active session, and must not skip because of the cron identity.
- This flow must keep the sessions-index `lastActivityAt`; opening a task or clearing unread must not make a historical task jump to the top
- Phone Web remote control entry: the `WebRemoteControlTaskTarget.unreadAt` clicked on the task home is the snapshot visible to the user this time. If present,
  the same workspace goes through the current bridge, and a different workspace after the target bridge is established calls
  `forgeTaskService.setTaskUnread(..., false, expectedUnreadAt=task.unreadAt)`; it must not depend on the hydration state of the phone Root
  query cache.
- Phone read uses compare-and-clear: tasks-index clears only if the current `unreadAt` still equals `expectedUnreadAt`;
  if the task produces a new terminal unread after the click, the late old clear must no-op and return the current meta. The comparison and the write must be in
  the same repository atomic boundary, and not check-then-write in Web/UI.
- `unreadAt` also serves as the CAS marker of this unread; each time unread is written for the same task the repository must generate a strictly increasing value inside the
  SQLite write transaction. When system time does not advance or goes back use the previous value plus one, and the caller must not use
  `Date.now()` directly as the only version. Clearing `unreadAt` only changes unread membership, and must not reset the last allocated marker
  persisted by the repository.
- A phone read write failure does not block opening the task, and after returning home the tasks-index authoritative snapshot is adopted again; the existing query-cache overlay of desktop
  `useWorkspaceTaskNavigation` and the `desktop-continuous` chain are unchanged.

## UI Read Definitions

- Task list blue dot: joined `membership.unreadAt` of the task query row
- System badge and unread list: the shared Host `ProjectTree` unread selector, but the counting semantics diverge—blue dot = all
  unread, badge = unread added during this app run (`countUnreadTasksSinceBaseline`, the baseline is built per host by
  `mergeBaselineForHostsInTree` and absorbs historical unread of remotes that come online late). With historical unread at
  startup, blue dot lit and badge 0 is the expected form, not a bug. See `docs/desktop/windows-taskbar-unread-badge.md`

Both entries finally consume only the tasks-index `unreadAt`; the aggregation helper may be reused during migration, but the old
`taskUnreadByTaskId` must not be reverted to as a business fact.
