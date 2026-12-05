# Built-in Provider Featured Models and Capability Evidence (2026-08)

> Status: initial revision 4 release evidence; Kimi multimodal correction added on 2026-09-01
>
> Design basis: [`zcode-builtin-provider-config.md`](../design/registry/zcode-builtin-provider-config.md)

## 1. Evidence Rules

This report only records the basis the publisher uses to maintain the Built-in Config, and adds no evidence, confidence or
provenance fields to the runtime Config. Facts are ruled in the following order:

```text
Confirmed contracts of Spark products or account services
          |
          v
Live successful Models API responses (if the vendor provides one)
          |
          v
Current official model/API docs
          |
          v
Conservative inference for third-party compatible scenarios
```

- Context, max output, input formats and protocol capabilities explicitly declared on the official site can enter the corresponding Model/API/Endpoint Rule.
- Capabilities additionally provided by the Spark plan chain go into Provider-scoped Rules and must not rewrite native model facts in reverse.
- Models API doc examples only prove the response shape and do not replace a live catalog with current access material.
- Candidate models not listed on the official site may keep conservative rules for third-party compatible services; they are not enabled by default until the target official Endpoint is confirmed.
- A request accepting a field, ignoring some content or giving no error does not mean the model consumed that input, and is not capability evidence.
- "JSON Output" or JSON Object is not a strict JSON Schema; the current field
  `supportsJsonSchemaOutput` is enabled only on lines with proven strict Schema; the field rename was completed by Todo74 taking over Todo39.

## 2. Vendor Conclusion Matrix

| Vendor                | Featured/unique models this round                      | Key official facts                                                                                      | Enabled by default this round | Main conservative items                                                             |
| --------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------- |
| GLM / Z.ai / BigModel | `glm-5.3`, `glm-5.3-flash`, `glm-5v-turbo`             | 5.3 is the text flagship; 5.3 Flash native Text/Image/Video; 1M context, 128K output                    | All three    | 5.3 on the ordinary Account API does not declare vision; old 5.x/4.x off by default |
| Coding Plan           | `GLM-5.3`, `GLM-5.3-Flash`, `GLM-5.2`, `GLM-5-Turbo`   | Individual/Team static members; the Plan service provides Image/Video transcription for members         | All four     | No Audio/PDF inferred; Start still has member constraints returned by the account   |
| Kimi                  | `kimi-k3`, `kimi-k2.7-code`, `kimi-k2.6`               | K3 1M and supports Image/Video; K2.7 Code 256K and supports Image/Video; K2.6 256K and supports Text/Image/Video | All three | `k3` supports Image/Video; `k3-256k` supports only Image; aliases and old K2.x/Moonshot V1 off by default |
| MiniMax               | `MiniMax-M3`, `MiniMax-M2.7`, `MiniMax-M2.7-highspeed` | M3 is the latest featured, 1M, Text/Image/Video, and explicitly supports the China-region Anthropic/OpenAI Endpoint; M2.7 is 204800 | All three | M3 max output still takes the conservative value; Models API doc examples are not a live member catalog |
| DeepSeek              | `deepseek-v4-flash`, `deepseek-v4-pro`                 | 1M context, 384K output, Text, Tool; both Anthropic/ChatCompletions supported; new Pro/Flash support low/high/max | Both | JSON Output is not spread to strict Schema; strict Schema of Responses is handled separately per API/Endpoint |
| Qwen                  | `qwen3.8-max`, `qwen3.8-flash`                         | 1M context, 131072 output, Text/Image/Video, Tool; both support strict JSON Schema                      | Both         | Old 3.5/3.x kept but off by default; native search does not mean the app auto-enables a search tool |
| MiMo                  | `mimo-v2.5-pro`, `mimo-v2.5`                           | Both 1M/128K; Pro is text; v2.5 supports Image/Video/Audio; the old v2 series is retired               | Both         | Structured output stays conservative per the current protocol; Audio only enters static facts and adds no encoding entry this round |
| OpenAI                | `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`         | Three tiers 1.05M/128K, Text/Image, Tools, strict output; `gpt-5.6` is a Sol alias                      | Three real IDs | alias and old Codex off by default, avoiding duplicate entries                    |
| Anthropic             | Fable 5, Opus 5, Sonnet 5, Haiku 4.5                   | All Text/Image/Tool; the first three 1M/128K, Haiku 200K/64K                                            | Four unique tiers | PDF is a Messages API doc capability, keeping the current fact; Video/Audio not spread |
| xAI                   | `grok-4.6`, `grok-build-0.1`                           | 4.6 is Text/Image, 500K, Tool, strict output; Build is a 256K coding tier                               | Both         | `grok-4.3` off by default                                                           |

## 3. Account and Plan Vision Boundary

The ordinary Account API and the Coding Plan must be kept separate:

```text
Ordinary Account API + glm-5.3
└─ Native Text; Image/Video=false

Ordinary Account API + glm-5.3-flash
└─ Native Text/Image/Video

Start / Individual / Team Plan
└─ The Provider service provides Image/Video transcription for its actual members
```

That the ordinary Account API accepts a request containing images without error only shows the server tolerated or ignored the content, and cannot prove `glm-5.3` has vision.
So this round keeps its native vision capability as `false`. The Plan's vision capability comes from the Spark product chain and is an independent Provider service fact.

## 4. Provider Members and Initial Order This Round

The physical order of `builtinModelIds` follows "default enabled first, default disabled after". This is only the initial order of the release file,
the runtime adds no sorter, and the Personal `modelOrder` after a user drags remains the user-order fact.

- GLM API: 5.3, 5.3 Flash, 5V Turbo first, other historical members after.
- Individual/Team：5.3、5.3 Flash、5.2、5-Turbo。
- Kimi: K3, K2.7 Code, K2.6 first.
- MiniMax: M3 first; M2.7 and M2.7 Highspeed follow as speed tiers still in normal service, all three enabled by default.
- Qwen: both China and international Providers start with 3.8 Max, 3.8 Flash.
- MiMo: 2.5 Pro, 2.5 first.
- OpenAI: Sol, Terra, Luna first, alias and old models after.
- Anthropic: all four unique price/speed tiers enabled.
- xAI: 4.6, Build first, 4.3 after.

## 5. Official Sources

- GLM: [Model Overview](https://docs.bigmodel.cn/cn/guide/start/model-overview)
- Kimi: [API Model Selection](https://www.kimi.ai/help/kimi-api/api-model-selection), [K3 Release Notes](https://www.kimi.com/news/kimi-k3), [K2.7 Code Model Description](https://www.kimi.ai/resources/kimi-k2-7-code), [Kimi Code Model Table](https://www.kimi.com/code/docs/en/kimi-code/models.html)
- MiniMax: [Model Invocation](https://platform.minimaxi.com/docs/guides/text-generation), [Anthropic Models API](https://platform.minimaxi.com/docs/api-reference/models/anthropic/list-models), [OpenAI Models API](https://platform.minimaxi.com/docs/api-reference/models/openai/list-models)
- DeepSeek: [Models and Pricing](https://api-docs.deepseek.com/quick_start/pricing/), [Changelog](https://api-docs.deepseek.com/updates/), [Responses API](https://api-docs.deepseek.com/api/create-response/)
- Qwen：[Qwen3.8 Max](https://help.aliyun.com/en/model-studio/qwen3-8-max)、[Qwen3.8 Flash](https://help.aliyun.com/en/model-studio/qwen3-8-flash)、[Structured Output](https://help.aliyun.com/en/model-studio/qwen-structured-output)
- MiMo: [Model Overview](https://mimo.mi.com/docs/en-US/quick-start/model), [Audio Understanding](https://mimo.mi.com/docs/en-US/usage-guide/multimodal-understanding/audio-understanding)
- OpenAI：[Models](https://developers.openai.com/api/docs/models)
- Anthropic：[Models Overview](https://platform.claude.com/docs/en/models/overview)
- xAI：[Grok 4.6](https://docs.x.ai/developers/models/grok-4.6)、[Structured Outputs](https://docs.x.ai/developers/model-capabilities/text/structured-outputs)

## 6. Known Imperfections and Next-Round Verification

This round aims to form a more trustworthy release baseline than revision 3, and does not claim to have completed Endpoint testing with real access material. The later model verification API
should first call the vendor Models API, then verify capabilities the interface does not provide:

1. The model list, aliases and optional capability metadata of each real Endpoint with current access material;
2. Tool, reasoning, MCS and strict JSON Schema under the three API Schemas;
3. Whether Image/Video/Audio/PDF is really consumed, rather than merely accepted or ignored;
4. max output, default reasoning tier and server-side limits;
5. Automatic reporting when official docs and account product interfaces drift.

Among these, the OpenAI-compatible Models API usually returns only basic identity; the official Anthropic Models API can currently also return capabilities such as token limits,
Image/PDF, Thinking, Effort and Structured Outputs. Third-party compatible services may implement only a subset, and parsing and evidence adoption
must follow the actual fields and must not fill in by protocol name.

## 7. 2026-09-01 Kimi Evidence Correction

This round's review found that revision 4 refresh mistook "the summary did not record multimodal" for "not supported", and later config carried the mistake on. The current official
material has made it clear:

- The Kimi API model selection page declares that `kimi-k3` has native vision understanding; K3 release material further makes clear that the native architecture understands text, images and video;
- The Kimi K2.7 Code official FAQ explicitly declares Text, Image, Video input;
- The Kimi Code model table declares `k3` supports Image/Video, while `k3-256k` supports only Image.

So revision 7 corrects these three facts. In future, when a published capability goes from `true` to `false`, there must be clear negative evidence or a reproducible
request result, and the absence of material can no longer be used as the basis.
