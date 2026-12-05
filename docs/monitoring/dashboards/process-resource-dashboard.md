# Spark all-process resource monitoring

## Confirmed product scope

Confirmed by discussion on 2026-09-15: create a standalone Alibaba Cloud CMS dashboard, prioritizing version-regression and resource-health questions while also serving single-device troubleshooting and collection acceptance. No alerts, subscriptions, or sharing permissions are created in this phase.

- Workspace: `<workspace-id>`, filled in with the actual identifier at deployment.
- Data source: Beijing `<sls-project>` / `logstore-rum`, filled in with the actual project name at deployment.
- Application constraint: `service_id = '<service-id>'`, filled in with the actual application identifier at deployment.
- Only consumes `perf_process_window`, `perf_system_window`, `perf_tool_exec_resource`. The old dashboard keeps existing independently; old resource events are not spliced in.
- Defaults to `prod`, last 24 hours. Environment, version, and OS filters are provided; hardware filters control machine differences in version comparison.
- Two-column charts, seven collapsible sections, with the overview and version comparison highlighted on the front page.

## Sections

| Section        | Content                                                                       |
| -------------- | ----------------------------------------------------------------------------- |
| Resource overview | reporting device identifier count, event freshness, device distribution and trend of app CPU/RSS, whole-machine pressure |
| Versions and process roles | CPU, RSS, single-process peaks, background CPU, JS heap, process counts, and uptime buckets by version/role |
| MCP resource ranking | local MCP memory and background CPU ranking by mcp_id |
| Slow Bash | duration, resources, exit type, and sampling of local commands running at least 15 seconds |
| Remote resources | role metrics of remote CLI/MCP plus remote slow Bash, independent of local app totals |
| Single-device troubleshooting | pick a device by device_mid, showing the local app, roles, and whole-machine context timeline |
| Collection quality | the three event kinds and role coverage, sampling counts, heap coverage, telemetry self-overhead |

## Statistics contract

1. Compare versions with new events over the same time range and the same filters. This phase does no paired before/after comparison on shared devices, designates no stable version automatically, and computes no rise/fall between old/new events.
2. Steady-state CPU/RSS metrics first aggregate window means per device and version, then compute P50/P95 across devices. Trend charts apply the same rule inside each time bucket. The quantile of window p95s must not be labeled the p95 of raw CPU samples.
3. Peaks first take each device's maximum within the range, then compute the population distribution; the statistics conventions for role total RSS, max single-process RSS, and heap are noted separately. Multi-instance heap is the max single-process reading, not the role heap total.
4. Each group shows its device identifier count; below 100 it shows insufficient samples, and local is always acceptance-only. Values are viewable but get no regression health rating, and no red/green marks version quality.
5. With no events, show "no data for now"; confirmable event counts may be 0, while no-sample metrics like CPU, RSS, and ratios are null/empty - no zero-filling, no gap interpolation.
6. Whole-machine events only describe the desktop machine and its local app processes. The device_mid of remote data is the reporting desktop's identifier, not the remote physical machine ID; with no remote environment ID reported, the dashboard cannot distinguish multiple same-spec remote machines connected to the same desktop, and these samples must not be summed into a remote total.
7. Windows slow Bash has no process-tree resources; commands with sample_count=0 also stay out of process-tree consumption stats. Slow Bash covers only >=15-second commands, so no slow-command rate over all commands can be computed. CPU time/duration is an observed-CPU-core equivalent that can exceed 1 and cannot directly prove waiting on network or input.
8. Bash events have no arch, CPU-core-count, or total-memory fields; hardware filters only apply to the process/system sections that have those fields. Bash is not associated with a guessed remote total memory, and no whole-machine free-memory percentage is computed.
9. The device populations of uptime buckets may differ; trends only offer troubleshooting clues and do not directly diagnose leaks. Roles/windows missing heap keep empty values.
10. A low sample_count may come from a normal exit's residual window, and a missing role may come from never starting; neither is directly judged a collection fault. Telemetry self-duration is the cumulative wall-clock milliseconds of main-process sampling aggregated within the window, not the CPU cost of the whole telemetry suite.

## Configuration and acceptance

The importable [native JSON](./process-resource-dashboard.json) and [SQL query list](./process-resource-queries.json) live in this directory.

### Delivered (2026-09-15)

- The online dashboard is deployed; entry and resource identifiers are maintained by internal operations configuration.
- 32 data charts/cards, 7 collapsible sections, 8 global filter controls; the query list holds 32 panel queries and 1 version-list query.
- The default time pins the last 24 hours via `attribute.time`; the environment uses the single-select variable `env` with SQL defaulting to prod, preventing dev/prod mixing. Versions keep the native multi-select filter.
- Trend charts use the native `classify` transform, splitting `time / series / value` into independent curves. GROUP BY series in SQL with the default line chart is not enough, or different roles would connect into one line.
- Global filters uniformly keep `xPos=0` and are ordered via `fixedTopOrder`, preventing the native layout ordering from sorting them into the first collapsible row. The device input has a removable top label; clearing the label returns the single-device section to its unselected empty state.
- Variables are substituted by raw value, and strings must be explicitly quoted in SQL; all dimensions default to the `all` branch. Do not assume a prefixed variable automatically gets SQL quotes.
- The aggregation queries of empty-sample CPU/RSS cards use HAVING to exclude no-valid-value results, avoiding a `null%` display. Event counts still show real 0. The whole-machine CPU trend has a 90% reference line; the memory water-level table has reference thresholds of 40% app occupancy and 5% whole-machine free, with no automatic alerts.
- `from_unixtime` in the current SLS context already outputs Beijing time; do not manually add 28800 seconds.

### Verification results

- All 33 basic queries executed successfully against real SLS, covering local, prod, platform/hardware, foreground/background, specified and unspecified devices. After the variable-reference fixes, SQL was re-executed for key default values and filter paths and verified in a real browser.
- Reopening the browser at default prod / 1 day: event count and device count are 0, and CPU/RSS and trends show "暂无数据" (no data for now). After switching to local / macOS, queries work normally.
- local observation: 231 process events, 24 system events, 2 slow Bash; version 3.12.1. The system comparison table shows 13 device identifiers with "local：仅验收" (local: acceptance only); all new events cover 23 identifiers, which cannot be read as 23 physical machines.
- The page checked version comparison, role split lines, one normally completed and one terminated slow Bash, collection coverage, and Beijing time. The single-device input produces a role timeline, and the input is empty after clearing the top label; the 8 global filters remain after collapsing all sections.
- MCP / remote have no real new samples, and SQL successfully returns empty sets; their real data distributions, Windows resource-field behavior, and dual-version comparison remain unverifiable. Production has no new events yet, so no production resource conclusions.
- `pnpm typecheck` and `pnpm lint` pass, with lint at 0 errors / 43 existing warnings. This change only adds the dashboard JSON, query list, and documentation; no app or Agent implementation changed.

### Later updates and rollback

The chart-by-chart SQL review of 2026-09-15 is in [dashboard SQL review](./process-resource-dashboard-review.md). It records confirmed statistics-convention defects and display enhancement suggestions, with the delivered configuration not yet modified.

Update the same ID via 「编辑 → 设置 → 仪表盘 JSON」 (Edit -> Settings -> Dashboard JSON) on the existing online dashboard; keep the current version before updating, and never create a duplicate dashboard with the same name. The native platform's 「版本」 (Versions) page can restore previous configurations. After changing SQL, first run read-only SLS queries, then check the environment, empty states, actual variable substitution, and legends, and finally sync the files in this directory. After the first prod batch and the second new version arrive, complete real-population, MCP, remote, and cross-version acceptance; alerts are discussed separately.

Native format reference: [Alibaba Cloud dashboard JSON import/export guide](https://help.aliyun.com/zh/sls/import-and-export-sls-dashboards). Statistics field definitions come from the [all-process resource spec](../process-resource-telemetry.md).
