# macOS DMG Signing And Notarization

## Background

The macOS release DMG is the final distribution artifact that users download from a browser and hand to Gatekeeper for evaluation. In 3.1.2 there was a case where the DMG passed `notarytool` and `stapler staple`, but the DMG body had no Developer ID signature; downloaded files with the Chrome quarantine were judged `source=no usable signature` by `spctl -t open/install`, causing install failures for some users.

## Goals

- `Spark.app` keeps being signed by electron-builder with Developer ID Application.
- The final DMG must be separately `codesign`ed with Developer ID before submission to Apple notarization.
- After DMG notarization completes and `.unnotarized` is removed, it must pass `codesign`, `stapler validate` and `spctl -t open` acceptance.
- The final `Spark.app` and its in-bundle Helper, plus the installed user-level Helper, must each pass `codesign --verify --deep --strict` and `spctl -a -vv -t exec` acceptance; both Helpers must also pass local `xcrun stapler validate`, confirming the staple still corresponds to the final bundle after the signature was not re-overwritten.
- Official tag releases must not upload `.unnotarized.dmg`; test, sandbox and MR pipelines may keep un-notarized artifacts for troubleshooting, but they must not enter official releases.

## CI flow

1. `build:macos:*` imports the Developer ID Application p12 into a temporary keychain.
2. `electron-builder` packages and signs `Spark.app`, producing `Forge-<version>-mac-<arch>.dmg`.
3. `ci-collect-artifacts` collects the DMG as `*.unnotarized.dmg`.
4. `scripts/notarize-macos.sh` performs DMG signing, notarization, staple, rename and acceptance on `*.unnotarized.dmg`.
5. In a strict release, `scripts/notarize-macos.sh` also locates the packaged `Spark.app` via `SPARK_MACOS_RELEASE_APP_PATH` or `SPARK_DESKTOP_DIST_DIR`, reusing `scripts/doctor-macos-release-app.sh` to accept the main app; missing the app path is fail-closed. The CUA/Helper release gate additionally sets `SPARK_CUA_REQUIRE_HELPER=1` and explicitly accepts the final app's `Contents/Resources/cua-helper/Spark Computer Use.app`; missing is fail-closed.
6. For official release, `scripts/upload-oss.sh` only accepts `*.dmg` that completed the flow above.

### DMG notarization upload endpoint

When `scripts/notarize-macos.sh` submits arm64 and x64 DMGs, it must explicitly pass
`--no-s3-acceleration`, using the ordinary S3 upload endpoint. The S3 acceleration endpoint may hit
`HTTPClientError.connectTimeout` or `deadlineExceeded` during multipart upload; getting a Submission ID does not mean the file finished uploading.

Endpoint choice does not change Apple credentials, `--wait`, bounded retry or failure-exit rules. Only after notarization succeeds does it continue with
staple, rename and release acceptance. The engineering regression executes the actual Bash script, checking the submission parameters of both architectures and every retry.

### Temporary keychain search-list constraints

Shell runners under the same macOS user share the user-level search list. Each job's keychain file is independent,
but list reads, sanitization and add/remove must complete inside the existing shared lock, without overwriting the list with a snapshot from job start.

- `security list-keychains -d user` outputs indentation and outer double quotes; first trim leading/trailing whitespace, then strip one layer of outer quotes,
  keeping spaces inside paths. Keep only existing absolute file paths, deduplicate by full path and keep the original order.
- If the user's `login.keychain-db` file exists but is missing from the list, append it to the end, restoring the default entry polluted by old scripts.
  This does not replace certificate-chain and private-key access checks.
- Adds must be idempotent; cleanup only removes the current job's paths, keeping other jobs' valid entries; when no entries remain, explicitly write an empty list. When reading the list fails, writing back is forbidden:
  release the lock and report failure; a read failure must not be treated as an empty list.
- Regression tests execute the actual CI functions via Bash, providing indented lists and read/write failures through mock commands; access to real keychains is forbidden.
  Cover pollution recovery, space paths, dedup, interleaved add/remove and lock release; real runners also need arm64/x64 concurrent-signing verification.

```text
acquire shared lock → read current list → parse and sanitize → add/remove own entries → write back → release lock
                         └ read failure → no write-back → release lock and fail
```

This constraint only protects scripts following the same lock protocol. Old-branch scripts may still overwrite the list; update the scripts or isolate runner users.
Temporary keychains are not auto-deleted by directory age, avoiding deleting resources of jobs still building.

## Independent signing and architecture constraints of the Computer Use Helper

Although `Spark Computer Use.app` ships with the main app and is copied to the user directory at runtime, it is an independent TCC responsibility subject (bundle id
`dev.forge.cua-helper`) and must be signed **separately** from the main app to get its own Accessibility /
Screen Recording authorization entries in the system. Related constraints:

- **The Helper ships with Spark.app but runs as an independent bundle.** The source in the release package is fixed as
  `Spark.app/Contents/Resources/cua-helper/Spark Computer Use.app`; after validation the product installer copies it to
  `${SPARK_HOME:-$HOME/.spark}/computer-use/Spark Computer Use.app`. Network downloads, `/Applications`,
  `~/Applications` or `Spark.app/Contents/Library/Helpers` are not accepted as product fallbacks; a missing source must be fail-closed.
- **The Helper is an independent bundle but reuses Spark's release identity.** The standalone Helper release chain must sign
  `dev.forge.cua-helper` with `build/entitlements.helper.plist` + hardened runtime; the signing identity still uses the same
  Developer ID Application team/identity as `Spark.app`, needing no extra certificate or extra Apple account cost. The
  `Spark.app` and `Spark Computer Use.app` in the same release payload must go through the same notarization/staple acceptance chain;
  after acceptance passes, the Helper can be copied by the installer/scripts as an independent `.app` to
  `${SPARK_HOME:-$HOME/.spark}/computer-use/`. Spark.app is only responsible for discovery, LaunchServices launch, health checks,
  and injecting the random socket/token into MCP child processes.
- **The helper main executable must be a SEA Mach-O.** `scripts/build-cua-helper-app.mjs` uses Node SEA to inject the helper entry
  into a copied Node executable (replacing the old shell wrapper); it must already be a Mach-O before signing/notarization.
- **The plain-node ABI `ax_native.node` must be built first.** The SEA helper runtime loads the
  pinned `@spark/cua/build/Release/ax_native.node` with embedded Node (not Electron), so it needs the **plain-node ABI** (node-gyp rebuild,
  not `@electron/rebuild`'s Electron ABI). `@spark/cua` has been added to `pnpm-workspace.yaml`'s
  `allowBuilds`; standalone Helper build/acceptance must explicitly check that this unified addon exists and loads.
- **Cross-architecture (x64 packaged on an Apple Silicon runner).** The packaging process's `process.execPath` on an Apple Silicon runner
  is arm64 Node; if the x64 job does not specify another Node, the SEA helper gets packaged as arm64. `build-cua-helper-app.mjs`'s
  `assertHelperSeaBaseNodeArch` fails closed before SEA assembly, with the hint: for x64 jobs set
  `SPARK_CUA_HELPER_NODE_PATH` to a SEA-capable Node compiled for the target architecture, and compile the
  pinned producer's `build/Release/ax_native.node` for the target architecture (`--arch=x64`). Native arm64 jobs need no extra setup.

## Local Helper debugging without Developer ID

When a dev machine has no Developer ID / notarization credentials, the real Spark App can still run the
Helper-owned CUA chain, but it must be explicitly marked as local dev and not treated as release evidence:

1. Locally build `Spark Computer Use Dev.app`, and install it to
   `${SPARK_HOME:-$HOME/.spark}/computer-use/dev/Spark Computer Use Dev.app`。
2. Start the Spark App from a terminal, setting only in that process environment:
   `SPARK_CUA_HELPER_ALLOW_UNSIGNED_LOCAL=1`. The product Helper resolver is enabled by default in release and local/dist builds;
   only explicitly setting `SPARK_CUA_PRODUCT_HELPER=0|false|off` disables it.
   desktop injects this deterministic local path into the utility host as the bundled source; when missing it fails directly,
   with no fallback to network download.
3. Spark.app still launches the external Helper through LaunchServices `open -n -g <Helper.app> --args --socket <path> --token-file <path> --launcher-pid <pid>`,
   so the macOS TCC authorization subject is still the Helper itself. The product path **only accepts a one-time
   `--token-file` freshly signed by the launcher** (`helperMain` rejects a product broker without token-file), and requires `--launcher-pid` for peer process-tree
   validation; `--token` is only for the explicit local dev fallback and should not serve as the product acceptance path.

This mode only relaxes Developer ID TeamIdentifier and Gatekeeper/notarization checks; bundle id,
version, architecture and Mach-O structure must still match. On missing or structure mismatch, the formal Helper is not downloaded or replaced;
it fails closed instead. An ad-hoc/unsigned Helper's TCC identity is unstable and may need re-authorization after rebuild;
formal acceptance must still use the signed, notarized, stapled Helper.

## Acceptance commands

```bash
codesign --verify Spark-<version>-mac-<arch>.dmg
xcrun stapler validate Spark-<version>-mac-<arch>.dmg
spctl -a -t open --context context:primary-signature Spark-<version>-mac-<arch>.dmg
```

Post-install final acceptance of the main app and the external Computer Use Helper:

```bash
pnpm run doctor:macos-release -- "/Applications/Spark.app"
SPARK_CUA_REQUIRE_HELPER=1 pnpm run doctor:macos-release -- "/Applications/Spark.app"
```

This command executes in order:

```bash
codesign --verify --deep --strict "/Applications/Spark.app"
spctl -a -vv -t exec "/Applications/Spark.app"
codesign --verify --deep --strict "$HOME/.spark/computer-use/Spark Computer Use.app"
spctl -a -vv -t exec "$HOME/.spark/computer-use/Spark Computer Use.app"
xcrun stapler validate "/Applications/Spark.app/Contents/Resources/cua-helper/Spark Computer Use.app"
xcrun stapler validate "$HOME/.spark/computer-use/Spark Computer Use.app"
```

0.5.5 legacy: after upgrade, the old `Forge CUA Helper.app` directory may still exist, but it is not the acceptance target of the current install;
do not run `codesign` / `spctl` against the old path and treat the result as this version Helper's release evidence.

The script captures the above commands' output on the success path, printing raw diagnostics only on failure, avoiding `codesign` / `spctl`
verbose internal attribute details polluting the formal packaging logs.
