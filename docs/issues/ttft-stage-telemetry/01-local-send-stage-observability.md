# 01 - TTFT stage metrics and waterfall for plain sends

**What to build:** with a desktop local workspace continuously in the foreground, sending while idle, and no retries, performance analysts can view the full main-stage durations from send click to first valid output, P50/P95, and a per-message waterfall. Body, thinking, and tool calls arriving first all close out correctly, and the first-body duration is recorded separately. This ticket spans real sends, cross-process correlation, stage collection, final OTLP export, queries, and E2E, and can be independently demoed and accepted when done.

**Blocked by:** None — can start immediately.

**Status:** in-progress

**Parent:** [Desktop local message TTFT staged telemetry](../../monitoring/ttft-stage-telemetry.md)

## Acceptance criteria

- [x] This ticket's supported sample is explicit: desktop local, continuous foreground, idle send, no retry. Paths not yet supported such as queued, immediate guidance, failed, and canceled have clear classification and bounded cleanup, never passing existing output or partial data off as plain success samples; their full diagnostics are filled in by ticket 02.
- [x] A real click send or Enter submit establishes a stable observation correlation after passing the gate, spanning Renderer, the window Local Host, the CLI, and the actual session content return. The shared protocol uses strict types and runtime validation, keeping old call compatibility; the Host adds no second business queue, and Main carries no task business state.
- [x] The observation correlation of one send can locate command/input/query, turn, and model request; output earlier than the ACK is still attributed correctly, and legal out-of-order and duplicates never cause duplicate main TTFT or duplicate Metrics. Independent sessions, workspaces, and process instances never cross wires.
- [x] All six main stages are fully recorded: Renderer send preparation, command passing and CLI acceptance, waiting for execution, execution and request preparation, model request, first output return. The wait from the CLI receiving the command to getting the admission gate must not be missed; the ACK round trip and execution may be parallel and are not double-counted.
- [x] Request preparation is recorded as one complete main stage first; its internal hooks, persistence, compression, MCP, and other fine attribution are expanded by ticket 02. This ticket's main stage must not lose preparation duration because sub-stages are not yet expanded, nor mistake an internal compression model request for the main response's first output.
- [x] First output comes from the initiating Renderer's actual content receipt, accepting non-empty displayable body, thinking, or tool calls, and records first_output_kind; empty block/start, heartbeats, status notices, and side-channel telemetry notices never trigger first output. Old turns and subtask side-channel content do not preempt this input's first response.
- [x] First output arriving completes the main TTFT and enters async export, without waiting for the whole turn's terminal; first body keeps being observed lightly, a late body reports its duration separately, no body at end gets its own status, and later errors do not reverse an established first-output result.
- [x] End to end uses the initiating Renderer's single clock, and each process uses a monotonic clock internally. Cross-process alignment error has measured results and an executable threshold, letting short stages distinguish tens of milliseconds; invalid or unreliable intervals must not be clamped to zero and passed off as valid values.
- [x] The Trace keeps real stage intervals and causal relationships, with main stages reconciled against the actual timeline; overlaps are not double-added, missing and unattributed intervals are visible, and unexecuted stages are not zero-filled. Model-service internal network, queuing, and inference get no unsupported splits.
- [x] The same stage facts generate dedicated OTel Metrics and Traces, reusing the existing OTLP export facilities. The main TTFT takes one send as the statistical unit; duplicate records of a model attempt or stage must not inflate the message sample count.
- [x] Dedicated millisecond Histogram buckets are configured for short stages; queries show the sample count and bucket precision, and provide total TTFT and each main stage's P50/P95. Never add quantiles or derive a stage by subtracting model P95 from total P95.
- [x] Basic ARMS queries and dashboard config are provided, filterable by stage, model/provider, app version, and OS with controlled combinations, and a single-message waterfall viewable by correlation ID. High-cardinality message, trace, or workspace identifiers never enter Metric labels.
- [x] The gray-scale enablement decision is consistent across the chain; bounded TTFT details of the enabled population are not actively sampled, never relying on the old CLI 10% Trace or independent Renderer sampling. When disabled, no new collection starts; old Agent Trace parent-child attribution or sampling scope is unchanged.
- [x] Stage records, memory, and export queues are bounded; export timeout, rejection, or a full queue never blocks user sends and output, with drops and truncation observable. No per-token network reporting, and no body, file content, raw paths, credentials, or request Header/Body is collected.
- [x] Desktop still goes through desktop-continuous, and remote workspaces, mobile/Web, historical hydration, replayable restore, and automatic tasks generate no local user TTFT; old business events, RUM TTFT, and the send funnel keep their semantics and counts.
- [x] Write the "real desktop Composer send → final OTLP receiver decoded result" E2E first, then implement the chain. Reuse the existing conversation replay and OTLP HTTP receiver organization, checking the final Trace/Metric rather than only verifying internal function calls.
- [x] E2E covers body, thinking, and tool arriving first, empty start events, late first body, first output earlier than ACK, and attribution after injecting known delays into main stages; lower-level tests only supplement clock, dedup, and protocol boundaries that are hard to reproduce stably.
- [x] Validate ARMS basic quantiles and single-message correlation display with controlled samples, saving real-run or test-export evidence; platform acceptance and local tests are recorded separately. Completed 2026-09-15: the new service is ingested, total P50/stage P95 queryable, `observation_id` minus hyphens equals the traceID, and one message's 62-span six-stage union reconciles with the root duration. Evidence in [platform-evidence](../../monitoring/local-ttft-platform-evidence.json). Console waterfall visual confirmation is still undone.
- [ ] Complete the related E2E/unit tests, typecheck, lint, and architecture gates, leaving notes on the stage contract, clock error, bucketing, and data volume caps. If small-scope pre-refactoring is needed, finish it before wiring while keeping current behavior, without starting a broad refactor task.

## Scope handoff

The main chain's protocol, correlation, timing quality, export, and final exit test capability form reusable boundaries inside this ticket. [Ticket 02](02-queued-retry-and-failure-diagnostics.md) expands the preparation sub-stages on the same contract, supports queued retries and exception scenarios, and completes the full diagnostic dashboard and gray-scale launch acceptance.

Together the two implement the parent spec; this ticket's narrow scenario support does not mean the whole requirement is done, and it does not expand to desktop remote or mobile remote control.

## Implementation and verification (2026-09-14)

Local implementation and query config are done; platform final acceptance and full CLI verification are not, so it stays in-progress.

- [Stage contract and queries](../../monitoring/local-ttft-queries.md), [dashboard config](../../monitoring/dashboards/local-ttft.json), [final OTLP evidence](../../monitoring/local-ttft-evidence.json).
- Real desktop E2E 3/3 pass: body, thinking, tool arriving first; empty start; late body; content earlier than ACK; known-delay attribution of command and model. Main TTFT and the six-stage Histogram each have 3 samples, with no per-attempt inflation.
- Final run clock error upper bound 3.125 ms, under the 10 ms threshold. Normal body, thinking, and tool all three are quality=complete; unfocused runs are not mixed into success samples.
- Root full unit tests pass 1707 files, 14,991 items pass, 14 skipped; root typecheck, E2E typecheck, lint, and the architecture gate pass.
- CLI full direct Vitest: 442 files pass, 76 files fail; 5,872 items pass, 187 fail. The default turbo entry is missing in this environment. CLI full pass cannot be claimed; the failures are not attributed item by item. The affected gateway's stale scenario this time also fails on the kickoff HEAD, reproduced via isolated source loading; oversize passes standalone (2.91 s) and once hit the 5-second test budget in the full run.
- An extra Desktop whole-project tsc found existing rootDir/global declaration and similar errors; the new exporter passes standalone strict typecheck.
- The current ARMS Beijing project can read-only query the existing Spark Trace/Metric, with SLS SQL+PromQL queries verified. New service samples are still 0, and this machine has no target OTLP write endpoint/headers configured; new-sample ingestion, real waterfall jumps, and platform retention policy are unverified.
- The tests are still manual-review/pending candidates, not self-promoted or added to the Docker suite; this round has no Windows/Linux real-machine or mobile remote-control E2E run evidence.

## Platform acceptance (2026-09-15)

The previous record's "new service samples are 0" is superseded: after the access value was taken from CI variables, two `conversation-session-ttft-stages` runs (each 3/3 pass) wrote samples into Beijing ARMS, all queryable.

- Access point shape: base `/apm/trace/opentelemetry` accepts both `/v1/traces` and `/v1/metrics` (both 200), while a standalone metric base is 404. Desktop main needs no new metrics endpoint injection channel.
- Metric names carry no unit suffix, so the query contract's default names hold; the DELTA + `sum_over_time` semantics hold. Total P50 1500ms, all six stage P95s present, stage sample count 18 = 3 sends x 6 stages (no attempt inflation).
- Single-message waterfall: `observation_id` minus hyphens equals the traceID; 62 spans, root 701.70ms reconciling with the six-stage union 701.69ms, `unattributed_ms=0` and `clock_error_ms=5.02` both within contract.
- Details and aggregates are queryable at run end (first poll hits, upper bound <5s), not per-item precise measurement.
- Not done: console waterfall visual confirmation, packaged-build compile-injection write path, retention period, and cost. The CLI full unit-test failures and Windows/Linux real-machine evidence stay as recorded above.

Details in the [rollout checklist](../../monitoring/local-ttft-rollout-checklist.md) and [platform acceptance evidence](../../monitoring/local-ttft-platform-evidence.json).

## Standards

The telemetry anomaly isolation and the invalid Metrics URL startup-failure risk found in spec review are fixed; the diagnostic callback is also isolated. The Metrics standalone Header/endpoint entered the existing private capture and tool env cleaning lists, and credentials are not passed to tools.

## Spec

Fixed the execution preparation boundary being late, full tool events missed in recognition, unknown turn ID completion rejected, terminal cleaned too early, recovery samples misclassified, and failures mislabeled retry. The execution entry monotonic time via raw TurnStarted is consumed only by the new TTFT, not extending the old strict telemetry fact. Platform and full CLI unfinished items stay as recorded above.

- An extra coverage audit failed: the existing D19/I74/I75 automation references, statistics, and generation-decision docs are stale; this round's pending fixture metadata is 0 rejected, and the dedicated fixture check passes. Unrelated case statistics or decision docs were not rewritten in this task.

The calibrated workspace isolation regression is fixed: clock-only requests no longer occupy the Host business query workspace binding, and session command queries are rejected at the protocol layer.
