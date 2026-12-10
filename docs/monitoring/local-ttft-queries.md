# Local TTFT Queries and Acceptance

Status: in-progress

[Parent contract](ttft-stage-telemetry.md) · [Grafana dashboard template](dashboards/local-ttft.json) · [How to read a trace](local-ttft-trace-reading.md) · [Rollout checklist](local-ttft-rollout-checklist.md)

Local OTLP data validation and ARMS platform acceptance are recorded separately. The Beijing ARMS project can query existing zcode-cli-agent / zcode-desktop-renderer Traces and custom Metrics. On 2026-09-15, platform acceptance of the new service `zcode-local-ttft` was completed: Trace and Metric ingestion, quantile queries, waterfall correlation and diagnostic semantics all verified, see the [platform acceptance evidence](local-ttft-platform-evidence.json). Still outstanding: console UI waterfall visual confirmation, packaged-build compile-injection write path, 7-day Trace / 30-day Metric retention and actual cost.

## Integration

Reuse `OTEL_EXPORTER_OTLP_ENDPOINT` and each signal's endpoint/headers; do not put write keys into dashboards. Rollout is controlled by the existing client configs' `rendererActionTrace.localTtftEnabled` boolean, default false; old Traces' enabled/sampleRatio do not decide the new TTFT sampling. Local app diagnostics can set `SPARK_LOCAL_TTFT_ENABLED=1`; old Renderer/Agent Trace sampling is unchanged.

Dedicated Metrics: `zcode.local_ttft.duration`, `zcode.local_ttft.stage.duration`, `zcode.local_ttft.first_text.duration`, all millisecond Histograms, OTLP using DELTA temporality. Main sample labels are provider, model, quality, app_version, os; the stage Histogram adds a fixed stage. Each exporter keeps at most 16 provider/model combinations, the rest folded into other; each instrument's aggregation cardinality cap is 256. High-cardinality correlation only goes into Traces. The default experience dashboard selects quality=complete; missing/clock_invalid can be queried separately and must not be mixed into the complete-stage distribution. quality semantics: clock_invalid only means a clock anomaly was detected (negative interval, sleep pause, wall-clock drift out of bounds); missing or expired calibration only causes cross-process stage absence, recorded as missing, while same-process stages and total TTFT stay reliable.

ARMS's built-in business metrics and the dedicated OTel Histograms differ in storage/aggregation semantics; the built-in Gauge query formulas cannot be applied. [ARMS metrics documentation](https://www.alibabacloud.com/help/en/arms/application-monitoring/developer-reference/application-monitoring-metrics)

## PromQL Templates

After importing the dashboard, first verify the actual OTel → Prometheus names on the target Prometheus data source. The Beijing tenant's OTel Metric mapping does not add unit suffixes (e.g. `zcode.agent.step.duration` with unit=s maps to `zcode_agent_step_duration`), so the templates default to `zcode_local_ttft_duration`. Verified against real new samples on 2026-09-15: the new metrics also carry no unit suffix, so the default names hold; when switching tenants or Collectors, adjust the actual names via `total_metric`/`stage_metric`.

```promql
histogram_quantile(0.50, sum by (le) (
  sum_over_time(zcode_local_ttft_duration_bucket{quality="complete"}[5m])
))
histogram_quantile(0.95, sum by (le, stage) (
  sum_over_time(zcode_local_ttft_stage_duration_bucket{quality="complete"}[5m])
))
sum by (stage) (
  sum_over_time(zcode_local_ttft_stage_duration_count{quality="complete"}[1h])
)
```

This exporter outputs DELTA Histograms. The current ARMS custom time-series store keeps each reported interval value; the same existing count series has been observed as 2 → 1 → 1; the dashboard uses `sum_over_time` to accumulate interval samples. Do not treat these interval values as cumulative Counters and then apply rate/increase. If another Collector that converts to cumulative Counters is adopted, switch to rate/increase and re-accept.

SLS's SQL entry can execute the same PromQL:

```sql
* | select promql_query('histogram_quantile(0.95, sum by (le,stage) (sum_over_time(zcode_local_ttft_stage_duration_bucket{quality="complete"}[5m])))') from metrics limit 20
```

Verified that this SQL+PromQL entry can query the existing `zcode_agent_step_duration_bucket`; this is not equivalent to the new TTFT being ingested. [SLS time-series query syntax](https://help.aliyun.com/en/sls/time-metric-data-query-and-analysis-syntax)

Overall P95 changes the first query's 0.50 to 0.95; stage P50 changes the second to 0.50. Every quantile chart is paired with a same-range count. Histogram quantiles are in-bucket interpolation, with error related to adjacent bucket widths; they are not exact raw-sample quantiles; do not add P95s or subtract P95s of different Histograms. [Prometheus histogram_quantile](https://prometheus.io/docs/prometheus/latest/querying/functions/#histogram_quantile)

Bucket boundaries (ms): 1, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000, 300000, and +Inf. Invalid intervals are omitted with a quality marker, not zero-filled. `zcode.local_ttft.records` observes start, first_output, first_text, no_text, excluded; `zcode.local_ttft.dropped` distinguishes Renderer capacity, Main queue_full, invalid, oversized, trace_export.

## Single-Message Waterfall

Field units, span naming and item-by-item reading are in [How to read a trace](local-ttft-trace-reading.md).

Trace service.name is `zcode-local-ttft`. Filter precisely by `observation_id` to get one send; its hyphen-stripped value is the trace ID. The root `local_ttft`'s start/end use the same Renderer monotonic clock. The six child spans keep their original intervals; ACK latency is not mixed into the main stages. `command_id`/`input_id`/`query_id`, runtime `turn_id`, `product_turn_id`, `logical_call_id` and `request_id` are only for Trace correlation; `cli_instance_id` distinguishes processes. `local_ttft.start`, `local_ttft.first_text` and `local_ttft.no_text` are independent checkpoints of the same Trace and do not add main TTFT samples.

Clock calibration returns CLI send/receive monotonic epoch times through the existing command query RPC, giving offset/error against the Renderer round-trip interval. Max allowed error 10 ms, validity 60 seconds; sends do not wait for calibration, and expiry or absence is explicitly marked. Besides refreshing with the transport handshake, calibration is also re-probed when the Renderer receives a CLI checkpoint or actual content frame with calibration expired, ensuring queued or slow sends have valid calibration before first output; the same in-flight probe is not duplicated. Valid cross-process stages reconcile by interval; missing stages are not disguised as executed. Model requests keep only overall boundaries; internal service network, queueing and inference splits are not guessed.

## Local Reproduction

The TTFT E2E worker automatically starts an isolated OTLP receiver before launching Electron, listening on a random loopback port and keeping at most 512 batches; the current worker's App/Host/CLI inherit that export and the local diagnostic switch, and on exit close the receiver and restore the environment. Cases read the same address and do not depend on a pre-running fixed-port service. Run command:

```sh
SPARK_E2E_MANUAL_REVIEW=1 \
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json,packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-ttft-stages.json \
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/telemetry/conversation-session-ttft-stages.test.ts'
```

Manual diagnostics can still run `node packages/desktop/scripts/ttft-otlp-receiver.mjs` alone, default listening on localhost:14318, then set `SPARK_LOCAL_TTFT_ENABLED=1` and `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:14318` for a manually started app.

This candidate case drives the real Composer and asserts the last received protobuf Trace/Metric. The second scenario injects 250ms command latency and 7s ACK latency at the only public transport seam; the model fixture does 250ms first thinking and 8s first body, checking that root arrives before ACK/terminal and that known-latency attribution is correct. The fault seam only takes effect in E2E builds and generates no fabricated facts.

## Current Platform Location

- region：`cn-beijing`
- project：`arms-project-placeholder`
- Trace：`logstore-tracing`
- Metric：`metricstore-apm-metrics-custom`
- Platform acceptance completed 2026-09-15: the new service `zcode-local-ttft`'s Traces and Metrics are ingested and queryable, metric names carry no unit suffix (this doc's default names hold), DELTA + `sum_over_time` semantics hold, `observation_id` minus hyphens equals traceID, and the six-stage union of a single send reconciles with the root duration. Measurements in the [platform acceptance evidence](local-ttft-platform-evidence.json); deployment and remaining steps in the [rollout checklist](local-ttft-rollout-checklist.md). Console UI waterfall visual check, retention and cost are still unverified.
- The [local real-export evidence](local-ttft-evidence.json) keeps 3 sends, 6 stages, 8 Histograms' count/bucket estimates and measured errors.

## Ticket 02: Queueing, Preparation, Retry and Unclosed

[Implementation and acceptance](../issues/ttft-stage-telemetry/02-queued-retry-and-failure-diagnostics.md). Reuse the same `observation_id` and OTLP export; `command_id/input_id` point at the original accepted input, and queue edit/send-now are not swapped for operation commands. A confirmation dialog's retry only rebinds already-rejected commands, keeping the first submission clock and observation ID. Immediate guidance is classified `guided`, recording no independent success TTFT.

### Statistical Units

| Metric                                              | What one sample represents                                                      |
| --------------------------------------------------- | ------------------------------------------------------------------------------ |
| `zcode.local_ttft.duration`                         | one successful first output, including queueing and user-confirmation waits        |
| `zcode.local_ttft.execution.duration`               | from execution start to actual first output; produced only when cross-process alignment is reliable |
| `zcode.local_ttft.system.duration`                  | the same message's total TTFT minus identified confirmation waits, not derived by subtracting quantiles |
| `zcode.local_ttft.stage.duration`                   | one main stage of a successful input; each stage lands only once after complete-quality confirmation |
| `zcode.local_ttft.preparation.duration`             | one preparation/confirmation/retry wait interval before a successful input's first output; repeated executions counted separately |
| `zcode.local_ttft.stage.observation.duration`       | one completed main stage without waiting for root close-out; includes inputs that end with no output |
| `zcode.local_ttft.preparation.observation.duration` | one completed preparation/confirmation/retry wait interval without waiting for root close-out |
| `zcode.local_ttft.attempt.duration`                 | one physical attempt before first output, ending at failure, completion or first output; role distinguishes response/preparation |
| `zcode.local_ttft.no_output.wait`                   | the waited time before first output for explicitly failed/cancelled/rejected/interrupted inputs |
| `zcode.local_ttft.records`                          | one deduped lifecycle record; total input count is read from kind=start; all kinds must not be summed as message count |

`send_mode=idle|queued|guided`; `visibility=foreground|background|background_returned`. The default experience must add `visibility="foreground",quality="complete"`; background, returned-to-foreground, unreliable clock and missing stages are viewed in diagnostic views. **The observation series' labels are the state at the time that stage was observed**; they do not mean the message stayed foreground to the end, and cannot replace the default-experience distribution. The main TTFT samples at first output and is not rewritten or duplicated for late stages; stages completed later may enter the complete-stage distribution, and Trace checkpoints show the updated quality.

Every quantile chart also shows the `_count` of the same filter/time window. Preparation intervals and model attempts are interval observation units; their counts must not be read as user-input counts, and parallel interval durations must not be summed as main-stage wall-clock time. The DELTA time-series semantics verified by 01's tenant are still used with `sum_over_time`.

```promql
# Continuous foreground: compare total P95 and sample counts by idle/queued
histogram_quantile(0.95, sum by (le,send_mode) (sum_over_time(zcode_local_ttft_duration_bucket{quality="complete",visibility="foreground"}[5m])))
sum by (send_mode) (sum_over_time(zcode_local_ttft_duration_count{quality="complete",visibility="foreground"}[5m]))
# Preparation sub-stage P95 and interval counts
histogram_quantile(0.95, sum by (le,stage) (sum_over_time(zcode_local_ttft_preparation_duration_bucket{quality="complete",visibility="foreground"}[5m])))
sum by (stage) (sum_over_time(zcode_local_ttft_preparation_duration_count{quality="complete",visibility="foreground"}[5m]))
# attempt outcomes and counts; response only, no compact mixed in
sum by (outcome) (sum_over_time(zcode_local_ttft_attempt_duration_count{role="response"}[1h]))
# Count of explicit failures/cancels/rejections/interruptions before first output, as a share of all observed inputs
sum by (outcome) (sum_over_time(zcode_local_ttft_records{kind="excluded",outcome=~"failed|cancelled|rejected|interrupted"}[1h]))
sum by (outcome) (sum_over_time(zcode_local_ttft_records{kind="excluded",outcome=~"failed|cancelled|rejected|interrupted"}[1h])) / scalar(sum(sum_over_time(zcode_local_ttft_records{kind="start"}[1h])))
```

The denominator includes unclosed inputs, and window truncation makes start/end sets inconsistent; the precise outcome ratio of a message batch should be computed after correlating by the Trace's observation_id. The window difference of `start - terminal` must not be interpreted as a timeout rate.

### Waterfall and Unclosed

- `local_ttft.start` is emitted at submission; `local_ttft.checkpoint` is exported on fact changes and can be queried before the root ends. `local_ttft.<main stage>`, `local_ttft.prepare.<sub-stage>`, `local_ttft.attempt`, `local_ttft.retry_wait` and `local_ttft.user_confirmation` use stable Span identities, and each completed interval is exported only once.
- `.started` is a point record of stage start, `detail_outcome=unclosed`, not a zero-duration successful stage. A missing end keeps the interval open; a Trace with only start/partial stages may still be running or may have lost its terminal state.
- `unattributed_ms` reconciles with the **union** of all reliable known intervals within the first-output boundary; parallelism is only covered once, missing stages are not zero-filled, and the difference is not attributed to network or model. `missing_stages`, `truncated`, `clock_source` and `clock_error_ms` help distinguish missing, truncated and unreliable alignment.
- With no explicit outcome, the 5-minute observation cleanup leaves only `unclosed`; explicit runtime unavailable/exit records `interrupted`. Force-kill does not promise zero loss and does not fabricate terminal/stages. Errors or exits after first output do not reverse the main TTFT.
- Querying unclosed requires correlating start with first_output/explicit excluded outcomes by observation_id in the Trace; a missing root cannot be judged failed/timeout from the query window alone. When retention is insufficient or the query window does not cover the first submission, window truncation must be marked separately.

### Clocks, Resources and Compatibility

The Renderer click total clock and CLI stages are each monotonic clocks; alignment is still RTT/2 ≤10ms with a 60-second calibration validity, and after expiry re-calibration is triggered by checkpoints/content frames. A monotonic-vs-wall-clock accumulated difference over 100ms, or a sampled pause over 5 seconds, marks unreliable; same-process stages already reliably completed and exported before that remain independently queryable. Renderer state is sampled from actual window focus/blur/visibility, at most 32 changes, still sampled in background. When the platform cannot precisely distinguish sleep from debug pause, only a timing anomaly is marked, without guessing the cause.

At most 64 fine intervals and 6 main stages per message; Renderer/CLI each keep at most 128 in-flight observations, and the CLI keeps another 128 completed facts for frame distribution; the Renderer buffers 128 entries, 32 per batch; the Main queue holds 32 batches of 256KiB each, with a 3-second network timeout. Export dedupes whole groups by observation identity: at most 1024 observations, 512 fact identities each; retransmission outside the 5-minute window is explicitly dropped, without evicting per key and reproducing main samples. `dropped` distinguishes queue-full, window/dedup capacity, transport timeout, truncation, etc. Rollout does not depend on the old 10% sampling; the resource drops above may still lose data, and zero loss cannot be claimed.

Each exporter keeps at most 16 controlled provider/model groups, the rest folded into other; each Histogram/Counter's aggregation combination cap is 256. With 10 Histograms and 2 Counters, 15 explicit buckets plus +Inf, and sum/count, the theoretical cap is about 46,592 series per resource group; backend resource-label mapping and overflow series also need checking. Correlation IDs, requestIds, workspaces, paths and users do not enter metric labels; actual sample cardinality is in the run evidence. Before widening rollout, capacity, cost and 7-day detail/30-day aggregate retention must still be verified in ARMS.

Fine-grained notifications are exposed only in local desktop-continuous attachment; remote identity, remoteSessionId and web-remote-replayable have no local TTFT. The new fields do not change business commands and content without ttft context; CLI/Renderer use the same packaged version's strict telemetry schema; old business events, RUM and accepted-input FIFO are unchanged.

### Re-Verification

Swap the spec and case-local fixture in the command above to `conversation-session-ttft-diagnostics`; the same `ttft-otlp-receiver.mjs` is still reused. Candidates include a real user-config Hook (300ms), HTTP 503→success replay, HTTP400, queue/confirm/guide and real window minimize/restore. The performance file is this run's `ttft-diagnostics-performance.json`, representing only observed values during the test, not an A/B overhead conclusion of rollout off/on. The macOS controlled-process test uses real SIGSTOP/SIGCONT/SIGKILL; Windows skips signal tests and needs separate platform evidence.

2026-09-15 platform acceptance: `conversation-session-ttft-stages` (2 runs, 3/3 each) and `conversation-session-ttft-diagnostics` (6/6) - 12 sends' samples in total written into Beijing ARMS and all queryable. `records` complete by kind, `excluded` distinguishes cancelled/failed/guided, `attempt` distinguishes failed retries from first output by role+outcome, `no_output.wait` and all 8 `preparation` sub-stages have samples, and the default-experience filter (`quality="complete",visibility="foreground"`) returns 4 idle and 1 queued. Detail and aggregate are queryable right at run end (upper bound <5s). All returned values are in the [platform acceptance evidence](local-ttft-platform-evidence.json). Console UI waterfall visual check, retention and cost config are still unverified.
