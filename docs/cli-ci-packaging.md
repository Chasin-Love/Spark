# CLI Standalone-Platform CI Packaging

## Goals and Boundaries

The existing GitLab pipeline provides six independent manual CLI SEA packaging jobs: arm64/x64 for macOS, Linux and Windows.
The jobs do not run by default and their failure does not block the desktop release; they do not depend on the desktop build, Helper, remote resources or the MR approve job.
Clicking a CLI job is itself the explicit action for this build and upload. The existing workflow decides whether the pipeline is created; the CLI does not extend trigger sources.
It does not modify the desktop jobs, desktop resource preparation, installer collection, signing, notarization or the release DAG, and does not enter the Preview child pipeline.

## Build Contract

Standalone entry: `node scripts/ci-cli-sea.mjs --target <target> --shared-root <path>`.
target uses the existing SEA naming: darwin-arm64, darwin-x64, linux-arm64, linux-x64, win-arm64, win-x64.
The darwin and win targets first recompile `ax_native.node` of `packages/spark-cua` for the target architecture with `node-gyp rebuild --arch=<arch>` (needed by the SEA built-in computer-use; see `apps/spark-cli/docs/design/v2/cua-standalone-in-process-broker.md`); then compile the root shared packages that provide no build script, build the CLI packages and their full dependency closure from the root pnpm workspace by the dependency graph, and finally generate the plain zcode.cjs and call the existing single-platform entry of build-sea.
The Turbo graph of the CLI sub-workspace alone is not enough, or TUI runtime dependencies like the root model-option-map are missed.
Inside the SEA staging resources, map the src paths of workspace package exports/main/module to the compiled dist files; do not change the source package.json and do not stuff TS source files into the release package.
SEA dependencies cannot be deduped by package name alone: same-name versions from different sources go into the nested node_modules of their consumers per Node resolution rules, and only the same visible version is reused. The regression covers the placement rules with synthesized same-name different versions; after contracts moved to Zod 4, the TUI runtime closure has only one Zod version.
Do not call build:sea, which is fixed with --all. The Node version is checked by the existing ci:assert-node; the CLI version comes from apps/spark-cli/package.json.
Keep the existing SEA signing and verification: ad-hoc signing on the macOS host, a --version smoke for the host-native target, and an explicit run skip for cross-architecture targets.
After generating the JS, run build-sea.test.mjs first, including TUI loading after standalone unpacking; on failure, no SEA is generated or uploaded.

## Upload and Concurrency

Reuse the desktop CI runner, registry, dependency-install functions and shared-directory file copy method; do not call the desktop installer-filtering script.
The shared root uses SPARK_CI_SHARED_ROOT (macOS), SPARK_CI_LINUX_CONTAINER_OUT (Linux) and SPARK_CI_WINDOWS_SHARED_ROOT (Windows).
They all denote the shared spark directory, and the target stays `<shared-root>/deps/zcode-cli-<CLI version>/<existing SEA filename>`.
The new job-internal variable CLI_SEA_TARGET only selects the build target and passes no product runtime configuration.
The shared root must already exist, so a lost mount does not silently create a local substitute directory.

```mermaid
sequenceDiagram
  participant J as manual CLI job (same-target resource_group)
  participant B as existing SEA build
  participant S as shared version directory
  J->>B: build dependencies, JS, specified-platform SEA
  B-->>J: the successful single-platform file
  J->>S: copy to a unique temp directory
  J->>S: rename to replace the current platform file
  J->>S: delete this temp directory
```

Same-platform jobs serialize across pipelines; the later job that runs and uploads successfully overwrites that platform file. Different platforms may run in parallel, write no shared manifest, and delete no version directory.
A copy failure keeps the old file; a rename failure errors out directly, never falling back to deleting the old file first. Nothing is published when the source file is empty, the target is invalid, the mount is unavailable or the build fails.
The job log records commit, pipeline, version, target and target path to trace the overwrite source. The original all-platform manual SMB upload command is unchanged; do not overwrite the same version together with CI.

## CLI Standalone Version Maintenance

The CLI uses the standalone config `apps/spark-cli/.release-it.json`, sharing only the release-it tool already installed in the repo, and does not load the root desktop `.release-it.mjs`.
The commands run in the `apps/spark-cli` working directory, with the version of that package.json as the only input and modification target; the root version, the CLI entry sub-package versions, the desktop changelog and the runtime descriptor are unchanged.

```bash
pnpm release:cli                 # interactively choose the new version
pnpm release:cli patch --ci      # only bump the CLI patch
pnpm release:cli minor --ci
pnpm release:cli 0.17.0 --ci     # explicitly pin the version
pnpm release:cli:dry patch --ci  # preview, nothing written to disk
pnpm --dir apps/spark-cli run release patch --ci
```

Git operations, npm publish and GitHub/GitLab release are off by default, and nothing builds or uploads automatically; after a version change lands through a normal commit/MR, the user clicks the corresponding CI job.
Reason: the current desktop workflow applies to every tag, and a CLI bump must not accidentally start a desktop release. The CLI reuses neither the desktop changelog plugin nor the tag naming.
The CLI package.json provides both `release` and `release:dry`, and the root package.json provides the `release:cli` and `release:cli:dry` forwarding entries.
Increment, explicit-version and prerelease handling all use native release-it behavior; no extra SemVer increment logic and no new environment variables.
The preview entry uses `--release-version` to only compute the next version: the npm plugin of the current release-it 19.2.4 marks `npm version` as a non-writing command, so the native `--dry-run` still modifies the manifest; do not use the native `--dry-run` directly.

Verification runs real release-it in an isolated temp Git project: patch/minor/explicit versions only change the CLI package.json, the CLI direct entry supports major, dry-run changes no files, and HEAD/tag/root version/changelog stay unchanged.

## Acceptance

- The six platform names and filename mapping, single-platform build only; any failed prerequisite build stops the run, with no continue or upload.
- The temp shared-directory test covers first upload, same-platform overwrite, other-platform preservation, cross-platform parallelism, invalid input and missing/empty artifact failure.
- Validate the CI job manual/allow_failure/needs/resource_group and template inheritance; the original desktop CI file bytes are unchanged.
- Run the script unit tests, CI config static validation, architecture:check, typecheck and lint; real runners verify the mounts, SEA and overwrite behavior of each OS.
- This round involves no APP interaction or desktop continuous / web replayable link, and adds no UI E2E.

## Local Verification Record (2026-09-15)

- Root typecheck, lint, architecture:check, CI static checks and the file-format checks of this change pass; root lint has 43 pre-existing warnings.
- The single-platform upload and CI config tests and the SEA packaging regression pass; the unpacked TUI loads successfully in an isolated temp directory.
- macOS arm64 completed real SEA blob generation, injection, ad-hoc signing and --version (0.16.9). Because Node downloads were slow, the local run used the existing --node-binary parameter with the current same-version Node 24.12.0; CI still uses the original download-and-verify flow.
- Of the 309 full CLI package tests, 307 passed and two provider registry tests failed; the same failures were reproduced with the pristine HEAD CLI source in an isolated temp directory. The CLI workspace lint also has a pre-existing max-lines error; this change did not expand its scope.
- The local glab is not logged into the repo GitLab, so server-side CI lint, real runner scheduling and publishing to the shared directory were not run; actual Windows/Linux execution, SMB rename overwrite and cross-architecture binary runs need acceptance on the corresponding runners.

## CLI Packaging Success Notification

For each platform, `ci-cli-sea.mjs` sends one Feishu success card after the SEA build and upload complete, reusing the existing notification service, the `ci.build.completed` scenario and the recipient configuration. The card title is explicitly marked CLI and contains version, platform, branch, committer/message, download buttons aligned horizontally on one row, and a Job button. The download address is generated through `resolveIntranetDepsBaseUrl` and the actual publish directory/filename.

Order: `build → single-platform upload success → Feishu notification`. A build or upload failure sends no success notification; missing notification credentials or a notification-service failure only logs a warning and does not change the build success state. It keeps using `SPARK_FEISHU_NOTIFY_TOKEN`, `SPARK_FEISHU_NOTIFY_BASE_URL`, `FEISHU_RECEIVE_ID`/`FEISHU_RECEIVE_ID_TYPE`; notification is skipped when `SANDBOX_RELEASE=1` or the tag contains test (case-insensitive). Every successful manual rerun notifies again, with no dedup state added. The desktop notification entry and DAG are unchanged.

Verification: the mocked notification service checks the six-platform addresses and card, missing token/send failure/sandbox skip; the orchestration test verifies notify-after-upload and no-send-on-failure.
