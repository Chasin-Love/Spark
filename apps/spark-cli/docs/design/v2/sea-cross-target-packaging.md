# SEA Cross-Target Packaging

## Background

Spark's default release form is still a standard Node.js CLI package: `dist/spark.cjs` plus `bin.zcode`. SEA is only an optional single-file distribution path, used to give environments without a preinstalled Node.js a standalone binary.

The current SEA script only copies `process.execPath`, so on macOS arm64 it can only generate `zcode-darwin-arm64`. This does not match the project's release goal of Windows, macOS and Linux.

## Goals

- Support generating multiple SEA target artifacts from one host machine.
- The default target stays the current host, to avoid breaking the existing `npm run sea` behavior.
- Select the target explicitly through CLI arguments, adding no environment variable.
- Download the target-platform Node binary from the official Node.js release, and the version must equal the Node.js version currently running the script.
- Reuse the same bundled CommonJS entry, to avoid repeating the business build for each platform.
- Release signing, notarization and certificate management are not in the scope of this round. The macOS development-time ad-hoc signing is an executability fix after Mach-O injection, and is not regarded as release signing.

## Non-goals

- Does not implement a full release pipeline, upload, compressed archive or package manager release.
- Does not implement Windows Authenticode, macOS Developer ID, notarization or Linux package formats.
- Does not support Alpine/musl as a first-batch SEA target.
- Does not make the target config a `ZCODE_` environment variable.

## Target contract

First-batch targets:

- `darwin-arm64`
- `darwin-x64`
- `linux-arm64`
- `linux-x64`
- `win-arm64`
- `win-x64`

Artifact naming:

- Unix-like: `dist/zcode-<platform>-<arch>`
- Windows: `dist/zcode-windows-<arch>.exe`

User interface:

- `pnpm run build:sea`: first run `build:sea:prepare` at the repo root, then build all first-batch targets.
  The prepare entry first force-compiles the root `shared`, then uses the root pnpm workspace to build the CLI package and its
  transitive dependencies (including the root `model-option-map`, `session-control`) in dependency order, and finally rebuilds the CLI bundle alone.
  The Turbo graph of the CLI sub-workspace cannot see the packages at the root, so it cannot be used alone to build. The prepare stage does not use the
  Turbo cache, and does not cache existing SEA artifacts.
- `pnpm run build:sea --darwin`, `--linux`, `--win` (stackable, such as `--darwin --linux`): the same entry,
  building all targets of only the selected platforms. pnpm appends the arguments after the script name layer by layer after `build-sea.mjs --all`,
  and the three layers of package scripts are unchanged.
- Root `pnpm build:sea:all`: after installing dependencies, forwards to the same all-target `build:sea` entry.
- `pnpm run sea -- <target arguments>`: only packages the existing `dist/spark.cjs` and runtime
  assets, and is not responsible for recompiling the workspace.
- `node scripts/build-sea.mjs`: builds the current host target.
- `node scripts/build-sea.mjs --target linux-x64 --target win-x64`: builds the specified targets.
- `node scripts/build-sea.mjs --targets linux-x64,win-x64`: builds comma-separated targets.
- `node scripts/build-sea.mjs --all`: builds all first-batch targets.
- `node scripts/build-sea.mjs --node-binary linux-x64=/abs/path/node`: uses the user-provided target Node binary, and skips the download resolution for that target.

The platform arguments `--darwin`, `--linux`, `--win` only filter: among the targets selected by `--all`, `--target`, `--targets` or
`--node-binary`, the selected platforms are kept; with no other target argument they filter from all first-batch targets.
Without platform arguments the result is unchanged. When no target is left after filtering (for example `--target darwin-x64 --linux`) it errors, and does not fall back to the host.
`--target` cannot be used to narrow `build:sea`: it takes a union with `--all`.

Target arguments use the platform names from the release naming; Windows input uses `win-x64` / `win-arm64`. The Windows artifact's published file name uses `windows`, aligned with the old GLM agent download contract; the internal platform key and host check still use the Node.js `process.platform` style `win32`.

## Target Runtime Assets

SEA can download and inject the official Node.js binary of other targets on one host. `bfs` and `ugrep` must first be built, verified and published to the unified dependency source by the producer of the corresponding target platform; the `rg` of macOS x64/arm64, Linux x64/arm64 and Windows x64/arm64 all use the original archives of Microsoft `ripgrep-prebuilt v14.1.1-1` with a pinned SHA-256, downloaded from the `native-search-tools/ripgrep-v14.1.1-1` mirror directory of the same internal dependency source. The deployment target of the selected macOS archives must not be higher than the existing macOS 12.0 floor; Linux `rg` must use a musl archive that introduces no glibc dependency, and the `bfs` / `ugrep` producers pin Node 24, glibc 2.28, GCC 12 and G++ 12, and pass verification of the final ELF's GLIBC 2.28 ceiling, version, features, architecture and dynamic dependencies; both Windows architectures must reject dynamic CRT, PCRE2 and the compression library dependencies that the build contract requires to be statically linked. The SEA build reuses the same native-search release plan and downloader per target, and verifies and prepares both kinds of prebuilt artifacts into `packages/desktop/bundled-tools/<platform>-<arch>/`. SEA does not cross-compile, switch sources or degrade by omitting tools during a foreign target build.

The public `build:sea` without platform arguments is always all-target, and cannot degrade to host-only because the native search of some platform is not yet connected; platform arguments are a scope the user selects explicitly, not a degradation of the build script. The build automatically prepares and collects the corresponding runtime assets for each target; when a prebuilt archive is missing, a download fails, or the target format and architecture verification fails, it must terminate before generating that target's SEA, and must not produce an official binary where provider-visible embedded search is enabled but the execution layer lacks the in-package tools.

The native-search release plans of macOS, Linux and Windows x64/arm64 are all currently enabled. macOS/Linux targets prepare `bfs`, `ugrep`, `rg`, Windows targets prepare `ugrep.exe`, `rg.exe`, and Windows `find` keeps falling back to Git Bash/system. The final tool layout and the SEA manifest do not expose the producer/Microsoft source difference; the SEA asset collector takes the target's tools only by the unified release plan. Host-only development and E2E use `sea` or an explicit `--target`.

## Node binary source

By default it is fetched from `https://nodejs.org/dist/v<process.versions.node>/`:

- macOS: `node-v<version>-darwin-<arch>.tar.gz`
- Linux: `node-v<version>-linux-<arch>.tar.xz`
- Windows: `win-<arch>/node.exe`

The downloaded file must be verified for sha256 with the same-version `SHASUMS256.txt`. When verification fails the build aborts, and injection does not continue.

The cache location is `packages/cli/dist/sea-node-cache/v<version>/...`. The cache is a build artifact and does not take part in source commits.

## Node 24 SEA baseline

Spark uses Node.js `24.14.0` as the development, build and release baseline of this repo. The native `node --build-sea` path of Node 26 has insufficient compatibility on old production devices, so this round falls back to the Node 24 LTS compatible path; the repo's `engines.node` requires `>=24.14.0 <25`, and the SEA release artifact must embed the same-version Node 24 runtime.

The SEA build path is `node --experimental-sea-config <config>` to generate the preparation blob, and then inject that blob with `postject` into the official Node.js binary of the target platform. The script must keep downloading the same-version target binary from the official Node release, or accept a binary the user supplies explicitly with `--node-binary <target>=<path>`.

The SEA config must explicitly write:

- `main`: the bundled CLI entry, currently `dist/spark.cjs`, resolved relative to the `packages/cli` working directory.
- `output`: the preparation blob, currently `dist/zcode.sea.blob`.
- `disableExperimentalSEAWarning`: `true`。
- `assets`: OpenTUI runtime assets, bundled official plugin assets and the
  bundled skill pack. Official plugins are stored as raw files in the SEA blob,
  then extracted on startup into
  `~/.spark/cli/plugins/cache/zcode-plugins-official/<plugin>/<version>/`.
  They must not be imported into the Spark main bundle. Seeded official plugin
  manifests are rewritten to use the hidden `__zcode-plugin-host` entrypoint so
  the cached MCP server runs on the SEA-embedded Node.js runtime. Third-party
  plugins are not automatically rewritten and keep their own declared command.
  The bundled skill pack (`packages/bundled-skills/skills/**`, collected by
  `scripts/sea-bundled-skill-assets.mjs` under the `zcode-bundled-skills/`
  prefix) is not a plugin: its manifest hash names the extraction directory
  `~/.spark/cli/bundled-skills/<hash>/`, every required file must be present or
  the build aborts, and a runtime hash mismatch refuses the pack.
- `useCodeCache`: `false`。
- `useSnapshot`: `false`。

The SEA blob is generated by the Node.js currently running the script, and the target Node version must equal the current Node version. In cross-platform builds the following must be turned off:

- `useCodeCache`
- `useSnapshot`

The reason is that the V8 code cache and snapshot can only be loaded on the same platform; after cross-platform injection, startup may crash.

The image processing adapter must avoid a default dependency on the platform-native `.node` addon. The SEA default runtime uses the Jimp pure-JS adapter for resize-to-fit of formats such as PNG/JPEG/GIF; WebP is passed through unchanged for now, and sharp, NAPI addons or external `.wasm` resources are not introduced into the SEA package. If a WASM/native image processor is adopted later, asset injection, runtime location, the temp file policy and a cross-platform smoke test must be added first.

## Zod runtime version and deduplication

The JS build shared by the CLI, the desktop built-in Agent and SEA must uniformly use Zod v4 `4.6.5`,
to avoid the old version creating all method closures for every schema up front at startup. The exact version in `packages/shared/package.json` is the source of truth for the build gate,
and the other direct dependency declarations and the root lockfile must be consistent with it; a global override that would rewrite the dual-major peer range is not used. The tool contract
`@spark/contracts` also uses this version, and no longer depends on Zod v3 and `zod-to-json-schema`; the Zod v3 bundled with third-party dependencies stays as is.

Deduplication is the responsibility of the CLI's esbuild build entry: first choose the package
version and export by the consumer's original resolution rules, then merge different install directories of the same version into one implementation. The sub-entries and the
actual target files of ESM/CommonJS are kept, and a global `zod` alias must not be used to redirect v3 to v4.
At the end of the build the metafile is checked: when the same version appears under multiple actual package roots, or v4 does not match the unified
version, the build fails and lists the source paths. The ordinary CLI, desktop-agent and SEA use the same gate.

Acceptance includes: deduplication of nested duplicate installs, coexistence of v3/v4, unchanged import/require export conditions,
correct resolution of sub-entries, and the existing resolution regressions of shared/provider/CLI/MCP. Memory verification compares after GC under the
same runtime and the same module/startup scenario; a module experiment cannot replace a complete CLI
snapshot, and the bundle file size is not directly treated as heap memory or RSS.

## CLI version source

The ordinary Node CLI bundle and the SEA binary must inject `__CLI_VERSION__` using the `version` of the repo root `package.json`. `packages/cli/package.json` is only workspace sub-package metadata, and cannot be the source of `zcode --version`, `zcode version`, `zcode doctor --json`, the Spark app-server initialization version field, the MCP client initialize `version`, or `session.version`.

When the build script fails to read the root `package.json`, or `version` is not a non-empty string, it should abort the build and report the root version metadata anomaly. In a source test environment not passed through bundle injection, the runtime still keeps the `0.0.0` fallback, to make direct testing of `packages/cli/src/run.ts` convenient.

## Injection and signing contract

The injection tool uses the `postject` already installed in the repo. The script must add arguments according to the target binary format:

- Mach-O: add `--macho-segment-name NODE_SEA`
- ELF: no extra section argument
- PE: no extra section argument

The official macOS Node binary is usually signed; when building a macOS target on a macOS host the script must first remove the signature, so as to inject. After `postject` modifies the Mach-O it must immediately run `codesign --force --sign - <binary>` for an ad-hoc signature, otherwise other development machines may terminate the process directly when loading executable pages because of an inconsistent signature state. This signature is not bound to a Developer ID, is not notarized, and does not represent an official release signature.

The official Windows `node.exe` is usually Authenticode-signed. When building a Windows target the script must remove the original Authenticode signature before `postject` injection, otherwise the Security Directory of the PE will point to the signature data from before the modification, and a later official signing service may report `0x800700c1` or judge the artifact not to be a valid Win32 application. The removal logic must be executable cross-platform, and must not depend on the Windows-only `signtool`: parse `IMAGE_DIRECTORY_ENTRY_SECURITY` of the PE optional header, noting that the `VirtualAddress` of this entry is a file offset and not an RVA; zero that directory entry, and when the certificate table is at the end of the file truncate the certificate table data. An unsigned Windows binary is a no-op; when the directory points outside the file range, abort the build and report a PE signature directory anomaly. Official Authenticode signing is still outside the scope of this script, and must happen after SEA injection is complete.

## Verification contract

- After the host target build completes, run the `--version` smoke test.
- A foreign target is not executed on the host; only check that the binary was generated and the injection flow completed.
- The OpenTUI SEA asset manifest must contain the complete runtime dependency of `@spark/tui`,
  closure, including the `package.json` and `dist` of workspace packages; for the specific contract see
  `tui-opentui-sea-packaging.md`。
- When a macOS host builds a macOS target, the ad-hoc signing is completed before the smoke test.
- For Windows targets the Authenticode removal is completed before injection; the final official signing is handled by the release/signing pipeline after injection.
- CI can later use a matrix to run the smoke test of the corresponding artifact on each OS.

## Error behavior

- `dist/spark.cjs` not found: prompt to run `pnpm build` first.
- `postject` not found: prompt to run `pnpm install` first.
- Target not supported: list the supported targets.
- Target runtime tool missing: abort, and prompt that the corresponding platform should first prepare and aggregate the runtime assets.
- Download failure or checksum mismatch: abort, and name the URL or file name.
- Missing `tar` so that the macOS/Linux Node archive cannot be unpacked: abort, and prompt to use `--node-binary <target>=<path>`.
- The target Node binary has no SEA fuse marker: abort, and prompt to use the official Node with SEA support.
- Windows PE signature directory corrupted or out of bounds: abort, and do not continue injection or produce a signable artifact.

## Test coverage

- Target argument parsing, including repeated targets, CSV targets, `--all` and illegal targets.
- Platform arguments: `--all --linux`, stacking multiple platforms, standalone use, passthrough via `--`, and an error when the combination with `--target` is empty.
- The package scripts guarantee that `build:sea` always passes `--all` explicitly, and the root `build:sea:all` forwards to that existing entry.
- Mapping from target to release artifact, download URL and artifact name.
- The postject arguments are generated per target platform.
- The host target smoke judgment matches only the current platform and arch.
- The macOS ad-hoc signing runs only when a macOS host builds a macOS target, and uses `codesign --force --sign -`.
- The Windows Authenticode removal covers PE32/PE32+, the unsigned no-op, tail certificate table truncation and the out-of-bounds directory error.
- The OpenTUI runtime asset manifest covers the workspace runtime closure of `@spark/tui`, `@spark/i18n`,
  `@spark/contracts`, and excludes workspace source files.
- The CLI bundle version injection reads the repo root `package.json`, and even if the version of `packages/cli/package.json` differs, the build-time version of `zcode --version` does not change.
- The `build:sea` script must first call the root `build:sea:prepare`; a regression test must prove that the root pnpm
  dependency graph of the prepare entry contains `@spark/session-control`, and does not contain the separately built `@spark/cli`.
- When SEA checks workspace packages it only requires that the `dist` directory exists; packages with only subpath exports (such as
  `session-control`) have no `dist/index.js`, and a regression test must prove that their artifacts are packed into SEA.
