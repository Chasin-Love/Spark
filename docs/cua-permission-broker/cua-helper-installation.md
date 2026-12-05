# Spark Computer Use external installation closed loop

## Background

The Spark Computer Use Helper must run as an independent `.app` to be an independent responsibility process for macOS TCC. The release package carries the signed Helper in `Spark.app/Contents/Resources/cua-helper/`; at runtime it is first validated and copied to a stable user-level path, then launched via LaunchServices. It is not an Electron child process and does not use `Contents/Library/Helpers`.

The product install location is fixed as:

```text
${SPARK_HOME:-$HOME/.spark}/computer-use/Spark Computer Use.app
```

The internal `ZCode Preview` shares tasks, config and credentials in `SPARK_HOME` with the production version, but uses an independent Helper
version directory, avoiding two different App versions overwriting each other or triggering downgrade protection when using CUA in turn:

```text
${SPARK_HOME:-$HOME/.spark}/computer-use/preview/Spark Computer Use.app
```

This path is injected by the desktop Host as `SPARK_CUA_HELPER_INSTALL_VARIANT=preview`, changing only the CUA runtime component location,
not the business data root. Both Helper bundles keep the signing identity `dev.zcode.cua-helper`, so the macOS
Accessibility / Screen Recording authorization subject still shows as the same `Spark Computer Use`.

## Install source

The formal product has only one install source: the current Spark.app's
`Contents/Resources/cua-helper/Spark Computer Use.app`. Missing, invalid or unreadable means direct
fail-closed; product code does not attempt a network download and has no download fallback. So the build and signing gates must guarantee this
arm64 Helper ships together with the main App.

The following overrides belong only to explicit local development mode and must not serve as product distribution config:

- `SPARK_CUA_HELPER_DOWNLOAD_URL`: full zip URL.
- `SPARK_CUA_HELPER_DOWNLOAD_BASE_URL`: version-directory base URL.
- `SPARK_CUA_HELPER_VERSION`: expected Helper version of the local download package.
- `SPARK_CUA_HELPER_TEAM_ID`: expected signing TeamIdentifier. **When not configured, it defaults to anchoring Spark's official team `8A5X4JJ39T` (equivalent to certificate pinning), not "any non-ad-hoc team"**; this variable is only for development or explicit override when changing teams.
- `SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL=1`: for local dev debugging only. This mode does not download and does not pass
  release signing/Gatekeeper acceptance; when the source is the bundled Helper explicitly provided by the current checkout, even with an equal
  version number, the artifact content must be compared and the install atomically refreshed on change; silently reusing an old Helper is forbidden.
- `SPARK_CUA_PRODUCT_HELPER=0|false|off` (macOS/Windows): explicitly disables the by-default-enabled product Helper resolver;
  when disabled, no host is created, no Helper started, no TCC prompted. When unset or explicitly `1|true|on`, desktop-local
  launches the external Helper on demand and injects the random socket/token only into the trusted shared `node_repl` host.

## Validation

The installer must validate in a staging directory before replacing an existing Helper. The product embedded source binds by build ID, signature, bundle id,
architecture and Gatekeeper, not relying on the runtime version constant once wrongly resolved to `0.0.0`; the local download source still checks the version:

- `Info.plist`'s `CFBundleIdentifier` must be `dev.zcode.cua-helper`.
- The local download source's `CFBundleShortVersionString` or `CFBundleVersion` must equal the expected version.
- `Contents/MacOS/<CFBundleExecutable>` must contain the current target arch.
- `codesign --verify --deep --strict` must pass.
- `codesign -dv --verbose=4` must read a non-ad-hoc `TeamIdentifier`, and it must equal the expected team (default `8A5X4JJ39T`, overridable via `SPARK_CUA_HELPER_TEAM_ID`). Under release validation, an empty `expectedTeamIdentifier` is directly rejected (fail-closed); packages with unanchored teams are not accepted.
- `spctl -a -vv -t exec` must pass, verifying the Gatekeeper/notarization result.

On validation failure, the Helper must not be started, and the socket/token must not be injected into the shared `node_repl` host.

## Local dev mode

> The Helper and the model-side SDK/node_repl bridge are two kinds of independent assets. When the Helper shows ready but the tool is still unavailable, also check
> the Dev build, plugin cache and [`cua-dev-mcp-runtime-assets.md`](./cua-dev-mcp-runtime-assets.md) having
> session MCP registration chain.

`SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL=1` solves iterative testing on dev machines without a Developer ID
signing identity. The product Helper resolver is enabled by default and needs no extra enabling variable; only
`SPARK_CUA_PRODUCT_HELPER=0|false|off` disables it. This mode keeps the bundle id, version, architecture and Mach-O structure validation,
but allows ad-hoc/unsigned signatures and skips Gatekeeper/notarization; after passing, it still launches the external Helper via
LaunchServices on the product path and injects the random socket/token into the trusted shared `node_repl` host.

An unpackaged macOS desktop with the unsigned-local mode above explicitly enabled prefers the non-empty
`SPARK_CUA_BUNDLED_HELPER_APP_PATH` as the local bundled source; when unset, empty or pure whitespace, it falls back to
`${SPARK_HOME:-$HOME/.spark}/computer-use/dev/Spark Computer Use Dev.app`. Missing path or validation failure means
fail-closed, never falling back to download. The formally packaged desktop ignores this dev-state override and always uses
`Spark.app/Contents/Resources/cua-helper/Spark Computer Use.app`, so the shell cannot rewrite the production source.

The standard `pnpm dev:desktop` startup script must inject both the current checkout's bundled Helper path and
`SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL=1`. Both are required: with only the path, the Host does not enter the local-dev
trust and same-version content-refresh branch, and may keep starting a Helper in `~/.spark` with the same version number but a stale native ABI.

```text
dev startup
  -> inject the checkout Helper path + unsigned-local marker
  -> validate and compare the installed Helper with the checkout artifact
  -> atomically refresh when content differs
  -> LaunchServices starts the Helper, waiting for broker ready
```

This mode does not auto-download the Helper, avoiding silently replacing a missing local artifact with a remote signed one, and avoiding
overwriting a signed artifact with a dev one. It can only prove the local App/Helper/socket/token flow runs, not a stable
TCC identity or release deliverability.

When jointly verifying unpublished zcode-cua source, first run `pnpm build` in the producer repo, then pass both build chains
the same absolute directory:

```bash
SPARK_CUA_HELPER_RUNTIME_PACKAGE_DIR=/absolute/path/to/zcode-cua \
  pnpm build:cua-helper -- --version <version>
SPARK_CUA_RUNTIME_PACKAGE_DIR=/absolute/path/to/zcode-cua \
  pnpm --filter @spark/cli build
```

The two variables only override this build's input and do not modify the lockfile. When unset, the repo-pinned dependencies are used; you must not override only the
Helper while letting the plugin inline the old frontend, otherwise cross-version behavior would be misjudged as a Helper regression.

## Install and atomic replacement

The product copies the in-App Helper to staging under the same install root; explicit local-dev download first downloads and unzips to
staging. Both use the same promotion after validation passes:

1. The existing Helper is renamed to a same-directory backup.
2. The staging Helper is renamed to the final path.
3. On promotion failure, the backup is rolled back.
4. On success, the backup and temp directories are deleted, and `.zcode-cua-helper-meta.json` is written.

This flow avoids cross-volume `rename` and ensures no unvalidated Helper lands on the product path.

## Hardened runtime entitlements (minimum set)

The Helper is an independent TCC authorization subject (Accessibility / Screen Recording / input), not an ordinary Electron
renderer, so entitlements must be a minimum set. The approved set is **exactly** (`packages/desktop/build/entitlements.helper.plist`,
asserted by the release gate in `packages/desktop/test/runtime-asset-scripts.test.ts`; any addition fails):

- `com.apple.security.cs.allow-jit` - the Node SEA embedded V8 needs `MAP_JIT` for JIT under hardened runtime (W^X).
- `com.apple.security.cs.allow-unsigned-executable-memory` - V8 JIT still needs writable-executable memory under some macOS/Node combinations;
  kept only when `allow-jit` is insufficient for SEA to JIT normally. **Risk-acceptance boundary**: this entitlement weakens W^X protection, so together with
  "launch env sanitization (`sanitizeHelperLaunchEnv` strips `DYLD_*`/`LD_*`/`NODE_OPTIONS`, shared by both LaunchServices paths)"
  and "removing `allow-dyld-environment-variables`", it ensures no external injection channel can exploit it. **Verification/convergence command** (on the signed release
    Helper): `codesign -d --entitlements :- "Spark Computer Use.app"`; if SEA still JITs normally in a clean environment after removing this entitlement
    (startup + executing one broker request without crashing), it should be further removed (follow-up: verify on the release runner).

**Removed**: `com.apple.security.cs.disable-library-validation` (R14) - the Helper only loads the same-Team
(default `8A5X4JJ39T`) signed `ax_macos.node`, so library validation needs no relaxation; `com.apple.security.cs.allow-dyld-environment-variables`
(R10) - prevents `DYLD_*` injection into this high-privilege subject. The main App's (`entitlements.mac.plist`) wider config **must not** be carried over to the Helper directly.
