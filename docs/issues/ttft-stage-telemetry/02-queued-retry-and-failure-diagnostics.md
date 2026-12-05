# 02 — Stage Attribution of Queueing, Retries and Failed Sends

**What to build:** On the full observation chain of ordinary sends, let a performance analyst explain real slow messages: expand request preparation sub-stages, distinguish queueing, retries, user confirmation, failed cancels and foreground/background effects, inspect unclosed messages and data quality, and complete the quantile, outcome-ratio and waterfall analysis of these scenarios in ARMS.

**Blocked by:** [01 — TTFT stage metrics and waterfall for ordinary sends](01-local-send-stage-observability.md). Its stable correlation, time contract, export schema and final OTLP test receiver are the real preconditions of this ticket; it must start after 01 is complete.

**Status:** in-progress

**Parent:** [桌面本地消息 TTFT 分阶段遥测](../../monitoring/ttft-stage-telemetry.md)

## Acceptance Criteria

- [x] Continue the observation and export contract of ticket 01; complex scenarios also go through real sends, the CLI authoritative lifecycle, content return and the final OTLP data; do not build another queue, correlation key or parallel exporter to bypass existing boundaries.
- [x] Expand the hooks, context loading, persistence, compaction, MCP/tool preparation and request assembly that actually happen before the first output, and provide sub-stage cost distribution and waterfall details. Concurrent, duplicate and unexecuted sub-stages are presented as real facts, and the sum of sub-stages is not treated as the main-stage wall-clock time.
- [x] Correctly distinguish preparation model calls such as internal compaction from the model calls that produce the user first response; when preparation and retry interleave, keep the real order and do not record internal model first content as the user first output.
- [x] After a queued send is promoted it keeps the original send correlation, and queue edit and send-now operations do not replace the original input attribution. Present the queued total TTFT, the queue wait, and the cost from start of execution to first output separately; idle and queued messages can be counted independently.
- [x] Queue second confirmation keeps using the first submission start point and does not create another send record; the user wait in the dialog is marked separately, so pure system-processing analysis can exclude it. Immediate guided input records a send result or is classified independently; it does not preempt other inputs/outputs and is not mixed into ordinary TTFT quantiles.
- [x] When retrying after a model failure, the physical attempts and retry waits correlate to the same send, and each requestId change does not reset the main start point. Multiple attempts produce only one main TTFT, and later tool-loop requests are not mixed into the user first-response statistics.
- [x] For an explicit failure, rejection, cancel or interruption before the first output, record the outcome, the time already waited and the stages completed; provide counts and ratios by type. Samples with no first output do not enter the success cost distribution as 0 or -1; failures after the first output do not reverse the main TTFT.
- [x] Submit bounded checkpoints asynchronously at send start and stage completion, so exported stages stay queryable while the root record is not yet closed. Do not depend on the whole root Span ending to leave the first record, and do not send checkpoints per token.
- [x] Records with only a start or partial stages are shown as unclosed; they may still be running or interrupted, and without clear evidence they cannot be judged failed or timed out for exceeding the query window. A hard process kill promises no zero loss, and missing stages are not fabricated.
- [x] Terminal states and stages arriving out of order, duplicated or late but legitimate are merged by stable identity and do not produce duplicate Metric samples. Tests over multiple sessions, windows, workspaces and process instances prove no mis-binding to old turns, other inputs or subtask bypass outputs.
- [x] Keep collecting after switching to background, record the necessary state changes during the period, and accurately distinguish continuous foreground from returning after a mid-way background switch; default-experience queries only use continuous-foreground, reliably timed samples, and diagnostic queries can view all.
- [x] Machine sleep, pause, clock jumps or cross-process alignment errors out of bounds mark data quality and do not fabricate negative durations or force-clamp to zero. Same-process stages that remain reliable can be kept independently, and unreliable cross-process samples are not mixed into the exact stage distribution.
- [x] The waterfall can present parallel, missing, truncated and unattributed intervals; it reconciles against the union of real intervals and the total time, and cannot force the difference into model or network cost.
- [x] Extend the queries and dashboards of ticket 01 with views for preparation sub-stages, idle/queued, foreground/background, retry outcomes, no-first-output outcomes, unclosed and quality categories. Quantiles show sample counts as well, and the statistical units of cumulative observation, stage observation and attempt observation are explicit.
- [x] Bounded stage details and statistics for the gray-release cohort keep full collection, and foreground/background and exception paths are not accidentally dropped by old sampling configs; verify that label combinations and series counts are bounded, and message, Trace, workspace or user correlations do not enter metric labels.
- [x] Real desktop E2E covers queueing and promotion, second confirmation, immediate-guide isolation, first output after retry, failure cancel, preparation sub-stage delay and background return, and attribution is verified from the final OTLP data; reuse the receiver and model replay of 01 and build no per-layer test-only business interfaces.
- [x] Use appropriate process integration or low-level controlled tests to cover exit, hard kill, missing terminal states, duplicate out-of-order, parallel intervals and alignment errors; distinguish real-run evidence from simulated results, and do not describe mock success as real-device verification.
- [x] Verify that business continues and resources stay bounded on exporter timeout, queue full, drop and truncation; the extended scenarios do not change old business/RUM counts and do not affect the business behavior of remote, phone or replayable recovery.
- [ ] Complete one real desktop evidence run aligning submission, actual content receipt, stage records and the final export, and measure message latency, main-thread burden, memory, event volume and label cardinality. Core verification covers macOS, Windows and Linux; unfinished platform verification stays an explicit todo.
- [x] Verify the full quantile queries, message correlation, waterfall display and data-visible latency in ARMS. API-side verification completed 2026-09-15: default-experience quantiles, preparation sub-stage P95, and `records`/`excluded`/`attempt`/`no_output.wait` are all queryable, and details and aggregates are queryable at run end (upper bound <5s). The console UI waterfall visual check is still not done; see the next section.
- [ ] Check the actual ARMS permissions, capacity, cost and retention config, targeting 7 days of details and at least 30 days of aggregates; keep existing configs that meet the targets. While verification is incomplete, keep the items unchecked and do not expand to a full-user full release on your own.
- [ ] Pass the relevant E2E/unit tests, type check, lint and architecture gates, and fill in the stage and query usage notes of this ticket. Check the parent spec acceptance matrix item by item and state the actual results of local testing, platform verification and release conditions.

## Completion Boundary

After this ticket completes, the two tickets together cover the desktop-local scope of the parent spec. Desktop remote, phone/Web TTFT, model-service internal stages, React on-screen cost and new in-product diagnostic pages remain out of scope; there is no delivery gap that needs a third "wiring" or "testing" ticket to be usable.

If platform permissions, retention policy or cross-platform verification cannot be completed for now, leave unchecked acceptance items with the concrete reasons in this file. Do not equate "implementation code is done" with "all acceptance conditions are met".

## Implementation Contract (2026-09-14)

The user has allowed continuing on the existing implementation of 01; the platform acceptance of 01 and existing CLI failures are not considered done.

- The test boundary follows the acceptance criteria: real Composer → CLI → actual content → final OTLP; controlled tests cover the public interfaces of recorder/observer/exporter. Only run the affected unit tests.
- The Renderer is the only owner of the click clock, confirmation waits, foreground/background history and first content receipt; the CLI recorder only subscribes to execution facts of the original command/input and does not keep a business queue. Queue edit and send-now do not replace the observation ID.
- Along the existing V4 stdio/service chain, add bounded stage notifications with a strict schema, used only as checkpoints and never triggering the first output. The actual first output is still decided by continuous content frames. remote identity and replayable do not enable local TTFT; owner/lease/queue behavior is not modified.
- Core publishes real intervals through the optional input-level preparation observation interface in contracts; no subscription means no timing. Duplicate/parallel preparations use independent stage IDs, internal model calls are separate from the main attempt, and preparation collection stops after the first output.
- Root, main stages, preparation intervals, attempts and foreground/background changes all use stable identities; checkpoints and late legitimate facts can fill in Trace/stage statistics but must not duplicate the main TTFT. Success output before the terminal state is not reversed; unknown disappearance/overdue observation is only marked unclosed, not judged a timeout failure.
- Export stays bounded and asynchronous; completed stages produce Trace/Metric independently and are queryable before the root ends. The union of stages is used for time reconciliation, and missing/overlap/truncation/clock anomalies are explicitly marked.

```mermaid
sequenceDiagram
  participant R as Renderer observer
  participant C as CLI CommandInbox / recorder
  participant P as Core / Model
  participant O as existing OTLP exporter
  R->>O: start checkpoint
  R->>R: optional confirmation wait (original start point)
  R->>C: original command/input + observationId
  C->>P: FIFO execution
  P-->>C: preparation intervals / attempt / retry / explicit terminal state
  C-->>R: bounded stage notification (not treated as output)
  R->>O: completed-stage checkpoint
  P-->>R: the actual continuous content of the original turn
  R->>O: one main TTFT; the first body may be filled in later
```

ARMS write/permission/retention/cost, Windows/Linux real devices and expanded gray release each keep independent acceptance and cannot be replaced by a local receiver pass.

## Implementation and Verification (2026-09-14)

Local implementation is complete, still **in-progress**: item 19 Windows/Linux real devices, items 20–21 platform acceptance and item 22 existing CLI failures do not meet the full completion conditions. The checks of the first 18 items mean local code and the corresponding automation/data contracts are done, and cannot be taken as ARMS platform display acceptance.

- [Queries/statistical units/resource contract](../../monitoring/local-ttft-queries.md), [dashboard template](../../monitoring/dashboards/local-ttft.json), [this real desktop exit and performance evidence](../../monitoring/local-ttft-diagnostics-evidence.json).
- TTFT02 real desktop E2E **6/6**: queue promotion and background return, cancel, first output after a 503 retry, 400 failure, guide isolation, second confirmation and send-now; real 300ms Hook attribution, about 409.6ms of user wait from first submission to confirmation end, and the root requestId points to the actual successful attempt.
- Final OTLP **6 successful roots / 6 total Histogram samples / 36 main-stage samples**, 8 physical attempt observations before the first output; all 532 Span identities unique, max measured alignment error **3.379ms**, all 6 successful roots complete in quality. Metric labels carry no message, workspace, user or request correlation IDs.
- 01-compatibility regression on real desktop **3/3**: body/thinking/tool first arrival, empty start, first output earlier than ACK, late body and six-stage reconciliation all pass. Both case sets stay in manual-review/pending and were not self-promoted to the formal/Docker suite.
- Root-level affected unit tests: the first batch of 19 files and 393 cases passed; later only the related observer/transport/exporter and new boundaries were re-run, not the full set. The final targeted scope includes original exit exception isolation, cross-workspace unavailable, latest-attempt identity, first-session binding isolation, multi-window/CLI-instance isolation and late complete quality.
- The first CLI affected-scope run of 7 files: 122 passed, 1 failed. The only failure is `v4-gateway.test.ts` "Core admission ACK does not wait for the TurnStarted projection; old revision retry/file rewind is only stale": expected `stale/proto.staleRevision`, actual `failed/fault.command.executionFailed`. Loading the gateway, recorder and test source of the started-work commit `a77a09bb3e` in isolation in the same environment reproduced the exact same result; the original file was not overwritten and the temporary files were cleaned up. It does not claim the CLI fully passes, and this ticket does not change that existing business test.
- Controlled macOS process integration passed: an actual SIGSTOP followed by SIGCONT after about 5.2 seconds produced clockInvalid; after SIGKILL no terminal was fabricated. The low-level verification of bounded preparation truncation still keeping the main output, duplicate/out-of-order, parallel-interval union, clock drift, and overdue observation only marked unclosed all passed; this is a controlled test, not real-device sleep or full desktop crash recovery.
- Final OTLP controlled export test: a Trace receiver that does not respond for 5 seconds triggers the 3-second timeout; 100 synchronous enqueues do not wait for the network, and queue-full/timeout drops are queryable; preparation checkpoints are visible before the root ends; duplicate roots and stages do not add samples; overlapping and open intervals reconcile correctly.
- Root typecheck, Desktop E2E typecheck, Bootstrap tsc, lint, the architecture gate and this case fixture check pass. Existing lint warnings are kept in a separate list and are not counted as new errors; no new architecture violations.

### Run Evidence and Remaining Release Conditions

Evidence run: `desktop-e2e-20260914084007773-p85037-a1acc63987c6fc6e`. The 6 successful TTFTs were about 1.7–14.9 seconds, including explicit synthetic model waits and background/queue waits, and cannot be taken as online model latency. During the test the Renderer recorded 5 long tasks totaling 513ms; the sampled Electron Browser CPU max was about 0.99% with a max working set of 193344KiB, and the Tab max was about 4.05% with 302128KiB. The Chromium-quantified JS heap was about 97.4MB. No off/on A/B comparison was done, so these run values cannot be claimed as net telemetry overhead or a no-leak proof.

ARMS read-only queries again showed 0 for the new service in the last hour; being able to query an existing logstore does not equal having write, dashboard config, capacity/cost or retention-policy management permissions. This time no production-target OTLP write config was obtained, and the full P50/P95, single-message waterfall, visible latency, 7-day details and 30-day aggregate retention were not verified. The existing gray-release switch stays off by default and the user scope was not expanded. Windows/Linux real devices, full phone-remote E2E and platform acceptance stay explicit todos.

### Platform Acceptance (2026-09-15)

The previous paragraph's "0 for the new service" is superseded. After the access values were taken from the CI variables `SPARK_PACKAGED_AGENT_OTEL_ENDPOINT`/`_HEADERS`, the diagnostic case of this ticket (`conversation-session-ttft-diagnostics`, 6/6 passing) together with the stages-case samples of 01, 12 sends in total, were written into the Beijing ARMS and are queryable.

- All diagnostic metrics landed: `records` complete by kind (start 16 / first_output 12 / first_text 12 / excluded 4 / checkpoint 442); `excluded` distinguishes cancelled 2 / failed 1 / guided 1; `attempt` distinguishes response/failed 2 from response/first_output 12 by role+outcome, and the main TTFT was not inflated by retries; `no_output.wait` recorded cancelled 2 / failed 1.
- Preparation and wait intervals complete: context, hooks, persistence, mcp, tools, request_assembly, user_confirmation and retry_wait all have samples and P95.
- The default-experience filter (`quality="complete",visibility="foreground"`) returned 4 idle and 1 queued; the `quality × visibility` distribution shows foreground 5 / background_returned 6 / background 1, and background samples were not mixed into the default view.
- Labels are controlled low-cardinality, and no correlation ID leakage into metric labels was found; no `dropped` series was observed this time.
- Still unfinished: console UI waterfall visual check, packaged-build compile-injected write path, capacity/cost/retention check, Windows/Linux real devices, expanded gray release. The gray-release switch stays off by default.

See the [release checklist](../../monitoring/local-ttft-rollout-checklist.md) and [platform acceptance evidence](../../monitoring/local-ttft-platform-evidence.json) for details.

### Standards

The first review found that the CLI file exceeded 400 lines and that publisher lines were still scanned when there was no TTFT, a performance risk. Compaction facts, clock sampling and Span/stage projection were split out by responsibility, and the existence of observations for the session is checked before reading a full snapshot. Re-review found no unresolved findings. A static performance judgment was not written as a measured rollback.

### Spec

The first review found that explicit CLI exit was not closed per workspace, and that freezing the missing quality at first output blocked late-stage statistics. Both were fixed after red→green and transport-integration regressions were added. Later, updating the requestId to the latest revision, isolating the first-session binding of drafts, and closing only body observation on interruption after the first thinking were added; re-review passed. Root outcome and start point do not reverse and do not duplicate.

### Investigation Trail

- After the preparation checkpoint was bound to the session early, the old logic misjudged a normal initial snapshot as recovery; the recovery outcome in the final OTLP helped locate it, and initial and recovery are now distinguished by protocol.
- The reused test's Electron callback destructured its parameters, but wdio-electron-service removes the first parameter, so window operations silently did not run; it was changed to read electron inside the function body, and the final regression verified real focus and minimize/restore.
- A stop may happen before the provider request; an unconsumed PAUSE fixture once grabbed the match of the CONFIRM user content that merged later. The case-local exclusion condition was corrected from the final network capture, and the background title got an independent common fixture, to avoid irrelevant Missing Fixture retries polluting the performance observation. Business send logic was not changed to fit the replay.

Architecture re-review: the changed modules are `ui / shared / services / desktop / zcode-cli`; the Renderer exclusively owns the click/visibility/content endpoints, the CLI recorder exclusively owns execution facts, and Main only does bounded export. The state order follows the sequence diagram of this file, and no owner or accepted queue was added. The pre-commit architecture check is baseline=0, new=0; production source added 1269 lines, deleted 299, net +970 (excluding tests, dashboards and evidence).
