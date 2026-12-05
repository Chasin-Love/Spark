# Git auto-refresh

## Background

Both the top Git action entry and the bottom Git branch switcher depend on the `useGitRepository`-read
`GitRepositorySummary`. The historical implementation only re-fetched state on workspace switch, Git pane open, manual user refresh,
and after Git operations completed; if the user modified files or switched branches in an external editor, the UI stayed on stale state.

## Implementation

While the current workspace is visible and Git is available, `useGitAutoRefresh` registers, based on the workspace Host's platform and
`gitSummary.autoRefreshWatchPaths`, a `fileWatcherService.watch()`. The Git service only returns
the gitdir/common-dir metadata paths Git itself resolved, avoiding workspace content paths as the recursive-watch
source of truth shared across clients; this also works for monorepo subdirectories and linked worktrees.

- macOS / Windows workspace: keep the recursive watcher on workspace content paths, and add the Git metadata paths.
- Linux workspace (local Linux, SSH, WSL, Docker included): watch only the Git metadata paths, never recursively watching
  the whole workspace. Recursive `fs.watch` on Linux has to walk subdirectories, which on slow mounts or large generated directories can
  block the workspace Host and delay task/session RPCs.
- When the workspace Host platform has not returned yet, or an old server summary still carries workspace content paths: apply the conservative Linux
  policy and register no workspace recursive watcher; the manual refresh and post-Git-operation refresh chains stay unchanged.

After an event arrives, the hook debounces for 1 minute, then triggers the existing `onRefreshGit()`, reusing the original
`gitRefreshVersion` refresh chain.

This chain covers:

- After an external editor modifies, creates, or deletes files on macOS / Windows, the top Git action entry re-judges the dirty state.
- After external commands switch branches, commit, or stage/unstage on any platform, the bottom branch name and push/commit entries update in sync.
- External worktree edits in a Linux workspace do not trigger an immediate dirty refresh from a workspace watcher; the user can refresh manually,
  and the existing refresh chain after Spark/Git operations is unchanged.
- Remote workspaces keep registering watchers through workspace-scoped services; the platform facts for WSL/SSH/Docker
  come from the remote Host's `systemService.info()`, never the desktop's own platform. On remote disconnect or a platform that does not support
  watch, a watch failure only logs a warn, keeping the manual refresh and post-operation refresh chains.

## Tradeoffs

No fixed-interval polling is used here. Polling would continuously generate Git CLI/RPC overhead on large repos and remote workspaces;
event-triggered refresh only fires when the filesystem actually changes, which fits the workspace model shared by desktop and Web remote control.

## Large-repo status degradation

The detailed output of `git status --untracked-files=all` can exceed the Git command's output budget when cache directories or generated artifacts contain tens of thousands of untracked files.
The budget cannot simply be raised: after detailed status returns, line counts are still read per untracked file,
amplifying one UI refresh into tens of thousands of concurrent file reads.

Once a Git repo first finds the detailed status over budget, it must degrade its runtime capability for the current `repoRoot`:

- Re-run `git status --untracked-files=normal`, collapsing untracked directories into directory-level records, so the branch,
  tracked changes, dirty state, and actionable untracked entries still come back.
- Later refreshes within the same repo instance use the collapsed mode directly, never re-triggering a detailed command bound to exceed the budget.
- The degradation is keyed only by `repoRoot` in real path semantics, not `workspaceIdentity`; Git service processes on different remote servers are naturally isolated.

- Normal-sized repos still use `--untracked-files=all`, keeping per-file display semantics unchanged.
- The first degradation logs one `warn`, and later refreshes do not repeat the same warning; if the collapsed mode still exceeds the budget, it is handled as a real failure,
  without parsing truncated Git output.
