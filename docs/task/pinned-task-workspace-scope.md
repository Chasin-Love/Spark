# Pinned Task Local Workspace Scope

## Background

The pinned task list used to follow the current window's `workspaceTabs` query entirely. That path is fine on a startup that restores workspace tabs before rendering the sidebar, but if persisted restore into a task view is supported later, such as entering the pinned/timeline view directly, the UI tabs may not exist yet and the pinned query would lack a workspace scope.

Meanwhile, a remote workspace without a `remoteSessionId` must not be mixed into the pinned query scope. Otherwise later service resolution could land on local services, cross-reading same-path remote and local tasks.

## Current strategy

- `workspaceTabs` is still the UI state of the current window's open workspaces.
- The pinned query gets its scope from `useLocalWorkspaceScopes`.
- Pinned queries only against the local workspace tabs already open in the current window.
- With no local workspace tab, it does not fall back to `lastWorkspaceSession`; the query scope is empty.
- Remote workspaces do not take part in this fallback scope; a remote pinned query waits for the remote session and goes through the corresponding remote service path.

## Boundary

This change only changes the local scope source of the pinned task query; it does not change whether the app restores real workspace tabs at startup. If remote pinned view restore is added later, the remote query scope must be wired in separately after the remote session is ready, not backstopped by the local scope.
