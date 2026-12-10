# Workspace Header Variants

## Goal

The desktop New Task draft and existing Tasks use the same `WorkspaceHeader` component and the same title bar layout, avoiding a second lightweight header for the draft state, which would let action entries, window control safe areas and drag behavior gradually diverge.

## State Model

```text
activeTaskId = null                       activeTaskId != null
        │                                        │
        ▼                                        ▼
WorkspaceHeader variant="draft"  ─────▶  WorkspaceHeader variant="task"
        │          First submit creates task         │
        └─────── Same component instance / same layout skeleton ───────┘
```

- `variant="draft"`: keeps the Header height, drag area, Help, Terminal, Side Pane and platform caption menu; it does not show the left task title, editor selector, the workspace/branch context that depends on a stable task, the Task more menu, logs, rename, archive and other actions. When the Side Pane is collapsed the Header bottom divider is transparent; when expanded the default divider returns.
- `variant="task"`: shows the full Task title, workspace/branch context and Task actions; the Task more menu has no archive, which is only offered in the sidebar (see [task list context menu](./task-list-context-menu.md)).
- The Draft top file drag-and-drop reuses the drop target controller exposed by the main Composer, showing the overlay only inside the Header and registering no second attachment entry.
- The Header's error boundary resets only by workspace; when a Draft's first submit yields an `activeTaskId`, the Header must not be rebuilt because the reset key changed.

## Multi-Client Boundaries

- Desktop local and remote workspaces both use the variant model above, continuing to support macOS, Windows, Linux and both themes.
- Mobile Web remote keeps the existing side pane overlay and replayable recovery boundaries; with no active task it does not render the desktop title bar, nor create a separate Agent runtime.

## Acceptance

- The New Task page has `WorkspaceHeader[data-workspace-header-variant="draft"]`, and the Side Pane button can expand/collapse existing tabs.
- The Draft Header does not show the task title, editor selector, Task more menu or workspace/branch context; with the Side Pane collapsed the bottom divider is transparent, expanded it shows the default divider.
- After the first submit enters a Task, the same Header switches to `variant="task"` with no jump in title bar height or the position of the shared actions on the right.
- Unit tests cover variant pass-through and Draft content trimming; desktop E2E covers Draft Header and Side Pane interaction.
