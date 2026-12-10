# Desktop Bundle Size Architecture

Desktop packaging is now changed to "two sets of resources with a clear layering":

- The desktop local agent runtime is prepared for the current platform and then goes into the installer
- Remote-only resources are produced by `@spark/server-cli stage:remote-assets` into `mock-cdn/releases/...` and no longer go into the installer

## Directory Conventions

- `packages/desktop/bundled-agents/<platform>/`
  - The minimal runtime directory of the current target platform
  - The current product path only requires `glm/`
  - A `*-<platform>.tgz` archive is generated in the same directory, convenient for auditing and later remote distribution reuse
- `packages/desktop/mock-cdn/`
  - Development-mode remote resource entry
  - Uniformly stored as `releases/<version>/...`, holding `source-server-release.json` and the four platform Source Server archives

## Production Mode

- The production installer no longer contains `remote-assets`
- Production remote resources are distributed through `source-server-release.json` and `forge-server-<platform-arch>.tar.gz` at the CDN version root
- On first install or explicit update, SHA-256/size are verified per the descriptor; in local download mode the complete archive is cached then uploaded, and in SSH remote download mode the target machine downloads the same archive, and both end up in the immutable release installer
- With `SPARK_ENV=production` two official CDN groups are built in by default:
  - China: `https://cdn.codegeex.cn/forge/electron/releases/<version>`
  - Overseas: `https://cdn-forge.z.ai/forge/electron/releases/<version>`
- If CI configures `CDN_DOMAIN` / `OSS_PATH_PREFIX`, the production package expands these variables into the remote CDN candidate list at build time.
  The repo default of `CDN_DOMAIN` is uniformly `cdn-forge.z.ai`, covering CI global variables, CDN URL prefix validation, OSS upload URL generation and the CDN warm-up script; the default release path is still `forge/electron/releases`. When a single domain or a multi-domain list is explicitly configured, bucket, path and warm-up account continue to be resolved in configured order.
  During migration a comma list can make `3.1.3` prefer the new CDN while keeping the old CDN as a fallback; after the switch is complete, converge the CI variable to the single new CDN.
- The default priority is decided by "app language + local timezone":
  - `locale` is Chinese and the timezone is UTC+8: prefer the China CDN, with the overseas CDN as the alternative
  - Otherwise: prefer the overseas CDN, with the China CDN as the alternative
- If a `CDN_DOMAIN` list was injected at build time, it is used in CI list order and is no longer reordered by language/timezone.
- With `SPARK_ENV=test` the intranet test resource root is used by default:
  `http://intranet.example.invalid:12345/ssh-remote-assets/<version>`. This directory is synced by the CI
  `build:remote:assets` job with the descriptor and four archives.
- `remoteCdnBaseUrl` can still be overridden through an environment variable; once explicitly set, only that custom base is used, and the
  `SPARK_ENV` default or production regional split is no longer applied
- SSH remote server download mode downloads and verifies the complete archive in a remote temp directory; it is finally installed to `~/.spark/server/releases/` and switched atomically through `current.json`.

## Switching to the Public CDN in Development Mode

- Development mode by default uses `mock-cdn/releases/<version>/...` written by this round's Source Server staging
- To force the public CDN in development mode, set the environment variable: `SPARK_DEV_REMOTE_ASSET_USE_CDN=1`
- When enabled, remote deploy no longer reads `mock-cdn` and goes straight into the descriptor/CDN + local archive cache chain
- When `SPARK_REMOTE_ASSET_CDN_BASE_URL` is not set, the "primary CDN + alternative CDN" candidate list is still generated per the regional split rule above
- It can be combined with `SPARK_REMOTE_ASSET_CDN_BASE_URL` to point to a custom CDN base
- `SPARK_REMOTE_ASSET_CACHE_DIR` can be set to override the remote cache directory; for example, on dev startup point it to the official release's `~/Library/Application Support/Forge/remote-assets-cache`, reusing only the remote resource cache without switching Electron `userData`
- The remote asset environment variables above can be passed from the shell or written in `.env.local` at the repo root or under `packages/desktop`; shell environment variables have higher priority
- To start "desktop dev + production-mode remote SSH download/cache chain" in one step, use `pnpm dev:desktop:remote-prod`

## Source Server Preparation Chain

1. `@spark/server-cli stage:remote-assets` builds the Server CLI/Core and the Agent bundle.
2. Collect the target Node, node-pty, official plugins and native tools by linux/darwin × x64/arm64.
3. Generate one complete archive per platform and write the unified `source-server-release.json`.
4. Development and production modes use the same archive installation contract, and no longer generate loose components, wrappers or legacy manifests.

The desktop side and the remote side share the same compiled `forge.cjs`, and no longer download the Node-embedded native `spark-agent` per platform:

- `scripts/build-desktop-agent-cli.mjs` builds `apps/spark-cli/packages/cli/dist/forge.cjs`, and builds and verifies the official plugin runtimes that Dev requires, such as node-repl-host, the Browser Use client and the simulator. `pnpm dev:desktop` runs this script after `pre-dev`, and the development resolver prefers the bundle inside the workspace directly; `stage:remote-assets` also gets the Agent bundle through it.
- The desktop packaging `prepare:agent-bundle` writes `forge.cjs` and the official plugin seed resources into `packages/desktop/bundled-agents/<platform>/glm/`, and electron-builder then copies them into the installer.
- `scripts/download-glm.mjs` and desktop `prepare:glm` are kept only as a manual compatibility fallback and do not enter the default Dev, desktop packaging or remote asset preparation chain.

## Resources Forbidden From the Installer

- Native files for non-current target platforms in the local agent directory
- Native packages / prebuilds for non-current target platforms in `node_modules`
- Optional native dependencies that the renderer has already bundled and the desktop Node runtime will not load; currently including
  the `@napi-rs/canvas*` that `pdfjs-dist` declares for Node environments
- `node-pty/build`, `node-pty/bin` and `node-pty/prebuilds/<platform-arch>` of non-current target platforms; the desktop package
  keeps only `node-pty/prebuilds/<target-platform-arch>`
- `@lydell/node-pty-*` packages used only to prepare the target prebuild; Linux packaging copies the target binary in `beforePack` to
  `node-pty/prebuilds/<target-platform-arch>` and must also exclude these source packages afterward
- `mock-cdn/`
- `*.map`
- `*.pdb`
- `*.tgz`
- `*.tsbuildinfo`
- `docs/`、`doc/`、`man/`
- `example/`、`examples/`
- `test/`、`tests/`、`__tests__/`
- Non-license markdown

## Audit

`packages/desktop/scripts/audit-bundle-size.mjs` runs automatically after the macOS bundle and checks:

- Total `.app` size
- `Resources/*` directory size
- `Frameworks/*` directory size
- The 30 largest resource items

Exceeding the threshold fails directly, to avoid package size regrowth.

Besides the installer file size threshold, the `afterPack` of `electron-builder` and the mechanical audit after the bundle completes must also verify:

- `@napi-rs/canvas*` and `@lydell/node-pty-*` do not exist in the installer
- `node-pty` contains only the prebuild for the current `targetPlatform.key`, and no artifacts of the build machine or other target platforms
- `.node`, `.dll`, `.dylib`, native helper `.exe` and node-pty's extensionless helpers are in the asar header
  marked as unpack, and must not remain as packed payload in `app.asar` while also keeping another copy in `app.asar.unpacked`

The asar content audit must have Node directly call the project-locked `@electron/asar` CLI. Obtaining the output to be parsed via `pnpm exec asar` is forbidden,
to avoid pnpm diagnostics such as the workspace engine warning mixing into stdout and being misjudged as asar entries.

`pnpm-workspace.yaml#supportedArchitectures` only controls which platform dependencies the workspace install phase may prepare, and cannot serve as the installer
resource boundary. The final installer resource set must be decided by `SPARK_TARGET_OS` / `SPARK_TARGET_ARCH`.
