# Task List Context Menu

Task list items get a new context menu that uniformly hosts task-level shortcuts, avoiding piling every action onto hover buttons or Header more.

## Current menu items

- Pin task
- Rename task
- Archive task
- Mark as unread
- Open in Finder / File Explorer / File Manager
- Copy path
- Copy log path
- Go to config

## Interaction notes

- `Pin task` persists to the task metadata and stays pinned after refresh or restore; a pinned item's menu shows `Unpin task`
- Pinned tasks live permanently in a separate `Pinned` group at the top of the list, no longer mixed with ordinary tasks; always visible even when collapsed
- `Rename task` uses a dialog, supporting `Enter` to submit and cancel to close
- Rename has two equivalent entries: the task row context menu, or double-clicking the task row (desktop mouse). Both open the same rename dialog prefilled with the current title; double-click does not add another set of title state
- The first click of a double-click still opens the task immediately as before; the second click does not open it again, avoiding duplicate navigation or duplicate remote connections. Inline buttons, interaction capsules, workflow run rows and the archive second-confirmation state do not trigger double-click rename
- The "by unread" view does not enable double-click rename: the first click clears unread and removes the row, leaving no target for the second click; that view keeps using the context menu
- Touch devices (`hover: none`) do not enable double-click rename, keeping single-click open and the long-press menu
- Read-only workspaces (directory missing or inaccessible) do not open the rename dialog, using the same criteria as the context menu disable
- `Archive task` marks the task as archived and hides it from the default task list
- Archive is only offered in the left sidebar (the inline archive button, the close button on grouped rows, and the two context menus); the Header more menu does not show archive. While a task is running (the same criterion as the sidebar spinner: sessions-index phase is `prewarming` / `running`), these entries are disabled with the hint "task is running, stop it before archiving". Reason: archiving only writes the task index and does not stop the agent turn; after archiving mid-run, the agent would still open a new Browser tab with that task's sessionId while the task has left the list, leaving no scope to show or close that tab. The Header's task meta comes from tasks-index with no realtime phase, and a leftover `status=running` would wrongly disable it, so archive is not offered in the Header.
- Hovering a task row shows the inline archive entry; the first click enters a second-confirmation state. The confirmation state explicitly waits for the user's decision and the confirm button stays visible after the mouse leaves the row; clicking empty space outside the row or pressing `Esc` cancels it.
- `Mark as unread` persists to the task metadata; the blue dot survives an app restart and is cleared automatically when the task is opened
- Renaming persists to `tasks-index.sqlite` and synchronously updates the in-memory meta of a running task; restore and snapshot write-back must follow [Task Title Authority](./task-title-authority.md), so a raw session snapshot cannot revert a manual title to an automatic one
- pin / unread / archive also synchronously update the in-memory meta of a running task, avoiding later session persistence writing the old state back
- `Copy path` points to the task's persisted snapshot file path
- `Copy log path` points to the task's native log path; Spark Agent uses structured JSONL logs that roll by date
- `Go to config` reuses the currently persisted editor preference; if it cannot open directly in an editor, it falls back to the file manager
