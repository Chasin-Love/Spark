# Todo 67: Selection completeness closeout before formal Model creation

> Status: Completed
>
> Source: Account Provider connection-test real-machine regression and full execution-entry Review

## 1. Background and root cause

The Provider Registry already defines `reasoningLevel` as a required fact of an execution Selection. ModelFactory
only validates and assembles complete Selections; it no longer guesses defaults for callers.

Although the connection test already decided to use the model Reasoning Spec's lowest public level `values[0]`, the current implementation's
execution order is wrong:

```text
设置页只提交 providerId/modelId
            |
            v
ModelFactory 先校验 Selection
            |
            X reasoningLevel 缺失

原计划中的 values[0] 绑定发生在 Model 创建之后，因此永远到不了。
```

This is a deterministic local failure, not an Account plan, request header, credential or server-side network problem.

This round's Review also found the same kind of incomplete Selection in Git commit message generation, explicit Subagent model
saving, and Session creation's split `model`/`thoughtLevel` inputs. The explicit Title Generation Model
Override has the same potential contract gap.

## 2. Unified principles

### 2.1 Identity Selection vs execution Selection

`ModelSelection` can still serve as the model identity across processes, historical storage and UI selection, so the shared Schema
cannot be globally changed to require Reasoning.

But any execution Selection entering the formal ModelFactory must already contain a valid reasoning level supported by that model:
`reasoningLevel`：

```text
身份 Selection
      |
      v
拥有 Registry 的选择/创建边界
      |
      v
完整执行 Selection
      |
      v
ModelFactory
```

ModelFactory must not be loosened, the Runtime fallback must not be restored, and no level may be guessed from the Provider ID, modelId or
strings like `off`/`nothink`.

### 2.2 Normal selection and auxiliary requests

- For a user's normal model selection, the default level stays the last item of the ordered `values`;
- auxiliary requests such as connection test, Git commit message and title generation use the lowest public level `values[0]`;
- `values[0]` is not equivalent to the string `disabled`;
- no `reasoningLevelPolicy` or second default-value abstraction is added;
- output budgets stay explicitly bound by each auxiliary request's existing rules.

## 3. Implementation scope

### 3.1 Provider connection test

The connection test keeps submitting only the Provider/Model identity from the settings page. The App/Bootstrap boundary, which owns the formal Registry,
reads the target Model's `optionSpecs.reasoningLevel.values[0]`, forms the complete execution Selection first, and then calls
ModelFactory。

Core keeps its existing auxiliary-request binding:

- `reasoningLevel = values[0]`；
- `maxOutputTokens = min(5000, optionSpecs.maxOutputTokens.max)`。

No Account, Start, Individual, Team or model-specific branches may be added.

### 3.2 Git commit message generation

The current model provider already returns a complete Host Selection. The Git generator must not actively strip `options` anymore; the complete
Selection must enter the formal Model creation boundary as-is. Core still binds the lowest level on the actual Git auxiliary request,
so this does not make Git requests inherit the interactive session's high Reasoning level.

Delete the old test assertion that mistakenly wrote "discard interactive Reasoning" as "discard the complete Selection".

### 3.3 Subagent explicit model

The model selection control already shows the normal default Reasoning from the Registry. When saving an explicit Subagent model,
that resolved level must be persisted together with the Provider/Model; it must not show a value yet save `undefined`.

Historical missing values may only be backfilled once at an explicit read/migration boundary; ModelFactory does not cover for them.

### 3.4 Session creation

The protocol keeps the compatibility fields `model` and `thoughtLevel` for now. Merge them atomically before constructing the App/Runtime Config:

- use `model.options.reasoningLevel` when it exists;
- otherwise use the standalone `thoughtLevel`;
- when neither exists, the formal Registry selection boundary makes a normal new selection; an incomplete Selection must not be sent in first
  ModelFactory。

Later `setModel`/`setThoughtLevel` only handle session state events and are no longer preconditions for whether the first Model can be created.

### 3.5 Title Generation explicit Override

Normal title generation uses the current complete Session Selection, with no behavior change. If the explicit
`titleGeneration.modelSelection` is kept, its production/loading boundary must guarantee completeness, without relying on binding the
lowest level after the Model is created. Old entries with no production caller should be deleted first, not given new compatibility branches.

## 4. Tests first

Write the failing tests first, then change production code:

1. Using the formal Provider Registry and ModelFactory, feed the connection test with only a Provider/Model identity, proving the
   Adapter ultimately receives `values[0]` and the constrained output budget;
2. parameterize over API Key, Start Plan and Team Plan, proving there is no Provider specialization;
3. the Git generator keeps the complete input Selection while the formal request ultimately uses `values[0]`;
4. after a Subagent switches models, the legal level shown in the UI is saved even without touching the Reasoning control;
5. Session Create merges the split Model/Thought before App construction;
6. if the explicit Title Override is kept, verify it with formal Registry-backed tests;
7. the Desktop Provider Settings E2E must actually click the connection-test button, not just check the Account page and model list.

Core's fake ModelFactory unit tests may stay for verifying bind behavior, but can no longer count as Registry end-to-end proof.

## 5. Completion criteria

- Connection tests of Account Providers and API Key Providers no longer report missing Reasoning;
- the connection test actually uses `values[0]` and recognizes no specific Provider/model;
- Git, Subagent and Session Create no longer send incomplete execution Selections into ModelFactory;
- normal chat, Compact, Memory, Repo Wiki, Automation, Bot and Off-Peak behavior are unchanged;
- Registry/ModelFactory is not loosened, and no second Reasoning default fact is established;
- targeted unit tests, the Desktop E2E type check, and root `pnpm typecheck` and `pnpm lint` pass;
- after completion, re-audit all formal ModelFactory call sites and record any real E2E environment limits not yet verified.

## 6. Implementation record

The first round fixed the two entries that deterministically sent incomplete Selections into the formal ModelFactory:

- the Provider connection test fills in the target model's `values[0]` at the Bootstrap/App Registry boundary before creating the
  Model; Core's unified auxiliary-request budget is unchanged;
- Git commit message generation no longer strips the Host's current Selection's `options`. Bootstrap validates the complete
  Selection first, and Core then uniformly lowers the actual auxiliary request to `values[0]`.

The vertical regression test uses the real `ProviderRegistry -> ApiProviderModelRuntime -> Core` chain, proving an identity
Selection no longer fails at the Factory for missing Reasoning.

The Subagent settings page is also fixed: when switching the explicit model, the normal default level the control shows from the Registry is written into the
Model Selection as well, no longer showing `high` while persisting `undefined`.

Recheck result: Session Create's normal Host call already merges `model` and `thoughtLevel` before creation; the shared protocol
continues to allow reading historical identity Selections, and `ModelSelection` cannot be globally made required for this Bug. Title's explicit
Model Override currently has no production config writer, so no consumerless compatibility branch was added. ModelFactory's strict
completeness validation stays unchanged.
