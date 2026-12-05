# Todo 86: closing out Provider refresh responsibility and wait semantics (draft)

> Status: pending discussion, not authorized for implementation. Side-conversation record from 2026-09-06.
> 2026-09-09 archive: submitting a previously untracked historical draft; this is not implementation authorization for this round and adds no new debt. The facts below are a 09-06 investigation snapshot; Todo99/100 partial fixes and investigations and Todo101's deferred direction came later, so any future restart of this discussion must first deduplicate against the latest code.
> This round only lands the draft on disk; later discussion confirms the plan. It does not interrupt Todo 85's recovery work and does not modify its execution record.

## Problem and verified facts

A successful claim currently has the campaign page call `providerSettingsService.refresh()`. That entry not only refreshes the Account Source, it also force-refreshes the remote Built-in, then explicitly asks the Registry to recompute. Meanwhile, the Registry already subscribes to Account Source / Config Source changes. So there are two ways to push downstream; whether duplicate computation happens depends on scheduling, and it cannot be assumed every call computes twice.

The current `claimManualPlan()` itself only requests the claim API and returns the result, without notifying the Account Source. Simply deleting the page call would miss the account update after a claim.

Production call entries found so far:

- Claim success: `ManualClaimPlanBanner.tsx`.
- Account plan query after login and on startup recovery: `oauthProviderFamilySelectionRefresh.ts`.
- Root shared refresh: `useRootProviderStateRefresh.ts`, used by login, startup recovery, logout, and some login-guidance checks.
- Purchase completion: `CodingPlanUpgradeDialog.tsx`.
- Settings page manual refresh: `useModelProviders.ts`.

Service chain locations: `packages/provider/src/facades.ts`, `packages/services/src/model-provider/providerRuntime.ts`, `packages/provider/src/account-provider-service.ts`, `packages/provider/src/registry-service.ts`. Before implementing, re-verify call sites and code changed in parallel; this list does not replace a fresh search.

## Leaning principles, concrete plan to be confirmed

```text
领取 / 购买 / 登录等账号变化 -> 通知 Account Source 获取最新事实
配置保存                  -> Config Source 更新
                                 |
                                 v
                         Source 发布一致的新快照
                                 |
                                 v
                         统一订阅驱动 Provider 重算
                                 |
                                 v
                         Settings / Selection View 更新
```

Business notifications should close out at a proper service orchestration/dependency-injection boundary. The UI does not touch the Account Source implementation directly, does not restore the old Provider Store, and does not require every page to refresh both Source and Registry.

Most calls only need to reliably trigger an update without waiting for downstream; the few calls that truly need the latest View must be identified individually.

## Tomorrow's discussion focus

### 1. Whether the Settings page manual refresh is still needed

Do not pre-decide whether to keep or remove the button. Reactivity can only propagate changes the client already discovered; it does not discover server-side changes by itself. First check remote claim/purchase, time expiry, temporary failure recovery, and remote Built-in publishes against whether existing events, polling, and reconnects already cover them.

If automatic updates are reliable enough, the manual entry can be dropped; if clear use cases remain, state exactly which sources the user refreshes. Even if kept, it must not become a second downstream computation chain.

### 2. Which calls need to wait, and how

Classify entry by entry: trigger-only, wait for Source, wait for derived View. Focus on post-login plan selection, claim result queries, and any logic that reads the View right after `await refresh()`.

```text
Source 完成更新 -> 发布变更 -> 下游计算完成 -> 最新 View 可读
       ^                           ^
  这两个完成时点不是同一个时点
```

If the latest View is truly needed, investigate reusing the existing revision/snapshot mechanism to wait for the corresponding source state to be applied, instead of extra recomputation or sleep. Never pass an old View off as a new result, and never only wait for "the next event": when a refresh changes nothing, no event may fire, so immediately confirm the existing result meets the requirement. Also check how waiting ends under concurrent updates, failures, and disposal, but do not pre-introduce a complex new waiting framework.

### 3. Whether the claim entitlement query unnecessarily depends on a full Provider refresh

On pinned staging, the entitlement query runs in parallel with the Provider refresh; the current query is serialized after the full Provider refresh. Check the actual dependencies of account access identity, so an unrelated Built-in refresh failure does not block the effective-time display. Parallelism must not bypass the correct boundaries of credentials, account identity, or pending entitlements.

Claim/purchase success is a server-side fact and never becomes claim/purchase failure because a later refresh fails.

### 4. Closing-out scope for the API and existing business

Decide whether `Settings.refresh()` is deleted, narrowed, or changed to request a source refresh with an awaitable result; review whether existing save entries, startup initialization, and remote Provisioning have the same recompute/wait issues, but do not expand this draft into a remote sync rewrite.

## Boundary with existing work and follow-up verification

- Todo 83 / 85 own restoring correct account and claim behavior; this draft discusses refresh responsibility and does not overturn confirmed product state or architecture.
- Campaign preview stale-response protection, re-query after login changes, and polling belong to campaign UI request management and should be kept; do not conflate them with Account Overlay updates.
- No persistence structure changes or data migration needs for now, and no duplicated account state.
- After the plan is confirmed, first add discriminating tests: account changes trigger downstream, claims do not force-refresh Built-in, no-change does not wait forever, flows needing a new View do not read old results, and a later failure does not rewrite claim success. Verify interactions on the agreed MacBook Air; do not stack tests on call counts or implementation details.
- This round made no code changes, tests, or commits; the above are investigation facts and directions awaiting decision, not a completion claim.
