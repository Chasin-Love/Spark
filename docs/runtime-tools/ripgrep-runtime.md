# Ripgrep Runtime

## Background

- When Spark Agent runs shells in GUI desktop, SSH remote, WSL or Docker, it cannot reliably depend on the host machine having put `rg` into `PATH`
- The same environments also hit the problem of GUI / non-login shells losing the `bun` and `nvm` paths

## Plan

- `packages/shared/src/runtime-tool-runtime.ts` uniformly declares the built-in `bfs`, `ripgrep` and `ugrep` runtime tools
- `ripgrep` for local desktop/SEA and Linux remote is pinned to Microsoft `ripgrep-prebuilt v14.1.1-1`; macOS arm64/x64, Linux arm64/x64 and Windows x64/arm64 all download the SHA-256-pinned original Microsoft archives from `${SPARK_DEPS_BASE_URL}/native-search-tools/ripgrep-v14.1.1-1`, no longer built by the native-search producer. The chosen macOS archive has a deployment target no higher than 12.0, Linux uses a musl static archive with no glibc dependency, and both Windows architectures reject dynamic CRT and build dependencies that should be statically linked, so upgrading rg does not change Spark's original minimum system distribution floor. The Darwin remote producer keeps the historical `v13.0.0-10` assets for now; the two do not share version metadata, and desktop prepare no longer exposes the old version download entry
- `packages/services/src/runtime-tools/runtimeCommandEnv.ts` at host / server startup:
  - tries to replay a `PATH` from the login shell
  - then appends the built-in tools directory to `PATH`; `rg` keeps the priority of the user's existing command, while `find` / `grep` use the bundled absolute paths directly via the embedded-search prelude
  - also injects `SPARK_BFS_BINARY`, `SPARK_RG_BINARY`, `SPARK_UGREP_BINARY`
- Spark Agent subprocesses keep inheriting this environment through the clean runtime env, with no per-entry handling needed

## Asset layout

### Local desktop

```text
packages/desktop/bundled-tools/<platform>/ripgrep/rg(.exe)
resources/tools/ripgrep/rg(.exe)
```

### Remote

```text
mock-cdn/releases/<version>/tools/linux-<arch>/{bfs,ripgrep,ugrep}/<binary>
~/.spark/server/tools/{bfs,ripgrep,ugrep}/<binary>
```

Linux remote (including WSL, Linux SSH and Linux Docker) deploys `bfs 4.1.1-2`,
`ugrep 7.8.4-1` and Microsoft `ripgrep 14.1.1-1`. Darwin remote keeps deploying the historical
`ripgrep 13.0.0-10` and does not migrate with Linux remote; the rg13 assets published by the old version are also kept.

## Result

- On local GUI startup, Spark Agent/terminal can recover the `bun` from the login shell
- When the host already has `rg`, the user version keeps priority; without `rg`, Spark Agent can run the bundled version directly both locally and on remote
- desktop/SEA and Linux remote can use the bundled `bfs` / `ugrep`; when a tool is missing or not executable, they still fall back to system `find` / `grep` respectively
