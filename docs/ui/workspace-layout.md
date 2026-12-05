# Workspace Layout

The current workspace main UI uses a three-part structure:

- The left side is fixed as `WorkspaceSidebar`
- The upper right is the workspace `Header`
- The lower right is the main content area

Additional constraints:

- The sidebar show/hide entry hangs on the outermost shell of `packages/ui/src/App.tsx`, not inside `WorkspaceSidebar`.
- This way, after the sidebar is hidden, the top left still keeps a "re-expand" entry and the restore action is not hidden along with it.
- The entry is absolutely positioned over the shell's top left, with fixed height `h-11` and width following the button content.
- macOS needs an extra traffic-light safe area on the left, so the button does not overlap the window controls.
- The expanded state shows only `PanelLeftClose`; the collapsed state shows `PanelLeftOpen` and `MessageCirclePlus`, the latter directly triggering new task creation.
- `WorkspaceSidebar`'s default width and draggable minimum width are both `264px`, i.e. 256px content width plus an 8px safety margin; dragging, the keyboard Home key and `aria-valuemin` must share this boundary.
- The global Pinned section only shows when there are pinned tasks or pinned tasks are loading, and uses `taskList.pinnedSection` as a standalone heading above the list.
- The project row action area provides a file tree entry; clicking opens a standalone file tab on the right while the left task list stays usable. File tree implementation details are in `docs/ui/workspace-file-tree.md`.

The main content area splits further into upper and lower layers:

- The upper layer is a two-column layout: `Conversation` on the left, `Browser` on the right
- The lower layer is a `Terminal` spanning the whole row

Layout principles:

- `Header` belongs only to the right workspace area, no longer mixed in with the left `WorkspaceSidebar`
- Once open, `Browser` occupies its own column on the upper right, no longer fighting `Terminal` for bottom space
- `Terminal` sits alone on the full bottom row, with vertical drag resizing between it and the upper content area
- `PreviewPane` still exists as the outermost extra panel, avoiding overlapping `Browser`'s responsibilities
