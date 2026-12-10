# Desktop dev build watcher scope

## Background

Before starting Electron, `pnpm dev:desktop` runs Vite and tsup watch in parallel. The Desktop package directory also
contains generated artifacts such as the E2E cache, the remote mock CDN, the bundled Agent and the local CUA Helper; these are not
TypeScript dev sources, yet the default `tsup --watch` (watch path `.`) scans them.

When these generated directories are large, the main/host build markers take a long time to appear, and `dev.mjs` keeps printing
`Waiting for build artifacts`. That log is a waiting state, not an Electron error of its own.

## Goal

The desktop dev watch only listens to sources and dependencies that trigger main/host/preload/scheduler rebuilds, excluding generated directories
that take no part in dev build incremental updates, shortening first startup and watcher setup time. The watch root must also be narrowed;
setting only `--ignore-watch` still lets tsup do a full glob over `.` first, which cannot fix the first-scan cost.

The startup chain is unchanged:

```text
dev:runtime
  +--> vite dev
  +--> tsup --watch + generated-directory blacklist
  `--> dev.mjs
          `--> start Electron after the main/host/preload markers
```

## Blacklist

The following paths are relative to `packages/desktop` and are only for local dev watcher exclusion; they do not change build, packaging or runtime
asset preparation:

- `mock-cdn/**`
- `bundled-agents/**`
- `.e2e-cache/**`
- `.e2e-artifacts/**`
- `.e2e-home-*/**` (E2E isolated home)
- `dist-cua-helper/**`

These directories may keep being written by the E2E, Helper or runtime asset flows; writes do not trigger a Desktop bundle
rebuild. `out`, `.git` and `node_modules` keep using tsup's default exclusion rules.

The watch root explicitly covers `packages/desktop/src` plus `services`, `server`, `shared`, `rpc`,
`client`, `provider` and `provider-node`'s `src` directories, keeping workspace source changes able to trigger rebuilds.

## Constraints

1. `dev:runtime` and `dev:local-cli` use the same watch root and blacklist, avoiding behavior drift between the standard desktop and the remote-control
   local-cli startup paths.
2. Only chokidar's watch scope changes; the tsup entry, output directories, ready markers and Electron
   startup gates do not.
3. The blacklist must use glob form and be quoted in the shell, so `*` is not expanded early by the host shell.
4. The change must keep workspace source changes able to trigger builds; if dependency sources are later moved out of the default watch
   scope, the corresponding source paths must be added explicitly and this spec updated.

## Acceptance

- Both Desktop watch entries in package scripts contain the complete blacklist.
- The related static tests pass.
- The `tsup --watch` log shows every blacklisted path appearing in `Ignoring changes`.
- In a checkout with large generated directories, the watcher no longer blocks the ready markers scanning them.
- `pnpm typecheck`, `pnpm lint` and the affected unit tests pass.
