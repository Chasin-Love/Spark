# Todo 83: Account Provider entitlement state and claim flow closeout

> Verification ownership update (2026-09-09): the residual untested/failed/manual-promotion items in this document are handed over to [Todo102](todo-102-verification-debt-closeout.md), closing the independent verification schedule in this document; historical evidence is kept, and the handover does not mean the tests pass.

> Status: implemented (first-round closeout)
>
> Date: 2026-09-04
>
> Source: Start Plan pending-effective after claim, abnormal model settings page state, and a review of the claim page's redirect behavior

## 1. Goals

Fix how Account Provider is represented and redirected in states such as "claimed but not yet effective", "effective but temporarily no usable model" and "not currently selected", avoiding mixing account entitlement, settings page display, the current connection and model selectability into one boolean.

This Todo handles only Account Provider state resolution, the post-claim UI flow and runtime projection, and does not change the existing configuration semantics of ordinary Built-in Provider, Personal Provider or Off-Peak.

## 2. Fixed data layers

```text
ProviderFamilyConnectionSelectionSettings（持久化）
  └─ 用户在每个 Family 选择的连接方式

Account Provider State（运行时）
  └─ 每次刷新依据账号凭据、权益接口、模型/额度结果重新计算

Account Provider Config Overlay（运行时配置投影）
  └─ 仅提供 Provider Runtime 所需的账号配置事实
```

- `ProviderFamilyConnectionSelectionSettings` keeps using the existing fields, and adds no per-Provider `current`, `visible` or `entitled` persisted fields.
- `current` is derived at runtime from the current Family's connection selection and applies only to switchable Account Providers (Start, personal Coding Plan, Team Coding Plan); ordinary Built-in, Personal Provider and Off-Peak do not use this concept.
- The Account Overlay carries only the account configuration and dynamic model members needed to run, not settings page display state.
- This Todo adds no persistence migration; existing selection data is still interpreted under the existing Family selection semantics.

## 3. Unified Account Provider state

The Account Provider Resolver must produce state results centrally; the UI, Registry and Model Selection must not each repeat the judgment:

```ts
{
  availability, // available | pending | unavailable | unknown
  entitled,     // 当前是否已经可以使用该账号权益
  effectiveAt,  // 待生效时刻（没有则为空）
  current,      // 当前 Family 是否选中了该连接方式
  models,       // 账号返回的模型成员
  executable,   // 是否存在可执行模型
  selectable    // 是否可以进入当前模型选择器
}
```

### 3.1 Mapping of upstream state

Prefer reusing the existing `available`, `unavailable`, `unknown` semantics of the entitlement service, and add only an explicit `pending` meaning effective in the future, without re-guessing state in different pages.

```text
available
  -> entitled = true

pending（已领取，effectiveAt 在未来）
  -> 设置页可展示
  -> entitled = false（当前还不能使用）
  -> 保留 effectiveAt

unavailable（服务端明确当前无权益或账号不可用）
  -> entitled = false

unknown（网络/服务端暂时无法确认）
  -> 保留上一次可展示状态，不因一次失败突然隐藏
```

If upstream returns both "plan claimed" and a future `effective_at`, the upstream field must not simply be silently rewritten into another meaning. Keep the original time and source state, then let the central mapping express "claimed but not currently effective" explicitly, and add a test that documents this mapping.

### 3.2 Display, execution and selection boundaries

- Whether an Account Provider appears on the settings page is decided by the Account connection display result in the unified state; it is not mixed with the static `visibility` of the Built-in Provider Config.
- `entitled` only means whether the current account entitlement can already be used.
- `executable` depends on whether an executable model exists; even with `entitled=true`, with no model it cannot execute.
- `selectable` holds only for an Account Provider that is the current connection and has an executable model. A Provider that is pending, not selected, has no model or is unavailable cannot enter Model Selection.
- No model only means a valid Model Selection cannot currently be formed; it must not conversely judge the Account Provider as unauthorized, nor drop its state or config snapshot because of it. Whether the Provider shell stays in the Registry follows the existing Runtime projection rules, but it must never produce an executable model request.
- One Family can query the state of Start, personal Coding Plan and Team Coding Plan at the same time; other connections must not be wrongly marked unauthorized just because one of them is currently selected.
- Only the currently selected Account Provider is projected into the runtime Registry; "owned" does not equal "in use".

## 4. Start Plan claim and redirect

### 4.1 Display after a successful claim

- The claim success card must keep the result state and show `effectiveAt` (for example "明天 09:00 生效" (takes effect tomorrow 09:00)), and must not show only success while hiding the effective time.
- While pending, keep result actions such as "知道了" (Got it) and "模型设置" (Model settings); it must not offer a "开始体验" (Start trying) path that switches to Start Plan immediately.
- When effective and an executable model exists, only the user's active click on "开始体验" switches the current connection; the latest state is read again before the click, and the switch must not be made directly from the old snapshot at claim time.
- A successful claim does not automatically change the current connection method.
- "开始体验" may appear or take effect only when the latest state satisfies both "entitlement currently usable" and "an executable model exists"; when pending, state unknown, explicitly unavailable or no model, no action that would cause a switch is offered.

### 4.2 Manual entry from the settings page

The user can still manually view the pending Start Plan state and effective time from the model settings page, but that state must not appear in the current model selector, nor produce an invalid Model Selection.

### 4.3 Illegal redirect protection

Every Provider redirect initiated from the claim page or other entries must validate the target:

- The target Provider does not exist;
- The target Provider cannot be displayed;
- The target Provider has not obtained the current entitlement;
- The target Provider has no executable model.

On an illegal target, show a clear error and return to a stable page; the settings page must not stay in a permanent loading or blank state. This protection sits centrally at the redirect entry, and is not copied into each page.

## 5. Activity card refresh

Restore the activity preview refresh behavior that already exists in staging: it can refresh on regaining visibility, after login and after a claim completes; when the network fails temporarily it keeps the last valid result. The polling/refresh logic wrongly deleted by the current branch must not be carried away as an unrelated cleanup of this Todo. The specific polling interval is not part of the Provider abstraction and can follow the existing implementation.

## 6. Acceptance focus

- The five states unclaimed, claimed and pending, effective but no model, effective with a model, and query unknown can all be displayed and restored correctly.
- When a personal Coding Plan is in use, the entitlements of Team and Start are still queried independently; a connection that is owned but not selected does not enter the current Model Selection.
- After a Start Plan claim the effective time is visible; when pending there is no automatic switch, and when effective and executable only an active "开始体验" switches.
- With no usable model no valid model selection is produced; the results of the Provider page, Registry and Model Selection are consistent.
- An illegal Provider redirect does not hang, and does not break the user's current page.
- The claim card keeps correct refresh behavior after login, re-display, claim completion and a brief network failure.
- Cover state display and entry behavior on desktop and Web/remote; rerun the desktop graphical E2E on a MacBook Pro; do not change the message-chain boundary between desktop continuous and Web replayable.

## 7. Relationship with existing Todos

- Todo 50/51 settled the existing boundaries of Provider config enablement, account entitlement and Off-Peak; this Todo does not restore the Provider top-level `enabled`, and does not change Off-Peak's static hidden configuration.
- Todo 69/70/71/72 handle rollback compatibility, old data migration and Model Selection restoration; this Todo adds no selection migration, and does not let Account state override the restored user selection.
- Todo 76 handles Built-in Config layering; this Todo only consumes its unified Provider/Model Effective config, and does not write dynamic entitlement into the Built-in Template.
- Todo 78 handles the Desktop Provider E2E untested debt; this Todo's state matrix and claim flow should be folded into that E2E closeout, and unit tests do not replace real UI verification.
- Todo 81 handles closing out the model selection invalidation hints by scenario; this Todo only defines the Account Provider's state and the redirect precondition, and does not misreport a pending entitlement as a Composer migration error.

## 8. Non-goals

- Do not flatten Account Provider into an ordinary Personal Provider.
- Do not delete the Family connection selection persistence, and do not add a per-Provider `current` persisted field.
- Do not use an Account Provider's dynamic state to rewrite the ordinary Provider Config `visibility`.
- Do not force the user to switch to Start Plan just because it is "claimed".
- Do not substitute the default model or the first item of the Provider list for an Account Provider with no usable model.
- Do not add automatic overwrite repair for historical configs that were wrongly migrated and written to disk; such individual cases continue to be handled manually.

## 9. First-round implementation record (2026-09-04)

This round first completed the claim redirect gate under the principle "change only where there is clear behavior risk". The existing code already covers the following existing behavior:

- The `available / unavailable / unknown` of `CodingPlanAvailabilityResult` is produced uniformly by the service layer; Start Plan's future effective time is parsed from the entitlement snapshot's `effectiveTime`, shown in the claim result dialog, and early use is disabled.
- After a successful claim the activity preview, entitlement snapshot and Provider Settings are still refreshed in parallel; on a network failure the claim success result is kept, and one failure is not downgraded to "not claimed".
- The Family selection is still the only persisted connection selection, and no Provider-level `current`, `visible` or `entitled` fields were added.

Deterministic fixes added this round:

- After the user clicks "开始体验", `ManualClaimPlanBanner` runs one central gate using the latest post-claim `ProviderSettingsView`.
- When the Provider refresh fails, the target Provider does not exist/is not executable, or there is no model that is both `executable` and `selectable`, `providerFamilyConnectionSelections` is not written, and only "Start Plan 当前还不可用" (Start Plan is not available yet) is shown.
- When the claim succeeds but the entitlement query fails, the success dialog is still kept; switching is allowed only when the Provider's latest View passes the gate.

Verification:

- Affected tests: 7 files, 94 tests passed.
- `pnpm typecheck`: passed.
- `pnpm lint`: passed (the repo already has 40 warnings, 0 errors; this round added no new errors).

This round did not force the entitlement snapshot, Provider Runtime and Settings display into one duplicate DTO; they currently consume, respectively, the service layer's account availability, the Provider Settings View and the entitlement display snapshot. If the three data contracts are to be truly merged later, first obtain runtime evidence of state duplicated across pages, then split a separate Todo, to avoid introducing a second cache or more complex async synchronization in the name of "unification".
