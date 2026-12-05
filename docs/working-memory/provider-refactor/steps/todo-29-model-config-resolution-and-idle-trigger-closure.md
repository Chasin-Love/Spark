# Todo 29: Model Config Resolution and settings page Idle Trigger wrap-up

> Status: done
>
> Date: 2026-08-27
>
> Source: real-use feedback on the Provider settings page
>
> Related tasks: [`Todo 23`](./todo-23-provider-refactor-decision-gap-closure.md),
> [`Todo 27`](./todo-27-provider-settings-dogfood-closeout.md)、
> [`Todo 28`](./todo-28-model-rule-precedence-and-order-canonicalization.md)

## 1. Problem location

The add model dialog already resolves the Model Config Rules through the Host from `providerId/modelId/api.type/baseURL`,
but the Renderer applied three inconsistent projections to the same resolution result:

```text
Model Config Rules Resolution
├─ context/max output ──> inherited placeholder
├─ boolean properties ──> 复制进本地 Draft
└─ reasoning JSON ──────> 未接入，错误显示为“—”
```

So `GLM-5.3-Flash` actually already hits the 1M context, 128K max output, Image/Video and reasoning
rules, but the dialog showed only part of the default facts completely. Meanwhile, add model resolution uses a 300ms debounce, edit model ID
resolution uses a 180ms debounce, and Provider text saving uses an 800ms idle save; a short pause frequently triggers requests, field jumps,
config writes and Registry refreshes.

This Todo wraps up default config resolution, the sparse Draft, success feedback and the text idle-trigger. It does not change the Model Config Rule
priority, the Provider/Model Overlay order, Registry integrity or the Active Model freezing semantics.

## 2. Unified domain naming

The settings page no longer uses near-synonym concepts such as `previewModelConfig`, `previewPersonalModelDraft` and `resolvedDefaults`.
The only operation name is `resolveModelConfig`:

```ts
const resolution = await providerSettingsService.resolveModelConfig(input);
setResolution(resolution);
```

- Method: `resolveModelConfig`;
- Return structure: `ModelConfigResolution`;
- Renderer local state: `resolution`;
- The return content is still `inheritedConfig/effectiveConfig/issues`;
- Add model resolves only the current candidate ID; edit model can carry a not-yet-saved Personal Exact Draft and the original Model ID,
  but does not write the Personal Config and does not change the Registry revision.

`resolve` means getting a config result under the current Rules; whether to persist is decided by a separate save command, and `preview` is no longer used as a domain name.

## 3. Draft and inheritance facts

Add and edit model both follow the same Overlay display chain:

```text
Spark Built-in + Personal Match Rules
                 |
                 v
        inheritedConfig
                 +
     sparse Personal Draft
                 |
                 v
        effectiveConfig display
```

- The Renderer may cache the boolean values of the Resolution in the form display state, but that cache is not the Personal Config;
- Fields the user explicitly touched are recorded separately, and a late Resolution must not overwrite these fields;
- Numbers, booleans and JSON all derive their display value from the same Resolution;
- context/max output and the reasoning JSON use an inherited/effective placeholder;
- A boolean control shows `Personal Draft ?? inheritedConfig`, and shows the Personal Override style only when the user explicitly changed it;
- A `false` in a generic Rule is a complete default fact, not "default value not obtained";
- On save, only the Provider's Personal model member and the sparse Exact Rule that truly exists are added, and the Effective Config is not materialized backwards.

## 4. Unified Idle Trigger

Provider text saving, add model config resolution and edit model config resolution reuse one idle-trigger scheduling semantic:

```text
onChange
├─ 立即更新本地 Draft
├─ 取消上一计时器
└─ 1200ms 无新输入
       |
       v
  执行当前动作
  ├─ Provider：保存 Personal Provider Draft
  └─ Model：解析 Model Config

onBlur / Enter / 显式保存
└─ 取消计时器并立即 flush 当前动作
```

- The unified idle time is 1200ms;
- Continuous input executes only the last one;
- No trigger during IME composition;
- A Resolution request uses a monotonic sequence number or an equivalent identity check, and an expired response must not update the current Model ID;
- If the resolution is still scheduled/in-flight when the model save is clicked, it must flush immediately and wait for completion, then save in the same click,
  without requiring a second click from the user;
- Provider blur/Enter/save before switching and unmount protection stay unchanged; only the timed scheduling is replaced, and no second save queue is built.

## 5. Resolution success banner

The model dialog shows a green success banner when a new Resolution really changes the inherited config:

> 已加载模型默认配置 (UI string, kept verbatim; meaning: "Model default config loaded")

```text
Resolution 完成
├─ inheritedConfig 与当前已应用结果相同
│  └─ 静默：不更新字段，不显示横幅
└─ inheritedConfig 确实变化
   ├─ 原子更新全部继承展示
   └─ 显示一条成功横幅
```

- Shown when a config is loaded successfully for the first time;
- Not shown on repeated blur, repeated resolution, a case-only change with the same config, or different IDs getting exactly the same inherited config;
- A failed, expired or incomplete Resolution does not show the success banner;
- The banner sits at a fixed feedback position in the dialog content area, uses the existing semantic success color, check mark and internationalization, and does not move out of view when the content scrolls;
- The same stable key is replaced in place, and multiple identical feedbacks are not stacked.

"Loaded" (已加载) only says that a rule resolution baseline has been obtained; the generic `modelMatch: ".*"` can likewise provide a default config, and the wording does not claim
that the server has recognized or authorized the model.

## 6. Impact boundary

| Layer          | Handled this time                           | Kept unchanged                                     |
| ------------- | ---------------------------------- | -------------------------------------------- |
| draft-default | Unified Resolution projection and sparse Draft   | Rule content and override priority                        |
| presentation  | Add the success banner, remove wrong JSON default display | Model field order and editable range                   |
| commit-effect | Unified 1200ms idle/blur flush        | Host save, Registry refresh and revision authority |
| validation    | Wait for the current Resolution before saving          | Integrity rules and Adapter compatibility           |
| persistence   | Provider text is still auto-saved            | Personal Config Schema and physical location            |

Does not modify model selection, connection test, account plan, Remote Provisioning, Desktop continuous, Mobile replayable, the queue or the recovery chain.

## 7. Test plan

1. `GLM-5.3-Flash + anthropic-messages` shows 1M, 128K, Image/Video, the reasoning spec and mapping;
2. A Built-in `false` capability is shown as an inherited value, but not written into a Personal Rule;
3. The reasoning JSON uses the Resolution placeholder, and no longer shows the wrong "—";
4. Continuous input within 1200ms does not call Resolution/Provider save, and after it stabilizes it is called only once;
5. blur/Enter flush immediately, and clicking save waits for the Resolution and completes in one go;
6. A late Resolution is discarded; the same inheritedConfig does not update fields or show the banner again;
7. The banner shows once when the config changes, and not for failed and incomplete results;
8. Provider name/baseURL/API Key idle save changes to 1200ms, and blur and save before switching do not regress;
9. When the add model fields are untouched, only the member and the necessary sparse Personal Rule are saved;
10. The banner is usable in Chinese and English, light/dark themes, keyboard and narrow windows.

## 8. Completion criteria

- Settings has only one set of domain naming, `resolveModelConfig`, and one Resolution state;
- All inherited fields of the add/edit dialogs come from the same Resolution;
- The Renderer does not materialize inherited boolean values into the persisted Personal Config;
- The text idle-trigger is unified at 1200ms, and actively ending an edit flushes immediately;
- The success banner appears only when the inherited config changes;
- The related Design, Feature Graph, unit tests, typecheck, lint and format check pass in sync;
- Commit a Conventional Commit when done.

## 9. Implementation results

- The Settings Facade and Service delete the two `preview*` interfaces, unified into `resolveModelConfig()`,
  `ModelConfigResolution` and the Renderer `resolution` state;
- The add and rename dialogs share the 1200ms idle-trigger, and blur, Enter and save flush immediately; save no longer requires a second click because a resolution is in flight;
- Numbers, booleans, the Reasoning Option Spec and the Reasoning Mapping are all shown from the same Resolution;
- The add model form records touched fields separately, a late Resolution does not overwrite user input, and the final Personal Config stays sparse;
- "已加载模型默认配置" (Model default config loaded) is shown only when the complete `inheritedConfig` really changes; repeated resolution does not renew or stack it;
- The stop-typing save of Provider name, Base URL and API Key is unified and extended to 1200ms, and blur/Enter/save before switching are unchanged;
- There is targeted regression evidence for real Built-in Config, the Facade, Provider auto-save, the model dialog, late responses and sparse submit.
