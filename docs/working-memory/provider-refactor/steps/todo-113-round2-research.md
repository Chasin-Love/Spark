# Todo113 round two: official facts and implementation rulings

Check date: 2026-09-11. The implementation baseline is revision 21 (including Todo126), not the first investigation's revision 19. This round was batch-authorized by the user; round one results are no substitute for round two acceptance.

## Conclusions and scope

Generic config is filled per vendor specs; aggregation gateway capacity and protocol differences go into site rules; personal config, historical selections, and running Models are untouched. A vendor retirement only removes that template's members and exact default rules, keeping the old model's generic matching for personal and third-party use. Newly added gap-filling members default off, keeping the current mainstays and ordering; catalog completion never changes the user's default selection.

| Model                    | Official facts → current gap → implementation                                                                                                                                                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPT-5.4 / Pro            | 1,050,000 context / 128,000 output; base has none/low/medium/high/xhigh, Pro only medium/high/xhigh, vendor Pro only on Responses. [1] Currently falls into unknown config; fill vendor, aggregation prefix, and snapshot rules separately, add all four for vendor and OpenRouter, keep Zen's existing four off. Image/PDF, tool, and Schema support follow the corresponding API; no expansion to other 5.x or image generation variants |
| GPT-5.4 Mini / Nano      | 400,000 / 128,000 each; none/low/medium/high/xhigh, image input, text output. [2] Fill rules separately; cannot inherit the base capacity                                                                                                                                                       |
| DeepSeek V4.1 Flash      | vendor `deepseek-flash`, 1M/384K, vision, disable-able, low/high/max; the vendor's old V4 Flash is a retired alias route, and a new notice confirms V4 Pro keeps serving. [3] Vendor keeps Flash/Pro and removes the old Flash catalog. OpenRouter `deepseek/deepseek-v4.1-flash` is 1,048,576/384,000, so capacity must be site-overridden, using its unified reasoning/structured output protocol; third-party old V4 Flash untouched |
| Qwen3.7 Max              | offered both Beijing/international, 1,000,000/131,072, hybrid thinking. The default ID equals 2026-05-20, **text only**; only the 2026-06-08 snapshot adds image/video. [4] Fill the catalog, generic rules, and the exact vision snapshot; do not turn the whole family visual                    |
| Qwen3.7 Plus / Flash     | both 1,000,000/131,072, text/image/video, hybrid thinking; Plus supports strict Schema; Flash's "structured output" cannot be equated to Chat JSON Schema. [5] Fill configs separately; OpenRouter Flash's current output cap is 65,536 and Plus currently declares no video, so add gateway limits rather than changing vendor capabilities |
| Qwen3.6 Plus / Flash     | both 1,000,000/65,536, text/image/video, hybrid thinking; the thinking-chain cap is not maxOutputTokens, so 81,920/131,072 must not be filled as the output cap. [6] Fill Beijing/international catalogs and protocol mappings; Chat strict Schema stays off by default                           |
| Qwen3.8 Omni Flash       | the official model page's search index lists 65,536/16,384, text/image/audio/video input, text-only output, none/minimal/low/medium/high/xhigh/max, no search/Schema; Beijing and Singapore list quotas. [7] Opening the page now redirects to the old Omni guide, and Messages support is unproven. First fill the provable generic and Chat/Responses configs plus the international Chat template; the Beijing template defaults to Messages, **the whole Provider protocol is not changed just to complete the catalog**, and its catalog addition stays suspended pending confirmation |
| Kimi K2.7 Code Highspeed | the vendor confirms it is the same model as plain Code, 256K, with output acceleration. Code does not allow disabling thinking, so the current disabled/enabled value range is wrong. [8] Vendor adds the highspeed version (off), Code's shared value range tightens to enabled, K2.6 unchanged; the existing 98,304 output cap is kept, and the vendor's current quickstart only gives a 32K default, which is not treated as a hard cap |
| Kimi / MiMo deprecations | K2.5 and the whole moonshot-v1 family went offline 8/31; MiMo v2-pro/omni/flash went offline 6/30. [9] Only the vendor catalogs and their exact rules are removed; the K3 short alias has no clear retirement evidence and keeps its original default off                                        |
| MiMo UltraSpeed          | the 9/8 notice's top states the beta ended and the commercial version is pending; the old trial text below is not open evidence. [10] Not added; the original generic Pro suffix config is not deleted                                                                                            |

## Aggregation per-model check

Actually read OpenRouter `/api/v1/models` and Zen `/zen/v1/models` (both HTTP 200), and checked the Zen endpoint docs. [11] API lists prove supply, not that any Key has access.

| Added/re-checked item                  | OpenRouter                                                           | OpenCode Zen                                                                                | Bailian third-party                                                                                                                                                           |
| -------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GPT-5.4 four variants                  | `openai/gpt-5.4{,-pro,-mini,-nano}` all listed; Messages/Chat gateway conversion | all four listed, Responses                                                                  | unconfirmed, no guessing                                                                                                                                                      |
| GPT-6 Astra / Fable5.1                 | `openai/gpt-6-astra`, `anthropic/claude-fable-5.1` both listed       | original IDs listed, Responses / Messages respectively                                      | unconfirmed                                                                                                                                                                   |
| DS V4.1 Flash                          | `deepseek/deepseek-v4.1-flash` listed                                | not listed in this API or docs, no ID guessing                                              | new Flash unconfirmed; old V4 Pro/Flash is not evidence of new-version supply                                                                                                 |
| Qwen3.7 Max/Plus/Flash, 3.6 Plus/Flash | all five `qwen/` IDs listed, original members kept                   | the API currently lists only 3.6 Plus; existing 3.7 Max/Plus have no clear retirement evidence, so the original off members are kept and not deleted on a single absence | filled after verifying the vendor in both regions |
| Qwen3.8 Omni                           | not listed                                                           | not listed                                                                                  | vendor see above, Messages pending confirmation                                                                                                                               |
| Kimi Code Highspeed                    | not listed                                                           | not listed                                                                                  | officially lists `kimi/kimi-k2.7-code-highspeed`, but the guide only proves Chat, with images only via public URLs, while Beijing currently defaults to Messages and local attachments are Base64; "model exists" is not written as the current template fully working, adaptation limits kept [12] |
| MiMo UltraSpeed                        | not listed                                                           | not listed                                                                                  | unconfirmed                                                                                                                                                                   |
| Qwen3.8 Max snapshot                   | lists `qwen/qwen3.8-max-0902`; the original undated ID not listed this time | not listed                                                                        | the vendor 0902/2026-09-02 alias rule already covers it; snapshots are not batch-listed. OR adds the verified snapshot (off); original members without retirement evidence are not deleted |

## Other mainstays and boundary re-review

- Fable5.1 is officially still 1M/128K, always Adaptive, low/medium/high/xhigh/max; the vendor and both aggregations list it, and round one's rules and tool constraints keep being verified. [13]
- GPT6 Astra is still 1,050,000/128,000 from the vendor; tool use follows Responses, and the existing vendor/Zen templates are both Responses. OpenRouter's Messages is its conversion service and the gateway is not closed over vendor limits. [14]
- MiniMax's official mainstay is still M3, xAI still Grok4.6; no contemporary stable text models worth adding were found, and no expansion into audio/video generation products. [15]
- The four GLM manual templates and the account catalog keep Todo126's Flash PDF, GLM5.3 bridge labels, and Turbo default ruling; the account list is untouched.
- The new catalog does not guarantee old saved illegal levels keep executing, nor are those selections migrated or cleared. Capacity display must not depend on execution validation passing, following Todo123.
- OpenRouter Qwen3.8 Max 0902 offers minimal/low/medium/high/xhigh, and 3.6 Plus/Flash clearly support Schema; site override only, not extended to the vendor. The discovered GPT6 Astra Pro aggregation variant involves reasoning.mode's independent semantics, and this round does not pass the existing Astra effort config off as adapted; it awaits independent confirmation and is not added to this round's candidates.

```text
官方/聚合事实 → Built-in Model / API / Site / 模板默认
                         ↓
                  Personal 优先合并
                         ↓
             共享 Registry → 所有选模入口
                         ↓
                新执行对象读取新配置
                既有执行对象保持冻结
```

## Implementation acceptance

SDK discriminating tests found an existing miss: OpenAI Compatible's `supportsStructuredOutputs` was never wired, defaulting to false, so requests whose config allowed Schema were downgraded by the SDK to JSON object. This round's minimal fix: freeze the Model's `supportsJsonSchemaOutput` at bind time and pass it into the SDK factory; no Provider special-casing or protocol fields added. Tests cover supported/unsupported, existing Model freezing, and new Model config taking effect.

First add gap reproduction tests; after the config change, verify every added model's full resolution, alias/neighbor negatives, gateway differences, exact default members, and Personal precedence; real SDK captures reasoning/caps/tools/media in requests across the three protocols. The final file is revision 22, and the release integrity gate reruns. Parts of real paid endpoints without credentials are not claimed passing; desktop/phone shared reads are in the full-batch acceptance record.

## Sources (all official, same check date)

[1]: https://developers.openai.com/api/docs/models/gpt-5.4
[2]: https://developers.openai.com/api/docs/models/gpt-5.4-mini
[3]: https://api-docs.deepseek.com/updates/
[4]: https://help.aliyun.com/zh/model-studio/qwen3-7-max
[5]: https://help.aliyun.com/zh/model-studio/qwen3-7-plus
[6]: https://help.aliyun.com/zh/model-studio/qwen3-6-plus
[7]: https://help.aliyun.com/zh/model-studio/qwen3-8-omni-flash
[8]: https://platform.kimi.com/docs/guide/kimi-k2-7-code-quickstart
[9]: https://mimo.mi.com/docs/zh-CN/updates/deprecate
[10]: https://mimo.mi.com/docs/en-US/news/latest/beta-extended
[11]: https://opencode.ai/docs/zen/
[12]: https://help.aliyun.com/zh/model-studio/kimi-api-by-moonshot-ai
[13]: https://platform.claude.com/docs/en/models/fable-5-1/overview
[14]: https://developers.openai.com/api/docs/models/gpt-6-astra
[15]: https://docs.x.ai/developers/models

Supplementary per-variant/protocol sources: [GPT5.4 Pro](https://developers.openai.com/api/docs/models/gpt-5.4-pro), [Nano](https://developers.openai.com/api/docs/models/gpt-5.4-nano), [Qwen3.7 Flash](https://help.aliyun.com/zh/model-studio/qwen3-7-flash), [Qwen3.6 Flash](https://help.aliyun.com/zh/model-studio/qwen3-6-flash), [思考模式 (thinking mode)](https://help.aliyun.com/zh/model-studio/deep-thinking), [Chat Schema 支持清单 (Chat Schema support list)](https://help.aliyun.com/en/model-studio/qwen-structured-output), [Messages 扩展 (Messages extension)](https://help.aliyun.com/zh/model-studio/anthropic-api-messages), [Responses](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-responses), [Kimi 下线 (Kimi deprecation)](https://platform.kimi.com/docs/models), [MiniMax](https://platform.minimax.io/docs/guides/models-intro), [OpenRouter 模型事实 (OpenRouter model facts)](https://openrouter.ai/api/v1/models), [OpenRouter Messages](https://openrouter.ai/docs/api/api-reference/anthropic-messages/create-messages), [OpenRouter reasoning](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens).
