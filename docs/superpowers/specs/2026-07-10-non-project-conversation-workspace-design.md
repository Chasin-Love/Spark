# Non-Project Conversation Workspace Design

## Goals

New users no longer have to pick a project first, and `~/ZCodeProject` is no longer auto-created. The app internally uses a stable conversation backing workspace:

```text
workspacePath = <dataBaseDir>/.spark/workspace/default
workspacePurpose = conversation
selectedProject = null
```

The default `dataBaseDir` is the user's home, so the default path is `~/.spark/workspace/default`. This directory provides the real cwd that Agent, session, terminal and file tools need, but is not shown to the user as a project. All non-project conversations share this directory; per-conversation independent directories and their Agent reclamation, directory registration and GC are not implemented in this phase.

## State and Boundaries

Add `WorkspacePurpose = "project" | "conversation"`. Legacy data missing this field is treated as `project`. purpose only expresses product classification and does not change workspace identity:

```text
workspaceKey = workspaceIdentity?.trim() || workspacePath
```

A local conversation workspace does not synthesize `workspaceIdentity`, nor modify App/Agent's Spark Protocol. purpose must exist in the app-owned workspace session, tab, task meta, task-index and Web remote workspace description, so restore, query and display use the same facts.

At local desktop startup, idempotently ensure the conversation backing directory first, shared by non-project conversations and the Agent spawn cwd fallback of any invalidated historical
workspace; with a real project, only create the directory, not activate it as the current workspace. Two paths then split:

```text
ensure conversation backing directory
  -> a resumable workspace session exists
  -> restore the original descriptor and active index

ensure conversation backing directory
  -> no resumable workspace session
  -> Main prewarms that path
  -> Renderer activates the purpose=conversation internal tab
  -> the composer can send first directly
```

Main is the first-bootstrap authority; the Renderer only consumes complete descriptors, or idempotently ensures when the user explicitly switches to non-project mode. Main and Renderer must not each allocate different default directories.

## Sidebar Information Architecture

The top level stays `Groups / Projects`; no top-level "Tasks" is added. The `Projects + By Project` view contains two sortable second-level sections:

```text
Pinned                        shown only when it has data or is loading
Projects         [drag]    [chevron] [+]
  Workspace A
  Workspace B
Tasks            [drag]    [chevron] [MessageCirclePlus]
  Non-project tasks
```

- First run, legacy preferences or bad data default to "Projects → Tasks" order; the user can drag to swap via the header row's dedicated handle, and the order persists in renderer-local preferences. Both headers are always shown and expand/collapse independently; empty lists show "No projects opened yet" and "No tasks yet" respectively.
- The drag handle, the collapse trigger and the right-side actions are independent of each other; mouse, touch and keyboard reordering are supported. An empty or collapsed section can still be moved as a whole, with its original expanded state and content following the section, without clearing workspace/task ordering or caches.
- The remaining header row outside the title and right-side actions is the collapse trigger; expanded shows a down arrow, collapsed a right arrow. Arrows and actions appear only on hover by default, with visible fallbacks kept for keyboard `focus-within`, open menus and no-hover devices; an action is a sibling of the trigger and does not toggle collapse.
- The "Tasks" right-side icon calls the same `startDraft` flow, but the target is pinned to the conversation backing workspace and cannot inherit the currently active project.
- Tasks in "Tasks" use the ordinary single-line row; the internal backing workspace's `default` directory name is not shown, nor is the ordinary idle gray dot that carries no business meaning; unread, error and running states keep reusing the shared leading indicator.
- The "Projects" right-side `+` menu only has "Open Folder" and "Remote Connection", reusing Root's existing actions; unavailable items are hidden by capability.
- The two sections' expanded states and `sectionOrder` persist via renderer-local `zcode-sidebar-purpose-section-preferences`; first run, bad data or unavailable storage use defaults; right-side actions do not change expanded state. Local preferences do not enter Host/Agent, and other open windows are not required to sync in real time.
- The top `Expand all` / `Collapse all` in the by-project view control both the "Projects" section and all workspace rows, without affecting "Tasks"; collapsing a section does not clear workspace-row expanded state, task caches or DnD order.
- The top global "New Task" and its shortcut still use the currently active workspace.
- The conversation list only contains non-pinned, non-archived `purpose=conversation` tasks; the default collapsed count and "Show more" follow the single-workspace list.
- A pinned conversation task shows only under "Pinned"; unpinning returns it to "Tasks". An archived conversation task shows only in the archive view.
- The original `By Project / Timeline` and `Created / Updated` preferences are kept; the timeline keeps aggregating all purposes.

Two scopes must be split; pre-filtering the task source to hide the internal workspace is forbidden:

```text
allTaskWorkspaceTargets = project + conversation
  -> pinned / conversation / grouped / timeline / archived
  -> sessions-index / service resolver / task actions

projectWorkspaceTabs = purpose=project
  -> project section / workspace DnD / expand-collapse / empty state
```

`workspaceTabs.length === 0` cannot be an early-exit condition for the whole task area. Even with no real project, the conversation backing target still participates in task queries, and the Group view must still mount.

## Grouping Semantics

- An ordinary non-project task is by default an ungrouped task at the Group top level, and can enter any ordinary group via drag or menu.
- A conversation task's group membership, ordering, renaming, archiving and unread state use the same task service as project tasks.
- pinned/archived are still excluded from the active Group list by the existing membership rules; unpinning restores the original group membership.
- workspace bootstrap only generates project groups for `purpose=project` scopes; it is forbidden to generate an automatic group named `default` or the old/new user copy "Conversations / Tasks" for the backing path.
- A Group's sessions-index, structure, membership, optimistic overlay and service lookup must all use `allTaskWorkspaceTargets`.

## Composer Workspace Interaction

- The workspace menu order is "Open Folder → Remote Connection → Work outside a project".
- In conversation state the trigger shows "Select Project" and no close button; "Work outside a project" shows checked, and selecting it again is a no-op.
- A project draft state shows a separate close button on hover and `focus-within`; clicking it switches to the conversation backing workspace without closing the project tab or opening the menu.
- The close button only acts on unsent drafts; an already-created task does not migrate workspace.
- Switching must first ensure the target workspace is available, then change the active target. On failure, keep the original workspace and draft, showing a retryable error.
- Project selection uses `{ workspacePath, workspaceIdentity?, workspacePurpose }`; remote workspaces must not be matched by path alone.
- conversation purpose hides the Git branch selector; the file tree, terminal and copy-path still use the real workspacePath.

## Multi-Device and Lifecycle

- Desktop keeps using `desktop-continuous`; the conversation backing workspace reuses one local runtime.
- Mobile `/remote` keeps using `web-remote-replayable` and shared-host attachment; no new local/remote Agent runtime may be created.
- Mobile can create a new conversation when it already has a conversation attachment; without an attachment the action is unavailable and prompts to create on desktop first.
- relay and desktop main add no task/session/queue/snapshot business state.
- Closing a tab, archiving or deleting a task does not delete the backing workspace or the user files inside it.
- Multi-window mkdir, repeated clicks and restore must be idempotent; when the path is occupied by a file, permissions are insufficient or the disk is full, a half-activated state must not be entered.
- Tasks with conversation purpose uniformly show "Tasks" as the task partition/workspace label and must not leak the internal leaf name `default`; other copy like the in-conversation text and mobile workspace kind badge is outside this rename's scope, except path-semantics UI.

## Accepted / Pruned

Accepted: direct conversation at first launch, stable shared backing path, project/non-project draft switching, second-level "Tasks/Projects" sections, pinned/grouped/timeline/archive behavior of project-less tasks, Desktop/Mobile shared-host boundaries.

Pruned: per-conversation independent directories, moving existing tasks to a project, mobile creating an independent runtime, disguising conversation as a project workspace, path prefixes replacing explicit purpose.
