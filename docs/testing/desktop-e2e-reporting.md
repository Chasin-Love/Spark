# Desktop E2E Reporting

Desktop E2E writes test reports to `packages/desktop/.e2e-artifacts/<run-id>/` by default. This directory is only for test artifacts and is already in `.gitignore`.

## Run

Run locally:

```bash
SPARK_E2E_SPEC=./test/e2e/infrastructure/smoke/e2ecase-regression.test.ts pnpm --filter @spark/desktop test:e2e
```

Run in a container:

```bash
pnpm run test:e2e:container
```

Available environment variables:

- `SPARK_E2E_RUN_ID`: fix this run's report directory name
- `SPARK_E2E_ARTIFACT_DIR`: set the report output directory
- `SPARK_E2E_REPORT_VIEWER_BASE_URL`: the Vite viewer address used when generating `files.viewerUrl`, default `http://127.0.0.1:4173/`
- `SPARK_E2E_PERF_SAMPLE_INTERVAL_MS`: Electron process sampling interval, default 3000ms
- `PERF_SAMPLE_INTERVAL_SECONDS`: container `docker stats` sampling interval, default 3s
- `SPARK_E2E_COVERAGE=1`: enable source coverage across the four runtime domains renderer / main / host / CLI

Electron process sampling calls `app.getAppMetrics()` through WDIO's Electron session, so the sampling window starts after session ready; container sampling is started by the outer Docker script and can cover image startup and test launch. To make the two curves use the same sampling cadence, set both `SPARK_E2E_PERF_SAMPLE_INTERVAL_MS=1000` and `PERF_SAMPLE_INTERVAL_SECONDS=1`. Very short cases may only produce start/end points; only long-running regressions form a continuous trend.

## Artifacts

- `manifest.json`: run environment, specs, sampling intervals
- `test-results.ndjson`: per-case title, status, duration and error summary. `status` is always written, one of `passed` / `failed` / `skipped` (Mocha `pending` also counts as skipped). WDIO 9's `afterTest` gives only `skipped=true`, `passed=false` for `this.skip()`, with no `status`; `resolveWdioTestStatus` normalizes it. Downstream (`summary.json`'s `tests.results`, the test pool) judges by `status`, never by `passed` alone, otherwise platform-specific cases would be judged failed on the other platform. Skipped cases write no `errorCategory` and keep no failure scene (video, log deltas, `case.json`)
- `summary.json`: machine-readable report summary
- `summary.md`: human-readable report summary
- `workers.ndjson`: cid/spec that completed worker-level environment registration; if fewer than `before-session`, a precondition failed before registration
- `lifecycle-events.ndjson`: durations of prepare/worker/session/hook/complete; failure events must record both `status=failed` and an error summary
- `perf/process-samples-*.ndjson`: CPU and memory of main / renderer / GPU / utility processes collected via Electron `app.getAppMetrics()`
- `perf/container-samples.ndjson`: in container mode, CPU, memory, network IO, block IO and PID count collected via `docker stats`
- `coverage/ui-renderer-istanbul-raw.json`: raw Istanbul coverage data collected from renderer `globalThis.__coverage__` when `SPARK_E2E_COVERAGE=1`
- `coverage/ui-renderer-summary.json` / `coverage/ui-renderer-summary.md`: renderer UI source-level coverage summary
- `coverage/ui-renderer-html/index.html`: Istanbul HTML coverage report, with overall coverage, per-file coverage and per-line hit status
- `coverage/lcov.info`: LCOV coverage report for CI or other coverage tools
- `coverage/coverage-final.json` / `coverage/coverage-summary.json`: Istanbul JSON coverage data
- `coverage/summary.json`: four-domain totals, raw counts, source file counts and completeness
- `coverage/{main,host,cli}/`: JSON, LCOV and HTML reports for each Node/Electron runtime domain
- `coverage/heatmap/index.html`: function execution heatmap across the renderer / main / host / CLI layers
- `coverage/heatmap/data.json`: per-file function hit data used by the heatmap, reusable for later trend or per-case analysis

## HTML report

The HTML report's boundary is "read `summary.json` and render views"; it does not read the WDIO runtime or business code directly. The report viewer is a Vite app in `packages/e2e-report`, charts use Chart.js; the desktop E2E runner only passes in the aggregated summary payload.

Start the viewer:

```bash
pnpm dev:e2e-report
```

After E2E finishes, `summary.md` and `summary.json`'s `files.viewerUrl` give the access URL with the `summary` parameter, for example:

```text
http://127.0.0.1:4173/?summary=%2F%40fs%2FUsers%2Fdev%2Fworkspace%2Fz-code%2Fpackages%2Fdesktop%2F.e2e-artifacts%2F...%2Fsummary.json
```

The page includes:

- run status, duration, test pass rate and key resource metrics
- CPU trend chart: container CPU overlaid with each Electron process type's CPU
- Memory trend chart: container memory overlaid with each Electron process type's memory
- case details, specs, environment and artifact paths
- with `SPARK_E2E_COVERAGE=1`, an overview of renderer UI coverage, per-file summaries and Istanbul HTML / LCOV / JSON entry points

## Boundaries

Currently landed are the report skeleton, case results, container-level resource sampling, Electron process-level CPU / memory sampling, and the optional four-domain coverage sampling. They only hook into the E2E harness and coverage-specific builds, and do not change the business startup chain of normal desktop builds.

`summary.json` and the global process/HOME cleanup are still authoritatively finalized by WDIO `onComplete`. When the last worker
finishes, the runner must hold a referenced, short-lived finalization guard until `onComplete` starts; this way
Node cannot silently exit 0 before the promise continuation runs. A normal `onComplete` releases the guard and writes the
summary; a guard timeout is only the infrastructure-failure fallback: it must first write a failure summary from the existing NDJSON, then exit with
a non-zero code; an empty run missing its summary must not be treated as success.

renderer UI coverage is off by default and is enabled only when `SPARK_E2E_COVERAGE=1` is set explicitly:

```bash
SPARK_E2E_COVERAGE=1 pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/conversation-session/execution/conversation-session-running-actions.test.ts
```

To run the formal and `manual-review` suites in one pass and produce the four-domain report, use the repo entry point:

```bash
pnpm test:e2e:all:coverage
```

The entry point sets both `SPARK_E2E_COVERAGE=1` and `SPARK_E2E_MANUAL_REVIEW=1`. Each worker
then isolates providers per its own spec: formal cases and pending cases with existing case-local fixtures use replay;
pending cases missing fixtures and `upstream-provider.test.ts` use capture. A single worker must not mix the two modes.
The standalone real-provider smoke is included only when both `E2E_PROVIDER_BASE_URL` and a real `E2E_PROVIDER_API_KEY` (not a replay placeholder) are configured;
otherwise the entry point excludes that external smoke precisely and prints why, avoiding misreporting a missing-key 401 as a product regression. When the SSH environment is complete, SSH cases are included; when it is not, only the SSH cases are excluded and the rest still runs in full.

With `SPARK_E2E_COVERAGE=1`, renderer coverage is instrumented by Vite at build time with Istanbul. When E2E finishes, the reporter connects to the real renderer target via WebdriverIO `browser.getPuppeteer()`, reads counters from the page's `globalThis.__coverage__`, and generates standard Istanbul reports.

Coverage instrumentation must happen at the source-level `pre` transform stage, generating Istanbul counters directly from the original `.ts` / `.tsx` AST. Do not switch back to a generic post-transform Vite Istanbul plugin; those rely on Vite/React/esbuild merged sourcemaps to infer source positions, and have been verified to map generated JS coverage points onto non-runtime lines like `import` and `interface`, polluting both the per-line HTML and the overall coverage numbers.

The source scope currently included in UI coverage is:

- `packages/ui/src`
- `packages/desktop/src/renderer`

E2E summary and the e2e-report viewer show only the coverage overview, per-file summaries and artifact entries; the professional per-line hit/miss view lives in `coverage/ui-renderer-html/index.html`. This layering avoids reimplementing a full coverage UI in the E2E run report, and lets CI upload LCOV or Istanbul HTML directly later.

## Cross-process source coverage contract

`SPARK_E2E_COVERAGE=1` must collect the four runtime domains of the same Desktop E2E run, each with its own report:

- `renderer`: Istanbul source coverage of `packages/ui/src` and `packages/desktop/src/renderer`.
- `main`: source coverage of Electron main and the first-party source bundled into the main graph.
- `host`: source coverage of the Electron utility host and the first-party source bundled into the host graph.
- `cli`: source coverage of the desktop-launched zcode-cli `app-server` and the first-party source bundled into the CLI graph.

The coverage data pipeline is as follows:

```text
WDIO worker/session
  |-- renderer globalThis.__coverage__ ----------> raw/renderer/<worker>.json
  |-- Electron main NODE_V8_COVERAGE + flush ----> raw/main/<pid>.json
  |-- utility host NODE_V8_COVERAGE + flush ----> raw/host/<pid>.json
  `-- CLI app-server NODE_V8_COVERAGE ------------> raw/cli/<pid>.json
                                                      |
                                                      v
                                    source map remap + repo-relative normalize
                                                      |
                       renderer / main / host / cli 独立 Istanbul 标准报告
```

Collection and aggregation must satisfy these rules:

1. workers, sessions and PIDs may only write independent raw files; overwriting another worker's data in the same run is forbidden.
2. Suite aggregation may run only after all workers exit. The renderer uses an Istanbul coverage map union; Node/Electron domains use a V8 raw union mapped back to source by c8. After each worker exits, its Node raw may be trimmed in place to the target runtime domain, keeping only one source map per canonical bundle URL; when a runtime domain has multiple lazy chunks, each distinct bundle must still keep its own map, and a later chunk's only mapping must not be deleted on the grounds that "the domain already has a map".
3. Coverage-specific builds must keep external source maps and must not minify the main, host, preload and CLI bundles; these maps exist only in the E2E build/cache/artifacts and never enter release packages.
4. The Electron main E2E exit path eventually force-kills the process, so `node:v8.takeCoverage()` must be called explicitly before the kill; the host flushes explicitly after resource release, before `process.exit`. CLI coverage mode first requests a normal app-server exit via stdin EOF and uses a longer wait window than release builds; the SIGTERM / `process.exit` path after timeout must also flush actively and leave a V8 background write window before the explicit exit. The CLI coverage preload writes a readiness marker before first-party bundle execution: a marker without raw is a genuine collection gap; an early-exiting process without a marker has not run first-party entry code, is counted separately as pre-entry zero, and must not be misreported as incomplete.
5. Reports only count entries whose source maps attribute to first-party repo code, excluding `node_modules`, tests, fixtures, declaration files and third-party/generated artifacts. main / host map to TypeScript source; CLI-internal workspace packages currently publish no secondary sourcemap, so for those packages the finest-grained source is the `dist/*.js` the CLI bundle map can provide, while the CLI itself and shared packages still map to original source. Once internal package sourcemaps are added, they should converge directly to TypeScript without changing the raw collection contract.
6. The four layer percentages must be shown independently; different runtime domains must not be summed into one total percentage. Shared source may appear in multiple runtime domains separately.
7. If any executed runtime domain produced no raw data, this run's coverage status must be `incomplete`; remaining data must not masquerade as complete coverage.

Each runtime domain outputs these standard artifacts:

- `coverage/<domain>/coverage-final.json`
- `coverage/<domain>/coverage-summary.json`
- `coverage/<domain>/lcov.info`
- `coverage/<domain>/index.html`

## Function execution heatmap contract

Coverage percentages answer "did it execute"; the function heatmap answers "where execution concentrates". The heatmap only consumes the four layers' already-generated `coverage-final.json`; it must not restart the app or change E2E case run semantics.

```text
renderer coverage-final.json ----\
main coverage-final.json ---------+--> 逐文件函数命中聚合 --> 全量平铺 --> coverage/heatmap/
host coverage-final.json ---------+
cli coverage-final.json ----------/
```

The heatmap must satisfy these rules:

1. All source-file leaf nodes of one runtime domain must be laid out at once in a single canvas; one tile represents exactly one file. Directories exist only as part of file paths: they must not be aggregated into tiles, and users must not be required to click through directory levels to compare hotspots.
2. All file tiles must be equal width and height; area encodes no metric. Only brightness represents function hit heat within a file, brighter meaning more frequent execution. All file tiles use one scale per runtime domain; re-normalizing by local directory is not allowed.
3. The default color metric is a file's total function hit count, first processed with a `log1p` log scale for magnitude, then contrast-enhanced after normalization, so a few million-level hotspots don't compress all other files into the same dark color, and all non-zero files don't look equally bright. The report also allows switching to "average hits per function", which dampens the scale effect of large files naturally accumulating more hits.
4. Unhit files use a dedicated zero-hit color and must not be confused with low-frequency but hit code. Beyond color, the exact count, covered-function count and coverage must be shown; conclusions must not rely on visual brightness alone.
5. renderer / main / host / CLI must be switched and color-normalized independently; merging call counts across runtime domains is forbidden. Shared source may appear in multiple domains separately.
6. A tile's hover, keyboard focus or click only updates the selection details and does not change the canvas hierarchy. The details include at least the path, total function hits, covered-function count, and the hottest functions with their source lines.
7. Heat represents the cumulative run intensity of this whole E2E suite, not functional coverage breadth. High heat may come from a single case's loop; low heat may still have verified key states. When splitting by case later, show side by side the number of cases hitting each function and per-case P50/P95/max call counts.
8. The report must be a self-contained static file, not depending on a remote CDN or a running viewer service, so it can be opened directly from a local machine or a CI artifact.

The suite-level `coverage/summary.json` records the four layers' totals, raw file counts, source file counts and collection completeness. The CLI also uses exited Agent PIDs in the runtime log to back-trace readiness/raw PIDs; when any CLI process that entered the first-party entry lacks raw, it records `missingRawProcessCount` and marks that domain incomplete, while pre-entry early exits record `preEntryProcessCount`. In the first phase, coverage is only a diagnostic and trend metric with no pass-rate gate; whether functional state combinations are verified is still judged by the case catalog, the coverage matrix and each case's setup/action/assertion.
