# Desktop CI Artifact Layout

## Background

Desktop CI writes Electron installers into a shared directory first, then later upload / publish jobs read them. In the old structure, macOS artifacts went to the release root, while Windows and Linux wrote both the root and arch subdirectories, leaving the root mixing multiple platforms' installers, update manifests, remote runtime manifests and components. Parallel builds also made `latest*.yml` overwrites and humans accepting the wrong directory more likely.

## Target Structure

`TARGET_OUTPUT_DIR` is still decided uniformly by the workflow, e.g. an MR to `staging` uses `@electron/dev/$CI_MERGE_REQUEST_SOURCE_BRANCH_NAME/`. Desktop installers, blockmaps, update manifests and the platform-local `manifest.json` are written only into platform-arch directories; the release root keeps only remote assets:

```text
<shared-root>/<TARGET_OUTPUT_DIR>/
  macos-arm64/
  macos-x64/
  windows-x64/
  windows-arm64/
  linux-x64/
  linux-arm64/
  source-server-release.json
  forge-server-linux-x64.tar.gz
  forge-server-linux-arm64.tar.gz
  forge-server-darwin-x64.tar.gz
  forge-server-darwin-arm64.tar.gz
```

Each `<platform>-<arch>/` subdirectory holds only that platform-arch's installers, blockmaps, `latest*.yml` and its own `manifest.json`. The Source Server descriptor/archive stays in the release root, uploaded alongside by `release:upload:macos:arm64`.

## Read Rules

- `release:upload:macos:*` reads the matching `macos-*/` subdirectory.
- `release:upload:macos:arm64` additionally reads the remote assets in the release root via `EXTRA_UPLOAD_SOURCE_DIR`.
- `release:upload:windows:*` reads the matching `windows-*/` subdirectory.
- `release:upload:linux:*` reads the matching `linux-*/` subdirectory.
- `release:preload:cdn` depends on the x64/arm64 upload results of macOS, Windows and Linux alike, ensuring the platform/arch directories finish CDN warmup before the server-side manifest publishes.
- `release:publish:gray` and `release:publish:stable` only consume the `release-meta-*.json` produced by the upload stage, no longer re-reading the shared directory or uploading a stable feed.

## Verification Points

- Each platform build job may only write installers, blockmaps, `latest*.yml` and `manifest.json` into its platform-arch directory.
- When reusing the shared directory, the build job must clean historical installer copies in the root, but must not delete this round's Source Server descriptor/archive.
- The upload job's `SOURCE_DIR` must point at the platform-arch subdirectory.
- The remote assets upload only reads `source-server-release.json` and `forge-server-*.tar.gz` under the release root.
