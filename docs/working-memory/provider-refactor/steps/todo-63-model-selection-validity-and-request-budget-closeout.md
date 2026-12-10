# Todo 63: Model Selection invalidation and request budget closeout

> Status: done
>
> Date: 2026-09-02
>
> Prerequisites: Todo 58 deleted the `default` of the Model Option Spec; Todo 60 required every Effective Model to have a complete, ordered Reasoning Spec. This Todo handles Selection invalidation and old idle task recovery together, and makes `maxOutputTokens` leave Selection.

## 1. Goals

Strictly separate static model facts, the user's selection and single-request parameters:

```text
Model Config / Option Specs
├─ reasoningLevel.values：合法档位，按低到高排序
└─ maxOutputTokens.max：模型允许的硬上限

ModelSelection
├─ providerId
├─ modelId
└─ reasoningLevel

Model Request
└─ maxOutputTokens：Agent 框架为本次调用显式决定
```

`spec.max` is a legal and common request budget. The problem is not using the maximum, but that ModelFactory or the Adapter silently fills in a value when the caller made no decision.

## 2. ModelSelection contract

Target structure:

```ts
interface ModelSelection {
  providerId: string;
  modelId: string;
  options: {
    reasoningLevel: string;
  };
}
```

- Delete `ModelSelection.options.maxOutputTokens`, and clean up the matching leftovers in the protocol, persistence, Recent, Session, Subagent, Automation, Off-Peak, timeline comparison and Hydration.
- A newly written Selection must carry a concrete `reasoningLevel`.
- When an old Selection lacks reasoning, `values.at(-1)` may be filled in only at the existing Host initialization boundary of "creating a brand-new default selection"; the business layer, Renderer, ModelFactory and Adapter no longer each fill in values.
- An explicit but already invalid reasoning must not be replaced automatically.

## 3. Single-request budget

`maxOutputTokens` remains a Model Request Option, and must be complete and legal before entering the Executor:

```text
具体执行链
    |
    | 显式决定本次 maxOutputTokens
    v
Active Model / Adapter
    |
    | 只校验 0 < value <= spec.max
    v
模型 API
```

- Ordinary Turn, Off-Peak and ordinary Subagent may have `spec.max` selected explicitly by the Agent framework.
- Auxiliary chains such as Title, Goal, Memory, Git Commit, Connectivity and WebSearch/WebFetch keep using their explicit budgets.
- Compact and Repo Wiki keep their own task semantics, but the caller must pass the value explicitly.
- Delete ModelFactory's `selection value ?? spec.max`; the Active Model no longer treats the output budget in Selection as long-term binding state.
- The Adapter keeps strictly reporting an error on a missing parameter, with no clamp and no filling in.

## 4. Unified definition of Selection invalidation

The following cases are all treated as `ModelSelection` invalidation:

```text
ModelSelection invalid
├─ 结构无法解析
├─ Provider 不存在或不在当前 Selection View
├─ Model 不存在或不在当前 Selection View
└─ reasoningLevel 不属于当前模型的 values
```

Reasoning invalidation is only one cause of unified Selection invalidation, and no second repair flow is created. The validation result must keep a structured reason, so the UI can give an accurate hint; it must not just return `false` and fall back silently.

## 5. Uncommitted drafts

An uncommitted draft has produced no automatic execution side effects, so on invalidation it reuses the existing default selection priority:

```text
当前/Recent Selection
        |
        +-- 有效 --> 保留
        |
        `-- 失效 --> 丢弃整个 Selection
                     使用 Host preferredSelection
                     显示一次通知
```

- A new draft with no historical selection uses the existing default priority normally, with no notification.
- When there was a selection but it became invalid because of a Registry revision change, the existing Toast/notification style is shown:
  - With a fallback: `原来的模型选择已失效，已切换到当前默认模型，请确认后继续。` (The original model selection is no longer valid and has switched to the current default model, please confirm before continuing.)
  - Without a fallback: `原来的模型选择已失效，请重新选择模型。` (The original model selection is no longer valid, please select a model again.)
- The same invalidation notifies only once; no blocking Modal is used, and no timeout is used to solve a state problem.

## 6. Already created tasks and historical data

An already created task that may execute automatically must not silently change its model:

```text
Persisted Task Selection
        |
        +-- 当前有效 --------> 正常执行
        |
        +-- 可可靠迁移 ------> 写回完整 Selection 后执行
        |
        `-- 无法可靠恢复 ----> 保留任务
                               标记模型选择需要修复
                               禁止调度/执行
                               等待用户编辑
```

### 6.1 Old idle tasks

Old records have only `model` / `thought_level` and no Provider identity. The old implementation chose Z.ai or BigModel at execution time by the current account connection, so a reliable migration should complete after the current Off-Peak Selection View is ready, instead of guessing the Provider in the SQLite Row Mapper:

```text
legacy model / thought_level
          +
current Off-Peak Selection View
          |
          v
解析唯一、当前有效的完整 Selection
          |
          +-- 成功 --> 原子写回 model_selection
          `-- 失败 --> 保留为 repair-required
```

- The Repository must tolerate a missing or illegal `model_selection` record by record, and one old record must not make `list()`, sync or other task scheduling fail as a whole.
- Tasks pending repair still appear in the list; terminal history records can be viewed normally.
- An unrepaired non-terminal task cannot be claimed, continued or dispatched.
- Old records are not deleted, the account Provider is not guessed from the model name, and the current default model is not silently written into an already created task.

## 7. Registry update and Active Model

```text
Registry revision 更新
├─ 新草稿：校验并按第 5 节处理
├─ 已创建任务：校验并按第 6 节处理
├─ 后续新请求：从新 Registry 创建 Model
└─ 已开始执行的 Active Model：保持冻结
```

Desktop continuous and Mobile replayable share only the Selection validation result; this Todo does not change the message flow, queue, owner/lease or recovery protocol.

## 8. Tests first

1. Shared/Protocol: Selection does not accept `maxOutputTokens`; structured reasoning can still round-trip.
2. Provider: validation returns a structured invalidation reason for provider/model/reasoning; default initialization takes the highest level when reasoning is missing, and an explicit illegal value is not filled in.
3. Agent Runtime: ModelFactory does not bind the output budget; an ordinary Turn passes `spec.max` explicitly; all other execution chains have an explicit budget before the Executor.
4. UI unit: after a Recent/current draft becomes invalid it returns to the Host preferred, and exposes the result "invalidation occurred" (发生过失效); a new draft with a normal default gives no false report.
5. UI E2E: after a Registry revision invalidates the current draft selection, the toolbar switches to a valid default and shows one notification; with no available model, reselection is required.
6. Off-Peak Repo/Service: an old row does not drag down the list; it is written back when it can be uniquely recovered; when it cannot be recovered it is visible but not schedulable; other tasks keep syncing and claiming.
7. Regression: the Selection and Request Options of Session, Subagent, Automation, Repo Wiki, Title, Goal, Memory, Compact and Connectivity are not mixed.

## 9. Completion gates

- `maxOutputTokens` does not exist in the Schema, protocol and persistence of `ModelSelection`.
- ModelFactory no longer derives the request output budget from Selection or Spec.
- Every model request explicitly decides `maxOutputTokens` at the real caller in the Agent framework.
- Provider/Model/Reasoning invalidation enters the same structured Selection validation flow.
- After an ordinary draft becomes invalid it returns to the existing default priority and notifies; an already created task does not silently change its model to execute after invalidation.
- Old idle records do not hide the whole list or block other tasks.
- Targeted tests, `pnpm typecheck`, `pnpm lint`, `pnpm test:unit`, the related Desktop E2E and `git diff --check` pass; a graphical E2E that cannot run must be recorded explicitly.

## 10. Implementation result

- `ModelSelection` is closed down to Provider, Model and Reasoning; the protocol, Session, Timeline, Recent, Automation, Subagent, Off-Peak and Repo Wiki no longer save `maxOutputTokens`.
- ModelFactory no longer binds or defaults the output budget; ordinary Turn/Off-Peak/Subagent explicitly select the model's `spec.max`, and Compact, Title, Goal, Memory, Git Commit, Connectivity, WebSearch/WebFetch and Repo Wiki keep their own explicit budgets.
- The Provider Registry returns a structured invalidation reason for missing Reasoning and illegal Reasoning; a new selection uniformly takes the last item of the ordered levels through `completeNewModelSelection()`, and an explicit illegal value is not patched.
- After a Registry revision change a draft atomically clears the invalid Selection, returns to the Host preferred, and shows one notification deduplicated by workspace/revision; an Active Model that has already started executing is unchanged.
- The idle task Repository can read a missing, old Schema or corrupted `model_selection` record by record; the Service writes back only when the current Account Family's Off-Peak Resolver can keep the original model/reason. A task that cannot be recovered stays in the list, is marked pending repair and loses scheduling eligibility, and on edit a complete model and Reasoning must be reselected.
- Delayed migration and invalidation write-back both re-read inside the SQLite write lock, to avoid overwriting a user repair just completed by another process.

### 10.1 Verification record

- Provider/Services/UI targeted tests: 5 files, 50 passing.
- CLI Bootstrap/Contracts/Core targeted tests: 9 files, 109 passing.
- CLI Core full run: 2,201 passing.
- Root `pnpm typecheck` and the CLI full-workspace typecheck pass.
- `pnpm lint` passes (all 35 are existing warnings outside this round).
- `pnpm test:unit`: 13,087 passing, 25 skipped; there are still 2 existing baseline failures unrelated to this round: the old assertion on the Desktop E2E Provider seed count, and the old pre-push mise assertion.
- All files modified this round pass `oxfmt --check` and `git diff --check`.
- The graphical Desktop E2E was not run in the current display-less environment; the core interaction is covered by React Hook/state unit tests, and it still needs a rerun in a usable macOS WDIO environment.
