# OpenAI-compatible reasoning canonical request fields

## Status

Implemented

## Background and root cause

Spark's reasoning policy and bundled model catalog once saved OpenAI-compatible extension parameters as
`openaiCompatible.extra_body`. The runner then unwrapped the wrapper and handed it to
`@ai-sdk/openai-compatible`. This gave the same parameter two expressions between "model config" and "final request", and mistook
the Python/OpenAI client's `extra_body` call parameter for a provider protocol field.

The actual provider and AI SDK contracts are both canonical direct options:

- `reasoningEffort` -> wire `reasoning_effort`
- `thinking` -> wire `thinking`
- `enable_thinking` -> wire `enable_thinking`

GLM-5.2's old mapping also put `reasoning_effort` into `chat_template_kwargs`, causing OpenAI-compatible gateways that support top-level
`reasoning_effort` to reject the request.

This change only corrects Spark's auto-generated model request parameters; model identification, the thinking-level set, default levels, UI, protocol, and
provider connection choice are unchanged.

## Request contract

```text
model/catalog reasoning profile
          │ canonical AI SDK options
          ▼
providerOptions.openaiCompatible
          │ copy to resolved provider-name namespace
          ▼
@ai-sdk/openai-compatible
          │ serialize once
          ▼
provider wire body (no Spark-generated extra_body)
```

Spark's auto-generated OpenAI-compatible parameters are fixed as:

| Model contract               | Levels                     | canonical option                                    | Final wire                                            |
| ---------------------------- | -------------------------- | --------------------------------------------------- | ---------------------------------------------------- |
| GLM-5.2                      | `max` / `high` / `nothink` | `reasoningEffort=max/high/none`                     | `reasoning_effort=max/high/none`                     |
| DeepSeek V4 auto-inference   | `high/max`                 | `thinking.type=enabled` + `reasoningEffort=<level>` | `thinking.type=enabled` + `reasoning_effort=<level>` |
| Qwen thinking toggle         | `enabled/off`              | `enable_thinking=true/false`                        | `enable_thinking=true/false`                         |
| Kimi/MiMo-style thinking toggle | `enabled/off`           | `thinking.type=enabled/disabled`                    | `thinking.type=enabled/disabled`                     |

GLM-5.2's UI key `nothink` stays unchanged and only maps to `none` at the provider option boundary; no new alias or UI
level is added.

DeepSeek V4's built-in exact catalog may show `off/high/max`; the table above only describes auto-inference without an exact catalog.
`low/medium` only normalize from old config values to `high`; they are not canonical displayable levels.

## Compatibility boundary

- If an existing programmatic/user config explicitly passes `openaiCompatible.extra_body`, the runner keeps shallow-unwrapping it per the existing logic,
  staying backward compatible.
- Spark's own reasoning policy, workspace catalog completion, and bundled catalog no longer generate
  `extra_body`。
- canonical direct fields are still copied into the dynamic provider-name namespace the SDK actually reads; the existing priority of raw provider-name
  overrides is unchanged.
- Short sidecars like title/goal-title keep requiring thinking off and share the same model-aware no-thinking conversion; Git commit message generation must distinguish call intent: when the request carries an explicit thought variant, the user-chosen thinking/providerOptions are preserved; without an explicit variant, the inherited thinking is still turned off per the no-thinking sidecar projection. Bug cause: a commit message is user-triggered commit-message generation using the currently selected model and thinking strength; the old contract classed it with automatic title sidecars, wrongly changing an always-thinking model's `max/high/low` to disabled.
- The no-thinking conversion must preserve the original options before deleting the inherited effort: an existing direct thinking toggle is set to disabled; GLM-5.2 and GPT base models explicitly supporting `none` convert the effort to canonical `reasoningEffort=none`. MiniMax M3, when reasoning options are missing, writes the official off parameter per the existing `apiFormat`; effort-only models without an off contract only remove the inherited effort, never fabricating `none`.
- GPT minor versions are only recognized in the official dotted form (e.g. `gpt-5.1`); GPT-5 date snapshots like `gpt-5-2025-08-07` must not misread the year as a minor version, nor get the `none` they do not support.
- compact keeps its existing boundary; no path may create an `extra_body` to turn thinking off.

## Explicit non-goals

- The compatible unwrapping of explicit user `extra_body` is not removed.
- No changes to provider/model identification rules, reasoning levels, default selections, or the models-dev snapshot.
- No Base URL inference, field allowlists, delete-field-and-retry after 400, or provider special-casing.
- No changes to UI, Spark Protocol, persistence, queue, remote, or workspace identity.
- The bundled catalog's context window, max output, or other metadata is not projected into runtime.

## Verification scope

- adapter policy/unit tests independently assert canonical provider options, never copying the production helper as the expectation.
- Use the real `@ai-sdk/openai-compatible` with a fake fetch to directly assert GLM, DeepSeek, Qwen, and thinking
  toggle final wire bodies, with the Spark auto-generated path containing no `extra_body` or `chat_template_kwargs`.
- core sidecar table-driven tests cover GLM, DeepSeek, Qwen, Kimi K2/K3, MiMo, MiniMax, Claude, and GPT: models supporting off produce the correct off parameters, models not supporting off never fabricate `none`, and no path re-synthesizes `extra_body`.
- core runtime tests cover a Git commit message without an explicit variant producing `reasoningEffort=none` using GLM-5.2 canonical effort, with the main request options unmodified; and cover an explicit variant preserving the selected thinking/providerOptions, combining the commit message's visible output budget with the Anthropic fixed thinking budget into a legal wire total budget.
- E2E I14 verifies both the GLM-5.2 `max/nothink` main request and the title `reasoning_effort=none`, I15 verifies DeepSeek V4 `high/max`, and I65 verifies the form-created
  Qwen and Kimi custom providers' `enabled/off`. All three assert from the UI selection through to the final request body
  captured by the replay server.
