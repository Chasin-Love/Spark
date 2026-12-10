# Plan Usage ARMS custom events

The Spark desktop app supplements the request-level usage dashboard for all LLM requests through ARMS custom events.

## Event semantics

| Field    | Value                                                                                                                      |
| -------- | -------------------------------------------------------------------------------------------------------------------------- |
| group    | `plan_usage`                                                                                                               |
| name     | `plan_request` / `plan_ttft`                                                                                               |
| value    | `plan_request` is `1`; `plan_ttft` is `ttft_ms`                                                                            |
| trigger  | `plan_request` is reported when the real network state enters the live fact feed; `plan_ttft` is reported once the first-token time of the foreground local prompt is computable |

These events do not wait for `message_completion` and do not copy `/event/report`'s full completion payload.
`plan_request` is not bound to `send_btn`; it follows the real `model_request_started`,
`model_request_completed`, `model_request_failed`, `model_retry_scheduled`,
`model_stream_stalled` five states, thus covering real LLM requests in the foreground and background. initial, cold hydration,
and gap recovery generate no events, and nothing may be inferred backward from V4 `apiRetry`, accepted, or queued projections. The client does not filter by a provider
whitelist; when the real state has no `provider_id`, `unknown` is the fallback.

`plan_ttft` remains the renderer user-experience metric: from this renderer's desktop send seed to this renderer receiving the first
live body, thinking, or tool progress. It cannot be replaced by provider/runtime TTFT, and is not backfilled after switching to background.
For the full lifecycle and multi-end boundaries see [conversation-telemetry-v4.md](./conversation-telemetry-v4.md).

## Custom attributes

| Attribute        | Description                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `provider_id`    | the provider id resolved at request time; builtin providers keep stable IDs (e.g. `builtin:zai` / `builtin:zai-coding-plan`), custom providers always write `custom` |
| `provider_scope` | `builtin` / `custom` / `unknown`, judged together with `provider_id`                                                                     |
| `model_name`     | the model id/name from the model request event; only builtin stable model IDs in the telemetry whitelist are kept, the rest write `custom` |
| `ask_mode`       | the query source from the model request event                                                                                            |
| `request_status` | `plan_request` only; `started` / `completed` / `failed` / `retry_scheduled` / `stream_stalled`                                           |
| `request_id`     | the model request id                                                                                                                     |
| `task_id`        | Spark task id                                                                                                                            |
| `input_id`       | the user input id                                                                                                                        |
| `query_id`       | query id                                                                                                                                 |
| `event_key`      | the protocol event dedup key                                                                                                             |
| `attempt`        | the current model request attempt                                                                                                        |
| `max_attempts`   | the maximum attempts                                                                                                                     |
| `ttft_ms`        | `plan_ttft` only, first-token latency in milliseconds                                                                                    |

`provider_id` / `model_name` and `chat_error_banner`'s `provider_id` / `model_id` share
the same whitelist and normalization implementation in `@spark/shared`: a custom provider's id and model name are user-named, and reporting them as-is would
leak private names and create high cardinality, so they are always normalized to `custom`. Whitelist matching and output both use normalized lowercase IDs.
Normalization only affects reported values; it changes neither the existing gate that sends no event when `provider_id` is empty, nor local logs and the business
provider selection.

Builtin providers have two sets of IDs: runtime IDs (`account:zai-start-plan` etc.) and legacy report identities (`builtin:zai` /
`builtin:zai-coding-plan` / `builtin:zai-start-plan` and the bigmodel counterparts). When the V4 supervisor projects the
`/report` detail it already maps runtime IDs to legacy report identities; `plan_ttft` and `perf_ui_*` reuse the same detail, while
`plan_request` uses the runtime ID from the protocol event directly. So the normalization implementation must judge both ID sets as builtin and keep them as-is,
otherwise builtin users would fall wholesale into `custom`. `model_name` allows a `<providerId>/<modelId>` composite value or a
`custom:<providerId>:<modelName>` encoded value; normalization strips the bare model ID first, then checks the whitelist.

The model whitelist comes from `@spark/shared`'s official GLM model list (`OFFICIAL_GLM_MODEL_IDS`), plus
historical builtin models outside the official list; models added to the official list enter the whitelist, and models not in the list write `custom`.

`provider_id=unknown` is the existing fallback bucket for "the protocol event carried no provider", not merged into `custom`; under this branch
`model_name` is judged by the model ID's own whitelist, kept when it hits the builtin whitelist, otherwise written as `custom`.

The ARMS main-process bridge automatically fills `app_version`, `arms_env`, `device_mid`, `platform`, `renderer_id`, `metric_value`.

## Query suggestions

- Request volume: filter `group=plan_usage`, `event_name=plan_request`, group by `provider_id` / `model_name`.
- First-token latency: filter `group=plan_usage`, `event_name=plan_ttft`, look at the average and P95 of `value` or `ttft_ms`.
- Accessing users: with the same filters, look at the ARMS associated accessing-user count, or dedup by `properties.device_mid` in the log query.
- Do not add directly with `/event/report`'s `message_completion`; the two are different chains, the former being the ARMS request-level dashboard and the latter the business completion detail.
