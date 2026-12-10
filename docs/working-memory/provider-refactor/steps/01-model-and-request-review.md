# M1 full review

> Status: historical review snapshot; for the current stage conclusion see [`01-model-and-request.md`](./01-model-and-request.md)
>
> Date: 2026-08-13
>
> Implementation goal: [`01-model-and-request.md`](./01-model-and-request.md)
>
> Target design: [`../design/model/model.md`](../design/model/model.md)
>
> Implementation facts: [`01-model-and-request-implementation-log.md`](./01-model-and-request-implementation-log.md)
>
> Later ruling: Guide/"immediately" has been determined to take effect within the current Loop, see [`../design/interaction/interaction.md`](../design/interaction/interaction.md). The body keeps the undecided state at the time of the review.
>
> Review baseline: M1 merge commit `84f12ba306`, latest `staging` `bfc91c54a9`

## Conclusion

M1 has established a unified `Model` / `ModelRequest` call boundary, and the production model requests of the main Agent, Compact, Subagent, Title, Goal, Memory, model-based tools, Git, workspace generateText and Repo Wiki have all entered this chain. A production code scan found no business client that still bypasses Model and calls OpenAI, Anthropic or another Provider SDK directly.

This review found no P0 issue. Here P0 means an issue that makes main model calls unavailable across a wide range of environments, destroys or loses data, leaks credentials, breaks a security boundary, or disables main entries such as Desktop, CLI and Remote at the same time. There is currently no corresponding evidence.

The highest-priority issue is that the production assembly of Workflow Child does not carry the formal `modelFactory`. It still creates the Model through Core's compatibility factory, breaking the completion condition "formal runs uniformly obtain an immutable Model from the Model Factory". This is a P1 closure gap with a clear scope: it may let a Workflow be affected by Registry updates within the same Loop, but it will not make the ordinary Agent main chain or the whole product unavailable.

So the more accurate state of M1 is:

```text
公共调用边界        已完成
生产调用入口迁移    已完成
普通 Agent 生命周期 已完成
生产装配机械收口    尚有 Workflow 缺口
历史兼容入口退场    尚未完成
```

It is suggested to add a short M1.1 closure, without reopening the whole M1 and without mixing these issues into the M2 Registry design.

## Review scope

This review revolved around four questions: whether the stage goals landed completely, whether model calls still have bypasses, whether the migration changed existing functional semantics, and whether the new boundary really stops the old design from spreading further.

The checks covered the construction sites of the production `AgentRuntime`, where `Model` is created and called, validation of Model Properties and Options, dynamic Header refresh, Guide's in-Loop behavior, Usage / Trace attribution and the migration result of Repo Wiki. The CLI changes merged into the latest `staging` concentrate on the Desktop presentation context and do not change the M1 conclusions on Model, Adapter or Workflow assembly.

## P1: Workflow Child does not enter the formal Model Factory

The assembly chain of the ordinary Runtime is already clear:

```text
createForgeApp
    |
    v
Runtime Model Factory
    |
    v
AgentRuntime
    |
    v
Loop 持有不可变 Model
```

Direct Expert Workflow and Script Workflow Child only inject `modelAdapter` into the new `AgentRuntime`:

```text
父 Agent Runtime
    |
    +-- 普通 Subagent
    |      └─ 继承或取得正式 Model Factory
    |
    +-- Direct Expert Workflow Child
    |      └─ modelAdapter -> Core Compatibility Model
    |
    └-- Script Workflow Child
           └─ modelAdapter -> Core Compatibility Model
```

The corresponding code is at:

- `apps/spark-cli/packages/bootstrap/src/app/workflow-facade.ts`
- `apps/spark-cli/packages/bootstrap/src/app/script-workflow-child-runtime.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/runtime-model.ts`

The compatibility Model still satisfies the surface interface of `Model.generateText()` / `streamText()`, so the ordinary model-call scan does not identify it as a bypass; the difference lies in how the Model is formed. The compatibility path uses loose defaults and re-queries the mutable Registry at Adapter call time. As long as `providerId/modelId` is unchanged, an update of the API Key, Endpoint or physical Provider object may affect a running Workflow Loop.

This does not match the lifecycle goal of M1:

```text
预期
Loop 开始 -> 创建 Model A -> 所有 Step 使用 A -> Loop 结束

Workflow 当前风险
Loop 开始 -> Compatibility Model
          -> Step 1 查询 Registry A
          -> Registry 更新
          -> Step 2 查询 Registry B
```

Both kinds of Workflow Child need to obtain the formal Model Factory explicitly. Tests should cover that when the Registry changes while the Child Loop is running, the model identity, connection and bound Options all stay stable; when the Child explicitly selects another model, a new Model is created from the formal factory.

## P1: Property "unknown" may be interpreted as "unsupported"

M1 lets the Model uniformly validate images, PDF, Tool Call and Structured Output before a request is sent. This boundary itself holds, but the current Catalog merge result expresses capabilities with booleans, and some unknown facts are filled in as `false`. Once this value enters Model Properties, the request is hard-rejected.

```text
Catalog 没有明确事实
        |
        v
合并结果填入 false
        |
        v
Model Property = false
        |
        v
请求在 Adapter 之前被拒绝
```

The most obvious risk scenario is a custom model not included in the Catalog but that actually supports images or PDF. The old chain might hand the request to the Provider, while the new chain might reject early by the default `false`. Structured Output has the same modeling problem; the Memory Selector that currently really sends a JSON Schema sits in the Semantic Recall branch that is off by default, so it is not an online P0 for now, but it must be handled before that branch is enabled in the future.

The default of Tool Call is currently `true`, without the same default regression; when explicitly configured as `false`, a Coding Agent request for tools being rejected matches the declared semantics.

Simply deleting the unified validation is not suitable here. For each Property, the fact source and the unknown-state policy need to be confirmed separately: which capabilities are hard preconditions for entering the Registry, which can keep trying when facts are missing, and which need three-state expression. Before this ruling is complete, no new hard validation fields should be added.

## P2: Guide's model semantics have changed, but the product semantics are still unruled

M1 fixes the Model of the Agent Loop. Guide inlines a user input in the current Loop and does not open a new Loop. When the user selects model B before sending Guide, the Session Selection can update to B, but the current Loop still holds A:

```text
Turn 开始，绑定 Model A
        |
        v
用户在 Composer 选择 Model B
        |
        v
Guide 内联当前 Turn
        |
        +-- 当前 Turn 继续使用 A
        |
        └-- 下一次新 Turn 使用 B
```

This matches M1's rule "model identity is stable within one Loop", but may not match the product mental model of Guide/"immediately". If the product finally requires Guide to switch models immediately, it needs to be defined as an explicit Model switch boundary within the current Loop, while updating the current execution's Selection, Model, Usage and the "model switched" message. That decision belongs to the Submission / Guide topic; M1 should not solve it by restoring per-Step reading of the Session default model.

It is currently a local, predictable behavior difference, not a P0.

## P2: Dynamic Header refresh still re-obtains the full Provider object

Providers such as Start Plan need to refresh a one-time Header before every physical request. The current Adapter re-resolves the same `providerId/modelId` from the Registry after refreshing, and only checks that the model identity has not changed:

```text
已绑定 Model A
    |
    v
刷新一次性 Header
    |
    v
重新 resolve providerId/modelId
    |
    +-- 身份相同：接受新的 Resolved Model
    └-- 身份不同：报错
```

This keeps the existing Plan behavior, but the refresh scope is larger than "only update the dynamic authentication material". The Endpoint, API Key or Provider instance of the same model may also enter the current Loop with a Registry update. It continues the behavior of the old Plan chain and is not a general regression newly introduced by M1; from the target architecture view it still weakens Model immutability.

When Builtin Provider / Adapter are refactored later, the refresh of dynamic authentication material should be separated from full Model/Connection re-resolution. The current stage is not suited to changing Plan's authentication protocol in passing.

## P2: The compatibility entry is still too easy to enter

Core currently accepts `modelFactory` or `modelAdapter`, and automatically enters the compatibility Model when the Factory is missing. This design keeps old tests and embedded calls running, and also means an assembly omission in a production Workflow cannot be found by the type system or startup checks.

In addition, a few Core capabilities still use whether `modelAdapter` exists as the availability judgment, and `AgentRuntimeDeps` also keeps migration fields such as `modelConnectionPort`, Runtime limits and Provider Options. The current formal Runtime has both the Adapter and the Factory, so these leftovers have not caused main-chain functional failures; they will hinder building a Runtime that depends only on the Model source after M2.

M1.1 should separate production assembly from compatibility assembly: a production executable Runtime must provide the formal Model Factory; a true state-only Runtime and test compatibility objects use an explicitly named construction path. How long the compatibility entry is kept can be decided separately, but it must no longer be triggered implicitly by the lack of an optional field.

## Confirmed parts that do not form a bypass

Repo Wiki has deleted its own Provider client and uses the Model inside the CLI through `workspace/generateText`. Truncation recovery still belongs to the Repo Wiki business policy, and the Model returns only `finishReason` and Usage. The old app-server failing explicitly when `finishReason` is missing is a confirmed compatibility boundary, not a regression newly found in this review.

The main Agent, ordinary Subagent, Automatic / Micro / Reactive Compact, Title, Goal verifier, Project Memory, WebFetch / WebSearch, Git Commit Message and workspace generateText all issue requests through the Model. Provider-specific reasoning parameters are still converted by the Adapter path and are not re-exposed to business callers.

Usage, Trace and message persistence already attribute by the Model actually executed. The current scan found no production path that reads the Composer or the mutable Session default model after request completion to record Usage.

## P0 judgment and confidence boundary

There is currently no confirmed P0. The issues found all have a clear scope: Workflow assembly affects only Workflow Child; the Property default mainly affects some custom multimodal models and the Semantic Recall that is off by default; Guide affects only inline input within the current Turn; the dynamic Header risk exists only in Providers that need to refresh authentication material before a request.

This is not "it has been proven that no P0 exists". The basis comes from static production call scans, construction chain checks, the full and key test records before and after the M1 merge, and the incremental review of the latest staging. Earlier in the current environment a few tests could not be rerun for lack of disk space, and the repository also has existing failures unrelated to Provider, so the confidence still needs to be raised by targeted tests of Workflow and custom multimodal models.

If severity is ranked by current evidence:

| Level | Conclusion | Impact |
| --- | --- | --- |
| P0 | None found | No evidence of wide-scale unavailability, data destruction or security incidents |
| P1 | Workflow Child does not use the formal Factory | May mix an updated connection or config into the same Workflow Loop |
| P1 | Unknown Property hardened to `false` | May reject custom image/PDF models that actually work |
| P2 | Guide keeps using the current Loop Model | Product semantics unruled, affects local interaction |
| P2 | Dynamic Header refresh re-fetches the full Provider | Inherited risk, affects the immutability of special Plan Providers |
| P2 | Compatibility entry and old dependencies can still enter production assembly | Incomplete closure, increases later migration risk |

## Suggested M1.1 closure order

Step one fixes the formal Model Factory assembly of Workflow Child and builds a lifecycle test. This is the only structural gap confirmed to have entered production functionality.

Step two defines the unknown-state policy of each Property one by one, verifying custom image/PDF models first; Semantic Recall stays off until the Structured Output policy is protected by tests.

Step three turns the production Runtime's requirement for the Model Factory into a mechanical constraint, so the compatibility factory serves only explicit compatibility scenarios. Afterwards the leftovers in Core that judge model capability by the existence of the old Adapter are deleted.

Guide and the dynamic Plan Header are left to the Submission and Builtin Provider topics respectively. They need explicit product/protocol semantics and are not mixed with the Workflow closure.

M1.1 completion conditions:

- Every production `AgentRuntime` that executes model requests explicitly obtains the formal Model Factory.
- Workflow Child keeps using the Model facts and connection from its creation during Registry updates.
- A custom model's images, PDF and Structured Output are not misjudged as "unsupported" because of "missing facts".
- The entry condition of the compatibility Model is explicitly visible in code, and tests prove formal assembly does not fall into that path.
- The undecided semantics of Guide and dynamic Header stay in their corresponding follow-up topics, and behavior is not changed by temporary fallbacks.
