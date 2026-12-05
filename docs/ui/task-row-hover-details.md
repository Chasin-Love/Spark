# Session Row Hover Card

## Goal

Local and remote session rows in the sidebar show a task card on desktop hover, aligned with the card of the workspace icon on the left of the [Workspace header](workspace-header-structure.md). It solves two frequent problems:

- A worktree task only has a `GitBranch` icon in the sidebar, so its actual execution directory and owning worktree are invisible.
- Before switching to a non-current session, you need to confirm which directory it runs in, whether it was recently active, and what the current HEAD is.

The task card is not a project identity card. The project row keeps showing the full project identity details; the task card shows only the directory, recent activity, branch and change stats of the task itself. A remote task additionally shows the device badge, but no address, connection type, connection status or settings entry.

## Coverage

| View | Row component | Behavior |
| --- | --- | --- |
| By project | `TaskListItem` (`variant="default"`) | local and remote session rows show the task card |
| Pinned area | `TaskListItem` | same as above |
| Timeline / unread | `TaskListItem` (`variant="timeline"`) | same as above |
| By group | `GroupedTaskRow` | replace the original single-line Tooltip with the same task card; the `+/-` change stats of the original Tooltip merge into the card |
| Web remote (any view) | not mounted | project rows disabled by `hoverEnabled=false`, group rows explicitly disabled by `disabled` |

All sessions use the same `TaskRowIdentityHoverCard`; field logic is not duplicated per view or per local/remote.

## Trigger and Close

- Opens with a 300ms delay after the desktop pointer enters the session row, following the hover intent of `ProjectIdentityHoverCard`; closes immediately on pointer leave.
- Moving the pointer from the session row into the card does not close it, allowing selecting and copying paths inside the card.
- Right-click inside the card does not bubble to the `ContextMenuTrigger` of the session list, preserving the native system 「复制」 (Copy) menu.
- The card itself is positioned to the right of the session row with `side="right"`, `align="start"`, width `w-80`, shrinking to the Radix available width when space is tight.
- Touch pointers do not open the card; keyboard `:focus-visible` on the session row opens it with a delay.
- With `hoverEnabled=false` (mobile remote control / Web remote), project, pinned and timeline rows do not mount the card; group rows do not mount it through `disabled`.
- During group-view dragging (`tooltipsDisabled`), the card is not mounted.
- Closes on `Escape`, an outside click, or the pointer leaving both the row and the card.

## Card Content

```text
[icon] workspace / worktree label            [device badge]
       ~/.spark/worktrees/787b/z-code
──────────────────────────────────────
last activity 1 minute ago
branch main / detached HEAD
+12 -3 (when change stats exist)
```

- **Title**: when `worktreeRoot` exists, use `formatWorktreeLabel` (`<repo name> · <bucket>`); otherwise use the workspace name of the session row (the leaf directory of `workspacePath`).
- **Icon**: `Cloud` for a remote task, `FolderGit2` for a managed worktree, `Folder` for a plain local project.
- **Path**: the task `cwd ?? workspacePath`, so a worktree task shows the worktree root, not the project home. Local and connected-remote paths abbreviate the corresponding Host home as `~`; a disconnected remote shows the raw path.
- **Recent activity**: reuses `WorkspaceLastActivity`, taking `getTaskListRowActivity(task).lastActivityAt ?? task.updatedAt`.
- **Branch**: when the card is open and `rpcReady`, call `git.getRepositorySummary` with the task cwd; when `isRepository` is true show `branchName`, and when `headRefType === "detached"` show 「游离 HEAD」 (detached HEAD).
- **Change stats**: when `changeSummary` has `added` / `removed`, show `+N -N`, with colors following `text-diff-added` / `text-diff-removed`.
- **Remote**: shows the existing `RemoteTaskDeviceLabel` device badge (device name + existing short status). No connection address, connection type, connection status details or settings entry; those still belong to the project row and the session header card.

## Remote Connection States

| State | Label | Path | Activity | Branch | Device badge | RPC |
| --- | --- | --- | --- | --- | --- | --- |
| Local | shown | local path, `~` abbreviated | shown | shown | not shown | local Git |
| Remote connected | shown | remote path, remote `~` abbreviated | shown | shown | shown | `system.info` + Git, once each |
| Remote disconnected | shown | raw remote path | shown | silently hidden | shown | not sent |

A disconnected remote adds no extra "remote disconnected" row; the branch area silently disappears. The device badge keeps its own short-status display, with no new connection details. After the connection recovers, the next hover queries again; no polling.

## Data Sources and Boundaries

| Field | Sole data source | Notes |
| --- | --- | --- |
| worktree label | `tasks-index.worktree_root` → `formatWorktreeLabel` | same source as the header pill and the inline icon; no copy kept in the UI store |
| path | `tasks-index.root_path` → `task.cwd` | the `workspacePath` of a worktree task is the project home and cannot be used for display or Git queries (`docs/git/worktree.md` §3.7) |
| recent activity | `sessions-index.lastActivityAt` / `task.updatedAt` | reuses `getTaskListRowActivity` |
| branch | `git.getRepositorySummary({ workspacePath: task.cwd ?? task.workspacePath })` | queried only when the card is open and `rpcReady`; the branch row is hidden on failure or a non-Git directory |
| device badge | `RemoteTaskDeviceLabel` + task/source projection | reads existing metadata only; no new RPC |
| change stats | `task.changeSummary` | not shown when there are no stats |

The branch query is a read-only snapshot, with no polling and no write-back to task or workspace state; it is discarded when the card closes. The realtime source of Git status is still `useGitRepository` of the current session header.

The service source is fixed by task identity: a local task uses `useBaseWorkspaceServices()` for the local home and Git, and does not inherit a remote session because a remote tab of the same path is active; only a remote task uses `useWorkspaceServicesResolution` to route to the corresponding Host. Path formatting likewise distinguishes local from remote and cannot be inferred from `workspacePath` alone.

## Boundary with the Project Row Card

- The project row card shows project identity: device name, connection type, address, connection status, all roots, and the device settings entry while pending.
- The task row card shows task context: task cwd, recent activity, branch and change stats; a remote task only additionally shows the device badge.
- The task card does not copy the address, connection type, status details or settings entry of the project card, avoiding project identity details repeating on session rows.
- In the group view, the task card keeps the `+/-` change stats of the original Tooltip, so inline stats are not fully lost when the action buttons replace them on hover.
- `bucket` still shows per the worktree spec; whether to hide the bucket is a separate product decision, see `docs/git/worktree.md` §3.7.

## Verification

- E2E: `packages/desktop/test/e2e/conversation-session/task-management/manual-review/pending/conversation-session-task-row-hover-details.test.ts` (pending). Covers hovering project and group rows, card fields and close-on-leave.
- Remote guard: `conversation-session-project-device-selection.test.ts` asserts `task-row-details` appears on hovering a remote session row and `remote-identity-details` does not.
- Desktop and mobile remote control are verified separately: desktop hover shows the card; mobile remote/touch does not, and a single click still opens the session.
- Right-click inside the card verifies the native system 「复制」 (Copy) menu works.
- Under light and dark themes, check the card background uses `bg-popover`, `border-popover-border`, `rounded-xl`.
