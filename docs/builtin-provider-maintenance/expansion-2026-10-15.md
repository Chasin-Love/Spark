# 2026-10-15: mainstream model default recommendations plus provider and plan expansion

Status: implemented / pending-key-validation

This page records revision 35's implementation history. revision 38 on 2026-10-26 added the MiniMax release version and adjusted old models; Preview is kept for compatibility only and is default-off. Release capacity and retirement handling follow [M3.1 Flash 规格](./minimax-m31-flash.md); the historical candidate limits on this page do not carry over.

## revision 35 implementation contract

The user confirmed executing the previous version's 32 new-member enablements and 19 old-mainline default-offs; all old members and rules are kept, no models deleted. To maintain the existing contract of enabled members first, only affected templates get stable grouping with original order inside each group. Personal explicit enable/disable overrides keep priority; saved model selections are not migrated. Popular, free, and latest are positive enablement reasons; missing real Keys are listed separately pending live testing and are not a default-off condition.

Adds 11 templates and 26 default-enabled members, all using existing static Keys and the three API contracts, with no new execution adapters:

| Template ID | Product and protocol | First-batch members |
| ----------------------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| volcengine-ark | Ark standard API / Messages | doubao-seed-2-1-pro-260915, doubao-seed-2-1-lite-260915, doubao-seed-2-1-turbo-260628 |
| volcengine-coding-plan | Ark Coding Plan / Messages | doubao-seed-2.1-pro, doubao-seed-2.1-lite |
| volcengine-agent-plan | Ark Agent Plan / Messages | doubao-seed-2.1-pro, doubao-seed-2.1-lite |
| stepfun | StepFun standard API / Messages | step-5-preview, step-3.7-flash |
| stepfun-step-plan       | Step Plan / Messages           | step-5-preview、step-3.7-flash                                                        |
| siliconflow-cn | SiliconFlow CN / Chat | zai-org/GLM-5.3, deepseek-ai/DeepSeek-V4-Flash, moonshotai/Kimi-K2.7-Code |
| qwen-coding-plan-cn | Bailian Coding Plan / Chat | qwen3.7-plus |
| qwen-token-plan-team-cn | Bailian Token Plan Team / Chat | qwen3.8-max, qwen3.8-flash |
| kimi-code-cn | Kimi Code CN / Chat | k3, k3-256k, kimi-for-coding, kimi-for-coding-highspeed |
| kimi-code-intl | Kimi Code Intl / Chat | Same as above; regional credentials verified separately |
| minimax-m-plan-cn | MiniMax M Plan CN / Messages | MiniMax-M3.1-Flash-Preview |

Standard API, Coding Plan, Agent Plan, Token Plan, and M Plan are independent product identities; the same brand's standard API Key cannot be reused, and a plan catalog cannot be inferred from the same brand. Step Plan reuses the platform Key per the official contract but takes an independent plan path. Bailian Token Plan Team uses the official public Beijing address; other regions/personal plans are not inferred from it.

Ark chooses Messages: the existing execution chain already supports thinking blocks and signature echo; the Chat path, which needs extra encrypted_content echo, is not adopted. Seed exposes none/low/medium/high; none disables thinking and the rest use output_config.effort; standard API is 1,024,000/256,000, Turbo window 256,000. Coding Plan output budget follows the official integration sample at 65,536 for now, Agent Plan follows its sample at 256,000. The two Step models use low/medium/high; Step 5 window 1,000,000, output 64,000; Step 3.7 window 262,144, output temporarily uses the 128,000 config baseline, not a verified maximum.

SiliconFlow uses its own enable_thinking contract; GLM/Kimi keep a single enabled tier for now to avoid applying vendor-unconfirmed effort; DeepSeek Flash exposes disabled/high/max. GLM window 1,048,576, output 128,000; DeepSeek 1,048,576/393,216; Kimi 262,144/98,304. Except DeepSeek's public catalog cap, output budgets follow maintained model baselines pending live testing on that entry. Bailian Coding Plan's first-batch qwen3.7-plus uses the enable_thinking switch and a 65,536 output budget; the two Token Plan models follow the official qwen3.8 effort contract low/medium/xhigh.

Kimi Code's k3, k3-256k, and kimi-for-coding use low/high/max; HighSpeed only enabled. k3 and kimi-for-coding follow the official catalog at 1,048,576 (k3-256k and HighSpeed are 262,144); k3's 1M capability needs a higher plan permission, so lower-tier accounts use k3-256k. Output budgets start with the maintained model baselines of 131,072 and HighSpeed 98,304 respectively, without claiming plan maximum output is verified. MiniMax M3.1 forces adaptive with five effort tiers and does not expose disabled; window 1,000,000, output keeps the M3 series' conservative 32,000 config budget pending plan live-testing. Media only declares formats the interface supports; a model supporting video does not mean the current client can upload video.

Acceptance must cover: exact members/endpoints/tiers in both environments, final request fields, personal overrides, no leakage of new rules into other templates, and no change to the original configuration beyond approved enable/disable and stable grouping. The three new provider Logos use official local assets, reusing the existing dual-theme rendering. Production config single-sources test config generation; without real Keys these offline checks cannot be called real Agent verification.

## revision 34 new model scope (enabled in revision 35)

Adds 28 template members within the existing three API protocols, plus two TokenHub standard API templates (CN and Intl), each with Hy3 and Hy4 Preview. At revision 34 implementation, all new members were default-off; no changes to old members, default enable/disable, ordering, URLs, Access, or sharing rules, and no extra adapters. The production JSON is the only edit source; test JSON is generated by the existing script, with revision incremented in sync.

New members' capability and parameter differences are written on exact identities in `templateModelRules`. This round isolates the new additions' impact first, without widening shared regexes or changing personal-model inference for models without template identity. The template layer allows exact overrides; if these facts are later promoted to the shared Model/API layer, the impact on other entries and personal models must be discussed first. Personal explicit overrides keep final priority.

## New additions list

| Template | New members |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| openai                        | gpt-6.1-sol, gpt-6-luna                                                                                                                                                                                     |
| anthropic                     | claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5                                                                                                                                                        |
| xai                           | grok-4.7                                                                                                                                                                                                    |
| zai-standard-api              | glm-5.3-flashx                                                                                                                                                                                              |
| openrouter                    | openai/gpt-6.1-sol, openai/gpt-6-luna, anthropic/claude-opus-5.5, anthropic/claude-sonnet-5.5, anthropic/claude-haiku-5.5, x-ai/grok-4.7, z-ai/glm-5.3-flashx, xiaomi/mimo-v2.6-pro, xiaomi/mimo-v2.6-flash |
| opencode-zen-responses        | gpt-6.1-sol, gpt-6-luna, grok-4.7                                                                                                                                                                           |
| opencode-zen-messages         | claude-opus-5-5, claude-sonnet-5-5, claude-haiku-5-5                                                                                                                                                        |
| opencode-zen-chat             | mimo-v2.6-flash-free                                                                                                                                                                                        |
| opencode-go-responses         | gpt-6-luna, grok-4.7                                                                                                                                                                                        |
| opencode-go-messages          | claude-haiku-5-5                                                                                                                                                                                            |
| opencode-go-chat              | mimo-v2.6-pro, mimo-v2.6-flash                                                                                                                                                                              |
| tencent-tokenhub-cn(new)   | hy3, hy4-preview                                                                                                                                                                                            |
| tencent-tokenhub-intl(new) | hy3, hy4-preview                                                                                                                                                                                            |

The two TokenHub templates use static API Key and Chat Completions, at `https://tokenhub.tencentmaas.com/v1` and `https://tokenhub-intl.tencentmaas.com/v1` respectively. Domestic and international accounts and regional permissions are verified separately. Although Messages has a generic compatibility note, this round's per-model tier evidence for Hy3/Hy4 comes mainly from the Chat call guide, so the better-evidenced Chat path is used first, and the generic Messages parameter table is not extrapolated to all tiers being usable. Template names are provided in Chinese and English, use the locally bundled official Tencent Cloud GitHub org icon with provenance recorded in the asset manifest, and reuse the existing light/dark theme rendering.

## Capability and parameter requirements

- GPT-6.1 Sol uses low/medium/high/xhigh/max; GPT-6 Luna additionally has none. Responses uses `reasoning.effort`; OpenRouter Messages uses `output_config.effort`, none explicitly disables thinking, and Sol cannot be given a disable tier. Window 1,050,000, output 128,000; image/PDF and structured output per entry declarations.
- The three Claude 5.5 models prefer exposing the five-tier adaptive, avoiding treating Sonnet's between_tools as disabling thinking and avoiding Haiku's illegal combination of disabled thinking with high tiers. Window 1,000,000, output 128,000, reusing the existing Messages execution chain.
- Grok 4.7 is 500,000 window, image input, low/medium/high/xhigh. Neither the vendor nor OpenCode yields an independent max-output contract, so the 128,000 config baseline is kept and listed as to-verify; it cannot be claimed as the official maximum. OpenRouter's cap per its catalog is 450,000, and PDF is declared only per that aggregator entry.
- GLM FlashX is not added to the vendor's Coding Plan. Vendor Chat explicitly sends `thinking.type=enabled` and `reasoning_effort`, with output using `max_tokens`; other generic Chat compatibility fields are not sent. OpenRouter uses Messages effort mapping, with capacity and media overridden per that entry's catalog.
- MiMo V2.6 vendor and aggregator capacities must not be mixed. OpenRouter adopts the catalog's actual routing window 1,048,576 and output 131,072; OpenCode follows the vendor's 1,000,000/131,072 capability baseline for now, with the routing cap pending live testing. Chat uses the thinking switch and `max_completion_tokens`; Messages uses the thinking switch and `max_tokens`; native search is not claimed as supported.
- TokenHub Hy3 is 256,000/128,000, Hy4 Preview is 1,024,000/64,000, text-only. Agent tool scenarios expose none/high first: the vendor notes Hy3 with tools maps low to high, avoiding two effectively equivalent tiers. Only `reasoning_effort` and `max_tokens` are sent; structured Schema output is not declared as supported yet.

## Evidence for this round

All check dates are 2026-10-15; only public material and anonymous catalog GETs, no inference requests or paid calls.

- OpenAI: [Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol), [Luna](https://developers.openai.com/api/docs/models/gpt-6-luna).
- Anthropic: [模型目录](https://platform.claude.com/docs/en/models/overview), [effort 与思考组合](https://platform.claude.com/docs/en/build-with-claude/effort).
- xAI: [Grok 4.7](https://docs.x.ai/developers/models/grok-4.7), [思考协议](https://docs.x.ai/developers/model-capabilities/text/reasoning).
- Z.AI：[Flash/FlashX](https://docs.z.ai/guides/vlm/glm-5.3-flash)。
- MiMo: [Chat 接口](https://mimo.mi.com/docs/en-US/api/chat), [Messages 接口](https://mimo.mi.com/docs/zh-CN/api/chat/anthropic-api). The two protocols' output fields are `max_completion_tokens` and `max_tokens` respectively and must not be mixed; aggregator Chat keeps this protocol baseline until a Key verifies actual forwarding.
- OpenRouter: [公开目录](https://openrouter.ai/api/v1/models). 462 entries this time; capacity, modalities, parameters, and tiers checked by exact ID.
- OpenCode: [协议分配](https://opencode.ai/v2/docs/console/models/), [Go](https://opencode.ai/v2/docs/console/go/). This time Zen 86 entries, Go 37 entries; old and new catalog contents are still the same. The current code already sends a stable session Header for the old Go address and needs no new adapter; old endpoints are not migrated this round. Catalog counts changed versus the previous day; existing configuration is not auto-deleted.
- TokenHub: [地区及鉴权](https://cloud.tencent.com/document/product/1823/130078), [型号容量](https://cloud.tencent.com/document/product/1823/130051), [混元调用](https://cloud.tencent.com/document/product/1823/132252), [开关及逐型号推理档位](https://cloud.tencent.com/document/product/1823/131208), [Messages 通用合同](https://cloud.tencent.com/document/product/1823/135874).

## Acceptance

Write tests first and confirm the old configuration cannot satisfy the new scenarios, then modify the configuration:

1. New members in both environments are exact, default-enabled, and complete in decoding and final capabilities; templates carry no Key.
2. Every public thinking tier compiles and applies a real Option Map, asserting final fields, output budget, and forbidden fields; a low output budget must not produce an illegal thinking budget either.
3. New template instances parse; personal address, name, model enable/disable, and capability overrides are preserved.
4. After removing this round's explicit additions, restoring the approved 19 default-offs, and allowing stable grouping of affected members, the configuration matches the starting point; reconcile old members' parse results to prevent accidental changes to broad rules, account configuration, or default baselines.
5. Formally generate test configuration, derived checks, type/Lint/architecture, and affected tests; no UI interaction, Adapter, or CLI source changes; configuration tests are not equivalent to desktop/remote E2E or real Agent acceptance.

## Deferred, to-discuss, and manual collaboration

- Extra adapters for Google native, Mistral paths needing response/history conversion, cloud credential refresh, etc. are deferred.
- Ark, StepFun, SiliconFlow, and Bailian/Kimi/MiniMax plans have their first-batch configuration landed; remaining plan members, international entries, and regional differences keep being verified without copying vendor catalogs. Azure/Bedrock need concrete resource/deployment/region and model permissions; example addresses cannot be hardcoded as usable templates.
- MiniMax retirement, aggregator catalog gaps, other existing enable/disable changes, and old endpoint migration are still discussed first per the existing change process; this round only modifies the explicitly confirmed 51 enable/disable entries.
- After manual provision of restricted Keys with clear standard/plan, region, and model permissions plus a test budget, verify streaming, tool callback, every thinking tier, and media per entry. Missing Keys do not block default-enabling per maintenance principles or submitting the config MR, but nothing is claimed as tested or delivered.

## revision 34 verification record (historical results)

- Red then green: the new-config tests failed 68 cases under the old config with 2 baseline reconciliations passing; the icon assertions failed in both themes before wiring. Final: 8 targeted test files, 171 cases passed. The Chat output field was corrected to the official contract after 6 failure-scenario verifications; old aggregator member assertions unchanged.
- Initial affected tests: 78 files, 1536 cases passed. After syncing upstream, the scope computed from the original starting point `0d663379324a2fdc0afa91cb10aaee9a70fb462e` grew to 1386 files; final: all 1386 files passed, 15509 cases passed, 28 pre-existing suite skips, no unhandled errors; the full unit suite was not run.
- Used `mise exec --` to pin Node 24.14.0. The remote-control retry test failed on unpinned 24.19.0 and passed after a targeted switch back to the pinned version; the widened-check worker once exhausted the default heap, so the final command added `NODE_OPTIONS=--max-old-space-size=6144`; no tests were skipped.
- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` (0 violations), and `pnpm provider:config:check-test` passed.
- All 492 old template members in both environments have final parse results identical to the starting point item by item. Semantic digests of old fields, member order, accounts, and shared rules are also identical; new members in both environments are all default-off.
- The historical Map inventory once missed revision 33's MiMo V2.6. At commit time, latest staging `0ec2bf27fe` had already fixed that test classification; this branch fast-forwarded to the upstream fix without duplicating the commit; the model config and historical request-equivalence assertions are unchanged.
- Icon local-resource and light/dark theme resolution tests passed; Linux Chromium checked icons at 390/1200 widths, light/dark backgrounds, Chinese/English, and 16/20/32 pixels, with no clipping or background dependence. The check used standalone asset previews and does not count as actual settings-page or desktop/mobile E2E.
- Unverified: real Keys, vendor streaming and tool calls, multi-turn reasoning history, media/structured-output combinations, capacity boundaries, Windows/macOS real devices, and release/dynamic delivery. Audio capability values only record upstream model declarations and do not mean the client has delivered an audio input chain.

## Impact surface and configuration ownership

This round includes model-fact additions, confirmed default-recommendation adjustments, and local icon asset additions. The template selector reads templates from the settings View; the create action still goes through `useModelProviders` calling `ProviderSettingsFacade.createPersonalProvider`, writing personal configuration and producing its own Provider identity. `ProviderConfigResolver` handles template inheritance and personal overrides; a template itself never becomes an executable Provider.

| Entry or fact | This round's connection | Boundaries that must be kept |
| ---------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| Template selection, provider cards, sidebar, and product titles | New resource keys for the shared ProviderLogo; names come from template Chinese/English metadata | Icons take no part in identity, ordering, auth, or execution decisions |
| Template instances and personal models | Resolver merges new template/exact-model rules | User-explicit address, name, enable/disable, and capability overrides take final effect; account configuration unchanged |
| Chat, automation, and Subagent model candidates | The effective Registry provides default-enabled models; this round adds the newest mainlines and removes specified old mainlines from default recommendation | Each entry's draft, submit, and persistence ownership stay separate; existing sessions are not switched automatically |
| Local, remote, and test environments | Consume the same configuration contract; production-to-test only has environment addresses converted by the generator | Does not modify remote delivery, session lifecycle, or the current Active Model; an audio capability declaration in config does not mean an audio execution adapter exists |

The semantic graph scan hit provider-templates, provider-registry, model-capabilities, and provider-settings, checking inheritance, creation, candidate supply, and isolation boundaries one hop out. This session has no codegraph tool; direct-call verification was done with text search and source code; no deep call-graph scan is claimed. Graph relationships are unchanged and need no new nodes. The graph still links old maintenance material; a separate entry-point consolidation is suggested later, and this spec does not treat that material as prerequisite context. The diff's auxiliary files are asset provenance, targeted tests, and functional provider-word registration, all corresponding to the scope above.

## revision 35 public evidence (2026-10-15)

- Ark: [普通 API 型号与容量](https://docs.volcengine.com/docs/ark/model-list?lang=zh), [Messages 协议](https://docs.volcengine.com/docs/ark/messages-api?lang=zh), [逐型号参数](https://docs.volcengine.com/docs/ark/model-parameter-support?lang=zh), [思考签名回传要求](https://docs.volcengine.com/docs/ark/go-live-faq?lang=zh), [普通/套餐路径](https://docs.volcengine.com/docs/ark/integrate-third-party-tools?lang=zh), [Coding Plan 接入](https://docs.volcengine.com/docs/ark/coding-plan-enterprise-ai-opencode?lang=zh), [Agent Plan 接入](https://docs.volcengine.com/docs/ark/agent-plan-personal-forge?lang=zh). Standard API date IDs and plan dotted IDs are not interchangeable; parameters follow each product's budget.
- StepFun: [Step 5](https://platform.stepfun.com/docs/zh/guides/models/step-5-preview), [Step 3.7](https://platform.stepfun.com/docs/zh/guides/models/step-3.7-flash), [Messages](https://platform.stepfun.com/docs/zh/api-reference/chat/messages-create), [Step Plan](https://platform.stepfun.com/docs/zh/step-plan/integrations/reasoning-api). This round obtained content from official Markdown pages; Messages declares only explicitly supported images, and video capability is not inferred from Chat.
- SiliconFlow: [官方目录](https://siliconflow.cn/models), [Chat 参数](https://docs.siliconflow.cn/docs/api/chat-completions-post). Catalog IDs keep case and prefixes; vendor thinking fields are not forwarded directly; finer-grained effort for the single enabled tier awaits that entry's contract.
- Bailian: [Coding Plan 目录及独立 Key](https://help.aliyun.com/zh/model-studio/coding-plan), [Token Plan 团队版目录](https://help.aliyun.com/zh/model-studio/token-plan-team-overview), [团队版北京端点](https://help.aliyun.com/zh/model-studio/deepseek-harness), [Chat 参数](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions). Coding Plan's first batch picks this plan's newer qwen3.7-plus; Token Plan separately supports the qwen3.8 mainline.
- Kimi Code: [两地区端点和 Key](https://www.kimi.com/code/docs/en/), [四个型号、容量、思考和套餐要求](https://www.kimi.com/code/docs/en/kimi-code/models.html). No User-Agent spoofing; insufficient permission is a plan authorization issue, not model retirement.
- MiniMax: [M Plan 订阅 Key 与调用](https://platform.minimax.cn/docs/m-plan/quickstart), [M3.1 协议](https://platform.minimax.cn/docs/api-reference/text-anthropic-api), [产品限制及旧型号日期](https://platform.minimax.cn/docs/guides/models-intro). New models only join the standalone M Plan; the October 19 routing change and the November 18 official shutdown are not conflated as already-invalid.

## revision 35 verification results

- Tests first: config and icon tests failed 92 cases and passed 13 before modification; after completing the config, 6 files and 127 cases passed, including 19 enable/disable authorization checks, stable grouping, and user manual enable-old/disable-new.
- Affected tests selected 78/2643 files from starting point `07af577320a6c6a6a8f7946c25beb1e30630ff50`, 1497 cases passed; the 4 personal-override/ordering assertions added later also passed in targeted runs. The full unit suite was not run.
- Historical tests reading JSON directly are not necessarily incrementally selected: additionally ran the full Provider Node directory and Logo tests, final 34 files and 370 cases passed. Along the way, fixed MiMo/Go's old default enable/disable and member assertions and expanded new nested Maps per existing convention; old members' capability/request contracts remain, with no skipped failures.
- Under Node 24.14.0, type, Lint, and architecture checks passed; Lint has 210 repo warnings and 0 errors, architecture 0 violations; production/test derivation, formatting, links, and the final diff are separately checked before commit.
- Linux Chromium standalone asset preview covered 390/1200 widths, light/dark backgrounds, Chinese/English, and 16/20/32 pixels: the three new official Logos are recognizable with no clipping; the assets' original square backgrounds are kept. This is not actual settings-page, desktop, or mobile E2E.
- Unverified: real Keys/entitlements per product, billed inference, streaming and two-round tool loops, capacity and media boundaries, Windows/macOS real devices; no merge, release, or dynamic delivery performed.
