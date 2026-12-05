# Kimi K3 model adapter design

## Background

Kimi K3 has entered the official Moonshot model list. At launch the official API docs opened only `max`, so Spark first modeled it as a single fixed level; the latest Kimi Code model docs have opened the three levels `low` / `high` / `max`, and the old policy would leave users unable to choose the new levels.

2026-07-28 product model name adjustment:

- Keep `kimi-k3`;
- Add `k3`, with capabilities exactly the same as `kimi-k3`;
- The former `kimi-k3-256k` is renamed `k3-256k`, and the old name is no longer registered as a selectable model.

Local runtime logs confirm that current K3 requests use the `openai-compatible` transport; the Moonshot official docs also state clearly:

- The model ID is `kimi-k3`;
- The context window is `1,048,576` tokens, and it supports text, image and video input;
- Both `k3` and `kimi-k3` use a `1,048,576` token context;
- The context window of `k3-256k` is fixed at `262,144` tokens, with the other capabilities the same as `kimi-k3`;
- The default output limit is `131,072` tokens;
- K3 supports the three levels `"low"` / `"high"` / `"max"`; Spark keeps the existing `"max"` default;
- An unknown effort returns HTTP 400; `none` turns off the K3 route and degrades to other models, so it is not exposed as a K3 level;
- K3 cannot reuse the `thinking` switch parameter of K2.x.
- Both the OpenAI-compatible and Anthropic-compatible endpoints of Kimi Code support the three K3 levels.
- K3 tool parameter validation accepts only a `$ref` that starts with `#/$defs/`; MCP tools may produce reuse references pointing at `#/properties/...`, which must be lifted into `$defs` at the model adapter boundary before sending.

Official references:

- https://platform.kimi.com/docs/guide/kimi-k3-quickstart
- https://platform.kimi.com/docs/models
- https://www.kimi.com/code/docs/en/kimi-code/models.html
- https://www.kimi.com/code/docs/en/kimi-code-cli/release-notes/changelog.html

## Goals

- Maintain the base capabilities of `kimi-k3`, `k3` and
  `k3-256k` in the China model catalog and the bundled models.dev snapshot.
- Model the three K3 models as
  `low` / `high` / `max` in the zcode-cli default policy and the App dynamic provider overlay, with default `max`.
- An OpenAI-compatible request maps the chosen level to `openaiCompatible.reasoningEffort`, and the AI SDK outputs the top-level `reasoning_effort`.
- An Anthropic-compatible request uses `anthropic.effort`, and the AI SDK outputs `output_config.effort`; the K2.x `thinking.type` is not injected.
- When a K3 request sends tools, lift resolvable local JSON Pointer references that are not `$defs` into the root `$defs`, and rewrite the `$ref` to `#/$defs/...`.
- The input box shows the three options "低 / 高 / 最高" (Low / High / Max), and does not show "关闭" (Off), "中" (Medium) or "较高" (Higher).

## Non-goals

- Do not rewrite the existing thinking protocol for Kimi K2.5/K2.6/K2.7.
- Do not keep exposing `kimi-k3-256k`; this change is a model ID rename, not adding another old-name compatibility slot.
- Do not expose Kimi alias inputs (such as `medium` / `xhigh`) as UI levels.
- Do not model `none` as a K3 off level; turning it off changes the actual model routing and is not K3 reasoning depth.
- Do not change the session/task message boundary between desktop continuous and phone Web replayable.

## State and request chain

```text
中国模型目录 / CLI 默认策略
          │  kimi-k3: context=1048576
          │  k3: context=1048576
          │  k3-256k: context=262144
          │  三者: levels=["low", "high", "max"], default="max"
          ▼
App provider metadata
          │  精确命中的旧档位若是新目录档位的真子集，则扩展并写回
          │  非目录自定义档位保持不变
          ▼
workspace provider registry
          ▼
session.settings.thoughtLevel
          │  available=["low", "high", "max"]
          ▼
输入框展示“低 / 高 / 最高” ── 菜单和 Ctrl+T 在三档间循环

OpenAI-compatible: reasoningEffort=level ──► reasoning_effort="low|high|max"
Anthropic-compatible: anthropic.effort=level ──► output_config.effort="low|high|max"

工具 contract: $ref="#/properties/..."
          │  K3 adapter 提升引用目标到根 $defs
          ▼
provider wire: $defs={zcode_ref_0: ...}, $ref="#/$defs/zcode_ref_0"
```

Model capability is the single source of truth; the UI only derives whether switching is possible from the number of options, does not hardcode K3 by model ID, and does not save extra React state.

## Implementation

1. Update `models_catalog_china_llm_zcode_2026-06-03.json`, keep the `kimi-k3`
   1M context, add `k3` with the same capabilities, and rename the 256K model to `k3-256k`; all three models use
   multimodal input, a 131072 output budget and the three levels `low` / `high` / `max`, with default `max`.
2. Update `apps/spark-cli/api.json` and regenerate `models-dev-snapshot.ts`, so the pure CLI
   catalog can also get the base capabilities of the three K3 models.
3. The reasoning/default policy generates three-level request patches separately for OpenAI-compatible and Anthropic-compatible K3.
4. The workspace dynamic provider overlay converges K3 capabilities by transport before reading inbound metadata, preventing a single `max` or a generic thinking toggle in old config from polluting the result.
5. When the App reads the provider store, it extends the reasoning levels of exact catalog models in one direction: when the old levels are a proper subset of the new catalog levels, the new catalog levels are adopted and persisted; a user-defined config that contains non-catalog levels is not overwritten. This way a new task draft with an existing `config.json` also gets the three levels.
6. The tool transform applies the K3 schema compatibility according to the target model: it scans resolvable local `$ref`, reuses the `$defs` entry of the same reference target, and does not modify the original tool contract; other models keep the original schema.
7. Keep reusing the capability-driven thinking control, and do not hardcode options by K3 model id in the UI.

## Tests

- adapter default policy: `kimi-k3` and `k3` hit 1M exactly, and `k3-256k` hits 256K exactly;
  all three hit vision/131072/three-level reasoning with default `max`, and `kimi-k3-256k` and K2.x
  are not hit by mistake.
- models.dev catalog: the metadata of all three K3 models can be projected from the snapshot fixture.
- workspace provider protocol: both transports send the three levels and the matching request patch, with or without old metadata.
- App provider store: historical `variants=["max"]` is extended and written back as `low/high/max`, and a custom reasoning containing non-catalog levels stays unchanged.
- wire test: `low` / `high` / `max` produce the top-level `reasoning_effort` under OpenAI-compatible and `output_config.effort` under Anthropic-compatible, and neither carries the K2.x `thinking`.
- tool wire test: the K3 `#/properties/...` reference is lifted into the root `$defs` and rewritten to `#/$defs/...`, other models are not rewritten, and the original contract is not modified.
- Run targeted tests, `pnpm typecheck`, `pnpm lint`.

## Impact brief

### Feature Summary

| Field            | Value                                                                                    |
| ---------------- | ---------------------------------------------------------------------------------------- |
| Developer intent | add `k3`, and rename `kimi-k3-256k` to `k3-256k`                                            |
| Capability       | Model capabilities / model selection / provider registry                                 |
| Change layer     | `option-source`、`validation`                                                            |
| Operating mode   | planning                                                                                 |
| Primary seeds    | China LLM catalog、models.dev snapshot、model default policy、workspace provider overlay |
| Out of scope     | session state, model switch commit semantics, remote-control replay, workspace identity                          |

### UI Surface Matrix

| User scenario               | UI entry                | Shared implementation                    | Display/draft owner     | Default/inherit source | Validation/gating       | Commit action                       | Authority/persistence                                    | Mode boundary                                              | Must remain isolated from        |
| --------------------------- | ----------------------- | ---------------------------------------- | ----------------------- | ---------------------- | ----------------------- | ----------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------- |
| Conversation model selection                | V4 composer             | provider registry / model option builder | session or draft config | App provider config    | exists in the registry and not disabled | `switchModelConfig` or draft config | Agent runtime / workspace default                        | desktop continuous and web remote shared host share the registry | Automation, Subagent, Repo Wiki drafts |
| Automation, Subagent, Repo Wiki | each own model selector          | the same provider registry                   | local draft per entry          | existing inheritance rule per entry     | exists in the registry and not disabled | own service                        | automation record / agent Markdown / generation settings | no new platform branch                                             | current conversation model                     |
| Provider settings                  | Model Provider settings | model provider service                   | provider edit draft       | China LLM catalog      | catalog schema          | provider save                       | `~/.spark/v2/config.json`                                | remote workspace is still handled by the existing registry sync                      | session/task business state            |

### Shared And Divergent Behavior

| Concern              | Shared across surfaces                 | Deliberately different                                    | Why it matters for this change                  |
| -------------------- | -------------------------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| Option source        | all consume the model ids in the provider registry | each entry may have its own secondary filter                                  | old and new model ids must converge once at a unified source            |
| Default/inheritance  | all read the model capability metadata                | the defaults of session, automation, Subagent and Repo Wiki are owned differently | no default selection is changed this time                            |
| Commit effect        | all commit a provider/model ref              | each commit sink is independent                                      | only the candidate names change, and the state of other entries must not be altered by mistake                |
| Persistence/recovery | App provider config is the registry source   | session/replay/business drafts each persist on their own                         | does not change the desktop continuous / web replayable boundary |

### Feature Relationships

| Rank           | From              | Semantic edge                   | To                                         | Condition             | Why inspect it                      | Evidence                     |
| -------------- | ----------------- | ------------------------------- | ------------------------------------------ | --------------------- | ----------------------------------- | ---------------------------- |
| must-inspect   | model catalog     | projects capabilities to        | provider registry                          | the three K3 ids            | decides UI candidates and App metadata         | catalog source tests         |
| must-inspect   | provider registry | configures                      | CLI default policy / workspace overlay     | metadata missing or old levels | must still get the correct context/reasoning    | adapter/bootstrap tests      |
| must-inspect   | K3 model id       | selects compatibility transform | tool schema projection                     | the three new catalog ids         | the K3 `$ref` restriction must not fail because of the rename        | tool transform tests         |
| should-inspect | provider registry | options-from                    | conversation, automation, Subagent, Repo Wiki          | after the registry refreshes       | all entries should see the same new names          | shared model-selection graph |
| invariant-only | model rename      | must not change                 | desktop continuous / web remote replayable | all workspaces        | this change does not touch the session/task realtime protocol | current architecture         |

### State Owners And Commit Sinks

| State/fact    | Draft/display owner           | Authoritative owner                  | Commit command/service | Persistence/cache             | Evidence               |
| ------------- | ----------------------------- | ------------------------------------ | ---------------------- | ----------------------------- | ---------------------- |
| K3 candidates and capabilities | each UI entry                    | model provider service / CLI catalog | provider registry sync | App config / bundled snapshot | model provider docs    |
| Current request model  | composer / runtime projection | Agent `defaultModelRef`              | session model switch   | session/runtime config        | chat model select spec |

### Must-Preserve Invariants

| Invariant                                | Surfaces/modes     | Proof needed                                  | Evidence                     |
| ---------------------------------------- | ------------------ | --------------------------------------------- | ---------------------------- |
| `k3` and `kimi-k3` have the same capabilities except id/name  | catalog / CLI      | catalog and default-policy equality assertions | service/adapter tests        |
| `k3-256k` only has a context of 262144           | catalog / CLI      | capability assertions                         | service/adapter tests        |
| the old `kimi-k3-256k` is no longer registered or hit by the default policy | catalog / CLI      | absence assertions                            | catalog/default-policy tests |
| the naming change does not alter the commit sink of any UI entry     | desktop/web/mobile | no UI/session/replay code changed                 | diff review                  |

### Codegraph Evidence

| Seed                                           | Query                           | Direct callers / key path                         | Depth | Interpretation                       |
| ---------------------------------------------- | ------------------------------- | ------------------------------------------------- | ----- | ------------------------------------ |
| `KIMI_K3_MODEL_ID` / `isKimiK3ModelId`         | explore / affected tests        | default policy、tool transform、workspace overlay | 2     | the three model names must be extended uniformly               |
| `loadLocalChinaLlmZCodeCatalog`                | explore / callers               | model provider service、store metadata migration  | 2     | the catalog drives both candidates and metadata completion |
| `buildModelSelectGroups` / `useModelProviders` | graph declaration + live source | conversation, automation, Subagent, Repo Wiki                 | 2     | shared candidate source, no UI change needed            |

### Graph Drift Candidates

| Candidate                   | Live-code evidence                                                | Missing/stale graph relation                       | Proposed follow-up        |
| --------------------------- | ----------------------------------------------------------------- | -------------------------------------------------- | ------------------------- |
| model capability code seeds | K3 default policy, catalog source and workspace overlay are the current sources of truth | `capability.model-capabilities` lacks an exact code seed | add graph code seeds this time |

### Graph Delta

| Status    | Node/edge                                  | Semantic reason                       | Evidence               | Action             |
| --------- | ------------------------------------------ | ------------------------------------- | ---------------------- | ------------------ |
| confirmed | `capability.model-capabilities` code seeds | let later model naming/capability scans hit the source of truth directly | current implementation and this user decision | update the feature graph |

### Unresolved Questions

None. The user has made clear the three final selectable model names and their capability relationship.

## Case planning

### Boundary Decisions

| Boundary     | Decision                   | Includes                                                           | Excludes / prunes        | Source           |
| ------------ | -------------------------- | ------------------------------------------------------------------ | ------------------------ | ---------------- |
| Final model set | `kimi-k3`, `k3`, `k3-256k` | catalog, snapshot, default policy, dynamic overlay, tool transform | `kimi-k3-256k`           | user decision         |
| UI behavior      | changes only with registry candidates     | all entries that reuse the model list                                             | UI component, interaction and i18n changes | existing capability-driven implementation |
| delivery     | keep the existing boundary               | desktop continuous、web remote shared-host registry                | new realtime/session state | architecture constraint         |

### Accepted Cases

| Case ID     | Setup                                  | Action                       | Assertions                              | Evidence layers      | E2E status |
| ----------- | -------------------------------------- | ---------------------------- | --------------------------------------- | -------------------- | ---------- |
| K3-NAME-001 | load the China LLM catalog                 | look up K3 models                 | only the three final ids, with the capability relationship correct           | service unit         | not-needed |
| K3-NAME-002 | turn off models.dev, use only the default policy | query the three final ids and the old 256K id | the three final ids have correct capabilities, and the old id is not hit      | adapter unit         | not-needed |
| K3-NAME-003 | load the bundled models.dev snapshot       | query Moonshot models           | all three final ids exist, and the old id does not        | adapter integration  | not-needed |
| K3-NAME-004 | dynamic provider lacks K3 metadata         | upsert `k3` / `k3-256k`      | synthesize three-level reasoning per transport         | protocol integration | not-needed |
| K3-NAME-005 | K3 tool contract contains a local `$ref`         | project `k3` / `k3-256k`    | `$ref` is lifted into `$defs`, and the original contract is unchanged | adapter wire unit    | not-needed |

This change adds no conversation E2E: model selection commit, session state and realtime/replayable semantics are all unchanged;
the catalog, default policy, protocol overlay and wire transform are already covered directly by layered unit/integration tests.
