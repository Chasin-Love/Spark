# CI packaging platform selection

## Goal

Allow specifying which platforms are packaged automatically through the optional variable `SPARK_BUILD_PLATFORMS` when creating a GitLab pipeline. MR pipelines by default only auto-package macOS ARM64 and Windows x64; manually created pipelines without the variable still auto-package all platforms.

## Platform identifiers

The variable takes comma-separated full platform identifiers; supported values:

- `macos-arm64`
- `macos-x64`
- `windows-x64`
- `windows-arm64`
- `linux-x64`
- `linux-arm64`

Example:

```text
SPARK_BUILD_PLATFORMS=macos-arm64,windows-x64
```

When manually creating a pipeline on the GitLab **Run pipeline** page, you can fill in this variable under Variables; it can also be passed when creating a pipeline through the Pipeline API or Trigger API. All these manual triggers use the same platform selection rules.

## Behavior contract

- MR pipelines get `SPARK_BUILD_PLATFORMS=macos-arm64,windows-x64` injected by the workflow by default, so only macOS ARM64 and Windows x64 run automatically; the other platforms remain non-blocking manual jobs.
- Pipelines created manually via GitLab **Run pipeline**, the Pipeline API, or the Trigger API without `SPARK_BUILD_PLATFORMS`, or with it empty, run all six platform jobs automatically as before.
- With a non-empty list, the platform jobs in the list run automatically.
- With a non-empty list, platform jobs outside the list stay in the pipeline as optional manual jobs and do not block the pipeline when not run.
- Platform matching uses full-token matching on comma boundaries; fuzzy matching by platform-name or architecture substring is forbidden.
- The variable participates in job graph evaluation when GitLab creates the pipeline; the GitLab UI's **Run pipeline** is a supported manual pipeline creation entry.
- Clicking a manual job after pipeline creation, or temporarily filling in variables for that job, does not change other jobs' already-decided scheduling state.
- This selection rule applies to pipelines created by MRs, GitLab **Run pipeline** (`web`), the Pipeline API (`api`), and the Trigger API (`trigger`).
- Tag and `ci/*` release-verification pipelines always auto-package all six platforms, so the formal upload/release DAG never lacks platform artifacts.

## Scheduling sequence

```text
创建 pipeline
  |
  +-- MR pipeline
  |     `-- workflow 注入 macos-arm64,windows-x64
  |           +-- macOS ARM64 / Windows x64 -> on_success
  |           `-- 其他平台                  -> manual + allow_failure
  |
  `-- Web / Pipeline API / Trigger API
        |
        +-- SPARK_BUILD_PLATFORMS 未传或为空 -> 所有平台 job on_success
        `-- SPARK_BUILD_PLATFORMS 为非空列表
              +-- 当前平台完整命中 -> on_success
              `-- 当前平台未命中   -> manual + allow_failure
```

## Implementation boundaries

- The selection logic only controls the six desktop installer build jobs and never exits early via scripts, so unselected platforms occupy no runner.
- Platform build templates, packaging commands, artifact directories, and upload/release logic stay unchanged.
- The CUA Helper jobs bound to macOS installers follow the corresponding macOS platform selection, so picking only one macOS architecture does not still auto-build the other architecture's helper; an unselected helper keeps its manual entry too.
- Feishu build notifications follow whether the corresponding platform is auto-packaged; unselected platforms are not auto-notified, and when that platform's build is later run manually, its notification job can still be run manually on demand.
- The platform-agnostic `build:desktop:app` and remote assets jobs are not in the platform list and keep their existing scheduling behavior.

## Verification

Automated tests cover:

- All six platform build jobs declare the same optional-parameter scheduling contract.
- The two CUA Helper jobs use a scheduling contract consistent with their corresponding macOS platforms.
- The MR workflow injects `macos-arm64,windows-x64` by default.
- When the variable is missing or empty, the rule falls back to automatic runs.
- When the variable is non-empty and nothing matches, jobs become non-blocking manual.
- Platform matching includes explicit comma token boundaries.
