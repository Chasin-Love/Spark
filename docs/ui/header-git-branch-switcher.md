# Header Workspace and Branch Hint

The Workspace Header no longer shows a workspace pill and branch-switch entry after the task name. Workspace info folds into a ghost icon button before the name: Folder for local, Cloud for cloud/remote.

Title area element spacing is `gap-2` (8px); narrow mobile remote-control screens keep the existing compact `gap-1`.
The Header's default left padding is 8px (`p-2`), matching the base right padding; with the sidebar collapsed, space for platform window controls is still reserved.

## Behavior

- Existing tasks show the icon entry; new task drafts keep hiding workspace context.
- On hover, keyboard focus or tap, a dropdown shows the workspace name, existing remote host marker and branch; non-Git workspaces omit the branch, and Detached HEAD reuses the existing localized copy.
- The hint is a card overlay, fixed `w-72` (288px), `rounded-xl`, `bg-popover`, `shadow-md`, 12px padding and 12px row spacing. Two left-aligned rows: "workspace icon + name" and "branch icon + branch", using `text-ui-base`; long text wraps, icons do not shrink. No task stats, paths or action items are added.
- Mobile remote control shows the same compact icon, tappable, not relying on hover.
- Both rows' text and icons use `text-popover-foreground`; the branch keeps full opacity.
- The Header no longer offers branch switching; `GitBranchSwitcher` elsewhere, like the chat input area, keeps its existing list, create and uncommitted-changes guard flows.

## Data Source

- The hint reads the existing `gitSummary` directly; the branch name reuses `resolveGitBranchTriggerLabel`. No new Git service calls.
- Local/remote detection, workspaceIdentity and remoteSessionId follow the existing boundaries, changing no connection or task state.
