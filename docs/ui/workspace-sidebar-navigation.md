# Workspace Sidebar Navigation

## Goals

- The sidebar shows all open workspaces as a `workspace -> task` two-level menu.
- New task, the `File > New task` menu, and `Cmd/Ctrl+N` all land on the "most recently active workspace".
- Open Workspace, the `File > Open Workspace` menu, and `Cmd/Ctrl+O` all land on the root-level open-workspace action.

## State Design

- `packages/ui/src/store/tabStore.ts`
  - Saves the order of open workspaces in the window (`workspaceTabs`), used for session restore and cross-window dedup.
  - `activeWorkspacePath` represents the currently or most recently activated workspace.
  - Opening a workspace no longer switches to a separate intermediate page; the menu, shortcut, and sidebar entries all directly perform the root-level open action.

## Interaction Constraints

- The sidebar home page top provides “自动化” (Automations) and “插件” (Plugins) quick entries; “插件” is fixed below “自动化”, uses the same puzzle icon as the Settings page, and opens the Settings page located at the `plugins` section when clicked. Phone `/remote` does not carry Automations and keeps only the “插件” entry.
- The left sidebar shows all open workspaces, with task lists expanded by default.
- Each expanded workspace shows only the first 5 ordinary tasks; clicking “显示更多” ("Show more") adds only the next batch of 5, and once all tasks are visible the entry is hidden; there is no “显示更少” ("Show less").
- Paging progress is renderer-local temporary state, isolated by `workspaceKey = workspaceIdentity?.trim() || workspacePath`; loading more in one workspace must not change another workspace's visible count.
- Collapsing a single workspace, collapsing the projects section, collapsing all, leaving the workspace view, or removing a workspace clears the corresponding paging progress; expanding again starts from the default 5. Only switching created/updated sorting does not reset the current visible count.
- The “Task list / 任务列表” overall title uses `text-ui-base + font-medium + text-foreground-subtle`.
- “已置顶” (Pinned), “项目” (Projects), and “任务” (Tasks) are same-level sidebar group titles, uniformly using `text-ui-base + font-medium + text-foreground-subtlest`; the title font size does not change with collapsibility or draggability.
- Clicking a workspace row acts as a trigger that toggles that workspace's task list expand/collapse and synchronously sets it as the current active workspace.
- Both the “新建任务” ("New task") button and the shortcut first try to return to `activeWorkspacePath`, then enter the draft state.
- The sidebar “新建任务” ("New task") button shows the current platform's shortcut hint on its right: `Cmd+N` on macOS, `Ctrl+N` on Windows / Linux.
- On desktop, `Cmd/Ctrl+O` sends the `OpenWorkspace` platform event through the native menu accelerator; on Web, a root-level `keydown` fallback intercepts the browser's default open-file behavior.
- If there is no workspace at all, Root creates a default workspace as a fallback, avoiding a blank page or the open-workspace intermediate page.
- `SettingsPage` offers a “返回工作区” ("Back to workspace") entry when a most-recent active workspace exists.

## Device Info and Actions for Remote Projects

Projects stay flat; identity, ordering, and path isolation keep using `workspaceIdentity`. A project row shows only one five-state icon, the project name, and a width-limited device label; the offline label is replaced by a short status, and actions appear on hover/focus. Clicking the device label or hovering for 400ms opens the detail on the whole row's right; connecting keeps the original directory, disconnecting is a device-level action, editing uses the existing form, and the manage action locates the Settings page device card in one go.

The “项目 + → 打开远程项目” (the "Project +" menu's "Open remote project") menu lists devices from the device-management snapshot (including online devices without projects yet); the priority of already-selected connections comes from the unified presentation model, and a directory is chosen after connecting or reusing; the last item creates a new remote connection. Session and draft headers and the input-box project menu use the same device display name, and task rows share the device label style. The full contract and acceptance are in the [RDUX-12 navigation contract](../remote/project-first-remote-navigation-spec.md#21a-侧栏详情与设备菜单rdux-12).

## Sorting Rules

- The “项目 / 任务” ("Projects / Tasks") second-level sections are drag-sorted via dedicated handles, and the order is persisted together with each expand state to renderer-local `zcode-sidebar-purpose-section-preferences`; the default order is “项目 → 任务” (Projects, then Tasks).
- The left workspace list supports drag sorting, and the order reuses the `workspaceTabs` subsequence in `tabStore`.
- After a workspace drag starts, only the dragged item's task list temporarily collapses, and the item header is shown through a separate drag overlay; drop or cancel restores the pre-drag expand semantics. The temporary collapse is a renderer-local drag-derived state, not written to `expandedWorkspacePaths` or `localStorage`.
- The sibling yielding distance in project sorting is fixed by the fully collapsed geometry: project row `32px` plus project gap `8px`, yielding `40px`; the full row height with an expanded task list must not be used, otherwise dragging upward first pushes the upper project to the old position and then jumps back.
- Task items inside the project section may be added to the Workbench / split pane via native drag, but do not participate in intra-project task sorting; the drag entry for project sorting is still limited to the project header. The native drag preview keeps the task item's original content, only reusing the Grouped task drag overlay's background, border, and shadow.
- The workspace drag overlay keeps the Grouped section drag overlay's background, border, shadow, text, and pointer styles; its size aligns with the project list button at `h-8 px-2.5 gap-2`, and preview icons are uniformly constrained via `[&_svg]:pointer-events-none [&_svg]:size-3.5 [&_svg]:shrink-0`.
- The workspace drag position previews against the currently visible project subsequence, but on commit the project id must be mapped back to the global index of `workspaceTabs`; filtered-out items like the conversation workspace must not change the landing spot.
- A newly opened workspace is inserted at the top of the list by default, making it easy to return to the most recently opened project first.
- The workspace expand/collapse state is additionally persisted to `localStorage` as `workspacePath -> expanded`; when the same batch of workspaces is restored next time, the last sidebar toggle state is reused.
- The left `task` entries support drag sorting; the sort range is limited to the current workspace, and cross-workspace dragging is not allowed.
- Task order is persisted to local storage per workspace; newly appearing tasks that have not been manually sorted show before the manual sort history, avoiding being buried by the old order.

## Workspace Task Paging Acceptance

| Case      | Setup                       | Action                     | Assertion                                    | Status   |
| --------- | --------------------------- | -------------------------- | -------------------------------------------- | -------- |
| `WSTP-01` | workspace has 0-5 ordinary tasks | expand the workspace | shows all existing tasks, no “显示更多” ("Show more") | accepted |
| `WSTP-02` | workspace has 6 ordinary tasks | click “显示更多” ("Show more") once after expanding | visible count goes 5 to 6, the entry disappears | accepted |
| `WSTP-03` | workspace has 12 ordinary tasks | click “显示更多” ("Show more") repeatedly | visible count grows `5 → 10 → 12`, then the entry disappears | accepted |
| `WSTP-04` | both workspaces A/B have more than 5 | click “显示更多” ("Show more") only in A | A gains 5, B keeps the default 5 | accepted |
| `WSTP-05` | workspace already shows more than 5 | collapse via any path and re-expand | back to the default 5 | accepted |
| `WSDR-01` | workspace A expanded, B expanded | start dragging A | only A temporarily collapses; B stays expanded; the overlay has no tasks | accepted |
| `WSDR-02` | workspace A expanded | drop after dragging A | order committed; A re-expands; expand preference not temporarily rewritten | accepted |
| `WSDR-03` | workspace A expanded | cancel after dragging A | order unchanged; A re-expands | accepted |
| `WSDR-04` | workspace A originally collapsed | drag A and finish | A stays collapsed the whole time | accepted |

Timeline, pinned, archived, grouped, and the Web remote-control independent task index do not reuse this paging state and are in the pruned scope of this change; this change does not modify conversation, desktop continuous, or mobile replayable data flows.

## Sidebar Title Font-Size Acceptance

- `Task list`, `Pinned`, `Projects`, and `Tasks` all use the base font size; the overall and group titles keep their original colors, spacing, and interactions.
- `command-center-focus.test.ts` checks that the overall title and group titles equal `--ui-font-size`, that their font-size difference is 0, and verifies light/dark themes and narrow screens.
- The verification order is `pnpm typecheck` → E2E build → E2E run. Do not run the first two steps in parallel: `tsconfig.host.json` outputs unbundled JS into `out/host`, sharing the directory with the desktop bundle, which can make the Host load workspace TS directly and exit because the `.js` module does not exist. Rebuild after the type check finishes; do not modify Host product logic to bypass artifact pollution.
