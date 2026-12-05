# E2E Metrics Bitable Dashboard

## Background

`scripts/ci/push-e2e-metrics-to-bitable.mjs` writes E2E `summary.json` into the `e2e_runs` table of the Feishu bitable `E2E Test Metrics`. Each run writes 1 row. There are four entry kinds (see [四类入口](../testing/conversation-session-automatic-e2e-ci.md#四类入口)), distinguished by `run_type`.

## Field conventions

Fields written by the upload script:

| Field                                                                                           | Type   | Source / Notes                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run_id`                                                                                        | text   | `summary.runId`                                                                                                                                                           |
| `run_type`                                                                                      | single-select | `full-windows` / `full-macos` / `incremental-windows` / `incremental-macos`; see [运行类型](../testing/e2e-failure-artifact-report-upload.md#运行类型) for the rules. Written empty when undetermined |
| `started_at` / `completed_at`                                                                   | date   | summary start/end times                                                                                                                                                   |
| `duration_s`                                                                                    | number | wall-clock duration                                                                                                                                                       |
| `platform`                                                                                      | text   | `summary.environment.platform`                                                                                                                                            |
| `windows_version`                                                                               | text   | see below                                                                                                                                                                 |
| `exit_code`                                                                                     | number | `summary.exitCode`                                                                                                                                                        |
| `total` / `passed` / `failed`                                                                   | number | recomputed from results; skipped cases do not count as failures                                                                                                           |
| `pass_rate` / `first_time_pass_rate` / `flaky_count`                                            | number | `summary.stability`                                                                                                                                                       |
| `duration_p50_s` / `duration_p95_s` / `queue_time_s`                                            | number | `summary.timing`                                                                                                                                                          |
| `failure_assertion` / `failure_timeout` / `failure_crash` / `failure_infra` / `failure_unknown` | number | failure counts reclassified before upload                                                                                                                                 |
| `pipeline_id` / `job_id` / `branch` / `commit_sha`                                              | text   | the manifest's `ci`                                                                                                                                                      |
| `mr_url`                                                                                        | link   | `<CI_PROJECT_URL>/-/merge_requests/<iid>`, display text `!<iid>`; empty when not an MR pipeline                                                                           |
| `report_url`                                                                                    | link   | the report platform page, from `report-upload.json` (see [报告地址回写](../testing/e2e-failure-artifact-report-upload.md#报告地址回写)), display text `E2E 报告` (E2E report); empty when absent |
| `slowest_cases`                                                                                 | text   | the 5 slowest cases                                                                                                                                                       |
| `failed_cases`                                                                                  | text   | all failed cases, one per line, errors truncated to 200 characters                                                                                                        |

`failed_cases` is not limited by entry count, only by total length. A Feishu cell over about 100,000 characters gets the whole record rejected (`1254130 TooLargeCell`; measured on 2026-11-17: 99,609 characters write fine, 100,000 is rejected, and Chinese and ASCII count the same per character). The upload script caps the total length at 90,000 characters, truncating only at entry boundaries, with the last line "还有 N 条失败 case 未列出，见报告平台" (N more failed cases not listed; see the report platform).

Hyperlink fields (the `url` style of a `text` field) are written through the bitable v1 API as `{ "link": "<url>", "text": "<display text>" }`; the field is omitted when writing empty.

Fields deleted in 2026-11: `arch`, `node_version`, `electron_version`, `flaky_rate`, `infra_failure_rate`, `infra_failure_count` (the same value as `failure_infra`), `mr_iid` (replaced by `mr_url`), `started_day_time` (replaced by `started_at`). The 11 empty columns mistakenly created in this table by the author-stats script were also deleted; author stats only write to the `E2E 作者统计` (E2E author stats) table.

The dashboards depend on one Base formula field whose value is computed on the fly from historical records, with no extra writes from the push script:

- `started_day`: `TEXT([started_at], "YYYY-MM-DD")`

Reason: the dashboard component's `group_by` has no group-by-day option, and grouping by `started_at` makes each run a point. The overview's "daily average / daily total" trends can only group by this formula field.

The ten shards of the Windows full E2E merge into one row, written by the sub-pipeline's rollup job (see [Windows 全量入口](../testing/conversation-session-automatic-e2e-ci.md#windows-全量入口子-pipeline-与结果汇总)); `job_id` points at the rollup job, and counts and rates are recomputed over the merged cases.

Windows run records additionally write `windows_version`. The product name is written into `manifest.json`'s `os.description` by the E2E reporter on the run machine via Node `os.version()` (e.g. `Windows 11 Pro`, `Windows Server 2022 Datacenter`), preserving the real Server / Home / Pro / Enterprise / Education product information; it does not vary with the system locale (a Chinese system's Caption is `Windows 11 专业版`). The upload script reads this value first, so the product name is available even when a Linux rollup job uploads; only when an old manifest lacks the field does it read `Win32_OperatingSystem.Caption` locally on the same platform. The client generation is corrected by kernel build (>= 22000 is Windows 11), and the Edition must not be derived from the kernel build alone; when the product description is unavailable, only the raw Windows build is recorded, without fabricating an Edition like `Pro`.

Since 2026-11 the product name source changed from Caption to `os.version()`: historical rows on Chinese systems carry localized values like `Windows 11 专业版`, new rows carry `Windows 11 Pro`, and grouping by this field separates the two. A Windows full merged row is parsed per shard, then deduplicated, sorted, and joined with "space / space" (e.g. `Windows 10 Pro / Windows 11 Pro`), meaning the run used multiple machines.

## Historical data backfill

Existing records were backfilled when fields were added in 2026-11:

- `mr_url`: assembled from `mr_iid` and the project URL.
- `run_type`: inferred by reading the job name from GitLab by `job_id`, verifying that the job's pipeline matches the recorded `pipeline_id`. `test:e2e:conversation-session:auto*` (including the deleted job with the `macos` tag, the old Windows shard jobs, and the rollup job) maps to `full-*`, `test:e2e:mr-changed:*` maps to `incremental-*`, and the platform comes from `platform`. Jobs outside these entries stay empty: the temporary job `cua_macos_p0_electron` on the 2026-08-28 MR !2416 branch wrote 10 rows and was never merged into the main line.
- Before the old columns were deleted on 2026-11-18, 12 more records written by old code on un-rebased branches were backfilled by the same rule. After the column deletion, MR branches not rebased onto the new staging still use the old upload script, and writes to deleted columns get the whole record rejected (job results unaffected, records lost); they recover after rebasing.

## Dashboard layers

Three dashboards are maintained in the current Base, all filtered by `run_type` and no longer by `platform`:

- `E2E 测试质量看板` (E2E test quality dashboard): the overview dashboard, filtering `run_type` to `full-windows` or `full-macos`. Trend components aggregate by `started_day`; pass-rate and duration metrics use `AVERAGE`, failure-count metrics use `SUM`.
- `E2E 测试质量看板 - macOS`: the macOS-specific dashboard, filtering `run_type = full-macos`.
- `E2E 测试质量看板 - Windows`: the Windows-specific dashboard, filtering `run_type = full-windows`.

Dashboards only cover full runs. Incremental runs only run the specs changed by an MR, so their pass rates and durations are not comparable to full runs; they enter no dashboard and get no dashboard of their own.

The overview dashboard keeps no separate macOS / Windows data or platform comparison charts; platform data lives only in the per-platform dashboards.

Each per-platform dashboard contains:

- Overview metric cards: run count, average pass rate, failures, Assertion failures, Timeout failures, Crash failures, Infra failures.
- Trend charts: pass-rate trend, case duration P50/P95, total suite duration, failure-count trend.

Per-platform dashboards show each run's time point by `started_at`.

## Maintenance notes

- When adding a platform or run type, prefer copying an existing per-platform dashboard's component structure and only replacing the `run_type` filter value.
- If the Base or table is rebuilt, restore the formula field above first, then create the dashboard components.
- The Feishu dashboard block update API is rate-limited; batch component changes should run serially with short gaps between requests.
- The Bitable token and record-write requests each have a 30-second timeout; a failed or timed-out request must return a non-zero exit code, leaving the caller to decide whether to block the current CI.
- Field names written by the upload script must exist in the table, or the whole record is rejected. When adding a field, create the column before merging the code; when deleting a field, merge the code that stops writing it before deleting the column.
