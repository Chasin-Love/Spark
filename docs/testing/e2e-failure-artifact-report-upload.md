# E2E Failure Case Artifacts and Report Platform Upload

## Goals

After a desktop E2E run finishes, upload the whole run's `summary.json` and `summary.md` to the Spark E2E report platform; failed cases' window videos are uploaded one by one by case title after the report is created. GitLab CI keeps storing binary artifacts, and the report platform stores the structured summary and on-demand downloadable videos.

This feature explicitly enables failed-case log and video collection via `SPARK_E2E_FAILURE_ARTIFACTS=1`; a default `pnpm test:e2e` produces no per-case videos or logs, avoiding extra disk and CPU cost in daily regression. The in-repo GitLab macOS and Windows jobs responsible for uploading reports must explicitly set this value to `"1"` in the job `variables`, not relying on project-level external variables.

## Artifact Contract

Each failed attempt writes:

```text
packages/desktop/.e2e-artifacts/<run-id>/
  summary.json
  summary.md
  runtime-logs/<worker-id>/{desktop,agent}/...
  failures/<worker-id>/<case-id>/attempt-<retry-index>/
    case.json
    logs/index.json
    logs/<runtime-log-relative-path>
    video.webm
```

- `worker-id` is the WebdriverIO `cid`; `case-id` is a stable hash of the `fullTitle`; `retry-index` keeps every retry, avoiding local artifact overwrite.
- `case.json` records the failed case's full title and the video's relative path. The uploader only reads manifests with `version: 1` and `result.passed: false`.
- Logs record each runtime log file's byte offset in `beforeTest`, and the failing `afterTest` only copies the newly added bytes. Each worker's desktop/agent log directories are isolated, so other workers' logs never mix into the current case.
- Videos use Electron `webContents.capturePage()`, calling ffmpeg to encode only on failure. Failure artifact collection captures 2 seconds before the case test body starts and 2 more seconds after the failure by default; the whole timeline is filled by real wall-clock time. Default 4 FPS, adjustable via `SPARK_E2E_FAILURE_VIDEO_FRAME_INTERVAL_MS`, `SPARK_E2E_FAILURE_VIDEO_PRE_ROLL_MS`, and `SPARK_E2E_FAILURE_VIDEO_TAIL_MS`.
- The diagnostic chain must be bounded: a single frame capture waits at most 5 seconds by default, ffmpeg at most 30 seconds, the recorder `stop()` has a default total budget of 45 seconds, and the whole `afterTest` failure artifact collection has a default total budget of 60 seconds. Adjustable via `SPARK_E2E_FAILURE_VIDEO_CAPTURE_TIMEOUT_MS`, `SPARK_E2E_FAILURE_VIDEO_ENCODE_TIMEOUT_MS`, `SPARK_E2E_FAILURE_VIDEO_STOP_TIMEOUT_MS`, and `SPARK_E2E_FAILURE_ARTIFACT_COLLECTION_TIMEOUT_MS` respectively. Timeouts only write to the test result or the `collectionErrors` of `case.json`; they must not overwrite the original test result or block the following `after`, `afterSession`, and summary generation.

Since hooks may not run when the app crashes or a WDIO worker is force-killed, videos and case logs are best-effort; `summary.json` and `summary.md` remain the run's primary reports.

## Report Platform Upload

`scripts/ci/push-e2e-report-to-feedback.mjs` uploads in two steps strictly per the report API:

1. `POST /v1/agent/e2e-reports`, uploading `summary.json` and `summary.md` as `multipart/form-data`, and reads the returned `report_id`.
2. Read `failures/**/case.json` one by one. If a manifest points to a readable `video.webm`, call `POST /v1/agent/e2e-reports/{report_id}/video`, with form `title` set to the failed case's full title and `video` to the corresponding file. Different titles append; same-title re-uploads are atomically replaced server-side.

Step 1 form fields: `client`, `platform`, `uploaded_by`, `summary_json`, `summary_markdown` are required; `version`, `branch`, `commit_sha`, `run_type` are optional and omitted when there is no value. See the next section for `run_type` values.

The report upload idempotency key is composed of `runId` in `summary.json`, `client=desktop`, and `platform`. Network errors and server `5xx` are safe to retry; client errors, auth errors, and file-size errors are not blindly retried.

CI needs a masked variable set:

```text
SPARK_FEEDBACK_NOTIFICATION_TOKEN
```

Optional variables:

```text
SPARK_FEEDBACK_BASE_URL=http://intranet.example.invalid:8080
```

## Run Types

`run_type` distinguishes which entry a run belongs to; the Bitable and the report platform use the same value.

| Value | Entry |
| --------------------- | ------------------------------------------------------ |
| `full-windows` | Windows full (sub-pipeline summary job); Windows resident script |
| `full-macos` | macOS full |
| `incremental-windows` | Windows MR incremental |
| `incremental-macos` | macOS MR incremental |

```text
job variable SPARK_E2E_RUN_SCOPE=full|incremental
  └─▶ WDIO reporter prepare() writes manifest.json { runScope }      ← single source of truth
        └─(Windows full) merge-e2e-shard-results reuses the first shard's manifest
              └─▶ at upload: runScope + summary.environment.platform (win32→windows, darwin→macos)
                    ├─▶ report platform form run_type
                    └─▶ Bitable run_type
```

- Only `full` and `incremental` are accepted. When the variable is missing or invalid, the manifest does not write `runScope`; when the platform is not win32 / darwin, no combination happens either. In both cases `run_type` is not reported (Bitable writes empty, the report platform is not sent it), e.g. local manual runs.
- Environment variables are not read at upload: the Windows summary job runs on another Linux runner without the shards' job variables, and can only read the manifest from the artifacts.
- `run_type` is the entry type, not the actual spec count. A manual full job overriding `SPARK_E2E_SPEC` in the Web pipeline is still `full-*`; the actually run specs are in the manifest's `configuredSpecs`.

## Report URL Writeback

After the report is created (before video upload), the uploader writes the report info to `report-upload.json` in the artifact directory:

```json
{ "reportId": "<report_id>", "reportUrl": "<report platform page URL>" }
```

- The page URL is the report platform's report page base plus the query parameter `e2e_report=<report_id>`. The base default is written in the upload script and can be overridden with `SPARK_FEEDBACK_REPORT_PAGE_URL`.
- Written before video upload: if video upload fails or the upload process is killed on timeout, the report already exists and the link stays valid.
- Readers: the Bitable's `report_url` (see [E2E Metrics Bitable Dashboard](../monitoring/e2e-metrics-bitable-dashboard.md)); the MR incremental case-failure comment (see [Mark Draft and comment after a clear failure](conversation-session-automatic-e2e-ci.md#明确失败后标记-draft-并评论)).
- When this file does not exist (upload failed, skipped, or dry-run), readers write no link and raise no error.

## Upload Order

Each entry uploads the report first, then writes the Bitable, because the Bitable step reads `report-upload.json`. Both steps are diagnostic chains; a failure of either does not stop the other.

Windows full shard jobs do not upload inside the job: the sub-pipeline summary job merges the ten shards' summaries and failure videos and uploads a single report (see [Windows full entry](conversation-session-automatic-e2e-ci.md#windows-全量入口子-pipeline-与结果汇总)). Other GitLab jobs save the E2E exit code in the main `script`, then run the report platform and Bitable uploads in order; `after_script` may only carry cleanup that does not affect job status. Missing token, network errors, platform `4xx/5xx`, or upload timeouts only log warnings; report upload must not change the CI job status. A summary found missing at upload time does not introduce a new upload failure code; whether the summary is valid is still decided by the preceding summary validation chain. If E2E itself fails, the report upload is still attempted, and in the end only the exit codes of the E2E and summary validation chain are returned. The report token is never written into the repo, artifacts, or logs.

Running the same script locally can verify report upload; without a GitLab environment locally, report or video upload is unaffected, only the GitLab artifact URL does not apply.

The Windows resident entry `scripts/ci/run-e2e-bitable-loop.ps1` enables `SPARK_E2E_FAILURE_ARTIFACTS=1` and sets `SPARK_E2E_RUN_SCOPE=full` for each test round, calling the report uploader first, then uploading the Bitable summary metrics. Before starting, both Bitable credentials and `SPARK_FEEDBACK_NOTIFICATION_TOKEN` must be configured; a failure of either the Bitable or report platform upload does not stop the other uploader. Use `-UploadTimeoutSeconds` to cap the Bitable upload process and `-FeedbackUploadTimeoutSeconds` to cap the report upload process including videos.

## Parallelism Boundaries

Collection directories are isolated by `worker-id + case-id + retry-index`. The upload phase only runs after all WDIO workers finish and `summary.json` is written; so all workers' failure videos attach to the same `report_id`, with no concurrent modification of the same report.

Mocha cases run serially within one worker, so byte offsets are deterministic. If concurrent cases are ever introduced within a worker, a `caseId` structured log context across main, host, and agent must be introduced; offset attribution can no longer be used.

## Redaction and Retention

The report platform receives the raw `summary.json` and `summary.md`, whose error contents follow the existing artifact retention policy. New runtime log sources must filter Authorization, Cookie, API Key, and access tokens. Videos do not enter the report ZIP and are only fetched through short-lived download URLs.
