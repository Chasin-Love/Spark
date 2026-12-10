# Provider Config Schema and Builtin GLM Draft

> Status: the config structure has entered Design; this document keeps the GLM API facts and the pre-release checks
>
> Recorded: 2026-08-18
>
> Applies to: Provider Config, Model Config Rules, Account Access, GLM-5.2, GLM-5.3 and GLM-5-Turbo

This draft keeps the structure that this round of discussion has converged on, and the parts that still need verification against code and online behavior. It is meant to keep later discussions from losing context; implementation and review still follow the conclusions formally accepted in Design.

## 1. The overall shape converged so far

The static facts of the Provider Registry are made up of three Provider Config Overlays of the same shape:

~~~text
Official Provider Config
        +
Personal Provider Config
        +
Account Access Overlay
        |
        v
Effective Provider Config
        |
        +---- Model Config Rules
        |
        v
Provider Registry
        |
        | ModelSelection
        v
Model
~~~

The three layers are responsible for:

- Official keeps product-managed Providers, model members, common model properties and protocol config.
- Personal keeps Providers created by the user, and explicit overrides of Official Providers.
- Account Access publishes, based on the current account, plan and connection state, the currently available Account Providers, model subsets and access identity.

Official and Personal are persisted. Account Access is an in-memory runtime Overlay. Request authentication material such as login Tokens, Runtime API Keys and one-time security check Headers does not enter these three layers, and does not enter the Registry.

Provider config and model config are two complementary sets of data:

~~~text
Provider Config
└─ how to connect, how to obtain access eligibility, which modelIds are included

Model Config Rules
└─ the Properties, Option Specs and protocol behavior for a modelId
~~~

## 2. Provider Config Schema draft

This round splits a Provider's "access eligibility" and "request protocol" into two orthogonal dimensions. They are aggregated in the same ProviderConfig, but each uses a Schema with a discriminator field.

~~~ts
type ProviderConfigMap = ConfigOverlayMap<ProviderId, ProviderConfig>;

class ProviderConfig extends ConfigOverlay {
  label?: string | null;
  logoUrl?: string | null;
  access?: ProviderAccessConfig | null;
  api?: ProviderApiConfig | null;
  models?: readonly ModelId[] | null;
  enabled?: boolean | null;
}
~~~

The key of the outer ProviderConfigMap is providerId, so the value does not repeat providerId. All fields stay optional, so the same type can express both a sparse Overlay of one layer and the result after overrides are complete. A missing field means this layer keeps the earlier layer's value; null means this layer explicitly clears that field.

### 2.1 Access

Access describes "where the eligibility for this call comes from".

~~~ts
type ProviderAccessConfig =
  | ApiKeyAccessConfig
  | ZhipuAccountAccessConfig;

class ApiKeyAccessConfig extends ConfigOverlay {
  readonly type = "api-key";
  apiKey?: string | null;
  apiKeyManagementUrl?: string | null;
}

class ZhipuAccountAccessConfig extends ConfigOverlay {
  readonly type = "zhipu-account";
  accessId?: string | null;
}

~~~

The current formal scope is api-key and zhipu-account. Other future vendor access methods such as OAuth will add new Access branches once concrete needs appear.

apiKeyManagementUrl is the product information for the settings page to jump to the vendor's Key management page. It is provided explicitly by the Provider Config and is not derived from baseURL.

The accessId of Zhipu Account identifies one definite account connection, not only the Plan kind. It stays stable when the same account refreshes a Token, Runtime Key or Header; it must change when the account is switched. Once a Model is created its accessId is fixed; the request authentication service may refresh the credentials of that connection, but will not silently switch a running Model to another account or another personal/team connection.

### 2.2 API

API describes "where the request goes and which public protocol it follows".

~~~ts
type ProviderApiType =
  | "anthropic-messages"
  | "openai-responses"
  | "openai-chat-completions";

class ProviderApiConfig extends ConfigOverlay {
  type?: ProviderApiType | null;
  baseURL?: string | null;
  headers?: Record<string, string> | null;
}
~~~

The external Config uses `api.type`. The Adapter type is an execution implementation detail, chosen by the Model construction chain from the API config, and does not enter user config.

Only Provider-level static Headers are kept for now. Model-level Headers and arbitrary model.options do not enter the new config contract. The include_usage of OpenAI-compatible streaming requests is fixed on by the Adapter, and is also not exposed as a config item.

### 2.3 Completeness

Each layer of Overlay can be sparse. After overrides are complete, the Registry accepts only Providers that can form a complete connection:

~~~text
All Providers
├─ access.type
├─ api.type
├─ api.baseURL
└─ models

api-key access
└─ apiKey

zhipu-account access
└─ accessId
~~~

Completeness is checked recursively by the Config Class. The settings Facade shows the fields still to be filled using the same check result; the Registry filters out unfinished configs, and no longer duplicates a separate set of judgments.

## 3. Model Config Rules

Model config is an ordered set of rules. Each rule contains a match condition and a sparse ModelConfig. A later matching rule keeps overriding the earlier result.

~~~ts
interface ModelConfigRule {
  providerMatch?: string;
  modelMatch: string;
  apiMatch?: string;
  config: ModelConfig;
}

class ModelConfig extends ConfigOverlay {
  properties?: ModelPropertiesConfig | null;
  optionSpecs?: ModelOptionSpecsConfig | null;
  apiAdapter?: ModelApiAdapterConfig | null;
}
~~~

providerMatch, modelMatch and apiMatch use the same pattern matching semantics. Rules run in order, and a later hit keeps overlaying the earlier result.

The common fields and protocol fields of one model are contributed by different rules:

~~~text
modelMatch = GLM-5.3
└─ Properties + Option Specs

modelMatch = GLM-5.3, apiMatch = anthropic-messages
└─ Anthropic reasoning mapping

modelMatch = GLM-5.3, apiMatch = openai-chat-completions
└─ OpenAI Chat reasoning mapping + preserved thinking replay
~~~

### 3.1 Properties

The current common Properties include at least:

~~~ts
class ModelPropertiesConfig extends ConfigOverlay {
  contextWindow?: number | null;
  supportsImages?: boolean | null;
  supportsPdf?: boolean | null;
  supportsVideo?: boolean | null;
  supportsToolCall?: boolean | null;
  supportsJsonSchemaOutput?: boolean | null;
  supportsNativeWebSearch?: boolean | null;
  supportsMidConversationSystem?: boolean | null;
}
~~~

supportsNativeWebSearch can be affected by Provider Endpoint capability, so the generic model rule can give a conservative value, and the exact rule of a Builtin Provider then contributes the final value. supportsMidConversationSystem is recorded as true for the current three GLM models.

### 3.2 Option Specs and Options

Option Specs declare the common options a user can choose and their defaults. Options keep the choices a Model instance is actually bound to.

~~~ts
class ModelOptionSpecsConfig extends ConfigOverlay {
  reasoningLevel?: EnumOptionSpec | null;
  maxOutputTokens?: LimitOptionSpec | null;
}

interface ModelOptions {
  reasoningLevel?: string;
  maxOutputTokens?: number;
}
~~~

reasoningLevel is a user option. Provider dialect fields, preserveThinking and reasoningContentField do not belong to ModelOptions.

### 3.3 API Adapter Config

API Adapter Config keeps the fixed adaptation behavior of the current model under a certain public API.

~~~ts
class ModelApiAdapterConfig extends ConfigOverlay {
  reasoningMapping?: ReasoningMapping | null;
  preserveThinking?: boolean | null;
  reasoningContentField?: string | null;
}

type ReasoningMapping = Record<string, ReasoningParameters>;
type ReasoningParameters = Record<string, unknown>;
~~~

reasoningMapping maps the common reasoningLevel to the parameters the protocol needs. preserveThinking and reasoningContentField appear only in protocols that really have that semantics.

~~~text
Model.options.reasoningLevel
        |
        v
ModelApiAdapterConfig.reasoningMapping
        |
        v
pick the protocol parameters for this request
        |
        v
Adapter builds the final request
~~~

The dialect of OpenAI Chat Compatible is the most complex, so reasoningMapping and reasoning replay mainly take effect under this protocol. Anthropic Messages and OpenAI Responses should prefer the fixed semantics of their own public protocols.

## 4. Provider type examples

The JSON below expresses only the target structure. The field contents come from the current discussion and existing code, and are not yet a final Official Config that can be released directly.

### 4.1 Ordinary API Key Provider

Official can provide a not-yet-connected vendor entry, and Personal adds the API Key; the user can also create a Provider entirely in Personal.

~~~json
{
  "builtin:zai": {
    "label": "Z.AI",
    "access": {
      "type": "api-key",
      "apiKeyManagementUrl": "https://z.ai/manage-apikey/apikey-list"
    },
    "api": {
      "type": "anthropic-messages",
      "baseURL": "https://api.z.ai/api/anthropic"
    },
    "models": ["GLM-5.3", "GLM-5.2", "GLM-5-Turbo"],
    "enabled": true
  }
}
~~~

Personal Overlay：

~~~json
{
  "builtin:zai": {
    "access": {
      "type": "api-key",
      "apiKey": "<user-api-key>"
    }
  }
}
~~~

The BigModel API Key Provider uses the same structure, and its current Anthropic Endpoint is https://open.bigmodel.cn/api/anthropic.

### 4.2 Start Plan

The Official Config of Start Plan keeps the static connection:

~~~json
{
  "builtin:zai-start-plan": {
    "label": "Z.AI Start Plan",
    "access": {
      "type": "zhipu-account"
    },
    "api": {
      "type": "anthropic-messages",
      "baseURL": "https://forge.z.ai/api/v1/forge-plan/anthropic"
    },
    "models": ["GLM-5.3", "GLM-5.2", "GLM-5-Turbo"],
    "enabled": true
  }
}
~~~

Account Access generates a same-shaped Overlay from the login and plan results:

~~~json
{
  "builtin:zai-start-plan": {
    "access": {
      "type": "zhipu-account",
      "accessId": "zhipu-account:<account-id>:start-plan:builtin:zai-start-plan"
    },
    "models": ["GLM-5.2", "GLM-5-Turbo"]
  }
}
~~~

The models here are the subset the current account is permitted to use. The Spark JWT and the one-time security check Header used at request time are obtained by the request authentication service.

BigModel Start Plan uses providerId builtin:bigmodel-start-plan. It currently shares the forge-plan request semantics with Z.AI Start Plan; the final Endpoint and the full model set still need to be aligned with the remote Official Config.

### 4.3 Personal Coding Plan

Coding Plan keeps using the zhipu-account access:

~~~json
{
  "builtin:zai-coding-plan": {
    "label": "Z.AI Coding Plan",
    "access": {
      "type": "zhipu-account"
    },
    "api": {
      "type": "anthropic-messages",
      "baseURL": "https://api.z.ai/api/anthropic"
    },
    "models": ["GLM-5.3", "GLM-5.2", "GLM-5-Turbo"],
    "enabled": true
  },
  "builtin:bigmodel-coding-plan": {
    "label": "BigModel Coding Plan",
    "access": {
      "type": "zhipu-account"
    },
    "api": {
      "type": "anthropic-messages",
      "baseURL": "https://open.bigmodel.cn/api/anthropic"
    },
    "models": ["GLM-5.3", "GLM-5.2", "GLM-5-Turbo"],
    "enabled": true
  }
}
~~~

Account Access decides which Coding Plan Provider is actually published in the current Family, and adds the accessId and the model subset. The request authentication service then uses the accessId to obtain the currently valid Runtime API Key.

### 4.4 Team Plan

Team Plan can currently reuse the Coding Plan providerId. Account Access uses a different accessId to fix the organization, project and connection identity:

~~~text
personal coding plan
└─ zhipu-account:<account-id>:coding-plan:builtin:zai-coding-plan

team plan
└─ zhipu-account:<account-id>:team-plan:builtin:zai-coding-plan:<product>:<org>:<project>
~~~

Provider Config and Model Config do not copy the Team Secret. The request authentication service obtains the matching Project Runtime Key by accessId. If the product later decides to publish both Personal and Team as selectable connections, whether ModelSelection needs to carry the connection identity becomes a separate design; M2 first keeps each Provider Family publishing only the currently effective connection.

### 4.5 Temporary Provider

Execution-scoped scenarios such as off-peak tasks can attach a temporary Provider Config in the Submission. It is not written into Official, Personal or the resident Registry:

~~~text
Submission
├─ ModelSelection
└─ Additional Provider Config
        |
        v
temporary resolution scope of this execution
        |
        v
Model
~~~

A temporary Provider uses the same ProviderConfig, Model Config and Model construction chain. After the task ends, the temporary resolution scope is released naturally, and there is no need to modify or restore the Session's persistent model selection.

## 5. GLM model common config

The following properties are the tentative GLM common facts of this round:

| Model | Context | Max Output | Image/PDF/Video | Tool Call | Structured Output | MCS |
| --- | ---: | ---: | --- | --- | --- | --- |
| GLM-5.3 | 1,000,000 | 128,000 | false / false / false | true | true | true |
| GLM-5.2 | 1,000,000 | 131,072 | false / false / false | true | true | true |
| GLM-5-Turbo | 204,800 | 131,072 | false / false / false | true | true | true |

These values record the observed values in current code and discussion. Before the formal Official Config is released, case, Context and Output values still need to be checked against the online Provider config and the actual model service.

Properties and Option Specs can first be expressed with generic rules:

~~~json
[
  {
    "modelMatch": "GLM-5\\.3",
    "config": {
      "properties": {
        "contextWindow": 1000000,
        "supportsImages": false,
        "supportsPdf": false,
        "supportsVideo": false,
        "supportsToolCall": true,
        "supportsJsonSchemaOutput": true,
        "supportsNativeWebSearch": false,
        "supportsMidConversationSystem": true
      },
      "optionSpecs": {
        "reasoningLevel": {
          "type": "enum",
          "values": ["low", "high", "max"],
          "default": "max"
        },
        "maxOutputTokens": {
          "type": "limit",
          "default": 128000,
          "max": 128000
        }
      }
    }
  },
  {
    "modelMatch": "GLM-5\\.2",
    "config": {
      "properties": {
        "contextWindow": 1000000,
        "supportsImages": false,
        "supportsPdf": false,
        "supportsVideo": false,
        "supportsToolCall": true,
        "supportsJsonSchemaOutput": true,
        "supportsNativeWebSearch": false,
        "supportsMidConversationSystem": true
      },
      "optionSpecs": {
        "reasoningLevel": {
          "type": "enum",
          "values": ["nothink", "high", "max"],
          "default": "max"
        },
        "maxOutputTokens": {
          "type": "limit",
          "default": 131072,
          "max": 131072
        }
      }
    }
  },
  {
    "modelMatch": "GLM-5-Turbo",
    "config": {
      "properties": {
        "contextWindow": 204800,
        "supportsImages": false,
        "supportsPdf": false,
        "supportsVideo": false,
        "supportsToolCall": true,
        "supportsJsonSchemaOutput": true,
        "supportsNativeWebSearch": false,
        "supportsMidConversationSystem": true
      },
      "optionSpecs": {
        "reasoningLevel": {
          "type": "enum",
          "values": ["enabled", "disabled"],
          "default": "enabled"
        },
        "maxOutputTokens": {
          "type": "limit",
          "default": 65536,
          "max": 131072
        }
      }
    }
  }
]
~~~

The Builtin exact rules of Z.AI, BigModel and forge-plan can override supportsNativeWebSearch to true. This field expresses the executable property of the final Provider + Model combination.

## 6. GLM Anthropic Messages config

### 6.1 GLM-5.3

GLM-5.3 uses the Anthropic standard adaptive thinking + effort, and sends no budget:

~~~json
{
  "modelMatch": "GLM-5\\.3",
  "apiMatch": "anthropic-messages",
  "config": {
    "apiAdapter": {
      "reasoningMapping": {
        "low": {
          "thinking": { "type": "adaptive" },
          "effort": "low"
        },
        "high": {
          "thinking": { "type": "adaptive" },
          "effort": "high"
        },
        "max": {
          "thinking": { "type": "adaptive" },
          "effort": "max"
        }
      }
    }
  }
}
~~~

### 6.2 GLM-5.2

For GLM-5.2, nothink explicitly turns Thinking off; the other levels use adaptive + effort:

~~~json
{
  "modelMatch": "GLM-5\\.2",
  "apiMatch": "anthropic-messages",
  "config": {
    "apiAdapter": {
      "reasoningMapping": {
        "nothink": {
          "thinking": { "type": "disabled" }
        },
        "high": {
          "thinking": { "type": "adaptive" },
          "effort": "high"
        },
        "max": {
          "thinking": { "type": "adaptive" },
          "effort": "max"
        }
      }
    }
  }
}
~~~

### 6.3 GLM-5-Turbo

Turbo temporarily keeps the current fixed-budget compatibility behavior. The 1024 comes from the minimum budget compatibility of the existing Anthropic fixed thinking, and does not represent a new general policy:

~~~json
{
  "modelMatch": "GLM-5-Turbo",
  "apiMatch": "anthropic-messages",
  "config": {
    "apiAdapter": {
      "reasoningMapping": {
        "enabled": {
          "thinking": {
            "type": "enabled",
            "budgetTokens": 1024
          }
        },
        "disabled": {
          "thinking": { "type": "disabled" }
        }
      }
    }
  }
}
~~~

This round does not automatically change Turbo to adaptive + effort, and does not extend 1024 to 5.2 or 5.3.

## 7. GLM OpenAI Chat config

OpenAI Chat Compatible allows vendor-extended request and response fields. GLM's thinking, reasoning effort and preserved thinking are therefore described explicitly by `apiAdapter`.

Sketch rule for GLM-5.3:

~~~json
{
  "modelMatch": "GLM-5\\.3",
  "apiMatch": "openai-chat-completions",
  "config": {
    "apiAdapter": {
      "reasoningMapping": {
        "low": {
          "thinking": { "type": "enabled" },
          "reasoningEffort": "low"
        },
        "high": {
          "thinking": { "type": "enabled" },
          "reasoningEffort": "high"
        },
        "max": {
          "thinking": { "type": "enabled" },
          "reasoningEffort": "max"
        }
      },
      "preserveThinking": true,
      "reasoningContentField": "reasoning_content"
    }
  }
}
~~~

GLM-5.2 likewise uses a fixed replay config, and the nothink level sets thinking.type to disabled. Turbo keeps the existing enable/disable dialect, and the formal parameter table still needs to be checked against online behavior.

preserveThinking is a fixed protocol config. It does not appear in the Composer, and is not modified arbitrarily by a Binding:

~~~text
preserveThinking = true
        |
        +---- request writes clear_thinking = false
        |
        +---- response reads reasoning_content
        |
        +---- later Tool Loop requests replay reasoning_content as is
~~~

Configuring only clear_thinking=false without full replay causes later Tool Call requests to lack the reasoning context the model requires. The current old implementation enables reasoning_content compatibility only for some DeepSeek/MiMo models by name; the target implementation should be driven by the Model API Adapter Config and drop the hard-coded model names.

## 8. OpenAI Responses

The OpenAI Responses protocol should follow the official reasoning item and effort semantics. The exact support range of GLM-5.2, GLM-5.3 and Turbo on the Z.AI/BigModel Responses Endpoint has not been checked online yet, so this draft does not fill in a speculative reasoningMapping.

If it is later confirmed that some GLM Responses Endpoint fully follows the official protocol, the matching rule only needs to keep its official effort mapping; preserveThinking and reasoningContentField should not be copied into the Responses config.

## 9. Account Access and the request authentication boundary

The dynamic material differs across the three kinds of Account Provider:

~~~text
Start Plan
├─ accessId pins the Start Plan connection of the current account
├─ Request Auth obtains the Forge JWT
└─ each attempt obtains a one-time security check Header on demand

Personal Coding Plan
├─ accessId pins the personal connection of the current account
└─ Request Auth obtains the current Runtime API Key

Team Plan
├─ accessId pins account / organization / project
└─ Request Auth obtains the current Project Runtime API Key
~~~

The Registry keeps only the Effective Provider Config and the final model config. A Model keeps the providerId, modelId, accessId, API and Options selected at creation. Each request can obtain updated credentials of the same connection; a credential refresh does not change the Model identity. Request Auth also checks that the account the credentials belong to is consistent with the accessId, and must not combine an old Model with the credentials of a newly switched account.

## 10. Relationship to existing code

The current implementation still has several scattered facts:

- The Builtin Provider ID is in packages/shared/src/model-provider-types.ts.
- The Endpoint fallback of Start Plan and Coding Plan is in packages/services/src/model-provider.
- GLM reasoning levels and model-name checks are scattered across shared, services and the CLI Adapter.
- reasoning_content replay is still driven by the model name list in apps/spark-cli/packages/adapters/src/model/reasoning-content-compat.ts.
- The compatibility boundary of the Anthropic fixed budget is in apps/spark-cli/packages/adapters/src/model/reasoning-policy.ts.
- Native Web Search and Mid-conversation System are still partly inferred from the Provider API, baseURL and modelId.

During migration, first judge whether each old fact really takes part in current production behavior. Facts that really take effect go into the Official Config or the Adapter's fixed protocol logic; models.dev/bundled catalog fields that do not take effect are not carried over mechanically.

## 11. Still to confirm before releasing the Official Config

The following questions remain as draft boundaries:

1. The case, Context, Max Output and default output values that GLM-5.3, GLM-5.2 and Turbo finally adopt in the Official Config.
2. The final Endpoint and full model set of BigModel Start Plan, and its relationship to Z.AI Start Plan.
3. Whether preserveThinking is fixed to true for all GLM OpenAI Chat Providers, or enabled by the rules of specific Builtin Providers.
4. The real model coverage and the exact reasoning parameters of GLM OpenAI Responses.
5. The formal Schema of future non-Zhipu OAuth Access, and whether it reuses the same account access identity model.

These questions do not overturn the main layering already in Design: Provider Config aggregates access and api, Model Config aggregates properties, optionSpecs and apiAdapter, Account Access uses a same-shaped Overlay, and dynamic request authentication stays in the request-time service.
