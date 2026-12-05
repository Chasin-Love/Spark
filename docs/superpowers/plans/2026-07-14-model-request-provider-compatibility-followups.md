# Model Request Provider Compatibility Follow-up Actions

> Status: the differences have been audited and are not part of this round's minimal output-token fix. This document does not change Compact, `extra_body`
> expansion priority, empty-reply state or the UI.

## Current Protocol Responsibilities

| Request protocol         | Current implementation      | Field serialization responsibility                            |
| ---------------------- | ---------------------------- | --------------------------------------------------------------- |
| OpenAI Compatible Chat   | Integrated                  | AI SDK maps `maxOutputTokens` to `max_tokens`                   |
| OpenAI Responses        | Integrated                  | AI SDK maps `maxOutputTokens` to `max_output_tokens`            |
| Anthropic Messages      | Integrated                  | AI SDK maps `max_tokens` and adds the fixed thinking budget to the final value |
| Gemini                  | No matching SDK/provider kind integrated | Cannot be treated as supported by the existing AI SDK path |
| Bedrock                 | No matching SDK/provider kind integrated | Cannot be treated as supported by the existing AI SDK path |

Spark owns model capability budgets, provider-conditional omission and provider-specific renaming of the final JSON body;
the AI SDK only owns standard field serialization for integrated protocols, not Spark's provider/model policy.

## Action 1: Unify the providerOptions Deep-Merge Boundary

There are currently four different merge behaviors:

1. workspace provider options and model options use a top-level shallow merge; a same-name namespace on model overrides the provider namespace wholesale.
2. model target options and thought-level options use a recursive deep merge.
3. Multiple registry targets of the same provider report a config conflict if their `providerOptions` are not exactly equal.
4. The adapter runner shallow-merges resolved provider options with request provider options at the top level; afterwards it only does a
   local recursive merge for the OpenAI Compatible SDK namespace.

Affected fields include:

- `anthropic.thinking`, `anthropic.effort`, cache/beta class options;
- `openai.reasoningEffort`、`reasoningSummary`、`store`、cache key；
- `openaiCompatible.extra_body`、`thinking`、`chat_template_kwargs`；
- gateway routing/caching namespace；
- later Gemini and Bedrock provider namespaces.

A typical difference: after merging `{ anthropic: { custom: true, thinking: {...} } }` in base with the request override
`{ anthropic: { effort: "high" } }`, the current runner loses `custom` and `thinking`.

The follow-up implementation should first settle a single precedence, then apply the shared recursive merge function to provider→model→runtime request;
arrays and scalars are still overridden wholesale by the later side. `extra_body` only participates in ordinary object merging, without changing its existing expansion and same-name field precedence.

## Action 2: Fill In the Provider/Model Default Request-Parameter Matrix

The main turn currently only explicitly sets the model output budget and reasoning providerOptions by default; `temperature`, `topP`,
`topK`, penalty, stop and seed exist in the common request contract, but when the main turn does not set them they fall to SDK/provider defaults.

Evaluate item by item instead of enabling everything at once:

- Responses/OpenAI-compatible `store`, reasoning summary, encrypted reasoning continuation;
- session/prompt cache key；
- OpenRouter/Gateway usage and caching options;
- Gemini, Anthropic-compatible, Alibaba and other reasoning/thinking defaults;
- temperature/topP/topK defaults for Qwen, Gemini, MiniMax, Kimi and other models;
- provider-required headers and the tool streaming switch.

Each default must be conditioned on provider/model capability and proven by a final request-body test; unknown providers
get nothing injected, avoiding sending one provider's extension parameters to every compatible endpoint.

## Action 3: Extend the Message/Tool Compatibility Matrix

Already in place: media capability projection, empty-media replacement, Anthropic cache control, DeepSeek reasoning
replay, Anthropic thinking metadata, Responses stateless reasoning item cleanup, Anthropic tool eager input
shutdown and structured tool result projection.

Not yet uniformly covered:

- Illegal Unicode surrogate cleanup;
- Anthropic/Bedrock empty message and empty content part filtering;
- Claude and Mistral tool call id charset/length requirements;
- Mistral tool→user message sequence correction;
- OpenAI, Moonshot, Gemini tool JSON Schema degradation;
- providerOptions namespace remapping on message/content parts;
- provider-specific no-op tools and tool-call repair.

Follow-ups should be added item by item per real provider failures, without auto-guessing or failure retries for unknown providers. Each item includes at least
a pure transform test and one final provider-visible request-body test.

## Action 4: Add First-Class Provider Protocols

Gemini, Bedrock, Azure, Vertex and others cannot be declared fully supported on the current OpenAI Compatible path alone. Integration requires providing at the same time:

- provider factory, authentication and endpoint selection;
- providerOptions namespace projection;
- reasoning/default options；
- message/tool schema compatibility；
- final request-body and streaming-response tests.

Priority follows real user provider demand; a model record existing in the catalog does not automatically mean runtime support.
