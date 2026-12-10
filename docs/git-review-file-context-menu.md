# Git Review File Context Menu Spec

## Background

The Git review panel's file rows can currently only expand a diff. While reviewing a file, the user's common next steps are locating the real file, copying its path, or going back to the left file tree to see where it sits in the workspace. The file tree already offers similar abilities; this change wires the same set of file actions into Git review file rows.

## User behavior

- Right-clicking a Git review file row shows a context menu.
- The menu contains: show in the system file manager, copy file path, show in the file tree.
- Clicking the file row itself keeps the existing expand/collapse diff behavior.

## Module boundaries

- `GitPaneChangeCard` only renders the file row and menu, never touching Electron, `window.forge` or file tree state directly.
- `GitPane` resolves a `GitPaneFileChange` into a file action target: absolute path, workspace-relative path and deleted state.
- The generic file actions are wrapped in a UI hook that uniformly handles clipboard, the system file manager, logging and toasts.
- `WorkspaceShellLayout` only receives the "show in file tree" intent, reusing the existing `fileTreeOpenRequest` to open the left file tree.
- Platform capabilities keep going through `IPlatformService`; the UI layer never calls the desktop preload directly.
- The "system file manager" capability is passed in from above as an explicit local-desktop capability bit, and the hook layers remote workspace / deleted state checks on top, so plain Web or phone Web never accidentally hits the local file manager path.

## Path rules

- Real file operation paths use `change.path`; if it is not absolute, join it with `workspacePath`.
- "Show in system file manager" opens the parent directory for a file target and the directory itself for a directory target; never hand a file path to the system default open logic directly.
- Display paths keep using `change.workspaceRelativePath`.
- Workspace isolation semantics keep `workspaceIdentity?.trim() || workspacePath`, never treating the identity as a real file path.

## Platform boundaries

- macOS local desktop shows "在 Finder 中打开" (Open in Finder).
- Windows local desktop shows "在资源管理器中打开" (Open in Explorer).
- Linux local desktop shows "在文件管理器中打开" (Open in File Manager).
- Plain Web, phone Web remote control and remote workspaces disable the system file manager item, keeping only copy path and file tree locate; the disable check cannot look at `workspaceRemoteSessionId` alone and must also require the local-desktop capability bit to be true.
- Deleted files keep copy path and file tree locate, with the system file manager item disabled, avoiding attempts to open a local file that no longer exists.

## Verification

- Local desktop: right-clicking a file row can copy the path, show it in the file manager and jump to the file tree.
- Remote workspace / Web remote control: the system file manager item is disabled, and copy path and file tree locate work.
- Deep paths: the file tree should auto-expand parent directories and scroll to the target file.
- Run `pnpm typecheck` and `pnpm lint`.
