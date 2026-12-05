# Spark CLI Model design v2

> **Historical design note (2026-08-24)**: this document records the model-layer design before the Provider Refactor. The
> mutable AI SDK Registry, Model Catalog, `models.dev`, capability/thinking-level derivation by modelId and the
> `providerOptionsByLevel` Runtime projection described here have all been retired and are no longer the current implementation contract. For the current authoritative design see
> [Model Contract](../../../../../../docs/working-memory/provider-refactor/design/model/contract.md)、
> [Registry Configuration](../../../../../../docs/working-memory/provider-refactor/design/registry/configuration.md)
> [Model Creation](../../../../../../docs/working-memory/provider-refactor/design/registry/model-creation.md).
> The rest of this document is kept only as historical background and cannot be used as a basis for new implementation.

## Document positioning

This document is the model-layer design of Spark v2. `ModelRef`, the provider-neutral request/result,
the AI SDK registry/runner, the model capability catalog and the core runtime wiring have entered
`L2 Implemented Contract`; the user-configurable gateway/custom provider, remote catalog sync and
complex provider fallback remain at `L1 Candidate Contract`.

The previous design was too heavy. This one starts over and revolves around only two lines:

- provider-agnostic: the model layer takes multiple providers as its base abstraction, and is not tied to one vendor's API shape or a few compatible backends.
- Vercel AI SDK: the runtime abstraction that unifies different provider APIs in the TypeScript ecosystem.

---

## 1. Core judgment

Spark should not implement the request format of every model API from scratch.

The main path of the model layer should be:

```text
Spark core intent
  -> adapters/model converts messages, tools and config into AI SDK calls
  -> Vercel AI SDK provider / OpenAI-compatible provider
  -> adapters/model converts stream, tool call, usage and error back into Spark events
```

The AI SDK is a runtime dependency inside the adapter and does not enter core. core knows only Spark's own messages, tools, permissions, session events and trace.

The default AI SDK provider transport can also, per the remote config of
[`provider-endpoint-routing.md`](./provider-endpoint-routing.md), rewrite an explicit
provider endpoint before the final network egress. This capability does not modify provider config and does not enter core/session state.

The benefits of doing so:

- No rewriting streaming, tool calling and structured output for every provider.
- The first version's config surface directly supports only three provider kinds: `anthropic`, `openai`, `openai-compatible`.
- A user-declared custom provider goes through `openai-compatible` first in the first version; the AI SDK provider registry, `gateway` and the custom factory are used only for trusted internal extensions.
- Spark keeps only the parts a coding agent must control itself: tool permissions, session, compact, trace, artifact, cross-platform I/O.

---

## 2. Design basis

### 2.1 Provider-agnostic boundary

The model layer of a multi-provider coding agent needs these engineering boundaries:

- The user-visible model is `provider/model`.
- Provider config contains kind, API address, environment variables, options and models.
- The provider runtime is responsible for `list`, `getProvider`, `getModel`, `getLanguage`, `defaultModel`.
- The request is finally handed to the Vercel AI SDK's `streamText`.
- All provider differences are centralized in `ProviderTransform`, for example message cleaning, tool call id, cache marker, reasoning parameters, unsupported media and providerOptions.
- Message history records the `providerID` and `modelID` that produced the message, and after switching models the old provider's private metadata is not reused.

Spark's approach:

- Use `provider/model` as the unified model reference for the CLI, config and session events.
- Parse it early into `{ providerId, modelId }` internally.
- Use one centralized transform layer to handle provider differences.
- Every assistant/tool history entry records the model used at the time, to avoid polluting the request when switching models.

### 2.2 Vercel AI SDK

Key capabilities of the AI SDK:

- `generateText` and `streamText` are the unified entries for text generation and streaming generation.
- The provider registry can put multiple providers in one registry and access models by simple strings.
- AI SDK providers cover mainstream model services and cloud platform providers.
- `@ai-sdk/openai-compatible` supports OpenAI-compatible APIs.
- tool calling, structured output, reasoning, providerOptions and middleware all have unified abstractions.
- The Vercel AI Gateway supports specifying provider/model with a string of the form `<provider>/<model>`, and handles multiple providers through a unified entry.

Spark's approach:

- Call `streamText` / `generateText` inside the adapter, instead of implementing the provider wire protocol itself.
- The provider registry is used to assemble available models; `gateway` and the custom factory belong only to the trusted internal config of the adapter/bootstrap and cannot be declared through user file config.
- Provider-specific advanced capabilities enter the adapter through controlled `providerOptions`, not core.
- In the first version, a Gateway/proxy on the user config surface should still go through `openai-compatible`. The adapter may internally accept an already-built `gateway` provider config for trusted bootstrap injection or tests, but the file config schema does not accept the `gateway` kind; if it is to be opened to user config later, the auth, proxy, audit, error and test contracts must be added first.

AI SDK documentation entry points:

- <https://ai-sdk.dev/docs/ai-sdk-core/provider-management>
- <https://ai-sdk.dev/docs/reference/ai-sdk-core/provider-registry>
- <https://ai-sdk.dev/docs/ai-sdk-core/generating-text>
- <https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling>
- <https://ai-sdk.dev/providers/openai-compatible-providers>
- <https://vercel.com/docs/ai-gateway/models-and-providers>

---

## 3. Module boundaries

The model layer is split into only four pieces, with no further over-splitting.

### 3.1 Model Config

Responsible for reading config and producing provider definitions. The model run config must come from explicit user, project, session or CLI config; the system default config provides no directly callable provider/model.

The minimal user config shape is provider-first: `provider` declares the connection and model metadata, and `model`
saves only the `provider/model` reference of the current main model.

```json
{
  "$schema": "https://zcode.ai/schema/config-v2.json",
  "provider": {
    "deepseek": {
      "kind": "openai-compatible",
      "name": "DeepSeek",
      "options": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "sk-..."
      },
      "models": {
        "deepseek-v4-pro": {
          "name": "DeepSeek V4 Pro"
        }
      }
    }
  },
  "model": "deepseek/deepseek-v4-pro"
}
```

When the main model and the lightweight model need to be told apart explicitly, `model` expands into a role map, but the role value must still be a
`provider/model` reference:

```json
{
  "provider": {
    "deepseek": {
      "kind": "openai-compatible",
      "name": "DeepSeek",
      "options": {
        "baseURL": "https://api.deepseek.com",
        "apiKey": "sk-..."
      },
      "models": {
        "deepseek-v4-pro": {},
        "deepseek-chat": {}
      }
    }
  },
  "model": {
    "main": "deepseek/deepseek-v4-pro",
    "lite": "deepseek/deepseek-chat"
  }
}
```

`model` and `model.main` / `model.lite` must point to a provider/model explicitly declared in `provider`.
The config file supports neither an inline model target nor the old `small_model` / `model.small` compatibility keys.

```json
{
  "$schema": "https://zcode.ai/schema/config-v2.json",
  "provider": {
    "provider-auth-zai": {
      "kind": "openai-compatible",
      "name": "Z.AI",
      "options": {
        "baseURL": "https://api.z.ai/api/coding/v1",
        "apiKey": "sk-..."
      },
      "models": {
        "glm-5": {
          "name": "GLM-5",
          "reasoning": {
            "enabled": true,
            "levels": ["low", "medium", "high"],
            "defaultLevel": "medium"
          },
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"]
          },
          "limit": {
            "context": 200000,
            "output": 8192
          }
        },
        "glm-4.7": {
          "name": "GLM-4.7"
        }
      }
    }
  },
  "model": {
    "main": "provider-auth-zai/glm-5",
    "lite": "provider-auth-zai/glm-4.7"
  }
}
```

`provider.*.kind` is how a provider adapter is resolved in user file config. The first version allows only `anthropic`, `openai`
and `openai-compatible`; other kinds (including the `gateway` / `custom` usable inside the adapter) must be rejected by the config schema. The config file does not expose an `npm`
field, to avoid making dynamic package loading a user contract. If dynamic npm providers are supported later, the permission,
install, cache, audit and error contracts must be added first.

`provider.*.models.*` is model capability metadata, and is projected into `modelCatalog.overrides` on load:
the key of the models map is by default the runtime model id and is passed as is to the matching AI SDK provider; `name`
is only a display name. If aliases are supported in the future, the mapping between key and runtime id must be made explicit through a separate field and tests.
`reasoning` says whether thinking and selectable thinking levels are supported, `modalities.input` / `attachment` say whether images are supported,
`limit.context` and `limit.output` give the context window and maximum output. Capability metadata alone cannot make a model usable;
a runnable model must still be selected explicitly by `model` or `model.main` / `model.lite`.
`models.*.options` and `reasoning.providerOptionsByLevel.*` can hold raw parameters of that kind;
on load the config service wraps them by `kind` into the AI SDK `providerOptions` namespace, for example
`openai-compatible` is normalized to `openaiCompatible`.
When `provider.*.models.*` has no explicit `reasoning` metadata, the config-derived default reasoning
must generate provider options by provider kind: GLM / DeepSeek defaults derived from the model id must not be applied as
OpenAI-compatible first and then handed to the Anthropic-compatible transport, otherwise the TUI/Spark app-server would show thinking
as enabled, but the final Anthropic-compatible request body would not contain `thinking`. For `kind: "anthropic"`, the
GLM / non-V4 DeepSeek default switch must map to `providerOptions.anthropic.thinking.type`;
`deepseek-v4*` must map to `providerOptions.anthropic.thinking.type = "enabled"` and
`providerOptions.anthropic.effort = level`。

### 3.1.1 DeepSeek V4 Pro compatibility

The thinking switch of DeepSeek V4 is enabled by default, and the user only chooses the reasoning effort. The OpenAI-compatible
interface splits the thinking switch and the reasoning effort into two parameters: the Spark config/policy layer
expresses the thinking extension through `providerOptions.openaiCompatible.thinking.type`, and the adapter projects the canonical
namespace to the provider-name namespace the SDK actually reads, so that the top level of the final HTTP body sends
`thinking.type` and must not contain the literal `extra_body`;
`reasoning_effort` accepts only `high` / `max`. The Anthropic-compatible
interface's final request likewise exposes only the two levels `high` / `max`, controlling strength through `output_config.effort`;
the input field Spark passes to the AI SDK is `providerOptions.anthropic.effort`, which the SDK maps to the final
`output_config.effort`。
Spark keeps the same contract for `deepseek-v4*`:

- The model default policy declares the canonical reasoning levels of DeepSeek V4 as
  `high` / `max`, with the default level `max`.
- Under the OpenAI-compatible transport, every DeepSeek V4 reasoning level must generate both Spark
  canonical provider options: `providerOptions.openaiCompatible.reasoningEffort` and
  `providerOptions.openaiCompatible.thinking.type = "enabled"`. The SDK maps the two separately to the top-level
  `reasoning_effort` and `thinking.type`; the final request must not contain the literal `extra_body`.
- Under an Anthropic-compatible injected target, the Spark app-server likewise shows only `high` / `max`, and outputs
  `providerOptions.anthropic.effort = level` and
  `providerOptions.anthropic.thinking.type = "enabled"`。
- The model id of DeepSeek V4 cannot decide the transport. A model injected by the Spark app-server still defaults to Anthropic-compatible;
  only when the client explicitly passes a provider kind or config target, or hits the separate GPT-prefix OpenAI native
  routing policy, does it switch to another transport.
- For compatibility with old thought levels, `low` / `medium` normalize to `high` and `xhigh` normalizes to `max`;
  these aliases are not shown externally as canonical levels for new sessions.
- The runtime request must still come from explicit `model` / `provider` config; the catalog provides only the display name and capability metadata.
- The Model transform recognizes the `deepseek-v4` series in the model id, and replays
  `providerOptions.openaiCompatible.reasoning_content` on historical assistant messages. Ordinary assistant history sends this field only when non-empty
  reasoning text exists (including an existing non-empty `reasoning_content`); when there is no non-empty reasoning no
  empty field is created. Assistant history with a tool call keeps the existing compatibility behavior: even if there is temporarily no replayable reasoning text,
  an empty string may be sent, to satisfy the backend's requirement on the message shape of tool-call continuation turns.
- This `reasoning_content` compatibility logic applies only to the OpenAI / OpenAI-compatible transport.
  If DeepSeek or an aggregation gateway connects through the Anthropic-compatible transport, the historical assistant
  `reasoning` blocks must be kept as Anthropic reasoning/thinking content and must not be rewritten into
  `openaiCompatible` provider options。
- The runtime must save the reasoning/thinking returned by the model as a provider-visible assistant content block
  in in-memory history and the session part; when a later tool-result request replays the same assistant turn,
  it cannot keep only the tool call and drop the reasoning block.
- This history replay contract is a general Anthropic-compatible policy, not a special case for DeepSeek or MiMo.
  Whenever any Anthropic-compatible provider returns
  `thinking` + `tool_use` in thinking mode, the next request with a `tool_result` must replay the thinking block in the same
  assistant message.
- The AI SDK Anthropic provider sends only when the reasoning part carries Anthropic reasoning metadata
  a `thinking` block; if the compatible backend returns no signature, Spark must, in the Anthropic
  transport's history transform, add `anthropic.signature = ""`, to avoid
  the reasoning being silently dropped by the AI SDK as `unsupported reasoning metadata`.
- When DeepSeek V4 Anthropic-compatible replays assistant tool-call history, if the runtime did not
  capture a replayable reasoning block, it must also synthesize an empty `thinking` block before `tool_use` and add
  `signature = ""`. This covers scenarios such as streaming recovery and the provider not exposing thinking deltas,
  ensuring the existence requirement of the `content[].thinking` field of DeepSeek thinking mode is not lost in later
  `tool_result` requests.
- When the Runtime aggregates streaming reasoning it cannot assume the provider always sends `reasoning_start` first;
  on receiving an isolated `reasoning_delta` it must also create and save a reasoning block.
- The final request projection must remove reasoning blocks with `text === ""` and no `providerOptions` key at all,
  to avoid sending a streaming empty shell without provider semantics to the backend. This rule acts only on the request-local transform and
  does not modify in-memory history or session parts; whitespace is not an empty string, and any known or unknown
  provider metadata is kept as opaque data. The empty thinking placeholder for tool calls of DeepSeek V4 Anthropic-compatible
  is synthesized after filtering per the previous rule, so it is not affected.
- When DeepSeek OpenAI-compatible replays, the adapter aggregates non-empty `reasoning` blocks into the message-level
  `providerOptions.openaiCompatible.reasoning_content` and removes the reasoning block from the `content` array.
  An empty reasoning block of an ordinary assistant must be removed as well, and must not cause an empty
  `reasoning_content` to be created; an assistant with a tool call still follows the empty-string compatibility behavior above.

### 3.1.2 MiMo reasoning_content replay compatibility

When thinking mode is on and there is tool-call history, MiMo series later multi-turn requests must pass back the full
`reasoning_content` of assistant history. Spark keeps, for any MiMo model, the same contract as the DeepSeek V4
OpenAI-compatible replay:

- The Model transform recognizes a provider id of `mimo`, or a model whose model id starts with `mimo`
  case-insensitively.
- This compatibility logic applies only to the OpenAI / OpenAI-compatible transport; the Anthropic-compatible
  transport does not rewrite reasoning blocks.
- When OpenAI-compatible replays, the adapter aggregates non-empty `reasoning` blocks in assistant history into the
  message-level `providerOptions.openaiCompatible.reasoning_content` and removes the reasoning block from the `content`
  array.
- An ordinary assistant with no replayable reasoning text does not send an empty string; an assistant with a tool call
  keeps the existing empty-string compatibility behavior, keeping the message shape of the later tool result request stable.

Principles:

- Spark's own environment variables keep using the `ZCODE_` prefix.
- If no `~/.spark/cli/config.json` containing a model config, project config, session config or CLI override is loaded, the model request must fail, with the error code `model_config_missing`.
- Neither `modelCatalog.overrides` nor `SPARK_API_KEY` can make a model usable on its own; they only provide capability metadata or a key fallback.
- `SPARK_MODEL` is the only entry that can declare the currently runnable model from an environment variable. When a non-empty `SPARK_MODEL` exists, the env scope generates a complete main model target and overrides the `model` config in user/project `config.json` by config priority; this is equivalent to this process ignoring the model choice and provider connection in the files. CLI/session override is still higher than env.
- The env model target uses the `anthropic` adapter by default. `SPARK_MODEL` can be a bare model id, in which case the provider id defaults to `anthropic`; or `provider/model`, in which case the provider id is the prefix before the slash, but the adapter kind is still `anthropic`, for Anthropic-compatible gateways. `SPARK_BASE_URL` is used as the base URL of that target only when `SPARK_MODEL` is in effect; setting `SPARK_BASE_URL` alone does not make a model usable and does not rewrite file config.
- A non-empty but unparseable `SPARK_MODEL` is a config error; startup must fail and keep the original parse error cause; it must not silently fall back to the file model config.
- The env model target does not write `SPARK_API_KEY` into the runtime config. The API key keeps being resolved at the model registry boundary by the existing fallback: standard provider key, provider-derived key, and finally `SPARK_API_KEY`.
- The API key is read from `model.apiKey` / `model.main.apiKey` / `model.lite.apiKey` first; when config does not provide it, the adapter may fall back to environment variables, for example a provider-derived key, a standard provider key or `SPARK_API_KEY`.
- `apiKeyEnv` is not exposed as a user config field. Environment variable names are an adapter-internal compatibility policy and do not enter the long-term user config surface.
- `headers` supports a custom string map, passed to the provider adapter as is, but logs, errors and session events must go through sensitive-field redaction.
- The CLI entry is responsible for looking up the nearest `.env` upward from the current working directory at runtime and loading it into the environment; existing shell environment variables take priority and are not overridden by `.env`.
- The build flow must not read `.env` or inline an API key into the `dist` output, to avoid stale secrets and secret leaks.
- core does not read `process.env`.
- Config only declares the model target and provider connection parameters, and cannot directly create network requests or SDK instances.
- Model capability metadata does not store an API key and does not decide which model is used currently; it only provides provider/model capability metadata, and explicit user config always takes priority.

### 3.2 Model Registry

Responsible for assembling the provider config into an AI SDK provider or provider factory.

Responsibilities:

- Register built-in providers.
- Register the OpenAI-compatible provider.
- In the first version, file config rejects provider kinds other than `anthropic`, `openai` and `openai-compatible`.
- The registry typed API can assemble a `gateway` provider config and a custom provider factory passed in by a trusted caller; these are not a long-term user config surface and cannot bypass the config schema, permission and audit boundaries.
- If the AI Gateway or a custom provider package is to be opened to user config later, the permission, install, cache, audit and error contracts must be added first.
- Parse `provider/model`.
- Return the provider model handle to the request runner.

Does not do:

- Does not expose the AI SDK `LanguageModel` in core.
- Does not write secrets into session events.
- Does not silently swallow provider init errors.

### 3.3 Model Runner

Responsible for one model request.

Responsibilities:

- Receive core's provider-agnostic request intent.
- Call the transform, turning Spark messages/tools into the AI SDK `ModelMessage` / `ToolSet`.
- Call `streamText` or `generateText`.
- When calling the AI SDK, `allowSystemInMessages: true` must be set explicitly. Spark's system message
  is built and audited uniformly by the core/context builder and is part of this project's formal context contract; do not let the AI SDK's
  generic safety hint be written straight to the user-visible `stderr`, and the runner layer must not use the global
  `AI_SDK_LOG_WARNINGS` or coarse stderr silencing to hide other provider diagnostics. The Spark Protocol
  stdio entry may install a dedicated warning logger that writes AI SDK warnings into structured logs, to keep ordinary text from
  polluting the NDJSON protocol frames on stdout.
- Convert the AI SDK stream back into Spark model events.
- Hand tool calls to the Spark ToolRuntime, instead of letting tools bypass the permission system.
- Normalize usage and errors.
- Propagate the current `TraceContext.traceId` in the HTTP header of every outbound model request, so that the provider, gateway, proxy and local logs can be linked by the same `traceId`.

Principles:

- Tool execution still goes through the Spark tool lifecycle: schema, permission, trace, adapter I/O, artifact.
- The AI SDK is only responsible for the model-side tool calling protocol and streaming.
- Tools with side effects do not rely on the AI SDK's approval as the only safety boundary.
- Header injection happens at the adapter per-request call layer, not at the provider static config layer; the same provider factory is reused by multiple sessions/turns, so the dynamic `traceId` cannot be fixed into the provider config.

The adapter per-request layer uniformly sends the following attribution headers on outbound model requests:

- `x-request-id`: required, equal to the `requestId` of the current physical model request.
- `x-zcode-trace-id`: required, equal to the `traceId` of the current model request.
- `x-session-id`: sent when a session exists, using the session id with the internal prefix stripped.
- `x-query-id`: sent when a query exists, using the query id with the internal prefix stripped.
- `x-zcode-session-type`: required, and can only be `main`, `subagent`, `side_chat` or `other`.
  `selection_side_chat` (including `/side`, `/btw`) maps to `side_chat`. The runtime model handle
  binds the host session type uniformly; title, Memory and tool-internal requests inherit the host; standalone workspace requests are `other`.
  Independent of the purpose field below, and the session type is not overwritten by purpose. For the full semantics see
  `docs/superpowers/specs/2026-06-09-agent-model-request-session-header-design.md`。
- `x-zcode-query-source`: sent when a legal `metadata.querySource` exists, keeping call purposes such as `compact`,
  `session_title`, `project_memory_extract`. After trimming leading and trailing whitespace only 1-128
  ASCII letters, digits, underscores, dots, colons or hyphens are accepted; when missing or illegal it is omitted, and does not fall back to a static header
  of the same name. generate/stream, retries and requests that skip the transcript share this rule.
- `x-zcode-session-features`: capability tags used so far in this session (such as `workflow_cmd`, `workflow_auto`),
  comma-separated, in dictionary order, only growing. Omitted when there are no tags or the value is illegal; not sent for standalone workspace requests; a static provider
  header of the same name is removed. For the owner, inheritance and cold-resume rules see [session-features-header.md](session-features-header.md).

In the source headers of model requests (`buildCliSparkSourceHeaders`, and the shared source headers reused by the provider endpoint routing config GET),
`X-Client-Language` takes its value by the following priority:

1. The environment variable `SPARK_CLIENT_LANGUAGE`: written by Desktop with the current UI language when it starts the Agent subprocess
   (BCP-47, such as `zh-CN`, `en-US`, `ja-JP`, `ru-RU`, `ko-KR`).
   - Purpose: the Agent process's `Intl` only represents the system language; when the App starts from Finder/Dock there is no `LANG`,
     Node ICU falls back to `en-US`, and when the UI is set to Japanese/Russian/Korean the model request still sends `en-US`.
   - The value is trimmed and must be printable ASCII; an empty or illegal value counts as unset, falls to the next item, and neither errors nor blocks the request.
   - Read only at spawn: after a UI language switch, it takes effect for the next started Agent process (existing processes are not restarted).
   - The standalone CLI/TUI does not set this variable; it takes effect equally when the user sets it manually.
2. The process `Intl.DateTimeFormat().resolvedOptions().locale` (the original rule).
3. `unknown` when neither exists.

Injector: the local Desktop Host writes it in `resolveSpawnEnv` (`resolveClientLanguage`, i.e. the live UI language pushed by Main);
the desktop-attached remote Host (SSH/WSL/Docker Source Server) is a resident daemon shared by multiple Desktops with no
Desktop->Agent language channel, and still falls back by item 2; cross-environment sync will be designed separately. Tests: `tests/model-config.test.ts`,
`tests/provider-endpoint-routing-source-headers.test.ts`。

Fine-grained diagnostics such as `turnId`, `spanId` and `parentSpanId` enter only model status events, session events,
trace spans and structured logs, and do not enter provider-visible HTTP headers. The attribution headers above are used only for statistics,
diagnostics and audit, and not as a basis for authentication, billing, rate limiting or business routing.

If a legacy call passes no `TraceContext` or metadata trace, the adapter may create a fallback `traceId`, but must guarantee that the status event, logs and request header use the same value. The runtime main path must still pass `TraceContext` explicitly.

### 3.4 Model Transform

This is the most important boundary of the model layer.

Responsibilities:

- Spark message -> AI SDK message。
- Spark tool contract -> AI SDK tool。
- Spark artifact/attachment -> content supported by the provider.
- providerOptions injection.
- usage/error/event normalization.

The first version does only the necessary transforms:

- Drop incompatible provider metadata when switching models.
- Unsupported image, PDF, audio and other input is turned into an explicit model-visible hint or a user-visible error.
- A tool result over budget is truncated and returns an artifact reference.
- A pending/running tool call is filled in as an interrupted result when a request resumes.
- providerOptions may only come from the config allowlist or an explicit role policy from the caller.

Later provider quirks can keep being added here, but must not be scattered into the agent loop.

---

## 4. Core data

### 4.1 ModelRef

The Spark session internally stores a structured model reference:

```text
providerId
modelId
source
role
variant?
```

The user can type `zai/glm-5`, but the session event does not store the bare string as the only fact.

### 4.2 ModelLevel and ModelRole

Spark's first version defines only two model capability levels:

- `main`: the main model, responsible for ordinary conversation, code changes, the tool loop, complex reasoning and default subtasks.
- `lite`: the lightweight model, responsible for titles, short summaries, hook judgments, light classification and low-risk small structured tasks.

`lite` is optional config. When `lite` is not configured, the runtime must resolve `lite` to the current `main`, rather than force a second model, second provider or extra environment variable.

ModelRole describes the purpose of a request and is not the same as the model level. The first version supports only a few roles:

- `main`
- `lite`
- `compact`
- `review`
- `subagent`

Default policy:

- `main` comes from user config or CLI arguments.
- `lite` comes from `model.lite`; when not configured it inherits `main`.
- `compact` inherits `main` by default, and can later point to `lite` or a standalone model through a role policy.
- `review` inherits `main` by default, and can later point to a stronger or more conservative model through a role policy.
- `subagent` inherits the parent by default; agent config can explicitly override it to `main`, `lite` or a full `provider/model`.

Config policy:

- Single-model config uses `model: "provider/model"` directly, and multi-role config uses `model.main` / `model.lite`.
- The old `small_model`, `model.small` and inline model target are no longer config input; the config schema should reject these shapes.
- The old implementation's `model.compact` is not a user config item; compact is a request role that resolves to `main` by default.
- The session event must record the finally resolved `ModelRef` and role, for example `role: "lite"`, to avoid being affected by config drift again on recovery.

For the implementation plan see [`lite-model-plan.md`](./lite-model-plan.md).

### 4.3 Model Config (compatibility config)

Model Config and Agent/Tools are **two independent dimensions**:

| Dimension | Deciding factor | Owner |
| ----------------- | ---------- | -------------- |
| **Agent + Tools** | Role/capability | Decides "what can be done" |
| **Model Config** | API compatibility | Decides "how to do it" |

Model Config is mainly for handling **API compatibility differences between models**, and in code a thin layer of `if` usually solves it.

| Compatibility scenario | Example |
| -------------- | --------------------------------------------------------------- |
| **Capability support** | Some models do not support tool calling, streaming or reasoning |
| **Parameter defaults** | Different models have different defaults for maxTokens and temperature |
| **Request format** | Some models need special headers, body fields or prompt formats |
| **Response parsing** | Different models' error formats and tool call structures need normalizing |

**Design principles:**

- Keep Model Config thin, and do not over-abstract
- Converge compatibility handling in the adapter layer, not core
- Do not make config for what an `if` can solve, and do not make code branches for what config solves

```typescript
interface ModelConfig {
  supportsTools?: boolean; // default true
  supportsStreaming?: boolean; // default true
  supportsReasoning?: boolean; // default false
  maxContextTokens?: number; // used for context window calculation
  defaultMaxTokens?: number;
  defaultTemperature?: number;
  requiresThoughtTag?: boolean; // some models need a tag added in the prompt
}
```

### 4.4 Model Catalog and Reasoning Level

Model capability metadata no longer comes from a bundled `catalog.json` or a local `models-catalog.json`. The effective catalog starts from an empty set and is composed jointly of the `provider.*.models.*` projection, the `modelCatalog.overrides` of `config.json` and the deterministic model default policy. The override key uses `provider/model`, splitting provider and model at the first `/`, and a model id may itself contain `/`. The catalog cannot provide a default runnable model; the Spark app-server/TUI may only offer explicitly configured models as options for the current session, and the catalog is only used to supplement the capability, display name and reasoning levels of these models.

Reasoning capability keeps two levels at once:

- `supportsReasoning`: a coarse-grained switch used to judge whether a model has reasoning/thinking capability.
- `reasoning.levels`: an optional level list used by the Spark app-server, TUI or other clients to show choices.

Example:

```json
{
  "modelCatalog": {
    "overrides": {
      "openai/glm-4.7": {
        "supportsReasoning": true,
        "reasoning": {
          "enabled": true,
          "levels": ["low", "medium", "high"],
          "defaultLevel": "medium",
          "providerOptionsByLevel": {
            "high": {
              "reasoningEffort": "high"
            }
          }
        }
      }
    }
  }
}
```

Rules:

- capability metadata only declares capability and does not decide which model the current session uses.
- A config override only overrides the specified fields and does not require copying the whole model declaration.
- When only `supportsReasoning` is configured, it means a boolean capability override; if the provider/model id can hit
  the `Model Default Policy`, the catalog service fills in the matching reasoning level or thinking toggle.
  A model that is completely unknown and hits no default policy does not get levels out of thin air.
- When `reasoning.levels` is configured, it is by default treated as `supportsReasoning: true`, unless `reasoning.enabled: false` is explicit.
- The session stores only the currently selected model and thought level; after a model switch the catalog recomputes the available levels.

### 4.4.1 Model Default Policy

Spark allows maintaining a very thin layer of model default policy outside the catalog, to handle the scenario where "the model id can already be recognized,
but the user did not write full capability metadata in `config.json`". The policy only fills capability defaults and does not make a model usable;
A runnable model must still be selected explicitly through `model` / `model.main` / `model.lite`, and the provider must be configurable.

Merge and fallback order:

1. `provider.*.models.*` is first projected into `modelCatalog.overrides`; explicit `modelCatalog.overrides` then override the projected fields with the same key.
2. The Catalog service starts from an empty set; each override first takes the model default policy by provider/model id, then overrides the defaults with config fields.
3. When a pure catalog query hits a recognizable model id, it may return a synthetic capability containing only the default-policy fields, but it does not appear in `listCapabilities()` and does not make the model runnable.
4. The Runtime may still use its own fallback when capability is missing, for example the 200000-token default window of the compact policy.

Default policy:

- If the model id (allowing a compatible gateway prefix) exactly hits `kimi-k3`, `k3` or `k3-256k`,
  the default `contextWindow` is `1048576`, `1048576` and `262144` respectively, all three have
  `maxOutputTokens` of `131072`, and support vision input; reasoning contains `low` / `high` / `max`
  three levels, with the default `max`. OpenAI-compatible maps to
  `openaiCompatible.reasoningEffort`, and Anthropic-compatible maps to `anthropic.effort`
  (the AI SDK outputs `output_config.effort`); neither chain injects the `thinking` switch of K2.x.
- If the model id ends with `-[1m]` case-insensitively, the default `contextWindow` is `1000000`.
- If the model id equals `deepseek-v4-pro` or `deepseek-v4-flash` case-insensitively,
  the default `contextWindow` is `1000000`; when a compatible gateway encodes the provider into the model id,
  for example `deepseek/deepseek-v4-flash` or `deepseek-ai/deepseek-v4-pro`, matching uses the model name after the last
  `/`.
- This policy affects logic that depends on the model context window, such as context usage display, the auto compact threshold and the runtime
  context window after a model switch.
- If the model id contains `claude` case-insensitively, the default reasoning uses the depth levels
  `low` / `medium` / `high` / `xhigh`, with the default level `medium`, mapped to the Anthropic
  fixed-budget thinking: `anthropic.effort = level`, `anthropic.thinking.type = "enabled"`.
- If the provider id is `openai` and the model id contains `gpt` case-insensitively, the default reasoning
  uses the `low` / `medium` / `high` depth levels, with the default level `medium`, mapped to
  OpenAI native `reasoningEffort = level`. OpenAI-compatible GPT models use the same levels,
  but the provider option namespace is `openaiCompatible.reasoningEffort = level`. The canonical field of Native OpenAI
  is merged into the `openai` namespace only at the Adapter runner boundary, keeping the static options of the same namespace
  before handing it to the Responses SDK.
- If the model id starts with `deepseek-v4` case-insensitively, the default reasoning uses
  the two canonical levels `high` / `max`, with the default level `max`. Both levels enable
  `openaiCompatible.thinking.type = "enabled"`, and set respectively
  `openaiCompatible.reasoningEffort = "high"` / `"max"`。Anthropic-compatible
  the injected model uses the same set of canonical levels, but the provider options input maps to
  `anthropic.effort`, and the final request body is output by the AI SDK as `output_config.effort`.
  For compatibility with old levels, `low` / `medium` map to `high`, and `xhigh` maps to `max`.
- If the model id contains `glm` case-insensitively, or contains `deepseek` but is not the `deepseek-v4`
  series, the default reasoning is not levels such as `low` / `medium` / `high`, but a
  two-state `enabled` / `disabled` switch. The default is `enabled`.
- Models declared through `provider.*.models.*` of `config.json` but without explicit reasoning metadata, that are
  other `anthropic` or `openai-compatible` models, also use the two-state `enabled` / `disabled` switch by default;
  so the TUI/CLI/Spark app-server always have a selectable thought level for configured models. A pure catalog query does not synthesize a generic switch for a completely unknown model,
  to avoid widening catalog query semantics.
- The OpenAI-compatible switch `enabled` maps to the request provider option:
  `openaiCompatible.thinking.type = "enabled"`; `disabled` likewise maps to
  `"disabled"`. The Anthropic-compatible non-Claude switch maps to `anthropic.thinking.type`,
  and does not output the Claude-specific `anthropic.effort`.
- The GLM default policy does not set `clear_thinking: false`. Only after Spark can fully save and pass back the
  `reasoning_content` in assistant history can a "preserved thinking" policy be considered.
- If the model id contains `opus-4.7` or `opus-4-7` case-insensitively, the default reasoning
  levels include `low`, `medium`, `high`, `xhigh`, `max`, with the default level still `medium`.
  The default Anthropic provider options of each level use `anthropic.effort = level` and
  `anthropic.thinking.type = "adaptive"`, so the TUI, CLI and Spark app-server can all share the same Opus 4.7 thinking depth compatibility logic
  from catalog/config.
  This rule is for being compatible with the Claude Opus 4.7 in user config and its
  hyphen variant; it only fills reasoning metadata and provider options, and does not change the provider connection or runnable model selection.
- If a request goes through `@ai-sdk/anthropic` and the caller did not pass `maxOutputTokens` explicitly, the model adapter
  fills in `64000` by default. An explicit request value takes priority; this rule acts only at the request layer and does not change the catalog or the model default policy.
- If the user explicitly wrote the related capability fields in `config.json` or a catalog override, that explicit value takes priority over
  model default policy。

### 4.4.1 Reasoning effort command surface

The TUI local `/effort [list|<level>]` command reads the selectable thinking depths from the current model's `reasoning.levels`, and maps the selected level to the same `reasoning.providerOptionsByLevel[level]` runtime provider options. `/variant` is only an input compatibility alias and introduces no standalone model variant config.

The `/effort` entry of the interactive TUI uses a composer candidate popup of the same form as `/model`: when `/effort` or `/variant` is typed, it filters from the selectable level list exposed by the app/server, and after Tab/Enter selects, it submits an explicit `/effort <level>`. An empty `/effort`, `/variant` and the `list` argument are still answered by the command center with a plain-text list, as a path for non-popup clients and debugging.

A successful `/effort` switch only updates the current session runtime `modelProviderOptions` and the global `local_setting(model.reasoningLevel)` preference, and does not patch the `model` or provider config of `config.json`. A later new session reads this global preference when there are no explicit runtime provider options; if the current model does not support that level, it falls back to the `defaultLevel` of the model catalog or the first level.

### 4.5 ModelMetadata

The first version of metadata stays thin:

```text
displayName?
contextWindow?
maxOutputTokens?
supportsTools?
supportsJsonSchemaOutput?
cost?
```

This early metadata sketch is superseded for input/output formats. Current
runtime format facts use the complete Active Model
`properties.input_format` / `properties.output_format` contract documented in
`docs/working-memory/provider-refactor/design/model/input-output-format.md`.

Sources:

- User config.
- Provider static declarations.
- Optional remote models list.
- Fallback defaults.

No large model catalog is built. When a catalog is needed, the `models.dev` data source can be connected, but it is not P0.

---

## 5. Request flow

```text
user turn
  -> core selects ModelRef
  -> Model Registry resolves provider/model
  -> Model Transform compiles messages/tools/providerOptions
  -> Model Runner calls AI SDK streamText/generateText
  -> AI SDK returns the text/tool/reasoning/usage/error stream
  -> Model Runner converts to Spark session events
  -> ToolRuntime executes tools
  -> the next turn continues
```

`workspace/generateText` is a controlled short-text sidecar: the caller provides only a single user prompt,
and tools are not opened. Git commit message generation always uses `querySource = "git_commit_message"`;
the output budget of such a request is very small, and before calling `modelAdapter.generateText` the runtime must turn off the
reasoning/thinking provider options, to avoid the high reasoning level of the user's current session consuming all of
`max_tokens` on thinking tokens and returning empty text. The turn-off conversion must consume both
`modelRef` and the original provider options: an existing `thinking`/`enable_thinking` uses the matching direct
switch, and effort-only models that explicitly support `none`, such as GLM-5.2, write the canonical
`reasoningEffort=none`; it must not only delete effort, and must not synthesize `extra_body` again.

Key events:

- `model.selected`
- `model.request.started`
- `model.stream.delta`
- `model.tool_call.started`
- `model.tool_call.completed`
- `model.usage.recorded`
- `model.network.started`
- `model.network.retry_scheduled`
- `model.network.failed`
- `model.network.completed`
- `model.request.failed`
- `model.request.completed`

All events must carry `traceId`, `sessionId`, `turnId` and `ModelRef`.

The Model Runner exposes only the provider-neutral `ModelStatusSink` to the UI layer, and does not pass the AI SDK, HTTP library or raw provider error objects to the UI. The event shape is `ModelNetworkStatusEvent`, containing at least:

```text
type
timestamp
traceId
sessionId?
turnId?
requestId
model
transport          # http | sse | websocket
attempt
maxAttempts
```

`requestId` means one physical provider request, not the logical request of the whole user turn. Each time an adapter retry starts a new HTTP/SSE provider request, a new `requestId` must be generated and written into the event and the `x-request-id` header; the retry chain of the same turn is linked by the stable `traceId`, `sessionId`, `turnId` and the increasing `attempt`. The first attempt may reuse the `metadata.requestId` passed by the caller, and later attempts are forbidden to reuse that value.

Currently stable events:

- `model_request_started`
- `model_request_completed`
- `model_request_failed`
- `model_retry_scheduled`
- `model_stream_stalled`

`model_request_failed` must carry a stable `reason`, `retryable`, a safe `message` and an optional `statusCode`; `model_retry_scheduled` must carry `reason`, `delayMs`, `nextAttempt` and a safe `message`. The UI may only consume these stable fields and cannot depend on provider error text, headers, response body or SDK private fields.

---

## 6. Error handling

The first version defines only these stable errors:

- `provider_not_found`
- `provider_not_configured`
- `invalid_model_ref`
- `invalid_model_request`
- `model_not_found`
- `model_request_failed`
- `model_request_cancelled`
- `model_request_timeout`
- `model_rate_limited`
- `model_context_exceeded`

Error requirements:

- Keep the original cause.
- Give the user an actionable hint.
- Do not depend on provider error text for flow decisions.
- Do not leak the API key, headers or the full prompt.

Network request failure reasons are uniformly normalized into a stable enum, which in the first version includes:

- `rate_limited`
- `provider_overloaded`
- `server_error`
- `network_error`
- `timeout`
- `stream_idle_timeout`
- `stale_connection`
- `auth_refresh`
- `auth_failed`
- `cancelled`
- `context_exceeded`
- `invalid_request`
- `provider_not_configured`
- `proxy_error`
- `tls_error`
- `unknown`

The default internal retry of the AI SDK cannot meet the observability requirement, because the UI and logs cannot see the reason of each retry. The Spark adapter should set the SDK-internal `maxRetries` to `0`, implement its own retry loop at the adapter boundary, and publish a `ModelNetworkStatusEvent` at each failure, retry queueing and final failure. Default retries may only happen in the request stage that has not yet produced committed output; a streaming request may buffer and discard side-effect-free preamble events such as `reasoning_delta` and `tool_input_delta` and then retry, but once `text_delta`, `tool_call` or `finish` has been emitted upstream, it is not replayed automatically, to avoid duplicate content or duplicate tool calls. If early tool execution during the model SSE is enabled later, retries must follow the ledger and recovery anchor semantics of `streaming-tool-execution-and-recovery.md`; it cannot fall back to a non-stream fallback, nor implicitly recover tool state by continuing from half an assistant text.

Model SSE is a long-lived connection and should not use the ordinary HTTP total request timeout. The Spark adapter must use an inter-event idle timeout: the first request defaults to 600000ms, overridable through `modelStream.idleTimeoutMs` of `~/.spark/cli/config.json`; the timer waits for the first stream event from the start of the request, and resets after each AI SDK stream chunk / SSE event arrives; as long as events keep arriving, it may continue even when the total time exceeds the initial idle timeout. The SSE idle timeout increases on retries: each adapter retry or core stream recovery retry adds 30000ms to the adapter base timeout, for example the default first request 600s, first retry 630s, second retry 660s. When the idle timeout is exceeded, the adapter publishes `model_stream_stalled`, terminates the current provider request, normalizes the failure to `stream_idle_timeout`, and retries automatically under the unified retry budget while no committed output has been produced. This config is read when the model adapter is constructed, and after modifying `config.json` a new agent/runtime must be created to guarantee it takes effect.

Retry semantics use the user-understandable "number of retries" as the default config measure, with the default `maxRetries = 10`. Runtime events keep the `maxAttempts` field for the total number of attempts, so in default events `maxAttempts = 11`, corresponding to 1 first request and 10 retries. The implementation must not mistake `maxAttempts` for the retry count; logs need to carry both `maxAttempts` and the derived `maxRetries`, to ease troubleshooting of waits and final failure reasons. User-side displays such as the TUI and Spark app-server must convert `attempt` / `maxAttempts` into `retry` / `maxRetries` at the projection layer, and by default the first retry shows `1/10`, not the internal attempt measure such as `2/11`.

The backoff policy defaults to exponential backoff plus jitter: `baseDelayMs = 2000`, `backoffFactor = 2`, ordinary backoff cap `maxDelayMs = 60000`. If the provider returns `retry-after-ms` or `retry-after`, the adapter must prefer the wait time the provider indicates; `retry-after-ms` is more precise than `retry-after` and has higher priority. If the provider also returns `x-should-retry: false`, the adapter must ignore the provider's `retry-after-ms` / `retry-after` wait hint and fall back to the local retry backoff. To avoid uncontrolled waits caused by abnormal headers, the provider header is adopted only when `0 <= delay <= 5min` or the delay is smaller than the current exponential backoff time, otherwise it falls back to the local exponential backoff. `retry-after` supports both seconds and HTTP date formats.

When a structured business code clearly indicates long-term quota exhaustion, arrears or an expired plan, the adapter must normalize it as a terminal failure, keeping the provider's original safe message but setting `retryable = false` and ending the current request immediately, and it must not fall into the generic HTTP `429` automatic retry. Classification input may only come from the error data already parsed by the AI SDK or the existing `ProviderBusinessError.providerCode`, and no bypass parsing of raw response fields or matching of natural-language error text may be added for any vendor. The same AI SDK parsed error details must serve failure classification, the `model_request_failed` diagnostic fields and the final adapter error context together, and provider code, message or request id must not be lost after classification, nor parsed repeatedly by each consumer. OpenAI-compatible `insufficient_quota`, OpenAI `credit_balance_exhausted` / `organization_spend_limit_exceeded` / `project_spend_limit_exceeded` / `organization_usage_limit_exceeded`, Kimi `exceeded_current_quota_error`, MiniMax `1008` / `2056`, BigModel long-term quota and plan business codes, and TokenHub `20097` are all terminal signals; but only codes that the current AI SDK provider schema actually exposes in the unified error object enter the mapping, and the AI SDK must not be bypassed just to fill in fields.

The terminal semantics of `insufficient_quota` must not depend on whether `Retry-After` exists or on the wait length; `Retry-After` keeps only its existing parsing and diagnostic use and does not take part in the `retryable` judgment of business codes. Transient capacity and rate codes such as Kimi `engine_overloaded_error` / `rate_limit_reached_error` and Anthropic `overloaded_error` / `rate_limit_error` must remain retryable.

The model I/O diagnostic trace is written per session to `~/.spark/cli/{debug,rollout}/model-io-<sessionId>.jsonl`. This is not a product timeline and does not enter the session recovery chain; it is only for debugging real provider request/response. Development mode is decided by `SPARK_RUNTIME_ENV=development`, and `NODE_ENV` does not take part in Spark runtime decisions. A bounded policy is used by default: production limits the number of session files and the single-file size, development limits the single-file size, and repeated request context is compressed with `full` / `delta` / `tail`. The App Settings option "Keep full model I/O" is off by default; once on, from the next model attempt no file eviction, single-file reset, message compression or production field trimming is performed. The credential redaction of headers and request metadata must be kept in both modes, and a recording failure must not affect the main path of model requests. For the full setting contract see `docs/model-io-full-retention-setting.md`.

When a provider returns HTTP 200 but the business protocol fails, the adapter must treat it as a model request failure, rather than letting the AI SDK propagate an empty result or `finishReason: other` upstream. The compatibility check sits at the provider HTTP fetch boundary: if the JSON response body contains `success: false`, or `code` / `error_code` exists and is not `0` / `"0"`, a provider business error is thrown. The user-visible error message prefers `msg`, then `message`, then the nested `error.message`; when there is no safe message, a generic provider business error text is used. This error is normalized by the Model Runner into `model_request_failed`, keeping the original cause, a safe summary of the business `statusCode` / provider code, and the response headers used for retry attribution. Business errors are not retried automatically by default, but when a business error can be safely mapped to `HTTP 5xx`, it should be treated as a provider server error and reuse the unified retry budget; when the structured code of a provider business error clearly indicates an upstream network failure, for example the BigModel compatibility layer returns `code=1234` with a user-visible message that is usually "network error, error id ..., please retry later" (a Chinese string in the original service), or the provider explicitly returns `network_error` / `network_error_retryable`, it should be normalized to `network_error` and reuse the unified retry budget; `1120` / `1230` / `1302` / `1303` / `1305` / `1312` in the BigModel documentation, which indicate temporary account access anomalies, call flow anomalies, concurrency/frequency/platform traffic limits or model access overload, also reuse the unified retry budget. 4xx, permission, plan, long-term quota reset and other business errors not mapped to `5xx`, network failure, rate limiting or overload stay non-retryable. Diagnostic logs may only enter structured log summaries, containing `requestId`, `traceId`, finish reason, usage, text length, the number of tool calls, the stream chunk count and a safe summary of the provider body, and do not record the full prompt, full headers or large response bodies.

Streaming SSE must also run the same kind of business error detection. Some OpenAI-compatible providers return `event: error` inside an HTTP 200 `text/event-stream` and put the business error in the `data` JSON, for example `{ "error": { "code": "1311", "message": "the current subscription plan does not yet include GLM-5V-Turbo access" }, "request_id": "..." }` (the message is Chinese in the original service), and then send `[DONE]`. The provider fetch boundary must check the SSE frame by frame without buffering the full stream and without changing the normal frame order: when the frame's event is `error`, or the data JSON hits the above `success/code/error_code/error.message` business failure rules, it terminates the response body and throws `ProviderBusinessError`. This error must keep the provider code, request id, response HTTP status, a safe body summary and the response headers; the Model Runner keeps normalizing the error semantics, and reuses the unified retry budget when no committed model event has been produced yet and the business error can be mapped to `HTTP 5xx` or clearly indicates a provider network failure, rate limiting or overload, otherwise it publishes the final `model_request_failed`, with the user-visible message using the safe message provided by the provider. Non-JSON frames, `data: [DONE]` and normal incremental frames pass through unchanged.

---

## 7. Current implementation landing points

This phase has introduced the Vercel AI SDK and wired it into the core runtime through an adapter. Implementation verification time:
2026-05-07。

- `packages/contracts/src/model/index.ts`: the provider-neutral `ModelRef`, request, usage, tool contract, stream event and error codes.
- `packages/contracts/src/model/catalog.ts`: `ModelCapability`, `ProviderMeta`, reasoning metadata, catalog override and the `ModelCapabilityProvider` query interface.
- `packages/contracts/src/events/session.events.ts`: model events can carry a structured `ModelRef`.
- `packages/adapters/src/model/catalog.ts`, `catalog-source.ts`, `default-policy.ts`: starting from the `models.dev` capability catalog, merge `modelCatalog.overrides` and the `provider.*.models.*` projection; when an injected provider ID cannot be matched directly, OpenRouter can be used as a factual capability anchor; and add default context windows and reasoning provider options for models such as `-[1m]`, DeepSeek, GLM, Claude, OpenAI/GPT and Opus 4.7. The catalog only provides capability metadata and does not make a model automatically runnable.
- `packages/adapters/src/model/registry.ts`: assembles `anthropic`, `openai`, `openai-compatible`, and supports the adapter-internal `gateway` and custom provider factory; the file config schema still rejects `gateway` / `custom`.
- `packages/adapters/src/model/transform.ts`: the conversion from the Spark message/tool contract to the AI SDK `ModelMessage` / `ToolSet`.
- `packages/adapters/src/model/runner.ts`: the adapter wrapper of `generateText` / `streamText`, responsible for disabling the invisible SDK retry, publishing model network status, and outputting Spark's own text result and stream event.
- `packages/adapters/src/config/schema.ts`: file config accepts only the `anthropic`, `openai`, `openai-compatible` provider kinds, and rejects `gateway`, `custom`, `npm`, `small_model`, `model.small` and inline targets; it also projects `provider.*.models.*` into the model catalog overrides.
- `packages/bootstrap/src/model-config.ts`: assembles the runtime model config into the AI SDK registry config, adds provider headers, derives the API key fallback by provider/name, and keeps the `model_config_missing` error boundary.
- `packages/core/src/runtime/methods/model.ts`, `turn-model-step.ts`: the core runtime already calls the model adapter through `runModelTextRequest`, and supports streaming events, tool calls, usage, reasoning block persistence, the trace/status sink, provider context usage and context-overflow reactive compact.

Test anchors:

- `packages/contracts/tests/model-ref.test.ts`、`model-usage.test.ts`
- `packages/adapters/tests/model-catalog.test.ts`、`config.test.ts`、`registry.test.ts`、`runner.test.ts`、`model-transform.test.ts`
- `packages/bootstrap/tests/model-config.test.ts`、`model-selection.test.ts`
- `packages/core/tests/runtime-tool-loop.test.ts`、`runtime-trace.test.ts`、`runtime-compact.test.ts`

Remaining gap: Provider Capability is currently an implementation form of a model capability catalog + adapter default policy, and has not yet raised
network/cache/parallel-tool/retry budget all into a standalone stable capability schema. If user-configurable
gateway/custom providers or a remote catalog are to be supported later, the permission, install, cache, audit, error and test contracts must be added first.

---

## 8. Implementation order

1. Add the minimal `ModelRef`, model event and model error in protocol.
2. Add the `model` adapter in adapters, using the Vercel AI SDK internally.
3. Support the `provider/model` parser.
4. Support config assembly of `anthropic`, `openai`, `openai-compatible`, and reject loading other kinds.
5. Implement the `streamText` runner and stream event normalization.
6. Add a `main/lite` role resolver; when `lite` is not configured it resolves to `main`.
7. Turn the existing tool contract into AI SDK tools, but the execution callback still enters the Spark ToolRuntime.
8. Add unit tests for provider differences in the centralized transform layer.
9. Then consider remote catalog, dynamic loading of provider packages and complex providerOptions.

---

## 9. Test requirements

Must cover:

- `provider/model` parsing, still correct when the model id contains `/`.
- `lite` resolves to `main` when not configured.
- `SPARK_MODEL` + `SPARK_BASE_URL` generate the env model target of the Anthropic adapter, and override the file model config.
- An illegal `SPARK_MODEL` produces a config error instead of falling back to `config.json`.
- `SPARK_MODEL` does not store `SPARK_API_KEY` in the runtime config, and the registry can still get the key through the `SPARK_API_KEY` fallback.
- The schema rejects `small_model`, `model.small` and the inline model target.
- Provider not configured, model does not exist, env key missing.
- OpenAI-compatible provider baseURL config.
- Parsing of a provider-qualified model id that contains `/`, for example `gateway/zai/glm-5`.
- A tool call enters the Spark ToolRuntime.
- Old provider metadata is not reused when switching models.
- Unsupported attachment handling.
- Stream abort and provider error.
- The session event still completes when usage is missing.

Verification commands:

```text
npm run lint
npm test
```

---

## 10. Design principles

- The AI SDK is the provider API abstraction layer, not Spark core's type system.
- Uniformly adopt the structure of `provider/model` references plus a centralized transform layer.
- Spark itself implements only the state, permissions, trace and tool lifecycle that an agent must own.
- P0 builds no large model catalog, no provider marketplace and no complex automatic fallback.
- Any provider special case goes into `Model Transform` first, and must not pollute the agent loop.

## Selection side first input

`createSelectionSideSession.firstInput.modelSelection` of the App is an optional full model selection, see the [side-screen contract](../../../../../../docs/ui/conversation-selection-side-chat.md) for details. When present, the original fork creation path writes it into the child's model config, and the first input keeps using that config; it does not update the parent and does not send a separate model-switch command. When omitted, the original runtime inheritance is kept; old clients stay compatible.

### App session model selection and Bot input admission

Changing the Provider/Model of an existing App session is submitted through `switchModelConfig` with a full Selection.
A cross-model config first validates the Provider, Model and reasoningLevel as a whole, then updates the Session Selection;
an illegal level returns a failure, and the model is not switched first with the level patched in afterwards. This command does not modify the Active Model or the admitted queue.

When a compatible caller passes a blank `thought`, the default level is read from the target model's Registry metadata,
a full Selection is formed, validated, saved and the event published in one go, and the old model's explicit level is not inherited.
The identity-switch entry alone cannot be used: it leaves a sparse selection, and creating the Model when the event is published later would still fail.
An explicit non-empty level is still validated and saved in one go with the model identity; on failure the original Session Selection stays unchanged.
Regression must go through the real Provider Registry and facade, checking the success event, the persisted selection and failure invariance,
and cannot only mock `setModel`; the running turn and the admitted queue still use their own frozen selections.

The Bot's `sendText` / compatible `session/send` can carry `modelSelectionBasis`, which stands for the
original Session Selection read when the Host resolved it. At admission, if the identity or reasoningLevel has changed, the current Session Selection is used;
otherwise the `modelSelection` already resolved by the Host is kept. The basis is used only for admission and does not become a dynamic reference of the queue.
An ordinary explicit Submission does not carry this field and still uses its own frozen selection.

```text
model-select command -> Session Selection -> ACK
Bot async resolve -> CLI checks the read basis -> frozen Submission -> execute / queue
executed and admitted input -----------------> keeps the original snapshot
```
