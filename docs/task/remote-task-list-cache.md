# Remote Task List Cache

## Background

Global pinned and timeline views must show tasks from local and remote workspaces together. After a remote workspace connects, the current window's active services may point at the remote; if the global list directly reused the current `useServices()`, the local list would be affected by the remote service context, leaving the local timeline empty or the cache written to the wrong scope.

## Current Chain

- The local task list is read via `useGlobalTaskList`, which uses `useBaseWorkspaceServices()` internally and only accepts the local workspace scopes from `useLocalWorkspaceScopes()`.
- Remote pinned uses `remotePinnedTaskStore` and remote timeline uses `remoteTimelineTaskStore`; both build the workspace key from `workspaceIdentity?.trim() || workspacePath`.
- After a remote workspace connects or reconnects, the root layer prefetches the first page of pinned and timeline separately.
- When timeline view clicks show more, the read limit of both local and remote timelines steps up by 10, e.g. 10, 20, 30; it never reads everything at once.
- Task operations like pin / unpin / archive / rename / unread maintain both remote pinned and timeline stores in sync, so the two global lists do not keep stale membership.

## Constraints

- Remote workspace task queries must pass `workspaceIdentity`; `workspacePath` alone is not enough for isolation.
- The UI layer never calls repos directly; all task reads/writes go through the owning workspace's `zcodeTaskService`.
- A failed remote supplementary read only logs a warn and a store error; it does not block workspace restore.
