# Compact Thinking Control

## Background

A compact summary is an auxiliary request with short output. The runtime uses `ENABLE_COMPACT_SUMMARY_THINKING`
to decide whether the main conversation's reasoning/thinking providerOptions are passed through to compact. This switch only controls
whether the summary uses thinking; Anthropic fixed thinking and visible output still share compact's per-request total budget,
with the adapter capping oversized thinking within the current request, without changing the main conversation config.

## Behavior

- When `ENABLE_COMPACT_SUMMARY_THINKING` is `false`, the compact summary request disables inherited thinking/reasoning providerOptions.
- When `ENABLE_COMPACT_SUMMARY_THINKING` is `true` (current default), compact keeps passing through the current `modelProviderOptions`; Anthropic fixed thinking is still bounded by this request's total budget.
- Non-compact requests such as normal chat, subagents and title generation are unaffected by this switch.

## Scope

This only controls whether the compact summary request inherits reasoning/thinking providerOptions; it does not own the total request budget
constraint, and does not change the compact prompt, history selection, UI compact divider display or normal model requests'
reasoning config.
