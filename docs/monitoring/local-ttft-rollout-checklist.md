# Local TTFT Rollout and ARMS Acceptance Checklist

Status: in-progress

[Parent contract](ttft-stage-telemetry.md) · [Query and diagnostics contract](local-ttft-queries.md) · [Dashboard template](dashboards/local-ttft.json) · [How to read a Trace](local-ttft-trace-reading.md) · [Platform acceptance evidence](local-ttft-platform-evidence.json) · [Ticket 01](../issues/ttft-stage-telemetry/01-local-send-stage-observability.md) · [Ticket 02](../issues/ttft-stage-telemetry/02-queued-retry-and-failure-diagnostics.md)

This document only covers the deployment actions after "instrumentation is implemented": connecting the data to Beijing ARMS, completing platform acceptance, enabling the gradual rollout, and checking capacity and cost. The instrumentation contract itself is in the parent contract; the query conventions are in the query contract.

**2026-09-15: Stage 0 is complete.** Traces and Metrics of the new service `forge-local-ttft` are queryable in Beijing ARMS; quantiles, waterfall correlation, labels, and diagnostic conventions all checked out. Measured data is in [local-ttft-platform-evidence.json](local-ttft-platform-evidence.json). Local OTLP evidence is in [local-ttft-evidence.json](local-ttft-evidence.json) and [local-ttft-diagnostics-evidence.json](local-ttft-diagnostics-evidence.json). Stages 1~3 are still not done.

## Current State

| Gate | Current state | Who opens it |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Write address | The endpoint is verified writable (the same base receives traces and metrics). The desktop main metrics reader is not created when there is no endpoint (`packages/desktop/src/main/localTtftExporter.ts:46`); the packaged build relies on build-time injection, and that path is unverified | Stage 1 |
| Rollout switch | `rendererActionTrace.localTtftEnabled` defaults to false (`packages/shared/src/rendererActionTrace.ts:21`) | Stage 2: delivered by the server via `/api/v1/client/configs`; a single machine can force it on with an environment variable |
| Platform acceptance | Done: queries, waterfall, labels, and ingestion latency all checked out; console UI visual check and retention/cost not done | Stage 3 |

The rollout switch is independent of the old Renderer/Agent Trace `enabled` and `sampleRatio`; enabling only TTFT does not change the old Trace sampling or parent-child attribution.

## Stage 0: Connect directly from the local machine to real ARMS and complete platform acceptance (done 2026-09-15)

Platform acceptance does not depend on CI or rollout delivery; a local dev direct connection clears the platform items of Ticket 01/02.

- [x] Take the existing endpoint pair used by `forge-cli-agent` (CI variables `SPARK_PACKAGED_AGENT_OTEL_ENDPOINT` / `SPARK_PACKAGED_AGENT_OTEL_HEADERS`). The write secret goes neither into dashboards nor into this repo's docs.
- [x] **Confirm the endpoint is an OTLP base.** The measured base is `/apm/trace/opentelemetry`; both `base + /v1/traces` and `base + /v1/metrics` return 200, while the standalone `/apm/metric/opentelemetry/v1/metrics` is 404 instead. The earlier worry that "a trace segment in the base would send metrics to a nonexistent URL" does not hold; the concatenation at `packages/desktop/src/main/localTtftExporter.ts:31` works.
- [x] Confirm the backend accepts the metrics signal at the same endpoint. **Conclusion: it does**, so there is no need to add a separate metrics endpoint injection channel for desktop main (the injection whitelist `packages/desktop/src/main/desktopRuntimeEnv.ts:216` stays as is).
- [x] Produce controlled samples with real runs. Actually used two real E2Es (`conversation-session-ttft-stages` run twice, 3/3 passing each time; `conversation-session-ttft-diagnostics` 6/6 passing), 12 sends in total; the exporter was set to the production shape with only the base endpoint, without setting `OTEL_EXPORTER_OTLP_METRICS_ENDPOINT` separately. All 85 forwards returned 200, no failures.
- [x] Trace acceptance: `service.name = forge-local-ttft` is queryable (previously 0); `observation_id` with hyphens removed indeed equals the traceID; a single send has 62 spans, the root 701.70ms reconciles with the union of the six main stages at 701.69ms, confirming `unattributed_ms=0`; `local_ttft.checkpoint`, `.start`, and `.first_text` belong to the same Trace as the root; the `.started` point records a duration of 0.
- [x] Check the actual metric series names: **no unit suffix is appended**; the `forge_local_ttft_*` default names in the query contract hold.
- [x] Run total P50/P95, stage P95, preparation sub-stage P95, and the matching `_count`; the DELTA + `sum_over_time` conventions hold. Stage sample count 18 = 3 sends × 6 stages, not inflated by attempts.
- [x] Diagnostic conventions (Ticket 02): `records` are complete by kind (start 16 / first_output 12 / first_text 12 / excluded 4 / checkpoint 442); `excluded` distinguishes cancelled / failed / guided; `attempt` distinguishes failed retries from first output by role+outcome; `no_output.wait` records cancelled and failed; `preparation` covers context / hooks / persistence / mcp / tools / request_assembly / user_confirmation / retry_wait.
- [x] Labels are controlled low-cardinality (app_version, os, provider, model, quality, send_mode, visibility, stage, role, outcome, kind); no correlation IDs were found leaking into metric labels.
- [x] Record the ingestion-visible latency: polling started the moment the second run ended, and both Trace and Metric hit on the first poll (upper bound <5s). This is the upper bound of "visible by end of run", not per-record exact latency.
- [x] Write the results back to the platform acceptance items of Ticket 01 and Ticket 02, recording local tests and platform acceptance separately.
- [ ] **Still not done**: visually confirm waterfall rendering and navigation in the ARMS/Trace Explorer console UI. This round verified data integrity entirely through read-only APIs; the UI confirmation requires console login.

Acceptance details and all query return values are in [local-ttft-platform-evidence.json](local-ttft-platform-evidence.json).

Side effect: this round wrote controlled samples of 12 sends into the production telemetry store; they can be identified and excluded by `provider="e2e-deepseek"` and `model="deepseek-v4-flash"`, two labels that never appear in real user samples.

## Stage 1: Ship the write configuration in the packaged build

Requires CI variable permissions (release/CI owner).

- [ ] Confirm the CI variables are available on the target build. `resolveBuildPackagedAgentTelemetryEnv` (`packages/desktop/tsup.config.ts:84`) requires endpoint and headers to appear as a pair and production to be HTTPS; missing them on a release branch/tag fails the build directly. Once the variables are in place, desktop main automatically gets the metrics exporter; **no new build configuration is needed**.
- [ ] Produce a dev/preview package and verify once by launching from Finder / the Start menu. An installed-package launch has no shell environment variables; the Agent has historically fallen silently into Noop because of this, see the comment at `packages/desktop/src/main/desktopRuntimeEnv.ts:213`. This is the only write path Stage 0 did not cover: Stage 0 used runtime env injection.
- [x] ~~If Stage 0 finds that metrics need a separate endpoint, finish the injection channel change before packaging.~~ Stage 0 confirmed the same base receives metrics; no change needed.

## Stage 2: Enable the gradual rollout

- [ ] The server `GET /api/v1/client/configs` returns `data.configs.rendererActionTrace.localTtftEnabled = true` (parsing at `packages/desktop/src/main/rendererActionTraceRollout.ts:53`). The request carries `app_version` and `platform`, so the audience can be targeted by version/platform.
- [ ] Start with a small audience. Inside the rollout, collection is bounded full-volume with no active sampling; first observe volume per Stage 3, then expand.
- [ ] For internal verification, force it on per machine with `SPARK_LOCAL_TTFT_ENABLED=1` (`packages/desktop/src/main/rendererActionTraceIpc.ts:123`), without touching the online configuration.
- [ ] Confirm that after enabling the rollout, the counting conventions of old business completion, RUM TTFT, and the send funnel have not changed.

## Stage 3: Capacity, Cost, and Retention

The gate before expanding the rollout; everything must be verified on ARMS, and the estimates in docs cannot substitute.

- [ ] Series volume: 10 Histograms + 2 Counters, 15 explicit buckets + `+Inf` + sum/count, a theoretical ceiling of about 46,592 series per same resource group. Also check the backend resource-label mapping and whether overflow series are produced.
- [ ] Cardinality has not hit the cap: 256 per instrument, at most 16 provider/model groups (`packages/desktop/src/main/localTtftExporter.ts:71`). Hitting the cap folds values into `other`, which loses discrimination.
- [ ] `forge.local_ttft.dropped` is 0 in production; non-zero means queue or capacity boundaries need adjustment, distinguishing by reason between full queue, dedup capacity, transfer timeout, and truncation.
- [ ] Retention meets the target: 7 days for detail, ≥30 days for aggregates, with an actual cost estimate. This item is marked in the parent contract as a deployment condition to verify.

## Stage 4: Land the Dashboard

- [ ] Import [dashboards/local-ttft.json](dashboards/local-ttft.json), replacing the `total_metric` / `stage_metric` variables with the real metric names verified in Stage 0.
- [ ] The default experience view carries `quality="complete"` and `visibility="foreground"`; `missing`, `clock_invalid`, and the observation series only go into the diagnostics view. The observation series labels are the state observed at that stage and do not mean the message stayed foreground to the end; mixing them in would pollute the default distribution.
- [ ] Every quantile chart is paired with a `_count` of the same filters and same time window. Do not add P95s, and do not derive stages by subtracting model P95 from total P95.

## Local Reproduction Entry

Without real ARMS, local exporter verification goes through [the query contract's local reproduction](local-ttft-queries.md#本地复现): first start `packages/desktop/scripts/ttft-otlp-receiver.mjs` (listens only on localhost:14318), then run the two candidate cases `conversation-session-ttft-stages` / `conversation-session-ttft-diagnostics`. This path only proves the final OTLP exporter contract; it is not platform acceptance.

## Not in This Checklist

- TTFT collection for desktop remote workspaces, phone, and Web remote control (parent contract Out of Scope).
- The CLI full unit-test failures recorded in Ticket 01 (442 files passing / 76 files failing; failures not individually attributed, and the affected gateway stale scenarios also fail at the starting HEAD). It does not block platform acceptance, but should be accounted for separately before claiming overall completion.
- Windows / Linux real-machine and phone remote-control E2E run evidence.
