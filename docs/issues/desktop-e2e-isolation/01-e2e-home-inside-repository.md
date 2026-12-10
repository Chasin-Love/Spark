# 01 - E2E home lives inside the repository, so E2E workspaces are treated as part of this repo

Status: needs-triage

## Symptom

The default E2E home is `packages/desktop/.e2e-home-<runId>` (`homeRoot` in `packages/desktop/scripts/run-windows-e2e-shards.mjs`), inside the repository or a worktree. The workspace E2E opens (default `ForgeProject`, draft directory `.spark/workspace/draft-*`) has no `.git` of its own, so the upward search finds this repository.结果有三个：

1. The Host's Git auto-refresh recursively watches this worktree's git directory and the main repo's shared `.git` (`buildAutoRefreshWatchPaths` in `packages/services/src/git/repo/gitCliRepo.ts`).
2. The model request's gitStatus section carries the developer's current branch name and changed-file list, and the environment section says `Is a git repository: true`.
3. The model request carries the full text of this repo's root `AGENTS.md` (`Contents of <repo>/AGENTS.md (project instructions, checked into the codebase)`); the Agent also reads the repo root's `.spark/config.json` (log `Project hooks pending workspace trust`).

## Evidence

- Capture `desktop-e2e-20261104150410828-p43101-0466bc15c24aa38c`: the first Native request contains `Current branch: <developer branch>`, the workspace change list under `Status:`, and the full text of the repo root `AGENTS.md`.
- `desktop-e2e-20261104145522184-p3406-ab66e8833bcaced1`: while the Host watched the main repo's shared `.git`, one `open()` stalled for 73 s, the Host stopped responding and MCPW08 timed out. See [Host sync fs.watch existing issue](../host-file-watcher-legacy/01-sync-fs-watch-blocks-host-rpc.md).
- The Agent searches upward for `.git` via the filesystem (`findGitRoot` in `apps/spark-cli/packages/adapters/src/context/git-snapshot.ts`), not through git commands, so `GIT_CEILING_DIRECTORIES` can only block the Host's git commands, not item 3.

## Impact

- E2E request bytes depend on the developer's branch, uncommitted changes and the repo `AGENTS.md`: switching branches, editing files or changing `AGENTS.md` all change the E2E request, making results non-reproducible.
- When the main repo's `.git` is large or the filesystem stalls, E2E occasionally hangs.

## Direction (undecided)

- Move the default E2E home outside the repository (system temp directory). The runner adds regression tests first; synchronously update docs hardcoding that path (`docs/desktop/e2e-process-lifecycle.md`, `docs/desktop/dev-build-watch.md`, `docs/testing/upstream-provider-e2e.md`, etc.); run the full conversation E2E and check the request changes (no longer carrying gitStatus and the repo `AGENTS.md`）。
- Setting only `GIT_CEILING_DIRECTORIES` is not enough; see evidence item 3.

## Source

Found on 2026-11-04 while investigating flaky Native E2E failures (the MCPW08 step) on the dynamic MCP branch. The E2E home location predates that branch; that branch does not fix it.
