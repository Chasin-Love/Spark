# mise Dev Runtime

## Background

Both the repo root and `apps/spark-cli` depend on Node / pnpm version consistency. The root previously only marked `>=24.0.0` in `package.json`'s `engines.node`, while the Agent subproject pins Node `24.14.0` and pnpm `10.33.2` through `.node-version` and `packageManager`. A new machine or new worktree easily installs the wrong runtime first, with the problem only surfacing at the Electron, Vite or Agent build stage.

## Goals

- After entering the repo, `mise install` prepares the dev runtime.
- `mise run dev` starts the desktop test environment by default, convenient for local development.
- `mise run dev` uses a separate data root directory, avoiding sharing account credentials, settings and the task index with the official installed package.
- Common Web, desktop production, remote-control debug and verification commands all have stable aliases.
- The real execution logic of the existing pnpm scripts is unchanged; mise only orchestrates versions and entry points.
- mise is an optional dev entry; the Git pre-push does not require mise installed, and pushes use the current environment's Node / pnpm. See [Pre-push Hook](testing/pre-push-hook.md#开发环境与版本管理工具).

## Conventions

- Node is pinned to `24.14.0`, matching `apps/spark-cli/.node-version`.
- pnpm is pinned to `10.33.2`, matching `apps/spark-cli/package.json`'s `packageManager`.
- The Electron install stage downloads through `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`, so a first-time dependency install never times out reaching GitHub releases directly.
- Task entries still call the existing scripts in the root `package.json`, avoiding a startup semantics fork across desktop / web / agent.
- The `dev` task calls `pnpm dev:desktop:test` and injects `SPARK_DATA_BASE_DIR=$HOME/.forge-dev-home`; the actual app data lands in `$HOME/.forge-dev-home/.spark/`.
- The Dev data directory never auto-copies credentials, settings, task history or plugin state from the official environment; the first start needs a fresh login and configuration.
- `pnpm dev:desktop:test` itself keeps its original data directory semantics; the isolation belongs only to the `mise run dev` entry.
- Production desktop startup uses `dev-desktop-prod` and does not inherit the `dev` task's data directory variable.
- If a custom `dataBaseDir` was configured in `$HOME/.spark/v2/setting.json`, it overrides this variable through `applyEarlyDataBaseDirBootstrap()` (`setDataBaseDir()` outranks env); clear that field first when isolation is needed.
- Data directory isolation does not change the OAuth callback protocol. The official package and Dev both use `forge://`, so quit other Spark instances before logging into Dev, or the callback may be received by the wrong process.

## Relationship to the 3996dcbdb3 revert

`3996dcbdb3` (revert of the storage-profile series) removed the source Desktop's `app.isPackaged=false`-based
automatic `$HOME/.forge-dev/` selection, and incidentally removed this entry's isolation too. With storage profile no longer
involved, the mise entry injecting `SPARK_DATA_BASE_DIR` is the only isolation mechanism; `$HOME/.forge-dev/` is a
deprecated directory, no longer used by any startup path.

## Verification

- `mise install`
- `mise run bootstrap`
- `mise run dev`
- `mise run typecheck`
- `mise run lint`
