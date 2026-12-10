# M2 Merge Request static review

> Status: the pre-launch issues have been closed out one by one; for fixed items, the table status, body text and implementation log are authoritative
>
> Date: 2026-08-20
>
> Review baseline: the issues were first found at `origin/staging` `cf009a3b199c`; the final state follows M2 Cleanup and the Implementation Log
>
> Stage goal: [`02-provider-config-and-registry.md`](./02-provider-config-and-registry.md)

This document records the issues found in the full static review of the M2 Merge Request, the fixes already confirmed, and the boundaries that still need later discussion. It does not modify the Design; items involving new product semantics or architecture boundaries still need to be discussed one by one.

The initial issues came from the full static review, and each later fix added a matching failing test and targeted regression. The final full validation and baseline failure evidence
are recorded in item 251 of the implementation log.

## Current assessment

| ID | Issue | Current understanding | Status |
| --- | --- | --- | --- |
| R1 | The settings page used to go through a shared legacy `ModelProviderConfig` two-way conversion | The Renderer edit state is now a View from the same source as the official Config; the legacy Store fields and reverse conversion leave the settings page | Closed out |
| R2 | Creating a custom Provider required an existing Settings View | On creation the inherited View may be missing, and it saves directly from the complete form Draft; editing an existing Provider keeps reusing the View | Fixed |
| R3 | Account Access could enter the Personal Config | The Personal projection ignores the dynamic `accessId` injected by the Account Overlay, keeping the three-layer fact boundary of Official, Personal and Account | Fixed |
| R4 | A `reasoningMapping` difference conflicted with the whole-Overlay semantics | When the Mapping changes, the complete field is saved, consistent with the whole-override rule of ordinary value fields | Fixed |
| R5 | Request auth refresh re-entered the Registry | The Provider static execution snapshot is fixed when the Model is created; request auth overrides only the API Key and Header of that snapshot | Fixed |
| R6 | Logout and re-login could reuse an old Coding Plan Key | Before OAuth cleanup the account identity is captured and the account-scoped Key deleted; re-login forces a Key refresh from the new Token | Fixed |
| R7 | A settings save could overwrite a concurrent Personal Config change | The Effective save has moved into the Repository's atomic `update()`, and under the lock only the target Provider and its exact model rules are modified | Fixed |
| R8 | An Account refresh failure could leave an unconsumed pending reason | After a failed round releases in-flight it automatically continues to consume events that arrived in the meantime; the last successful snapshot stays unchanged | Fixed |
| R9 | The Connectivity test still called the old Probe parameters | The production "Test connection" (测试连接) is kept; the dedicated tests have migrated to the official Provider/Model Config request shape | Fixed |
| R10 | Remote Workspace used to mix remote model facts with the local account service | Remote Host/Worker now use the remote's own Config, Credential, Account Source and Registry; Desktop no longer sends Provider/Secret | Closed out; Provisioning Sync belongs to M7 |

## Settings edit chain

The settings page completes one edit session through a Renderer-private edit state. The edit state directly uses the field structure of the official Config:

```text
ProviderSettingsView
        |
        v
ProviderSettingsFormProvider
├─ providerId + Registry 投影状态
├─ config: ProviderConfigObject
└─ models: { modelId, config: ModelConfigObject }[]
        |
        | 用户编辑
        v
ProviderConfigObject / ModelConfigObject
        |
        v
相对 Official Config 投影 Personal Config
```

The related code is concentrated in:

- `packages/ui/src/lib/providerSettingsFormProjection.ts`；
- `packages/ui/src/lib/providerPersonalSave.ts`；
- `packages/ui/src/hooks/useModelProviders.ts`。

The edit state expresses only the interaction state the settings page can currently edit, and is not a physical storage, Registry or model execution contract. Its field structure is from the same source as the official
Config, and the Renderer no longer maintains legacy Store semantics such as endpoints, kind, modalities and ProviderOptionsPatch.
After the complete Effective Config is saved, the Facade/Repository is still responsible for computing the sparse Personal Overlay relative to the Official Config.

The immediate blocking issue for creating a Provider has been fixed independently. A new `providerId` has not yet entered the Registry, so the current Settings View
naturally has no matching item; saving and the connectivity test build the Effective Config directly from the complete Provider/Model Draft of the new form.
When editing an existing Provider, the Renderer copies the complete Effective Config from the Settings View, and the user-visible controls modify only the matching fields,
so unexposed fields are kept as they are. The Personal projection of the Account dynamic Access is also isolated at the domain layer.

If the controls later need to distinguish inherited values from explicit Personal values, upgrade the edit state to a Personal Draft:

```text
ProviderSettingsView
├─ effectiveConfig：渲染最终效果
├─ personalConfig：用户显式 Overlay
└─ inherited/default：输入控件的继承提示
        |
        v
Personal Provider Draft
        |
        v
针对目标 Provider 的 Personal Config 写入
```

This is a later enhancement of the settings interaction and does not affect removing the legacy field dual track in this round. The current edit state does not read physical config, does not build a Registry,
does not decide model selectability, and does not create a Model.

## Model Config projection

The settings page currently edits only Model ID, Context Window and Max Output Tokens directly, with no new Reasoning Mapping edit control. The edit state keeps the complete `ModelConfigObject`, so when the user changes other fields there is no need to convert Reasoning Mapping into the old Patch and restore it:

```text
ModelConfigObject.reasoningMapping
        |
        | 其他字段原位编辑
        v
ModelConfigObject.reasoningMapping
```

`ModelConfig.overlay()` overrides `reasoningMapping` as a whole as an ordinary value. The Personal Config projection keeps following the same rule: when the Mapping has not changed no Personal field is written; when it changes the complete Mapping is saved.

## Model and request auth boundary

The Account Request Auth Service is responsible for obtaining the request-time API Key and Header. The static review found that after getting
`ModelRequestAuth`, the Adapter used to call the full `resolve()` of the current AI SDK Registry again:

```text
已绑定 Model
        |
        | 请求前刷新鉴权
        v
Account Request Auth Service
        |
        v
ModelRequestAuth
        |
        v
当前 Registry 完整 resolve(providerId, modelId)
```

This would let the same Loop, after a Registry update, obtain the Endpoint, API Format, Provider Factory, Headers or
Provider Options again. After the fix, `bindModel()` captures the Provider static execution config and Model capabilities when the Model is created;
a request attempt merges the dynamic API Key/Header only onto this snapshot and then creates the SDK Model for that attempt. Later Registry hot updates
affect only Models created afterwards.

Physical network routing, proxy and signing infrastructure still belong to the Adapter's dynamic request facilities; they can update on their own lifecycle, but will not
change the Model's fixed Provider identity, protocol, Endpoint, Provider Options or static Header. The tests cover the sequence where, after a Registry
hot swap, the old Model keeps using the original Provider Factory and static Header while receiving the latest request auth material.

## Account Credential lifecycle

A new Personal Coding Plan Key uses an Access ID that carries the account identity:

```text
coding-plan:<provider>:account:<accountIdentity>
```

The old logout handling deleted only the one without account scope:

```text
coding-plan:<provider>
```

The OAuth Session is also cleared before the Logout Handler runs, so the Handler cannot get the identity of the account that logged out. After the fix, the OAuth
Service reads the current Profile ID before clearing the main session, and passes it together with the Provider ID to the Logout Handler. The Handler deletes the exact
account-scoped Key, while still cleaning the old Key without account scope within the compatibility window. Explicit logout, unlink, expired JWT invalidation and
logout-all all follow this identity passing chain; when credential corruption recovery cannot reliably get the identity, it still cleans at least the old Key, and the Account
Source takes the Provider offline.

The correctness of re-login has been fixed independently: the `oauth-login-entitlement` actually emitted after the Renderer login completes now triggers
`forceCredentialRefresh`, and logging in again with the same account also skips the old cache and uses the new OAuth Token to re-obtain and overwrite the Coding
Plan Key. The historical `oauth-callback` refresh is still compatible.

The forced refresh on re-login and the exact deletion on logout together close the old Coding Plan Key reuse window. Longer term, a structured
refresh parameter can still express `forceRefreshCredentials`, retiring the interpretation of the reason string; this concerns interface tidiness and no longer affects the correctness of the current
credential lifecycle.

## Personal Config concurrent writes

`PersonalProviderConfigRepository.update()` already provides a cross-process file lock and a read-modify-write under the lock. The problem was that the ordinary settings save computed an old Registry snapshot into a whole Personal Config, then ignored the latest content read under the lock through `replacePersonalConfig()`.

The ordinary save now keeps the existing lock and completes the target update under it:

```text
获得文件锁
        |
        v
读取最新 Personal Config
        |
        v
只修改目标 providerId 和对应精确模型
        |
        v
原子写回并释放锁
```

`ProviderSettingsFacade` hands the Effective Provider and the exact model config to `ProviderConfigService`; the Service reads the latest Personal Config inside the Repository `update()`, computes the projection relative to Official, and replaces only the target `providerId` and its exact model rules. Pattern rules and concurrent updates of other Providers stay unchanged. Full replacement is used only for version migration and explicit full import.

## Account refresh sequence

The current refresh loop throws and exits on one resolve failure. If a new refresh event arrives while resolution is waiting, it stays in `pendingReasons`, but `finishRefresh()` only clears the in-flight flag and does not start the next round:

```text
刷新 A 进行中
        |
        +-- 新事件 B 进入 pending
        |
        v
A 失败并退出循环
        |
        v
B 无执行者
```

The implementation now checks pending after the current in-flight ends; if there are still events, it automatically starts the next round. A's caller still receives the
failure, and the last successful snapshot is kept. The dedicated test covers the full sequence: refresh A blocks, event B arrives, A fails, B continues and publishes a new snapshot
in full.

## Connectivity

Provider Connectivity is still a real product capability. The model row of the settings page provides a test-connection entry, which goes through the new Config and Account Request Auth chain via `IProviderSettingsService.testModelConnectivity()`.

What was outdated were three direct calls in `packages/services/test/modelProviderConnectivityProbe.test.ts`, which still passed the old
`endpoints/model/provider`, while the production Probe already takes `baseURL/modelId/modelConfig/providerId`. These tests have now
migrated to the official input, and keep covering the request URL, Header, Reasoning Mapping and protocol request body. The Connectivity product capability
and the production implementation were not changed in this round.

## Stage boundary after the review

The execution correctness and launch-blocking items found in this review have been closed out. The settings page has since directly used the official Config/View, and the Renderer
internal legacy form DTO has also been deleted, see section 281 of the Implementation Log.

The only remaining work is M7's independent product capability: Provisioning Sync from local to remote and remote settings operations. The fact authority of the remote Registry
stays on the remote; this capability will not restore the Host Snapshot or change M2's Provider fact chain.
