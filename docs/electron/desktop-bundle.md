# Desktop Packaging Parameters

`pnpm bundle:desktop` now supports specifying the target operating system and CPU architecture via parameters, to drive desktop packaging on different platforms.

## Desktop stdio Agent Bytecode Experiment

`pnpm dev:desktop:bytecode` reuses the full build of ordinary Dev, then uses the currently installed Electron
in Node mode to precompile `apps/spark-cli/packages/cli/dist/forge.cjs`, generating in the same directory the
`forge.bytecode.cjs` loader, `forge.bytecode-<sha256>.jsc` and
`forge.bytecode-runtime-<sha256>.cjs`. Ordinary `pnpm dev:desktop` keeps running JS,
for A/B comparison under the same version and the same workload. To regenerate only the bytecode, run
`pnpm build:desktop-agent:bytecode` (first make sure the ordinary CLI bundle is up to date).

The build/bytecode format is owned by the desktop build scripts; entry selection is still owned by the existing Agent command resolver.
The Dev launcher passes the option to Host via `SPARK_DESKTOP_AGENT_BYTECODE=1`; it only affects
the workspace CLI bundle inside Electron, and does not affect an explicit Agent command, the native Agent over SSH/WSL
or the official packaging flow. This variable is not a product feature parameter of the CLI; for the full convention see
[Agent Server spec](../../apps/spark-cli/docs/design/v2/forge-protocol-agent-server.md)。

```text
Dev build → ordinary forge.cjs → matching Electron Node compile → bytecode + loader
Host command resolver → Electron Node loader → original app-server --stdio
                                         └→ original session/queue/stream owner
Host storage Worker → ordinary forge.cjs --prepare-storage → original storage startup gate
```

Before executing the CLI, the loader must verify Electron/Node/V8, platform, architecture, V8 cache identifier and bytecode digest;
a mismatch, missing item or cache rejection must error and must not silently fall back to JS. Precompilation must not execute the user's CLI; the loader
prints no diagnostics to stdout and does not change argv, cwd, module-relative paths or the stdio lifecycle.
The storage-prepare Worker keeps its JS entry, to avoid snapshot incompatibility across different Electron process types; the owner/restore boundaries of desktop
continuous and mobile replayable stay as originally agreed.

This experiment uses equal-length ASCII space placeholders and disables lazy compilation and bytecode flushing; V8's source references have not yet been removed.
No heap-usage reduction is promised, nor is it a source-encryption scheme; ordinary JS remains in the dev directory for comparison and storage preparation.
Acceptance must cover CommonJS/dynamic import, argv/resource paths, toString of dynamically generated functions, error paths,
runtime mismatch/corruption, real stdio handshake and EOF. Comparison records runtime, bundle digest, startup time,
post-GC heapUsed and RSS; the Strings category in user screenshots cannot be directly equated with source usage.

## Default Behavior

With no parameters, the existing default is kept: `mac` + `arm64`.

```bash
pnpm bundle:desktop
```

## Explicitly Specifying the Target Platform

Named parameters:

```bash
pnpm bundle:desktop -- --os mac --arch x64
pnpm bundle:desktop -- --os win --arch x64
pnpm bundle:desktop -- --os linux --arch arm64
```

Positional parameters:

```bash
pnpm bundle:desktop -- win arm64
```

## Supported Values

- `os`: `mac` / `win` / `linux`
- `arch`: `x64` / `arm64`

Common aliases are also accepted: `macos`, `darwin`, `windows`, `amd64`, `aarch64`.

## CI / Script Scenarios

If passing CLI parameters is inconvenient, environment variables can also be used:

```bash
SPARK_TARGET_OS=linux SPARK_TARGET_ARCH=x64 pnpm bundle:desktop

Official release packaging no longer injects a configurable generic update feed. New-version clients use the server manifest provider at runtime; `electron-builder`'s generic `publish.url` is kept only as a local placeholder. A packaged app resolves the update-check interface through the existing endpoint and ignores `SPARK_UPDATE_FEED_URL` and `--forge-update-feed-url`; only an unpackaged dev build can override the full manifest URL through these two entries.
```

## Pre-Check

If you only want to confirm which target combination will finally run, you can first do a dry run:

```bash
pnpm bundle:desktop -- --os linux --arch x64 --dry-run
```

## CI Staged Packaging

In GitLab CI, resource preparation and the desktop build are run separately first, then bundle is called to actually produce the installer.
At that point the following two parameters can skip the repeated steps:

```bash
pnpm bundle:desktop -- --os mac --arch arm64 --skip-prepare --skip-build
```

Equivalent environment variables:

```bash
SPARK_SKIP_PREPARE=1 SPARK_SKIP_BUILD=1 pnpm bundle:desktop
```

## Production Artifact Security Close-Out

- `packages/desktop/scripts/run-production-build.mjs` must explicitly inject for `tsup` and `vite build`
  `NODE_ENV=production`。
- Before a production build starts, `out/main`, `out/host`, `out/preload`, `out/renderer` and the dev ready
  markers must be cleaned, but `out/metadata` is kept. The reason is that tsup does not delete old chunks automatically, and historical unminified artifacts would be
  brought back into the installer by `electron-builder`'s `out/**/*`.
- `packages/desktop/tsup.config.ts` must, in production mode, for the three Node artifact groups `main`, `host` and `preload`, turn on
  `minify`, turn off `sourcemap`, and set `legalComments: "none"`, so release packages keep no source comments or
  `sourceMappingURL=*.map` entries.
- `afterPack` in `packages/desktop/electron-builder.config.js` must keep cleaning the `*.map` files and
  JS/CSS `sourceMappingURL` comments in the final resources. The reason is that electron-builder's `files` pruning only covers main-package files,
  while afterPack runtime dependency injection, `app.asar.unpacked` and `extraResources` may still bring back third-party
  sourcemap trailers.
- `requiredRuntimeModules` in `packages/desktop/scripts/bundle.mjs` (mechanical artifact check) must be a
  subset of `REQUIRED_ASAR_RUNTIME_MODULES` in `packages/desktop/electron-builder.config.js` (afterPack injection).
  The reason is that the check only judges whether a module is inside app.asar, while what really completes the dependency closure into the artifact is the afterPack injection;
  adding only the check without the injection leaves nothing responsible for filling in the module's sub-dependencies, so it can only fail at the end of packaging.
  The injection list is expanded recursively along the `package.json` dependency closure, modules already in the artifact are skipped, and repeated registration does not change the artifact.
- Dev mode still keeps tsup sourcemaps, convenient for local debugging of main/host/preload; production mode neither generates nor exposes sourcemaps.
