# Share standalone build and the CUA dependency boundary

## Status

- Status: implemented
- Scope: build dependencies of the Share static landing page
- Unchanged: Share API, OAuth protocol, Desktop import, mobile `/remote`, full Web entry

## Current problem

Historical versions of `build:web-share` built the full Web app through `packages/web/src/main.tsx`.
It has now switched to a standalone `@spark/web-share` entry; Share only reuses `@spark/share-ui`, protocol types,
the auth/Share API client, and the read-only presentation, and no longer enters the full Web's CUA dependency closure.

```text
历史：@spark/web -> @spark/client / @spark/ui -> @spark/services -> @spark/cua
当前：@spark/web-share -> @spark/share-ui / @spark/shared
      @spark/web       -> @spark/client / @spark/ui -> @spark/services -> @spark/cua
```

## Target boundary

- `@spark/web-share` contains only Share routes, the Preview API, the OAuth callback, and the read-only timeline.
- The Share build does not declare, resolve, or download `@spark/services` or `@spark/cua`.
- `@spark/share-ui` provides the read-only presentation entry Share needs; Desktop/Remote keep using the full
  `@spark/ui`。
- Share and the full Web share protocol types and the confirmed read-only display implementation, not runtime services.
- The read-only timeline's reused `message.tsx` statically references the file-link menu, which would pull `@spark/rpc` into the closure. Share uses a vite
  alias pointing directly at `packages/rpc/src` (the Dockerfile copies only that source; rpc has no third-party dependencies). Without services,
  the menu is not rendered, so no RPC channel is created at runtime.
- `packages/shared/src/app-control` value-imports `@spark/session-control/contracts`. Share uses a vite alias pointing at
  `packages/session-control/src/contract.ts`, and the Dockerfile copies that package's `src` and `package.json` (whose `imports`
  field resolves the `#session-control/*` subpaths); the only third-party dependency, zod, is already installed by shared.
- When a new `@spark/*` value import enters the Share closure, both the vite alias and the Dockerfile `COPY` must be registered, verified with
  `docker build -f Dockerfile.web-share .`; a local full-workspace build would mask the gap. When the base image cannot be pulled,
  rebuilding the file layout in an empty directory per the Dockerfile's COPY list and running the same install and build is equivalent.
- The Remote v4 build builds CUA from `packages/spark-cua` inside the workspace, involving no private Git or credentials.

## Build chain

```text
Dockerfile.web-share
  -> pnpm install --frozen-lockfile --filter @spark/web-share...
  -> pnpm --filter @spark/web-share build
  -> nginx static image
```

The Dockerfile has three stages: `sources` (`FROM scratch`, gathering all source COPYs) → `builder` (installs dependencies per package.json only,
then merges sources with one `COPY --from=sources /app ./` before building) → `runtime` (nginx). Source COPYs must stay in the `sources` stage:
BuildKit in the Jenkins Pod falls back to the native snapshotter, so every layer after install copies the whole node_modules disk (measured ~80 seconds per layer);
13 scattered COPYs totaled ~17 minutes and once exceeded the 20-minute deploy timeout. Add new Share source inputs in the `sources` stage, never after install.

`.npmrc` sets `node-linker=hoisted`, and `--filter` does not prune the flattened lockfile; after CUA merged into the monorepo,
the lockfile has no Git sources, so the Share image needs no git, BuildKit secret, Jenkins credentials, or `packages/spark-cua`.

## Acceptance

- The Share image build command contains no CUA secret.
- The Share build accesses no Git repository.
- `/cn/share`, `/share`, the callback, mock fixtures, and asset paths stay usable.
- The build dependency boundaries of the full Web and Remote v4 stay unchanged.
- Share pages create no Host, Agent, service, or remote session.
