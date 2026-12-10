# Todo157: provider plan entries, Go model completion, and manual Key Access consolidation

> Status: pending; new providers are to-evaluate candidates. This round on 2026-09-16 only organized the Todo and index; no product code or configuration was modified.
>
> Source: this round's comparison discussion of Kimi API/Coding Plan, other providers' plans, and the OpenCode Go catalog. The user explicitly revoked the security-check bypass that let manual special Access use custom proxy domains; the vision-badge-by-template-identity scheme is recorded below.

## Goals and implementation order

1. Complete existing providers' API/subscription entries and the OpenCode Go catalog, so users do not put plan Keys into pay-as-you-go endpoints.
2. Remove `zhipu-coding-plan-api-key`, unifying manual Keys as `api-key`; cancel its dedicated security-check admission and decouple the vision badge from that type.
3. Evaluate the first batch of new providers, then onboard them one by one per explicit product entries and actual protocol evidence; candidacy does not mean verified-release-ready.

Each slice is verified and committed independently. This item continues the relevant scope of [Todo22 新厂商规划](./todo-22-additional-builtin-providers-and-cloud-access.md), [Todo113 模型目录更新](./todo-113-new-model-catalog-refresh.md), and [Todo149 Go 支持](./todo-149-opencode-go-support.md), without reopening work they already completed. Before implementation, sync the final contract to [现行设计](../design-v2/design.md) and the corresponding feature spec; read historical conclusions per the [权威顺序](../design-v2/README.md).

## 1. Existing providers' product entries

The following is the 2026-09-16 investigation baseline; endpoints, members, and plan permissions are re-verified at implementation time.

| Provider | Current problem | Goal |
| -------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Kimi | `moonshot-kimi` points to the open platform but includes Code-side `k3`/`k3-256k`, with no separate subscription entry | Split Kimi API and Kimi Coding Plan (Kimi Code); maintain endpoints, Key pages, model members, and capabilities separately |
| MiniMax | Only the standard MiniMax entry | Add Token Plan; clarify subscription Key vs pay-as-you-go Key, verifying CN/Intl credentials per the official contract |
| Alibaba Cloud Bailian | Only split into CN/Intl API | Add Coding Plan and Token Plan; verify personal/team, region, and protocol separately; do not duplicate templates just from plan names |
| Xiaomi MiMo | Only standard API | Add Token Plan; plan `tp-` Keys vs standard `sk-` Keys and per-region plan endpoints matched separately |
| Z.ai/BigModel | API and Coding Plan already split into templates, but manual plans still use special Access | Keep the four template identities and current names; change plan Access to generic `api-key` |

- Kimi Code's official model IDs are `k3`, `k3-256k`, `kimi-for-coding`, `kimi-for-coding-highspeed`; at the time, `kimi-for-coding` corresponded to K2.8 Preview. Do not treat open-platform version names as Code request IDs, and do not assume all members hold all model permissions.
- New API Key-type plans prefer reusing `api-key`; do not add special Access per plan. If OAuth, credential renewal, or account-entitlement refresh is needed, design a real auth contract first.
- The same endpoint does not mean the same billing credential; the same Key/endpoint with different model entitlements also does not force mechanical template splits. Each entry should have a clear key-acquisition page, API type, Base URL, and model scope.
- Existing instances' Provider IDs, names, Keys, personal overrides, ordering, and historical ModelSelection are not batch-rebuilt. Kimi's existing template stays as the open-platform entry; before cleaning the default catalog, check recovery boundaries for old options and user-custom models.

Evidence: [Kimi 平台区别](https://www.kimi.com/code/docs/kimi-code/faq.html), [Kimi Code 模型](https://www.kimi.com/code/docs/kimi-code/models.html), [MiniMax Token Plan](https://platform.minimax.io/docs/token-plan/quickstart), [百炼各方案接入](https://help.aliyun.com/zh/model-studio/more-tools), [MiMo Token Plan](https://mimo.mi.com/docs/zh-CN/tokenplan/Token%20Plan/quick-access).

## 2. OpenCode Go catalog gap-filling

This round has 25 models in both production and test configs; the official endpoint table lists 28. The difference set:

| Missing Model ID | Target template | Protocol |
| ---------------------------- | ----------------------- | ---------------- |
| `longcat-2.0`                | `opencode-go-chat`      | Chat Completions |
| `muse-spark-1.3-contributor` | `opencode-go-responses` | Responses        |
| `muse-spark-1.2-contributor` | `opencode-go-responses` | Responses        |

- The existing 25-model grouping matches the official endpoint table; `minimax-m2.5` is still in the endpoint table and is not deleted just because the intro list omits it.
- Zen's `muse-spark-1.2-contributor-free` does not count as Go coverage; its ID or entitlements are not reused.
- Follow Todo149's site rules, real requests, and default-enable boundaries; Muse Contributor stays default-off for now, pending review of region and data-usage notes, and is not a default-recommended model.
- When adding members, also verify input capabilities, context, max output, tool calling, reasoning tiers, and mappings. Fields the source cannot prove are not guessed from model names.
- Directly requesting `/zen/go/v1/models` this round returned HTTP 403; the difference set comes from the [官方端点表](https://opencode.ai/docs/go/#endpoints). No keyed request verification was done, so the catalog check cannot be written up as live calls passing.

## 3. Removing manual plan special Access

### 3.1 Security-check ruling

The user explicitly revoked: the behavior where `zhipu-coding-plan-api-key` could bypass domain dependence and let manual Keys enter the security-check flow on custom proxy addresses. This bypass is not restored via new fields, template IDs, or other implicit judgment.

Target admission order:

```text
Model 已绑定的 Access + Base URL
  ├─ zhipu-account / Start 或 Off-Peak → 不进入安全校验，保留原 JWT / Key / Ticket
  ├─ zhipu-account / 个人或团队 Coding Plan → 保留既有账号安全校验准入
  ├─ 手动 api-key → 仅现有官方域名或精确测试 hostname 可进入安全校验流程
  └─ 其余 → 不进入安全校验流程
                   ↓
         原远端开关 → HTTPS 约束 → 官方版本请求安全校验 / 重试 / 降级
```

- Keep the official `z.ai`/`bigmodel.cn` root domains and subdomains and the `api.z.ai`/`forge.z.ai` exact test-domain rules; do not widen the hostname boundary.
- Only the manual special Access entry is canceled this time; the original security-check rules for personal/team accounts stay. Start/Off-Peak priority exclusion remains effective.
- Keep the existing request security check, switch, cache, error, and cancellation semantics; no second set of check state.
- This item supersedes the manual special Access independent-admission parts of [Todo111](./todo-111-zhipu-coding-plan-api-key-and-standard-api-templates.md) and Todo136; Todo142's account exception is kept (those two documents only remain in official versions).

### 3.2 GLM-5.3 vision badge

Use a minimal display adjustment: manual plans are identified by `templateId`; account plans keep being identified by the existing Access mode. Both Views already carry template identity, the settings page and model menu share the judgment, and no Model capability Schema is added.

| Condition (model ID exactly `glm-5.3`, case-insensitive) | Vision badge |
| ---------------------------------------------- | ----------------------- |
| Templates `zai-api`/`bigmodel-api` | Hidden |
| Account personal/team Coding Plan or Start Plan | Hidden |
| Standard API templates, template-less custom Providers, Off-Peak | Shown per `supportsImage` |

- All models must first satisfy `supportsImage === true` to possibly show; GLM-5.3-Flash and other models keep showing per capability.
- Keep GLM-5.3's actual image input capability. Changing `supportsImage` to false to hide the badge, or changing attachment upload, validation, or request encoding, is forbidden.
- Do not guess whether something is a plan template from display name, Provider ID prefix, Key content, or official domain. Instances already associated with a plan template keep displaying by template identity even after rename/URL change; this grants no security-check admission or plan entitlement.
- Template-less old special Access normalizes to display as a standard custom Provider; do not fake template associations to preserve historical badges.
- This item replaces how [Todo126](./todo-126-glm-flash-pdf-and-coding-plan-turbo-defaults.md)/[Todo137](./todo-137-start-plan-glm53-vision-badge.md) identify manual plans; their image capability and account-plan display boundaries are kept.

### 3.3 Configuration compatibility and retirement

- The formal Schema, domain objects, serialization, and Runtime keep only generic `api-key` and the existing `zhipu-account`; two manual-Key semantics are not maintained long-term.
- Before implementation, audit Built-in cache, Personal config, import, and remote config read boundaries. At one explicit compat decode/migration entry, normalize the old manual type to `api-key`, preserving Key, management page, existing templateId, and personal overrides; old values must not fail the whole config read or lose Keys on override.
- The compat layer does not restore the special security-check behavior and does not double-write the old type. Record the concrete entry, sources where old config may still arrive, test evidence, and exit conditions; do not declare completion by just deleting the enum.
- Historical Provider/ModelSelection is not rebuilt, and account Access or credential owners are unchanged; local/remote each handle their own config without mixing Host credentials.

## 4. New provider candidates and exit conditions

Candidates come from public third-party provider preset collections (verified this round); priorities are this round's suggestions, and not all entries are proven release-ready. Referral links, historical plans, and client-specific configs are not copied directly.

| Batch | Candidates | Must be closed before implementation |
| ------ | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Batch 1 | Volcengine Ark/Doubao | Valid entries, model identities, and existing-boundary closure for API, Agent Plan, and the old Coding Plan; [官方 Agent Plan](https://www.volcengine.com/activity/agentplan) |
| Batch 1 | Tencent TokenHub | Token Plan first; standard/Hy plans share Key and endpoint with different model entitlements, avoid duplicate templates; [官方接入](https://cloud.tencent.com/document/product/1823/130119) |
| Batch 1 | Baidu Qianfan | API and Token Plan personal; the old Coding Plan has stopped renewals and cannot be a new default; [升级公告](https://cloud.baidu.com/news/notice_e839687d-1cf7-4a5b-afbd-ea2f7bcd325d) |
| Batch 1 | SiliconFlow | CN/Intl addresses, Key ownership, and each protocol's actually supported models; [官方接入](https://docs.siliconflow.cn/docs/usercases/use-siliconcloud-in-ClaudeCode) |
| Batch 1 | Google Gemini API | Evaluate only the official OpenAI-compatible interface and API Key, verifying tool calls, thinking signatures, and image chains; [官方兼容说明](https://ai.google.dev/gemini-api/docs/openai) |
| Batch 2 | StepFun, LongCat, PPIO, ModelScope, NVIDIA NIM, BytePlus | Evaluate product entries, existing protocol expressiveness, and model evidence per user demand; no half-finished templates released for now |

- The Gemini candidate does not automatically lift Todo22's exclusion of Google native Adapter/Vertex; if the compatible interface cannot meet the contract, record the gap and design independently.
- Bedrock, Azure, and other complex cloud auth stay in the Todo22 topic, not mixed into ordinary template gap-filling. New types need real auth requirements; handwritten URLs cannot mask region, deployment identity, or signature differences.
- Before a candidate becomes an implementable slice, list its exact name, Template ID, Key page, endpoints, raw Model IDs, default-enable scope, capability and parameter evidence, and real verification conditions.

## 5. Implementation entries and acceptance

The configuration entry is `config/provider/forge-builtin.json`; edit only the production source, generate test config via `pnpm provider:config:sync-test`, and run `pnpm provider:config:check-test`. Increment per the actual latest revision, not fixed to this round's baseline 28, and do not auto-publish live config.

Access and read boundaries: focus on `packages/provider/src/config/`, `packages/provider/src/resolver.ts`, `packages/provider-node/`, and existing persistence/import consumers; the security-check admission entry is `apps/spark-cli/packages/adapters/src/model/model-execution.ts`. Display entries are `packages/ui/src/lib/modelVisionBadge.ts`, `modelSelectionGroups.ts`, the settings page `ProviderFormControls.tsx`, and its props passing chain.

- [ ] Re-check the baseline and user changes before implementation, and do an architecture-impact review per hit-directory rules; update the corresponding spec and historical-conflict rulings, and do not write research candidates as current facts.
- [ ] Add expectation tests first: all four Zhipu templates are `api-key`; old special-type reads normalize, Key saving and overrides are not lost, and template associations and historical selections are preserved.
- [ ] Security-check tests cover official/exact test domains, lookalike domains, custom proxies, switch off, HTTPS, and degradation; proxied manual Keys do not enter the security check, and account exceptions do not regress.
- [ ] The settings page and model menu cover both manual plan templates, standard API, template-less self-built, personal/team/Start/Off-Peak; GLM-5.3 exact matching and Flash and underlying image capability are preserved.
- [ ] Load Built-in for real and verify each entry's members, default enable/disable, full capabilities, and mappings; the Go catalog difference set goes to zero or each item gets a deferral reason, and region-limited models are not treated as available to all accounts.
- [ ] New entries verify final generate/stream requests, tool calls, reasoning, and usage; existing templates and manual same-endpoint execute identically without personal overrides. Record the unverified scope when real Keys are missing.
- [ ] Run root typecheck, lint, `pnpm architecture:check --changed`, and affected tests; CLI changes additionally run CLI typecheck/lint and related package tests.
- [ ] Reuse/maintain settings and model-selection cases per the E2E workflow, covering desktop/mobile, light/dark themes, and Chinese/English; shared-component browser evidence does not impersonate native or phone-remote full-chain passes, and pending does not auto-promote.
- [ ] Check local/remote config and credential isolation, keeping continuous/replayable boundaries; check template creation, editing, restart recovery, and old-config compatibility.
- [ ] Complete the diff self-check, record verification and remaining issues per slice, then commit locally; Push, MR, and live config release happen on separate user request.

## This round's actual delivery and remaining issues

- Only this Todo and the implementation index were added; product implementation, config updates, old-type migration, and the acceptance above were not executed.
- During investigation, the existing CLI security-check admission/equivalence two-file tests ran, 134 cases passed. They prove current behavior and official endpoint equivalence, not the new behavior after removing the special type; implementation needs to update old expectations such as proxy domains.
- The final template list for new providers, each plan's available models, and real call evidence remain to be filled. Candidate status is kept here; no auto-release or account-authorization operations are added.
