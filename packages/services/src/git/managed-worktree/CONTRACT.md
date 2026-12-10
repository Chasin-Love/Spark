# managed-worktree-repo

Git adapter for managed worktrees; spec: \`docs/git/worktree.md\` §3.4, §3.6, §6.3, §6.5.

- \`list\`: parses \`git worktree list --porcelain -z\`, returning only entries located at \`<dataBaseDir>/.spark/worktrees/<bucket>/<name>\` whose \`.git\` is a file; missing directories are marked \`missing\`.
- \`create\`: resolves the start commit; when the project main directory is a repo subdirectory, validates the subdirectory exists at the start point; non-recursive mkdir atomically occupies the bucket, then runs \`git worktree add --detach\`; with \`carryChanges\`, first reads staged / unstaged patches and untracked files read-only from the source checkout and applies them after checkout (\`carry-failed\`); then copies ignored files from the main checkout per \`.worktreeinclude\` (\`copy-failed\`). Any failed step rolls back only this bucket and prunes.
- \`remove\`: accepts only managed worktree roots; first runs a dirty pre-check returning a structured reason, then runs \`git worktree remove\` (with \`--force\` when \`force\`), deleting empty buckets too. Task occupancy checks are the caller's job.
- All git calls go through the same \`GitCommandProvider\`, inheriting its environment isolation (clearing \`GIT_DIR\` etc). Errors use \`ManagedWorktreeErrorCode\`; flow decisions do not rely on git error text.
