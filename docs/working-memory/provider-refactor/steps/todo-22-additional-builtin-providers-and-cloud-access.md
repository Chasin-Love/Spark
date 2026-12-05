# 22 Additional Built-in Providers and cloud-platform Access

> Status: draft
>
> Date: 2026-08-26
>
> Source: the additional Provider scope already confirmed in the Spark Built-in Config content consolidation; split out of Todo 21 to avoid config-responsibility refactoring and new
> Provider/Access integration blocking each other
>
> Related tasks: [`21`](./todo-21-zcode-builtin-config-ownership-and-model-activation-order.md)
>
> Related design: [`Provider and Model configuration system overview`](../design/registry/provider-and-model-configuration-overview.md),
> [`configuration.md`](../design/registry/configuration.md)

## 0. Task positioning

This Todo independently takes over the ordinary aggregation-gateway and cloud-platform Providers not yet in the current `config/provider/zcode-builtin.json`. Todo 21 continues
closing out Provider/Model config responsibility, enablement, ordering, Settings and Access ownership; it does not, while waiting for new Provider Adapters or Access Types,
expand the implementation critical path.

Built-in only means the template is maintained inside Spark, not that a Spark account is used. Whether a new ordinary Provider enters the selectable model set by default is decided by the Template Model's `enabled`; the Provider top-level `enabled` is no longer used to express joining the config or execution eligibility:

```text
Template Model Rule
└─ enabled = false (default)
```

After the user picks from "add provider", a Personal Provider Instance is created, and the corresponding Personal Model Rule saves model enable/disable and access material; it enters the Registry only after the config is complete.

## 1. Current candidate scope

### 1.1 Prefer verifying the existing API Access can fully express it

- OpenRouter；
- OpenCode Zen；
- Microsoft Azure AI Foundry / Azure OpenAI；
- Volcano Engine Ark。

These Providers join as ordinary Built-in Provider templates only when the existing `api.type + api.baseURL + access.type="api"` can accurately express the real Endpoint, Header, request parameters and
model ID semantics. Just because a service claims OpenAI-compatible, the final request-body and
response-stream verification must not be skipped.

### 1.2 Clearly needs a new Access design

- AWS Bedrock。

Bedrock's Region, credential source, request signing, Endpoint generation and model identity cannot be disguised as an ordinary API Key + handwritten URL. Before formal implementation,
Bedrock Access, Adapter assembly, the Settings form, credential lifecycle and Local/Remote Environment boundaries must be designed first.

### 1.3 Currently excluded

- Google Gemini native Provider;
- Google Vertex AI。

Google-related integration is currently unsupported; do not opportunistically build an Adapter or Access Type in this Todo. Redesign based on the official interfaces of the time when it is re-proposed in the future.

## 2. Common principles

1. Provider templates enter the same Spark Built-in Release; no restoring Catalog, Preset or a remote second fact source;
2. Provider identity, API, Endpoint template and Access belong to Built-in Provider Config;
3. Model Properties, Option Specs, Reasoning Mapping and necessary request-encoding facts belong to Built-in Model Config Rules;
4. Ordinary Providers get no hardcode by Provider ID or Model ID in Adapter/Runtime;
5. Every new Provider must have final HTTP request/response contract evidence; proving only that the SDK factory can be created is not enough;
6. Settings uses Todo 21's "add provider" entry, explicit `builtin`, enablement and ordering contract;
7. A local workspace uses Local Host config; a remote workspace uses Remote Host config and credentials; local facts are not projected from the Renderer;
8. Do not publish Built-in templates that look configurable but are not actually executable for not-yet-implemented Access/Adapters.

## 3. Pre-implementation design

### 3.1 OpenRouter and OpenCode Zen (migrated)

> This section has migrated to [Todo 79: OpenRouter / OpenCode Provider integration boundary and existing basis](./todo-79-openrouter-opencode-provider-integration-boundary.md). Todo 22 still keeps the Azure, Volcano Ark and AWS Bedrock planning and should not be marked complete as a whole.

- Confirm the public API Schema used;
- confirm whether model IDs contain `/` and how they are handled in structured `ModelSelection`;
- confirm the actual requests/responses of reasoning, tool call, structured output, web search and usage;
- confirm the Endpoint, API Key management URL and recommended model members;
- confirm whether the current Adapter needs any evidence-backed narrow compatibility facts.

See Todo 79 for details. The original OpenRouter/OpenCode discussion is kept as a migration index and is not maintained here in duplicate.

### 3.2 Azure

- Confirm the relationship of resource Endpoint, Deployment and Model ID;
- confirm whether the API version belongs to static API config, Endpoint query or an Adapter option;
- confirm the API Key Header and response protocol;
- if the existing API Access cannot fully express it, upgrade the Access/API design first; do not write a half-done entry in the Built-in JSON.

### 3.3 Volcano Ark

- Confirm Endpoint/Deployment ID, API Key and model identity;
- confirm the current OpenAI-compatible Adapter's request and streaming-response compatibility;
- confirm recommended models and their complete Model Config Facts.

### 3.4 AWS Bedrock

- The domain structure of the new Access Type;
- Region, static credentials, credential references and the request-time refresh boundary;
- the Transport location of SigV4 or the current formal signing protocol;
- the security boundary of automatic Endpoint generation vs custom Endpoints;
- the mapping between Bedrock Model IDs and the Provider's raw Model IDs;
- credential entry and execution ownership on Desktop, CLI, Web/Remote Host;
- Connectivity, error normalization and log redaction.

## 4. Acceptance principles

Each Provider must prove at least:

```text
Built-in Provider Template
        +
Personal Access/Endpoint Overlay
        +
Built-in Model Config Rules
        |
        v
complete Registry Provider/Model
        |
        v
real generate + stream requests
```

and cover:

- Template Model defaults to `enabled=false`; after creating a Personal Provider Instance, the corresponding Personal Model Rule saves model enable/disable;
- when access material is missing, keep the Settings editable state but do not enter the Registry;
- Model Rules can resolve the complete Properties, Options and Reasoning Mapping;
- Tool Call, Structured Output, Reasoning and Usage have at least representative real-request evidence;
- deleting a provider only deletes the Personal config; the Built-in template falls back;
- Provider/Model ordering follows Todo 21;
- Local/Remote Environments do not mix config or credentials;
- typecheck, Lint, config integrity and related Adapter tests pass.

## 5. Non-goals

- Do not release the above half-done Providers early in Todo 21;
- no Google Gemini or Vertex AI support;
- do not force-model Bedrock as an ordinary API Key Provider;
- no promise that arbitrary models behind all aggregation gateways have identical capabilities;
- no restoring models.dev, Catalog, runtime inference by model name or Provider family hardcode;
- no unified refactor of all `/client/configs` consumers.

## 6. Draft-state exit conditions

This Todo may change to "ready for execution" only after the following complete:

1. Respectively confirm the existing Adapter/Access expressibility of OpenRouter, OpenCode Zen, Azure and Volcano Ark;
2. complete the AWS Bedrock Access special-topic design;
3. confirm the first batch of Built-in models and authoritative fact sources for each Provider;
4. confirm implementation slices and real-request verification conditions;
5. write the final Provider/Access contract into the Design Tree.
