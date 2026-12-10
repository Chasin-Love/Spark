# Git UI development status

Updated: 2026-07-07

## Current goal

The current stage has connected the main chain of the Git pane "reading real repository changes" and added back the lightweight write-operation entry at the top. The current goal is to let users, without leaving the current workspace, both keep browsing changes and complete a commit or push through the top entry.

## Commit message generation model chain

- The top "Commit" dialog is a compact lightweight action panel with a standard overlay: the top shows the current branch and the `+/-` statistics of the selected scope, the middle is the commit message input area, and the bottom is the commit action list.
- The current branch entry at the top of the dialog reuses `GitBranchSwitcher`, and on click it only expands the list of switchable local branches; after a successful switch it re-reads the commit scope of the current branch, to avoid continuing to show the staged / unstaged snapshot of the old branch.
- The `+/-` statistics at the top of the dialog preferably reuse the file-change summary of the current conversation, so that when the conversation changed only a few files it is not inflated by other uncommitted changes in the workspace; only when there is no conversation summary does it fall back to the Git statistics of the current commit scope.
- The commit message input area supports manual entry and also supports clicking the icon to generate first; if the user directly clicks `提交` (Commit) / `提交并推送` (Commit and push) with an empty message, the UI first generates a Conventional Commit message and then continues the action.
- The commit panel includes unstaged changes by default, and the user can turn off `包含未暂存的更改` (Include unstaged changes), in which case committing, statistics and message generation all refer only to staged changes.
- Generating a commit message carries the recent user / assistant text context of the current session with the request, so the model understands the intent of this round of changes; the context is trimmed by message count and character count, and the generated result must not explicitly write meta-narration such as "according to the conversation" or "as the user requested".
- Commit message generation reuses the current model selection of the current workspace; the Git service is only responsible for reading Git status/diff, building the restricted prompt, and validating the Conventional Commit output.
- The model call chain is unified as `Git service -> IForgeAgentService -> Forge Protocol workspace/generateText -> AgentRuntime -> modelAdapter.generateText`.
- The UI no longer prefetches request-time auth material for Start Plan / forge-plan for commit message generation, and does not pass scoped runtime headers to the Git service.
- The request-time runtime headers of Start Plan are refreshed automatically by AgentRuntime through `providerRuntimeHeaders.request` before every real request of `modelAdapter.generateText`; this mechanism is the same as for ordinary conversation, prompt enhance and other independent model requests.
- The Git service no longer connects directly to OpenAI / Anthropic compatible HTTP endpoints, and does not parse provider response / SSE; after the protocol layer returns plain text, the Git service does output cleaning and error convergence.

## Completed UI

### 1. Top entry

- The `WorkspaceHeader` top toolbar has a Git entry connected
- When the current workspace can detect `+/-` line statistics, the top shows an integrated capsule button of "Git icon + +/- statistics"
- These statistics also show when the Git pane is not open, so users do not have to open Git first to know there are changes
- Clicking this entry opens or closes the right Git pane

### 2. Right Git pane

- Git reuses the existing right shared pane, sharing the same slot with browser / code-viewer
- The top of the pane keeps the title and close button
- The main body is condensed into a lighter single-column reading mode, to avoid stacking too many action areas from the start

### 3. Top Git action entry

- In the `WorkspaceHeader` top toolbar, a "commit or push" capsule entry is added to the left of the terminal toggle button
- The main button, by the current Git state, executes `提交` (Commit) first, and executes `推送` (Push) when there are no uncommitted changes but there are pushable commits
- The right side of the entry no longer offers a three-dot / dropdown menu, to avoid splitting the commit and push entries into two parallel paths
- `提交` (Commit) opens a separate commit dialog, which by default stages and commits all uncommitted changes within the current workspace scope together
- The commit dialog additionally offers `提交并推送` (Commit and push), which after a successful commit immediately reuses the same Git service to push the current branch
- `推送` (Push) opens a separate push dialog and runs a real `git push`; if the current branch has no upstream yet, `--set-upstream` is added automatically on the first push

### 4. Source switching

- 4 sources are supported:
  - `未暂存` (Unstaged)
  - `已暂存` (Staged)
  - `全部分支更改` (All branch changes)
  - `上一轮更改` (Previous round changes)
- The currently selected source is managed by `App` at a higher level, ensuring that the top entry statistics and the Git pane content always come from the same source

### 5. File list and diff

- List items show the full workspace-relative path
- File items support expand / collapse
- After expanding, the inline diff is shown directly, no longer repeating the path and `+/-` statistics
- Items other than `未暂存` (Unstaged) show a status badge by section, for example `未跟踪` (Untracked), `冲突` (Conflict), `已暂存` (Staged)
- The diff uses the existing `PatchDiff` component and reuses the code preview theme config

### 6. File tree sidebar

- After clicking "Show file tree", a directory sidebar expands to the right of the Git pane
- The sidebar width supports drag resizing, and keeps the width after the last drag
- The top of the sidebar offers a "Filter files..." search box, filtering instantly by the file relative paths in the current directory tree
- The sidebar shows directories and file leaf nodes; when filtering, the ancestor directories of matched files are kept, to make it easy to keep locating along the hierarchy
- Selecting a directory filters the main area's file list
- Selecting a file leaf node narrows the main area to that single file; clicking the currently selected directory or file again returns to the full list
- The file tree supports directory collapse / expand

### 7. Conversation input area bottom bar

- Inside the conversation input box now only the editing-related controls remain (input area, attachments, send / stop button)
- The current agent, current model, mode settings and token context statistics are split out of the input box shell and placed together in a bottom bar below the input box
- The Git branch switching entry shares the same bottom bar with these status controls and is fixed at the far right, reducing horizontal crowding inside the input box
- The current agent icon preferably follows "the task provider currently being viewed", to avoid a mismatch between display and the real session when switching to a historical task / fork task

## Current data sources

### Real Git data

The following sources are now connected to the real `IGitService`:

- `未暂存` (Unstaged)
- `已暂存` (Staged)
- `全部分支更改` (All branch changes)

Wiring:

- `useGitRepository` reads `refresh / getChanges / getBranchComparison` uniformly through `services.gitService`
- `App` pulls the real repository snapshot only once, and the header and Git pane reuse the same state, avoiding running Git commands repeatedly
- Single-file diff now calls `getDiff` on demand in the Git pane, avoiding the top entry statistics also triggering a full diff read

### Semi-real data

- `上一轮更改` (Previous round changes) already preferably reuses the per-turn file snapshots and summaries of the current task in the Spark task store
- This is the data source in the current UI closest to the real agent output

## Current interaction boundary

The current version is still not a complete Source Control workbench, but the top has released a set of lightweight write operations:

- Frontend `commit` is connected
- Frontend `push` is connected
- Frontend `create branch` is connected

Write operations still not released:

- No frontend `stage / unstage / discard`
- No commit area or batch operation area

Read-only capabilities connected:

- Real `git status`
- Real branch comparison
- Real single-file diff
- Real `user.name / user.email` reading (the current UI does not show it yet)

`packages/ui/src/hooks/useGitActions.ts` is still kept as a placeholder extension point, and this action abstraction layer can keep being reused when the service is connected later.

## Key implementation files

- `packages/ui/src/App.tsx`
- `packages/ui/src/v4/ConversationComposer.tsx`
- `packages/ui/src/GitBranchSwitcher.tsx`
- `packages/ui/src/GitActionMenu.tsx`
- `packages/ui/src/WorkspaceHeader.tsx`
- `packages/ui/src/GitPane.tsx`
- `packages/ui/src/git-action-menu/display.ts`
- `packages/ui/src/hooks/useGitRepository.ts`
- `packages/ui/src/lib/workspaceSidePane.ts`
- `packages/services/src/git/gitService.ts`
- `packages/services/src/git/repo/gitCliRepo.ts`

## Current verification status

- `pnpm typecheck`: the repository does not fully pass currently, with existing shared import / MCP typing errors, not introduced by this round of Git UI changes
- `pnpm lint`: repository-level `oxlint` still has existing warnings; the files changed this round passed `oxlint` separately
- `pnpm exec vitest run packages/services/test/gitService.test.ts packages/ui/test/gitActionMenuDisplay.test.ts packages/ui/test/gitBranchSwitcherDisplay.test.ts`: passed

## Suggested next steps

1. Decide whether the Git pane restores `stage / unstage / discard` and the batch operation area
2. Add more empty-state, failure-state and permission hints for the top commit / push menu
3. Keep polishing the interaction for scenarios such as Git empty, not a repository and Git unavailable
