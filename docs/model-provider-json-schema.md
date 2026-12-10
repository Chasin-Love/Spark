# Model Provider JSON Schema

> Historical document: the next phase no longer uses the `forge.model-providers.v1` catalog schema, nor
> the `reasoning.levels[level][kind]` patch as the main new-config format. For the new authoritative design, see
> `docs/model-provider-opencode-config.md`。

## Goals

This JSON describes a model provider's connection info, interface format, model capabilities and thinking-parameter mapping.
It should fit current Spark runtime concepts, not invent another set of protocol naming.

Core constraints:

- Interface formats uniformly use the existing `kind`: `anthropic`, `openai`, `openai-compatible`.
- JSON only writes `openai-compatible`, never `openaiCompatible`.
- `endpoints` uses one shared `baseURL`; each `kind` only configures its own URL `path`.
- `reasoning` holds no UI fields, such as `label`, `rank`, `enabled`.
- `reasoning` only describes "how to change request parameters for a level under a kind".

## Top-Level Structure

```jsonc
{
  "schemaVersion": "forge.model-providers.v1",
  "providers": [
    {
      "id": "example",
      "name": "Example",
      "endpoints": {
        "baseURL": "https://api.example.com",
        "paths": {
          "anthropic": "/anthropic/v1/messages",
          "openai-compatible": "/v1/chat/completions",
          "openai": "/v1/responses"
        }
      },
      "defaultKind": "openai-compatible",
      "models": []
    }
  ]
}
```

The keys of `endpoints.paths` must be `kind` literals. This way the config never has
both `openaiCompatible` and `openai-compatible` spellings.

`baseURL + path` is the full request address of that kind. For example:

```text
https://api.example.com + /v1/chat/completions
```

If a provider's different kinds even have different hosts, v1 recommends splitting it into two providers, rather than doing
per-kind `baseURL` overrides in one provider.

## Model Structure

```jsonc
{
  "id": "example-reasoner",
  "name": "Example Reasoner",
  "kinds": ["anthropic", "openai-compatible"],
  "defaultKind": "anthropic",
  "modalities": {
    "input": ["text", "image", "video", "audio"],
    "output": ["text"]
  },
  "contextWindow": 200000,
  "maxOutputTokens": 64000,
  "reasoning": {}
}
```

Field notes:

- `id`: the model name sent upstream by default.
- `kinds`: the interface formats this model supports; values must exist in `provider.endpoints.paths`.
- `defaultKind`: which format this model uses by default; when absent, the provider's `defaultKind` is used.
- `modalities.input` / `modalities.output`: the model's input and output modalities.
- `contextWindow`: context length, in tokens.
- `maxOutputTokens`: max output length, in tokens. It expresses the model capability ceiling, and is also the model-level
  output budget of normal requests; only when this value is missing does it fall back to 32K, then the AI SDK maps it to the protocol's standard output field.
  For request-side policy see [Model Request Output Limit Policy](./model-request-output-tokens.md).
- `options`: canonical AI SDK request parameters passed through to the concrete provider. An OpenAI-compatible provider
  needing fixed extension fields like `max_tokens` or `max_completion_tokens` configures them directly, for example
  `{ "max_tokens": 64000 }`。

Do not additionally write `supportsImages` / `supportsVideo`. These capabilities can be derived from `modalities`:

```ts
const supportsImages = model.modalities.input.includes("image");
const supportsVideo = model.modalities.input.includes("video");
```

If the same model must use different upstream model names under different kinds, add the optional field
`modelIdByKind`：

```jsonc
{
  "id": "claude-sonnet",
  "modelIdByKind": {
    "anthropic": "claude-sonnet-4-5-20250929",
    "openai-compatible": "anthropic/claude-sonnet-4.5"
  }
}
```

This field is normally not needed. When `modelIdByKind[kind]` does not hit, `id` is used directly.

## Reasoning Structure

`reasoning` is a request-parameter patch table grouped by level and kind.

```jsonc
{
  "reasoning": {
    "defaultLevel": "medium",
    "levels": {
      "off": {
        "anthropic": {
          "set": [
            {
              "path": ["thinking"],
              "value": { "type": "disabled" }
            }
          ]
        },
        "openai-compatible": {
          "set": [
            {
              "path": ["thinking", "type"],
              "value": "disabled"
            }
          ]
        },
        "openai": {
          "set": [
            {
              "path": ["reasoningEffort"],
              "value": "none"
            }
          ]
        }
      },
      "medium": {
        "anthropic": {
          "set": [
            {
              "path": ["thinking"],
              "value": {
                "type": "enabled",
                "budgetTokens": 8000
              }
            }
          ]
        },
        "openai-compatible": {
          "set": [
            {
              "path": ["reasoningEffort"],
              "value": "medium"
            }
          ]
        },
        "openai": {
          "set": [
            {
              "path": ["reasoningEffort"],
              "value": "medium"
            }
          ]
        }
      }
    }
  }
}
```

Here `path` is a "field path", not a URL path. It is a string array denoting the position of the request parameter to set or
delete. For example:

```jsonc
["thinking"]
["reasoningEffort"]
["thinking", "type"]
```

At runtime, the patch matching the `kind` the current model actually uses is picked, then turned into what the current adapter needs
provider options。

Public JSON does not write `openaiCompatible`. When the current kind is `openai-compatible`, the conversion layer is responsible for
mapping it to the AI SDK internal namespace:

```ts
{
  "openai-compatible": {
    set: [{ path: ["reasoningEffort"], value: "medium" }]
  }
}

// after conversion it enters the existing adapter providerOptions:
{
  openaiCompatible: {
    reasoningEffort: "medium"
  }
}
```

## Turning Off Thinking

Turning off thinking is also just an ordinary level, uniformly using the internal level id `off`.

If `levels.off` exists, the model supports turning thinking off; if it does not exist, the model cannot explicitly
turn thinking off.

Different providers turn it off differently:

```jsonc
{
  "off": {
    "anthropic": {
      "set": [
        {
          "path": ["thinking"],
          "value": { "type": "disabled" }
        }
      ]
    },
    "openai": {
      "set": [
        {
          "path": ["reasoningEffort"],
          "value": "none"
        }
      ]
    },
    "openai-compatible": {
      "unset": [
        {
          "path": ["reasoningEffort"]
        }
      ]
    }
  }
}
```

Some interfaces turn off thinking by "not passing the field"; use `unset` for those. Some require passing
`disabled` / `none` / `false`; use `set` for those.

## TypeScript Draft

```ts
type ModelProviderKind = "anthropic" | "openai" | "openai-compatible";
type Modality = "text" | "image" | "video" | "audio";

interface ProviderCatalogFile {
  schemaVersion: "forge.model-providers.v1";
  providers: ProviderSpec[];
}

interface ProviderSpec {
  id: string;
  name: string;
  endpoints: ProviderEndpoints;
  defaultKind?: ModelProviderKind;
  models: ModelSpec[];
}

interface ProviderEndpoints {
  baseURL: string;
  paths: Partial<Record<ModelProviderKind, string>>;
}

interface ModelSpec {
  id: string;
  name?: string;
  kinds: ModelProviderKind[];
  defaultKind?: ModelProviderKind;
  modelIdByKind?: Partial<Record<ModelProviderKind, string>>;
  modalities: {
    input: Modality[];
    output: Modality[];
  };
  contextWindow: number;
  maxOutputTokens?: number;
  reasoning?: ReasoningSpec;
}

interface ReasoningSpec {
  defaultLevel?: string;
  levels: Record<string, ReasoningLevelPatchByKind>;
}

type ReasoningLevelPatchByKind = Partial<
  Record<ModelProviderKind, ProviderOptionsPatch>
>;

interface ProviderOptionsPatch {
  set?: FieldSetPatch[];
  unset?: FieldUnsetPatch[];
}

interface FieldSetPatch {
  path: string[];
  value: unknown;
}

interface FieldUnsetPatch {
  path: string[];
}
```

## Complete Example

```jsonc
{
  "schemaVersion": "forge.model-providers.v1",
  "providers": [
    {
      "id": "zai",
      "name": "Z.AI",
      "endpoints": {
        "baseURL": "https://api.z.ai",
        "paths": {
          "anthropic": "/api/anthropic/v1/messages",
          "openai-compatible": "/api/coding/v1/chat/completions"
        }
      },
      "defaultKind": "openai-compatible",
      "models": [
        {
          "id": "glm-5.2",
          "name": "GLM-5.2",
          "kinds": ["anthropic", "openai-compatible"],
          "defaultKind": "openai-compatible",
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"]
          },
          "contextWindow": 1000000,
          "maxOutputTokens": 128000,
          "reasoning": {
            "defaultLevel": "max",
            "levels": {
              "off": {
                "anthropic": {
                  "set": [
                    {
                      "path": ["thinking"],
                      "value": { "type": "disabled" }
                    }
                  ]
                },
                "openai-compatible": {
                  "set": [
                    {
                      "path": ["reasoningEffort"],
                      "value": "none"
                    }
                  ]
                }
              },
              "high": {
                "anthropic": {
                  "set": [
                    {
                      "path": ["thinking"],
                      "value": {
                        "type": "enabled",
                        "budgetTokens": 16000
                      }
                    }
                  ]
                },
                "openai-compatible": {
                  "set": [
                    {
                      "path": ["reasoningEffort"],
                      "value": "high"
                    }
                  ]
                }
              },
              "max": {
                "anthropic": {
                  "set": [
                    {
                      "path": ["thinking"],
                      "value": {
                        "type": "enabled",
                        "budgetTokens": 32000
                      }
                    }
                  ]
                },
                "openai-compatible": {
                  "set": [
                    {
                      "path": ["reasoningEffort"],
                      "value": "max"
                    }
                  ]
                }
              }
            }
          }
        }
      ]
    }
  ]
}
```

## Mapping to Existing Code

- The keys of `ProviderSpec.endpoints.paths` correspond to the current runtime's `ModelProviderKind`.
- `ProviderSpec.defaultKind` and `ModelSpec.defaultKind` decide the value finally passed to
  `ModelTargetConfig.kind`.
- `ProviderSpec.endpoints.baseURL` goes into `ModelTargetConfig.baseURL`.
- `ModelSpec.contextWindow`, `maxOutputTokens` and `modalities` project to
  `ModelCapability`。
- `ReasoningSpec.levels` is only used to project reasoning level values and the default level; the app no longer converts
  `ReasoningSpec.levels[level][kind]` into
  `ModelReasoningCapability.providerOptionsByLevel[level]`。
- The mapping from reasoning-strength levels to provider request fields is maintained by forge-cli; the app side no longer maintains
  the `anthropic` / `openai` / `openaiCompatible` provider options namespace conversion.

## OpenAI Compatible Streaming Usage

A provider with `kind: "openai-compatible"` requests streaming token usage by default. The adapter, when creating
the OpenAI Compatible SDK provider, sets `includeUsage: true`, and the SDK generates it only in streaming
Chat Completions requests:

```jsonc
{
  "stream": true,
  "stream_options": { "include_usage": true }
}
```

The few compatible services that do not accept `stream_options` can explicitly turn it off in the provider connection config:

```jsonc
{
  "provider": {
    "legacy-compatible": {
      "kind": "openai-compatible",
      "options": {
        "baseURL": "https://api.example.test/v1",
        "includeUsage": false
      }
    }
  }
}
```

Unconfigured and explicit `true` both mean on; only explicit `false` turns it off. This setting belongs to the provider SDK
connection options, does not enter model-level `providerOptions`, and does not change non-streaming requests, OpenAI Responses or
Anthropic requests.
