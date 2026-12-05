# Model and ModelRequest

Business code initiates model requests through Model. The caller only picks the model and prepares messages/tools/schema plus this call's generic Options; it never reads Provider credentials, Endpoints, or protocol parameters.

```ts
const model = modelFactory({
  providerId: "zai",
  modelId: "glm-5",
  options: { reasoningLevel: "high" },
});

const result = await model.generateText({
  messages,
  tools,
});
```

Main Agent, Subagent, Automatic Compact, Title, Goal, Project Memory, Git, Repo Wiki, WebFetch, WebSearch, and other model tasks all use this call boundary.

## What Model expresses

Model is a callable object with its Provider, model config, and generic Options already fixed:

```ts
interface Model {
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
  readonly properties: ModelProperties;
  readonly optionSpecs: ModelOptionSpecs;
  readonly options: ModelOptions;

  bind(options?: ModelOptions): Model;

  generateText(request: ModelRequest): Promise<ModelResult>;
  streamText(request: ModelRequest): AsyncIterable<ModelEvent>;
}
```

`providerId` and `modelId` provide the stable identity; `properties`, `optionSpecs`, and `options` are the complete execution facts
fixed by ModelFactory at creation. The full `RegistryProviderConfig/RegistryModelConfig` only serves as the private creation input
ModelFactory hands to the Adapter and is never exposed from the public Model. Model accepts no sparse Overlay Config and never fills in Properties during execution.

Once created, a Model is immutable and allows concurrent calls. Provider Config or Registry updates never modify existing Models; new execution
goes through ModelFactory creating a new Model from the current Registry.

`bind(options)` derives another immutable Model on the same Provider and model. It mainly serves an Agent Loop, Subagent, or independent task fixing its own Options. The implementation may reuse the underlying executor and long-lived Services; it does not require recreating the HTTP Client or Provider SDK infrastructure.

## One Request

ModelRequest describes only this call:

```ts
interface ModelRequest {
  messages: ModelMessage[];
  tools?: ModelTool[];
  responseJsonSchema?: JsonSchema;
  options?: ModelOptions;
  abortSignal?: AbortSignal;
}
```

The request's effective Options form in this order:

```text
Model Options
        |
        | Request's per-call values override
        v
Effective Request Options
```

Request Options only affect this call and never modify the Model. A task like Compact that wants a smaller output cap should pass `maxOutputTokens` explicitly when constructing the Request; Model validates and never silently clamps for the caller.

A Request carries no providerId, modelId, API Key, Endpoint, Adapter kind, or arbitrary `providerOptions`. Those are already fixed by the Model's execution implementation.

Properties, Option Specs, Options merging, and Request validation are in [`contract.md`](./contract.md).

## From Model to the Provider API

```text
ModelRequest
      |
      | merge options + validate
      v
Provider-neutral effective request
      |
      v
Provider Adapter
├─ protocol field conversion
├─ per-option raw Request Body Patch
├─ dynamic Token / Header
├─ routing and retry
└─ error normalization
      |
      v
Provider API
```

Business callers do not understand different Providers' field shapes. A plain API Key may come from the ProviderConfig at Model creation; an Account Provider's dynamic auth is provided by a request-time Service. The full boundary is in [`../registry/model-creation.md`](../registry/model-creation.md).

Temperature, top-p, top-k, penalty, and seed never enter the public ModelRequest. A new generic Option must first form a fixed Schema, Option Spec, and cross-Adapter semantics; it cannot open to the business layer through an arbitrary Record. The restricted CEL of the Option Map and the final request-body boundary are in [`model-option-map.md`](./model-option-map.md).

## Model lifecycle

The Session persists the full ModelSelection: the model identity is fixed, and reasoning-capable models also save the concrete level. When execution starts,
Registry/ModelFactory validates and freezes the Options the Selection has pinned down; the per-call output budget is provided by the concrete executing caller:

```text
Session ModelSelection
        |
        | ModelFactory(selection)
        v
Agent Loop Active Model
├─ Step 1
├─ Tool Calls
├─ Step 2
├─ Automatic Compact
└─ Step N
```

Ordinary Steps and Automatic Compact use the Loop's current Active Model. Ordinary changes to the Composer Selection, Session Selection, and Registry never modify it. Once a Guide/"now" is received by the current Loop, a new Active Model is created and switched at the Model Step boundary; requests already sent keep using the old Model.

A Subagent has its own Model. With an explicit Selection the corresponding model is created; without one, the parent's Selection is taken per the Execution inheritance rule. Independent tasks like Title, Memory, and Repo Wiki also each obtain a Model, never bypassing the shared call interface.

Ordinary Model objects are collected by the JavaScript GC. Timers, Sockets, Watchers, child processes, and other resources needing deterministic release are managed by long-lived Service owners, independent of when the Model object is collected.

## Result, Event, and attribution

`ModelResult` unifies non-streaming call results and `ModelEvent` unifies streaming events. Provider SDK raw types and raw errors are wrapped inside the Adapter and never leak directly to business code.

Each request's Usage, Trace, Model IO, cost, quota, and errors come from the actual Model:

```text
actual Model
├─ providerId
├─ modelId
└─ effective options
        |
        v
Usage / Trace / Diagnostics
```

Attribution never reads the input box's current selection, a later-changed Session Selection, or the optional model field in a Provider response. The model name a Provider returns may serve as routing diagnostic information.

## Separating viewing from execution

The settings page and model picker page read the Registry/Facade projection's ProviderConfig, ModelConfig, member provenance, and state:

```text
viewing and selection
└─ Registry / Facade View
   ├─ ProviderConfig
   ├─ ModelConfig
   └─ builtin / enabled / completeness

actual execution
└─ ModelFactory(selection)
   ├─ Registry lookup / validate
   ├─ Adapter private create
   └─ Model
```

The Host can therefore display, group, and validate models without constructing a callable Model. disabled and incomplete are pre-creation states,
never entering the Model request contract; duplicate members were already made deterministic in the Inventory phase per "keep the first, Built-in wins". A Model is only created
when an Agent Loop or an independent model task actually starts.

## Sub-documents

[`contract.md`](./contract.md) defines ModelProperties, ModelOptionSpecs, ModelOptions, ModelRequest checks, result semantics, and the Provider reasoning mapping boundary.
