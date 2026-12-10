# Task List SQLite Storage And Cache

> **Current state**: this document describes the current boundary of the tasks-index SQLite and the sidebar list cache;
> conversation body state is still provided by the V4 projection.

Task pinning and archiving no longer write to task meta.

> Note: earlier versions of this document described a `pinneds.json` / `archiveds.json` design.
> The current implementation has converged on `tasks-index.sqlite` as the index source of truth, and the content below is updated to the current state.

## Persistence Rules

- On pin task:
  - the task snapshot file stays `{taskId}.json`
  - update the task's `pinned` state in `~/.spark/v2/tasks-index.sqlite`
- On unpin task:
  - the task snapshot file stays `{taskId}.json`
  - update the task's `pinned` state in `~/.spark/v2/tasks-index.sqlite`
- On archive task:
  - the task snapshot file stays `{taskId}.json`
  - update the task's `archived` state in `~/.spark/v2/tasks-index.sqlite`
  - if previously pinned, also clear the `pinned` state in sqlite

## Read Rules

- The global pinned list comes from `listTaskList({ kind: "pinned", workspaceScopes })`
- The global timeline list comes from `listTaskList({ kind: "timeline", workspaceScopes })`
- The global archived list comes from `listTaskList({ kind: "archived", workspaceScopes })`
- Workspace task lists come from `listWorkspaceTaskLists({ workspaceScopes })`
- All the above queries go uniformly through `tasks-index.sqlite`
- The sqlite query semantics are fixed as:
  - `pinned`：`pinned = 1 AND archived = 0`
  - `archived`：`archived = 1`
  - `timeline / workspace`：`pinned = 0 AND archived = 0`
- Pin-state judgment no longer depends on the old local task scan; Header / Sidebar both come uniformly from sqlite list queries
- The task snapshot path is uniformly the `{taskId}.json` returned by `getTaskSessionFilePath(workspacePath, taskId)`
- The startup migration renames historical `_pinned.json` / `_archived.json` directly back to `{taskId}.json`

## Frontend Cache Rules

- The Sidebar `pinned` section does not render a blocking "fetching tasks" placeholder when a workspace is added or switched: cached tasks render directly and refresh in the background; when a workspace scope is added, existing scopes' tasks are kept, and when a scope is removed only the removed scope's tasks are filtered out; publishing an empty intermediate frame due to a global query-key switch is forbidden; only when there were never any displayable tasks is the whole section temporarily hidden, appearing per the result after the query completes.
- The Pinned task row's hover action area provides a file-tree entry that opens the file tree of the workspace the task belongs to. The entry does not modify SQLite pin membership; a remote task must match a connected tab of the same `workspaceIdentity` and carry its `remoteSessionId`; crossing into a local workspace by identical `workspacePath` is forbidden.
- The query cache key is composed of these dimensions:
  - list kind: `pinned / archived / timeline / workspace`
  - ordering: `created / updated`
  - search term
  - current visible count (e.g. workspace task's 5 / 10 / 15)
  - the `workspaceKey` set currently participating in the query
- The cache rules of `show more`:
  - workspace task shows 5 items first screen, and each click only raises the current workspace's visible cap by 5
  - while the new limit tier's cache is not ready, keep showing the previous tier's snapshot, without clearing task rows or switching to a blocking loading
  - the entry is hidden once all tasks are visible; after a workspace collapses, the paging progress returns to 5 and existing cache can still be reused
- `workspace task`'s `show more` only updates the current `workspaceKey`'s limit, no longer re-querying all open workspaces together
- Frontend update rules after task operations:
  - `rename / read / unread`: directly patch the current task's cache metadata, no whole-column invalidation
  - `pin / unpin / archive / unarchive`: first locally patch the affected queries, then background-refetch only the necessary collapsed queries
- The background refetch is only used to cover "when a collapsed list has hidden data, its boundary may change", avoiding refreshing the entire sidebar together

## Related Implementation

- Persistence: `packages/services/src/session/taskIndexRepo.ts`
- Service interface: `packages/services/src/session/zcodeTaskService.ts`
- UI global list: `packages/ui/src/hooks/useGlobalTaskList.ts`
- UI workspace grouped list: `packages/ui/src/hooks/useWorkspaceTaskLists.ts`
- Frontend query cache: `packages/ui/src/store/taskQueryCacheStore.ts`
- query key / descriptor：`packages/ui/src/lib/taskQueryCache.ts`
- Sidebar pinned section: `packages/ui/src/WorkspacePinnedTasksSection.tsx`
- Sidebar timeline section: `packages/ui/src/WorkspaceTimelineTasksSection.tsx`
- Sidebar archived section: `packages/ui/src/WorkspaceArchivedTasksFlatSection.tsx`
- Workspace grouped task section: `packages/ui/src/WorkspaceSidebarItem.tsx`
- Header more menu: `packages/ui/src/WorkspaceHeaderSections.tsx`
