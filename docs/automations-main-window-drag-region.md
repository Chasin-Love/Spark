# Automations Main Window Drag Region

## Background

The Workspace main view does not render `WorkspaceHeader` when switched to `automations`. Plain chat pages and draft pages rely on the `[app-region:drag]` area at the top of the header to drag the desktop window; without that layer in the scheduled-task main view, desktop users cannot press and drag the App from the page top.

## Spec

- The desktop scheduled-task main view must keep an `h-12` `[app-region:drag]` area at the top, matching other main views' title bar drag height.
- The scheduled-task content area keeps scrolling independently; list cards, menu buttons and create buttons do not go into the drag area.
- Web / mobile remote control does not need desktop window dragging and gets no extra title bar height.
- If the scheduled-task main view later returns to the unified `WorkspaceHeader`, the standalone drag placeholder should be removed to avoid a double title bar.

## Edit path breadcrumb

The 48px desktop drag area of the workspace Automations main view also hosts the secondary page breadcrumb. The list page has only one level,
"自动化" (Automations), hidden per the global rule; the new and edit pages show "自动化 > 新建任务/任务名称" (Automations > New Task/task name). The first-level button
calls the edit view's existing dirty-state back logic and must not bypass the unsaved confirmation. Mobile Web does not render the desktop drag bar.
