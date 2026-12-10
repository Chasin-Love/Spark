# Remote Workspace Session Unified Settings

## Background

Previously, workspace session related state was scattered across three fields:

- `lastOpenTabs`
- `remoteWorkspaceHistory`
- `lastWorkspaceSession`

That made the restore, reconnect and remove chains maintain multiple sources of truth, prone to state drift.

## Current structure

Only `lastWorkspaceSession` is kept uniformly:

```json
[
  {
    "kind": "local",
    "workspacePath": "/Users/dev/ForgeProject/3DAutoSnake"
  },
  {
    "kind": "remote",
    "workspacePath": "/home/ubuntu",
    "workspaceIdentity": "remote:docker:forge-ssh-container:/home/ubuntu",
    "target": {
      "kind": "docker",
      "container": "forge-ssh-container"
    },
    "lastOpenedAt": 1776220448653,
    "lastConnectionStatus": "failed",
    "lastConnectionError": "..."
  }
]
```

Notes:

- a `local` entry only stores the local workspace path
- a `remote` entry stores the remote target, identity key and last connection status together
- `workspaceIdentity` is still kept for remote workspace isolation and dedup

## Migration policy

- When reading an old `setting.json`, migration happens automatically during schema parsing
- old `lastOpenTabs` converts to `local` entries
- old `lastWorkspaceSession.remote(historyId)` expands into a full `remote` entry combined with `remoteWorkspaceHistory`
- The migrated runtime object no longer exposes `lastOpenTabs` / `remoteWorkspaceHistory`

## Restore and remove rules

- At startup, tabs restore only from `lastWorkspaceSession`
- A remote workspace restores only as a "disconnected tab", with no more background auto-reconnect
- When the user closes a remote tab, it counts as an explicit removal:
  - delete it from `lastWorkspaceSession`
  - clean up the corresponding SSH credential key (if it exists)

## Reconnect rules

- A remote workspace only allows the user to click reconnect in the sidebar manually
- After a manual reconnect succeeds, update the corresponding `remote` entry's `lastOpenedAt` / `lastConnectionStatus`
- After a manual reconnect fails, only update the failure status and keep the tab, so manual retry stays easy
