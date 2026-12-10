# Model Shared Contract

This document gives the Model types visible to business callers. For how Provider configuration is formed and how a Model is created, see [`../registry/configuration.md`](../registry/configuration.md) and [`../registry/model-creation.md`](../registry/model-creation.md).

## Type Relations

```text
Model
├─ identity
│  ├─ providerId
│  └─ modelId
├─ properties
├─ optionSpecs
├─ options
├─ bind()
├─ generateText()
└─ streamText()
       |
       v
ModelRequest
├─ messages
├─ tools
├─ responseJsonSchema
├─ options
└─ abortSignal
```

The four kinds of data carry different responsibilities:

| Data            | Meaning                                    | Can a Request modify it    |
| --------------- | ------------------------------------------ | -------------------------- |
| Properties      | The settled properties of the current model | No                        |
| Option Specs    | The allowed values, order, upper limits and request mapping of a generic Option | No |
| Model Options   | The Options bound to the current Model     | Derive a new Model through `bind()` |
| Request Options | Option overrides for a single call         | Yes, affecting only this call |

## Properties

```ts
interface ModelProperties {
  contextWindow: number;
  input_format: {
    support_text: boolean;
    support_image: boolean;
    support_video: boolean;
    support_audio: boolean;
    support_pdf: boolean;
  };
  output_format: {
    support_text: boolean;
  };
  supportsToolCall: boolean;
  supportsJsonSchemaOutput: boolean;
  supportsNativeWebSearch: boolean;
  supportsMidConversationSystem: boolean;
}
```

Properties let the caller choose a request strategy and let the Model check, before sending a request, whether the request and the model are compatible.

| Property                        | Where it is used                            |
| ------------------------------- | ------------------------------------------- |
| `contextWindow`                 | Context budget and Compact judgment         |
| `input_format`                  | Text, Image, Video, Audio, PDF input format checks |
| `output_format`                 | Current Text output format check            |
| `supportsToolCall`              | Agent Tool request check                    |
| `supportsJsonSchemaOutput`      | JSON Schema request check                   |
| `supportsNativeWebSearch`       | Decides whether to use the Provider native search capability |
| `supportsMidConversationSystem` | Decides the Provider message conversion strategy for historical messages |

`supportsNativeWebSearch` and `supportsMidConversationSystem` are the final capability facts of the Effective Model Config, fixed at
Model creation. The Model Config Rule that produces them may combine matching by resolution context such as model, Provider and API type;
capabilities are not required to be decided by modelId alone. Core only reads the fixed conclusions and no longer infers them on the fly
from Provider type, URL or modelId.

## Option Specs

Shared Options use fixed fields. Each model describes its legal range, semantic order, hard limit and request mapping through Option Specs; an Option Spec does not own an execution default:

```ts
interface EnumOptionSpec {
  type: "enum";
  // 按语义强度从低到高；values[0] 是最低公开档位。
  values: readonly string[];
  map: string;
}

interface LimitOptionSpec {
  type: "limit";
  max: number;
  map: string;
}

interface ModelOptionSpecs {
  reasoningLevel: EnumOptionSpec;
  maxOutputTokens: LimitOptionSpec;
}

interface ModelOptions {
  reasoningLevel?: string;
  maxOutputTokens?: number;
}
```

`reasoningLevel` is the reasoning strength the user expects. It is a soft constraint: the Adapter expresses it as best it can with the target protocol effort, level, toggle or a compatible budget.
`reasoningLevel.values` is ordered from low to high reasoning strength; `values[0]` is the lowest public tier of the model, but is not guaranteed to equal off.
When standard model selection is genuinely absent, the Host Selection boundary picks `values.at(-1)`; auxiliary requests with an explicit low-cost strategy explicitly pick
`values[0]`. Do not scan names like `off`, `nothink`, `none` to guess an off capability.

`maxOutputTokens` is the total generation Token hard limit shared by reasoning and the final answer. Model validates that the call value does not exceed the corresponding `LimitOptionSpec.max`; it does not silently truncate for the caller.

The Option field is a closed set. A Provider cannot add arbitrary `Record<string, unknown>` parameters through the shared interface. A new generic Option first needs cross-Provider semantics, then enters `ModelOptionSpecs`, `ModelOptions` and the Adapter.

## Option Resolution

```text
the concrete Options bound to the Model
        |
        | ModelRequest.options overrides
        v
Request Effective Options
```

Explicit Request values override Model-bound values. `ModelOptions` is a sparse Overlay at the bind/request stage, but before entering the Executor both a legal
`reasoningLevel` and `maxOutputTokens` must exist. A missing value fails before network I/O; Model, Adapter and Runner do not guess execution values from the
Option Spec. The standard initial selection fills in once with `values.at(-1)` only at the Host Selection boundary; auxiliary calls explicitly bind
`values[0]`。

```ts
const model = baseModel.bind({
  reasoningLevel: "high",
  maxOutputTokens: 32_000,
});

await model.generateText({
  messages,
  options: {
    maxOutputTokens: 8_000,
  },
});
```

The request in the example above uses `reasoningLevel = high` and `maxOutputTokens = 8_000`, and does not modify `model.options`.

## ModelRequest

```ts
interface ModelRequest {
  messages: ModelMessage[];
  tools?: ModelTool[];
  responseJsonSchema?: JsonSchema;
  options?: ModelOptions;
  abortSignal?: AbortSignal;
}
```

ModelRequest describes one model call. Model identity, API Key, Request Auth, Endpoint, Provider type and Provider-
specific parameters are already determined by the Model execution implementation and its dependencies, and do not appear in the Request. `zhipu-account`
dynamic access material is resolved by the Account Request Auth Service on every request attempt, without changing the shared ModelRequest Schema.

## Request Checks

The Model runs unified checks before calling the Adapter:

| Request content        | Check basis                           |
| -------------------- | --------------------------------------- |
| Image messages         | `properties.input_format.support_image` |
| PDF messages           | `properties.input_format.support_pdf`   |
| Video messages         | `properties.input_format.support_video` |
| `tools`              | `properties.supportsToolCall`           |
| `responseJsonSchema` | `properties.supportsJsonSchemaOutput`   |
| `reasoningLevel`     | `optionSpecs.reasoningLevel.values`     |
| `maxOutputTokens`    | `optionSpecs.maxOutputTokens.max`       |

A request beyond the Option Spec returns a clear error. When a Request uses an input or capability the model explicitly declares unsupported, the Model likewise returns a clear error. This check is the unified double check before sending; the caller can still read Properties early to choose its own strategy.

The ModelConfig published by the target Registry must have complete Properties, so `unknown` does not exist in the target design.
For the full structure of the input/output formats, Rule Overlay and migration boundaries, see
[`input-output-format.md`](./input-output-format.md)。

## Adapter Boundary

```text
ModelRequest
      |
      | resolve options + validate
      v
Provider-neutral request
      |
      | AI SDK / Adapter serialization
      v
target API raw JSON Request Body
      |
      | per-option map (reasoningLevel, then maxOutputTokens)
      v
final Provider request
├─ Option JSON Merge Patch
├─ dynamic Token / Header
├─ routing and retry
└─ error normalization
```

The shared Model layer understands `reasoningLevel` and `maxOutputTokens` separately, does not understand thinking budget, and adds no Provider-
specific combination constraints. The `map` of each Option Spec is the sole configuration authority of the final request fields; the Runtime no longer passes, in parallel, the AI SDK
reasoning namespace, the standard max-output field or fixed-thinking budget conversions. For the full contract, see
[`model-option-map.md`](./model-option-map.md)。

## Result, Event and Attribution

`ModelResult` and `ModelEvent` use the unified result types established in M1: the former expresses the final message, usage and finish reason; the latter expresses streaming deltas, tool calls, usage and finish events. Provider SDK raw objects stay inside the Adapter, and no parallel result types are formed for different callers.

Usage, Trace, Model IO, cost, quota and error attribution read the Model identity that initiated the request and the Effective Options of this call; they do not read the Composer Selection, a later-changed Session Selection, or the omissible model field of a Provider response.
