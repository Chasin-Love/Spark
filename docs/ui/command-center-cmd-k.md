# Command Center Cmd+K Initial State

## Goal

The Command Center opened with `Cmd/Ctrl+K` must serve both as a workspace quick entry and as an entry to the current task context. When opened by default it first shows the current task's recent changes, recent tasks, and command groups split by semantics; after a search term is typed it keeps reusing the existing mixed commands / tasks / files search.

## Default Content

With an empty search and scope `All`, show in this order:

1. `Recent changes`
   - The data source is the loaded assistant messages of the current active task.
   - Keep the same source as each turn's `summary changes` in the chat area: parse the file change summary from the `raw` / `input` / `output` / `display` structure of assistant tool calls.
   - Do not read the `summary_*` fields of sqlite, do not read `ForgeTaskMeta.changeSummary`, and do not fall back to `perTurnFileChangesByTaskId` / `perTurnSummariesByTaskId`.
   - Only show files recently modified by the current task, not the whole workspace's Git unstaged/staged changes.
   - Show at most 3 by default.
   - Each row shows the file icon, the workspace-relative path, and `+added -removed`.
   - Hide this group when the current task has no change summary.

2. `Recent tasks`
   - The data source is the loaded task list of the current workspace.
   - Show at most 3 most recently updated tasks by default.
   - Clicking switches to the corresponding task.

3. Command groups
   - The original single `Quick actions` is split into `Suggested`, `Chat`, `Navigation`, `Panels`, `Configure`, `App`.
   - The group model stays stable; a group with no default commands this round shows no empty title, but it must not be deleted from the registry / i18n / section order.
   - `Suggested` shows only `New task`, `Open workspace`, `Settings`.
   - `Chat` and `Navigation` have no default command items for now; later conversation and navigation actions still return to their corresponding categories.
   - `Panels` shows `Toggle sidebar`, `Toggle terminal`, `Toggle preview`, `Add terminal tab`, `Add browser tab`, `Add review tab`.
   - `Configure` shows `Settings`, `Switch theme to light/dark`, `Skills`, `MCP Servers`.
   - `App` shows `Feedback`, `Community`, `Product docs`, `Connect/Disconnect`.

## Scope Tabs

Scope tabs always show under the search box: `All`, `Actions`, `Tasks`, `Files`. The tabs are scope filters, not just search-prefix shortcuts; so even with no input, switching a tab must show the default content of that scope.

- `All`
  - With an empty search, show the full default home page: `Recent changes`, `Recent tasks` and the command groups, with the context groups showing at most 3 preview items each.
  - After a search term is typed, search actions, tasks and files mixed; task and file results are collapsed at the home-page preview rhythm.
- `Actions`
  - With an empty search, show only the command groups: `Suggested`, `Chat`, `Navigation`, `Panels`, `Configure`, `App`.
  - After a search term is typed, search only actions.
- `Tasks`
  - With an empty search, show only recent tasks, without the 3-item preview limit of the `All` home page.
  - After a search term is typed, search only tasks and show the task result list directly, without the 3-item preview limit of `All`.
- `Files`
  - With an empty search, show only the files modified by the current active task, that is `Recent changes`, without the 3-item preview limit of the `All` home page.
  - After a search term is typed, search only workspace files and show the file result list directly, without the 3-item preview limit of `All`.
  - Workspace files and the Composer `@` file candidates reuse the same Host-side `listWorkspaceFiles` index and [default filter](../superpowers/specs/2026-08-07-workspace-file-search-default-filter-design.md); the UI maintains no separate blacklist, and this phase provides no custom rule configuration entry.

Visually the search box and the scope tabs belong to the same header block, which uses compact 8px horizontal padding with no divider in the middle; a weak divider is used only below the tabs before the result list. The search box itself uses a bordered pill input shell, following the input background, border, hover and focus tokens. The tabs use small pill buttons, stay compact and horizontally scrollable, and avoid long text squeezing the search box on mobile.

## Search State

After a search term is typed, keep the existing Command Center search semantics:

- With no prefix, search commands, tasks and files at the same time.
- `>` restricts to commands.
- `#` restricts to tasks.
- `@` restricts to files.
- Results are still grouped by commands, tasks and files, and search history is kept.

## Historical Task Search Scope

- When a keyword is typed, the Command Center shared by desktop and phone requests all persisted tasks of the current Host. The UI only submits the keyword, sort, count cap and `workspaceScopes: "host"`, and cannot trim the scope with `tabStore` or loaded tasks.
- The Host queries titles and indexed bodies from its own `tasks-index.sqlite`, isolated by stored `host_id`. It includes tasks in unopened directories, uncategorized, pinned and archived; it excludes tasks deleted by the App/CLI and other Hosts' caches. It does not depend on CLI startup and does not connect offline devices for search.
- `kind: "all"` means all undeleted membership; the existing per-workspace active/pinned/archived/timeline lists and the current-workspace recent tasks with an empty keyword keep their existing semantics.
- Search results are filtered and sorted by the Host. Reopening the search or changing the keyword must re-read the Host; it cannot reuse a permanent cache that only covers opened workspaces.
- When a result whose local directory is not open is clicked, reuse the task navigation entry to open the target workspace, then select the target task; reading an archived task does not change its archived state.
- This change adds no historical body backfill. Old bodies with an empty index still do not match; the current continuous subscription only guarantees history is readable, and cannot be taken as the body index already backfilled.

```text
desktop / phone keyword → Window Host → persisted index of the current host_id → sort and fragments → UI
click result → open target workspace → select task → existing continuous / replayable history read
```

| ID | Operation | Assertion |
| ------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| CC-HISTORY-01 | Cold start, only one directory open, search titles and bodies of tasks from 36 days ago in other directories and uncategorized | Hit without opening the task or starting its CLI; includes pinned and archived, excludes deleted and other Hosts |
| CC-HISTORY-02 | Click a result of an unopened directory, then close and reopen the search | Opens the correct task; scope does not change with the tab; archived state unchanged |
| CC-HISTORY-03 | Phone searches the same batch of historical tasks after a real shared-host pairing | Uses the same Host index and isolation scope |

Formal case: `packages/desktop/test/e2e/ui-shell/navigation/command-center-history-search.test.ts`. Uses isolated persisted history and sends no model requests.

## Task Row Selection Identity

- cmdk is the sole holder of the panel selection state; both the React `key` and the cmdk `value` must use a stable row identity.
- The `value` of recent tasks uses `recent-task:${workspaceKey}:${taskId}`; task search results use `task-result:${row.key}`, where `row.key` already includes the workspace identity, task ID and the fragment ordinal when a body fragment exists.
- The title, workspace display name and search fragment are only for display and existing search matching, and cannot be a selection identity. The reason is that same-name tasks in the same workspace get the same text, and when cmdk judges selection by `value` it highlights multiple rows at once and affects keyboard positioning.
- After mouse move or keyboard up/down, only the target row may be `aria-selected=true`; Enter and click keep opening the corresponding task/body fragment through that row's original callback.
- Local tasks use the path fallback, and remote tasks use `workspaceIdentity?.trim() || workspacePath`; different remote workspaces with the same path, same title or even the same task ID must not share a selection value.
- This is a row-identity fix inside the shared UI; it adds no persistence or migration, and does not change the task data and event boundary of desktop continuous, phone replayable or Host/CLI.

```text
mouse move / keyboard up-down → cmdk saves the unique row value → only the target row selected → original task open callback
```

### Regression Cases

| ID | Precondition and operation | Assertion |
| ------------ | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| CC-SELECT-01 | Recent tasks have three same-name tasks in the same workspace; hover, up/down keys, Enter in turn | Only the target row is always selected, and the target task opens |
| CC-SELECT-02 | Search returns different tasks with the same title, same workspace display name and same body fragment | Each row is selectable independently; different remote identities and different fragments of the same task are also independently selectable |

Component regression: `packages/ui/test/commandCenterSelection.test.ts`.
Desktop interaction candidate: `packages/desktop/test/e2e/ui-shell/navigation/command-center-selection.test.ts`, verifying the real index list and cmdk mouse/keyboard interaction; no model requests are sent.

## Visual Details

- When the search box is focused, only the outer pill's focus border and background are used, and the inner input element shows no extra rectangular outline; dark/light themes and narrow screens stay consistent. Globally, outlines are no longer forcibly added for dialogs, remote controls or settings navigation, and the command center keeps no corresponding `!important` local overrides. `ui-shell/manual-review/pending/command-center-focus.test.ts` (CC-FOCUS-01) independently checks the inner `outline-style: none`, no box-shadow and the kept outer border, without depending on task list data. In Electron 44 the computed style can still return `outline-width: 3px` with `outline-style: none`; that value cannot be used to judge whether a border is drawn.
- Command Center and QuickPick list items use `rounded-xl`, making the keyboard selection and hover states softer.
- The underlying `CommandItem` keeps the `rounded-lg` default; Cmd+K/QuickPick override it to a larger radius through the shared item class, to avoid affecting other command lists.
- Command icons prefer reusing the Lucide icons of the corresponding existing entries; the same action must not use icons of different semantics in the Header, Sidebar, Side pane and Cmd+K.

## Compatibility Boundary

- The UI must be compatible with desktop and Web.
- The main shortcut keeps following the platform rule: Command on macOS, Ctrl on Windows/Linux.
- Recent tasks of local and remote workspaces still go through the existing task list service boundary, and the UI does not read session JSON directly.
- `workspaceIdentity?.trim() || workspacePath` keeps being the task and history isolation key.
