# Bash Shell Init Snapshot And Skip Login Plan

**Goal:** implement the shell init snapshot strategy: the first Bash toolcall generates a real `.sh` snapshot with a login shell, and later calls source the snapshot and skip `-l`.

**Scope:** only affects the Bash tool runtime. Provider-visible content, tool exposure, tool description and the Explore/Main/Plan system prompts do not change under this plan.

## Snapshot lifecycle semantics

- The creation command is `shellPath -c -l <snapshot creation script>`.
- The creation env explicitly includes the resolved shell: `SHELL=shellPath`, `GIT_EDITOR=true`.
- After a successful creation, only this one snapshot path in the current process is returned, and a cleanup callback is registered to `unlink(snapshotPath)` at the end.
- Before each later Bash command runs, the snapshot path is checked for accessibility; if accessible, the snapshot is sourced and `["-c", command]` is used, otherwise it falls back to `["-c", "-l", command]`.
- A cold resume / new process does not restore the snapshot path from disk and does not scan for old snapshots.
- Retention cleanup only removes top-level `.sh` files in `shell-snapshots/` older than the default 30-day cutoff.

## Spark Target

- POSIX and Git Bash support the shell init snapshot; CMD and legacy shells keep their original behavior.
- Snapshot files live in Spark storage at `shell-snapshots/snapshot-${shell}-${timestamp}-${random}.sh`.
- The snapshot creation script writes the file using the host path; Git Bash converts the path only when sourcing the snapshot later.
- The manager caches the creation promise per adapter/root/shell/dialect; a failure is cached as `undefined` and later calls keep the login-shell fallback.
- Snapshots created successfully by the current process are cleaned up in `NodeExecutionAdapter.close()`.
- The adapter runs retention cleanup at construction, removing top-level stale `.sh` files.
- The Spark startup script remains a separate internal `.sh`; the execution order is: source shell init snapshot -> source Spark startup script -> user command -> cwd capture trailer.
- find/grep/rg alias injection is not enabled; the follow-up bundled search is handled as a separate task.

## Implementation Checklist

- [x] `shell-init-snapshot.ts`
  - [x] Creates a top-level random snapshot path.
  - [x] `getOrCreate()` only returns a ready snapshot or `undefined`.
  - [x] The creation script covers rc source, function/option/alias export and PATH export.
  - [x] The Git Bash source path uses `windowsPathToGitBashPath()`.
  - [x] Current-process cleanup and 30-day retention cleanup.
- [x] `index.ts`
  - [x] Asynchronously creates/revalidates the snapshot before spawn.
  - [x] When the snapshot is ready, sources it and skips `-l`.
  - [x] The snapshot creation env uses the resolved shell overlay.
  - [x] Cancellation/close during snapshot creation does not proceed to spawn the user command.
- [x] `bash-startup-script.ts`
  - [x] Supports inserting an optional leading source before the Spark startup script.
- [x] Tests
  - [x] Creation script unit tests cover bash/zsh/no-rc/Git Bash paths.
  - [x] Cleanup unit tests cover process cleanup and top-level retention.
  - [x] exec integration tests cover skip-login, missing snapshot fallback, creation failure fallback, resolved shell env, cancel/close and cwd capture.
- [x] Docs
  - [x] Updates `docs/runtime-tools/bash-effective-shell-snapshot.md`.

## Validation Commands

```bash
pnpm --dir apps/spark-cli --filter @spark/adapters exec vitest run \
  tests/shell-init-snapshot.test.ts \
  tests/shell-init-snapshot-cleanup.test.ts \
  tests/bash-startup-script.test.ts \
  tests/exec.test.ts

pnpm --dir apps/spark-cli --filter @spark/adapters typecheck

git diff --check
```

Full workspace gates remain:

```bash
pnpm lint
pnpm typecheck
```

## Boundaries

- No extra brand-identity env is written; only the shell snapshot runtime semantics are implemented.
- `rg`/`find`/`grep` alias injection is not implemented; that capability depends on bundled search assets and is designed separately.
- The cleanup sweep is triggered inside the adapter lifecycle, with no global cleanup orchestrator introduced.
