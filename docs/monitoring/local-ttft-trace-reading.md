# How to Read a Local TTFT Trace

Status: ready

[Parent contract](ttft-stage-telemetry.md) · [Query and diagnostics contract](local-ttft-queries.md) · [Dashboard template](dashboards/local-ttft.json) · [Rollout checklist](local-ttft-rollout-checklist.md)

For someone opening a `zcode-local-ttft` waterfall for the first time. Query entries and metric definitions are in the query contract; this doc only covers how to read one Trace into a conclusion.

## Three Prerequisites

**1. `duration` is nanoseconds.** A root span showing `701699951` is **701.70 milliseconds**, not 700 million. For raw fields always do `duration / 1000000`.

**2. One message is a whole span tree, not one record.** One send's dozens of spans all belong to the same trace; `observation_id` without hyphens is the trace ID.

**3. The conclusion lives in the root span's `attributes` field.** It is a JSON blob, not a predefined column; writing `select attributes.observation_id` in SQL errors with Column cannot be resolved; full-text searching that value hits it.

## Span Naming Rules

| Span name shape                | What it is                                | Represents duration?   |
| ------------------------------ | ---------------------------------------- | -------------------- |
| `local_ttft`                   | Root: total TTFT of one send, only 1 per message | Yes                   |
| `local_ttft.<main stage>`      | One of the six main stages                | Yes                   |
| `local_ttft.prepare.<substage>` | Subdivisions inside request preparation   | Yes                   |
| `local_ttft.attempt`           | One physical model request                | Yes                   |
| `local_ttft.retry_wait`        | Wait between two attempts                 | Yes                   |
| `local_ttft.user_confirmation` | User dwell in the queue re-confirmation dialog | Yes (but not system time) |
| `local_ttft.checkpoint`        | In-progress state snapshot, a message may have dozens | **No**                |
| `local_ttft.start`             | Start marker at submission time           | **No**                |
| `<anything>.started`           | Point record that the stage started but has not ended | **No**                |
| `local_ttft.first_text`        | Independent observation of first body text | Yes, but not the main TTFT |
| `local_ttft.no_text`           | The whole turn ends with no body text     | No                    |

Before reading the waterfall, filter out `checkpoint`, `start` and `.started`; the rest are duration intervals. A `.started` with duration 0 does not mean the stage took zero time; it means it received no end boundary.

## The Six Main Stages

In real time order; boundary definitions in [the parent contract's stage and time contract](ttft-stage-telemetry.md#阶段与时间合同).

| Stage               | What happens during this time                     | When it grows it means          |
| ------------------- | --------------------------------------------------- | ----------------------------- |
| `renderer_prepare`  | The UI receives click/Enter, passes the send gate and assembles the command | Local processing latency before send |
| `command_admission` | The command reaches the CLI and is authoritatively admitted, including admission gate wait | Communication latency or admission contention |
| `execution_wait`    | Admission complete, waiting for this input's turn to execute | Tasks queued ahead              |
| `request_prepare`   | Execution starts: hooks, context loading, persistence, compaction, request assembly | Expand `prepare.*` to see which one |
| `model_request`     | From request sent to the CLI forming this input's first valid output | Count `attempt`s to tell slow from retry |
| `output_return`     | First output returns from the CLI via Host to the initiating UI | Return-path bottleneck          |

## Example: One Real Sample

`observation_id = 820f1085-7bf1-4b04-9229-c2625b11da47` (2026-09-15 platform acceptance sample, 62 spans). **This is an E2E replay sample; its command latency and first-text latency are deliberately injected by the test and do not represent production performance.**

```text
0        7.5                        303   310        383            669    701.7 ms
├────────┼──────────────────────────┼─────┼──────────┼──────────────┼──────┤
│renderer│   command_admission      │exec │ request  │ model_request│output│
│_prepare│        295.48            │_wait│ _prepare │    285.38    │_return
│  7.50  │                          │6.77 │  73.81   │              │32.75 │
└────────┴──────────────────────────┴─────┴──────────┴──────────────┴──────┘
   ↑                                                                    ↑
 Send clicked                                                 first output seen
```

The six segments total 701.69ms, root 701.70ms: this is exactly what `unattributed_ms=0` means: **the total duration is fully explained, with no time unaccounted for**. When it is not 0, the difference is the unattributed part; do not force it onto the model or the network.

Inside `request_prepare`'s 73.81ms: `prepare.context` 10.48, `prepare.hooks` 5.86, `prepare.persistence` 3.21, `prepare.request_assembly` 3.82, `prepare.mcp` 0.14, `prepare.tools` 0.10. Substages summing to less than the main stage is normal; the unsubdivided part is not zero-filled.

`local_ttft.attempt` 285.39 ≈ `model_request` 285.38: this time there was only one request. With retries you would see multiple `attempt` plus `retry_wait`.

## Main TTFT and First Text Are Two Different Things

In the same sample `local_ttft.first_text` = **8450.50ms**, more than ten times the root. Not contradictory: the root span's `first_output_kind = reasoning`, so at 0.7 seconds the user saw thinking content; the real text answer arrived only at 8.45 seconds.

Looking only at total TTFT would judge the experience great; with `first_text` you know the user waited 8 seconds for the answer. Track both separately; do not substitute one for the other.

## Root attributes Checklist

| Attribute           | This sample's value   | How to use                                                                                  |
| ------------------- | --------------------- | ------------------------------------------------------------------------------------------- |
| `quality`           | `complete`            | Only complete enters full stage distribution; `missing` is calibration missing/expired, `clock_invalid` is a detected clock anomaly |
| `visibility`        | `background_returned` | The default experience only looks at `foreground`; this sample went to background and came back |
| `send_mode`         | `idle`                | Group statistics by `idle`/`queued`/`guided`, do not mix them                             |
| `first_output_kind` | `reasoning`           | Whether the first output is body text, thinking or a tool call                            |
| `unattributed_ms`   | `0`                   | Unattributed time; reconcile with the **union** of reliable intervals, no double counting for parallelism |
| `clock_error_ms`    | `5.02`                | Cross-process alignment error, threshold 10ms                                             |
| `truncated`         | `false`               | Whether truncated due to the capacity limit                                               |
| `missing_stages`    | empty                 | Which stages are missing; missing does not mean that stage took 0                         |

Correlation IDs (`command_id`/`input_id`/`query_id`, `turn_id`, `product_turn_id`, `logical_call_id`, `request_id`, `cli_instance_id`) are only for Trace stitching, not metric labels. `request_id` changes with retries and cannot be the primary key of a whole send.

## Locating by Symptom

First look at the root's total duration and `first_output_kind`, then which main stage dominates:

- Large `command_admission` → command passing or CLI admission contention, not a slow model
- Large `execution_wait` → business queuing; judge with `send_mode=queued` whether it is normal
- Large `request_prepare` → expand `prepare.*`; commonly hooks or context loading
- Large `model_request` → count the `attempt`s: one slow request, or accumulated failed retries
- Large `output_return` → the return path
- Large `user_confirmation` → the user dwelled in the confirmation dialog, not system processing time

## Unclosed Does Not Mean Failure

Records with only `local_ttft.start` and some `checkpoint`s but no root span are **unclosed**: possibly still running, possibly the terminal state was lost.

- Record `interrupted` only with clear exit or interruption evidence; after the 5-minute observation cleanup, leave still-resultless ones as `unclosed`
- A query window not covering the first submission makes the start/end sets inconsistent; this is window truncation, not a timeout
- Do not interpret the count difference between `start` and terminal states as a timeout rate

## Common Misreadings

- Treating a `checkpoint` or `.started` as a duration stage
- Taking `first_text` as TTFT, or conversely looking only at TTFT and ignoring first text
- Treating the interval count of `attempt`, `prepare.*` as the user message count
- Summing parallel substage durations as the main stage's wall-clock time
- Summing P95s of different stages, or deriving other stages by subtracting model P95 from total P95
- Mixing `background` / `background_returned` / `quality != complete` samples into default-experience statistics
- Attributing the `unattributed_ms` difference to network or model
