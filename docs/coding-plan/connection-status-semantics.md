# Coding Plan connection status semantics (regression of the personal plan showing "Not connected")

> Later ruling: this document keeps the original branch's design and review history; "fetch failed, sign in again" (获取失败 → 重新登录) and the candidate options in §7.2 have been superseded by [Provider Refactor Todo114](../working-memory/provider-refactor/steps/todo-114-account-status-sync-and-key-retry.md) (upstream's original Todo105). The sync protocol is now completed per that Todo, the missing-Key classification of the two vendors is unified, and refresh retry is reused.

> Status: spec (pending decision/implementation)
> Date: 2026-09-10
> Related: `docs/coding-plan/zai-bigmodel-team-plan-symmetry.md`, `packages/services/src/model-provider/codingPlanProviderAvailability.ts`, `packages/provider/src/account-provider-state.ts`, `packages/ui/src/settings/model-provider-section/providerFamilyConnectionVisibility.ts`

## 1. Problem

**When the user is signed in and the server explicitly answers "this account has no personal Coding Plan subscription", the settings page personal plan card shows "Not connected" (未连接) + a connect button, but should show "Not activated, enabled after activation" (未开通，开通后启用) + a subscribe button.**

Measured evidence (2026-09-10, production account `63821741092061425`):

- `GET https://bigmodel.cn/api/biz/subscription/list` → `{"code":200,"success":true,"data":[]}`
- `GET https://bigmodel.cn/api/monitor/usage/quota/limit` → `{"code":500,"msg":"当前用户不存在coding plan"}`
- `bigmodelUsageQuotaMapper.ts:98` `isNoPlanMessage()` matches `"不存在coding plan"` (does not exist coding plan) → `unavailableReason: "no_plan"`

The same account's Team plan (`org-64faf` quota `code:200`) and Start Plan (billing/balance has an active plan) are both normal, so the symptom appears as "only the personal plan shows Not connected" (未连接).

## 2. Locating the regression: behavior before and after the rebase

Dividing point: 2026-09-10 16:43 `pull origin staging` (`790884b1ce` → `fa70e89683`), which brought in `codex/provider-refactor-m2` (`90b2cf83ceb` 2026-08-20, `524f1ba2e5d` 2026-09-07). The pre-rebase base `790884b1ce` does not contain these two commits.

### 2.1 Why the old implementation was correct

`git show 790884b1ce:.../providerFamilyConnectionVisibility.ts` (the old `resolveCodingPlanEntitlementState`) decision order:

```
if (!hasCodingPlanProvider && loading)      → checking
if (!hasCodingPlanProvider)                 → disconnected      ← 判据 = 本地 provider 是否配置
if (zai && !apiKey)                         → disconnected
if (snapshot.unavailableReason === "no_plan") → notPurchased     ★ 关键分支
if (snapshot.unavailableReason === "not_configured") → disconnected
if (snapshot.unavailableReason === "unavailable")    → unavailable
if (currentSubscription / snapshot.quota)   → purchased
default                                     → notPurchased
```

The old `useCodingPlanEntitlements.ts` query switch looked only at **whether the local provider exists**:

```ts
bigmodelCodingPlanQueryEnabled =
  Boolean(bigmodelProviderFingerprint) || Boolean(bigmodelProvider && bigmodelTeamPlanContext);
```

That is, "if the local provider exists (including a derived key), query the entitlement snapshot", independent of whether the account has an entitlement → the personal card gets `no_plan` → **`notPurchased`** ("Not activated, enabled after activation" (未开通，开通后启用) + subscribe button).

**Conclusion: under the old implementation, this account's personal card showed "Not activated" (未开通), so the user's observation that "it was fine before the rebase" holds.**

### 2.2 Why the new implementation became "Not connected" (未连接)

```
packages/services  validateSubscriptionListAvailability()
        → { kind:"unavailable", reason:"coding_plan_not_entitled" }   （reason 词汇在此层）
        ▼
  accountProviderConnectionResolver.ts:189  connections.push({ status: availability.kind })   ✗ reason 丢失
        ▼
packages/provider  account-provider-resolution.ts:63   states[id] = { availability, entitled }  ✗ 无 reason
        ▼
packages/ui  resolveAccountProviderInspectionAccess()  accountProviderAccess.ts:48
        if (provider.accountState?.availability === "unavailable") return null;   ✗ 不再发起权益查询
        ▼
  resolveCodingPlanEntitlementState()
        const canInspect = accountEntitled || accountAvailability === "pending";
        if (!canInspect) → status:"disconnected"     ✗ 短路，走不到 notPurchased
```

Runtime comparison (same log):

| Period | Instance code | personal-scope entitlement query count |
|---|---|---|
| 15:00 | before rebase | 33 |
| 16:00 | old code before 16:43 | 17 |
| 17:00 | after rebase (17:17 / 17:25 instances) | **0** |

That is, the new implementation no longer even fetches the fact that "the server says there is no plan", and the Account Overlay's `entitled=false` converges it straight to "Not connected" (未连接).

### 2.3 Net conclusion

- **The account switch** explains "why this card has no entitlement now" (the personal plan is on a test account);
- **The provider-refactor brought in by the rebase** explains "why no entitlement is drawn as not connected": the old `snapshot.no_plan → notPurchased` path was replaced by the new architecture's `canInspect` short circuit, and `unavailableReason` is lost when crossing layers.

## 3. Target semantics

The existing branches of `accountAvailability === "pending"` and `accountEntitled === true` stay unchanged; only the tier "signed in but the server explicitly says no subscription" is restored:

| accountEntitled | availability | Reason | Card state | Copy | Primary button |
|---|---|---|---|---|---|
| true | available | — | per snapshot | current value | current value |
| false | pending | — | per snapshot (viewable while pending) | current value | current value |
| false | unavailable | explicitly no entitlement | **notPurchased** | Not activated, enabled after activation (未开通，开通后启用) | **Subscribe** (订阅) |
| false | unavailable | credential invalid | unavailable | Fetch failed (获取失败) | Sign in again (重新登录) |
| false | unavailable | not signed in / not connected | disconnected | Not connected (未连接) | Connect {provider} (连接 {provider}) |
| false | unknown / reason missing | — | disconnected (status quo, backward compatible) | Not connected (未连接) | Connect {provider} (连接 {provider}) |

**Boundaries (must stay unchanged)**:

- **Start Plan does not take part**: it shows the claim/payment card through `disconnected` (`StatusCards.tsx` `disconnectedStartPlanPricingVisible`), and `notPurchased` in `buildVisibleFamilyConnectionItems` means "explicitly no entitlement → hide the entry" (already locked by `packages/ui/test/providerFamilyConnectionVisibility.test.ts`).
- **Team Plan does not take part**: the team card is assembled by `buildTeamPlanItems` from the team entitlement snapshot and has its own copy ("Team plan not assigned" (团队套餐未分配) and so on), so it does not go through this branching.

## 4. Candidate options (pending decision)

### Option A: restore the old signal (snapshot `no_plan`)

Relax the interception of `availability === "unavailable"` in `resolveAccountProviderInspectionAccess`, so the personal provider can still fetch the snapshot; in `resolveCodingPlanEntitlementState`, when `!canInspect` and `snapshot.unavailableReason === "no_plan"` → `notPurchased`.

- Pros: behavior matches before the rebase, the change is concentrated in the UI layer, and no cross-package contract is touched.
- Cons: it reintroduces an entitlement query for an "unavailable" provider (as the old implementation did); the same issue has two authorities (availability's `not_entitled` and quota's `no_plan`), which can drift again later.

### Option B: pass through availability's reason (recommended)

1. `packages/provider`: add an optional `unavailableReason` to `AccountProviderState` / `AccountProviderConnectionResult(unavailable)` (`not-authenticated` / `not-connected` / `credential-failed` / `not-entitled`); `unknown` follows the previous State's rule consistent with `availability`; it goes only into the Account State and is not written to the Provider Config.
2. `packages/services`: `accountProviderConnectionResolver` maps `CodingPlanUnavailableReason` to this union.
3. `packages/ui`: `useModelProviderNavigation` passes `accountState.unavailableReason` through and branches per section 3; it applies only to **individual** providers; when the reason is missing the status quo is kept (backward compatible).

- Pros: a single authority (the Account Overlay already computes `not_entitled`), no extra request, and the direction matches provider-refactor.
- Cons: a cross-three-package contract change, and unit tests / e2e must be added.

## 5. Test requirements (run as "tests first")

- Unit test `packages/ui/test/providerFamilyConnectionVisibility.test.ts`: the four reason branches; no reason falls back to `disconnected`; Start Plan behavior is unchanged when it is passed "explicitly no entitlement" (regression guard).
- Unit test `packages/services/test/accountProviderConnectionResolver.test.ts`: reason mapping and State pass-through; `unknown` keeps the last reason.
- e2e: see the gap description in section 8.

## 6. Impact and risk

- Option B is an additive optional field, and the `available` / `entitled` decisions and model availability are not affected;
- The personal card changes from `disconnected` to `notPurchased`: entry visibility is not affected (the hiding rule applies only to Start Plan), and the "Subscribe" (订阅) button (`buyAction`) already exists;
- It must be confirmed that the Host↔Renderer `accountState` has no schema trimming;
- This semantic layer is shared by desktop and phone remote control, with no `continuous` / `replayable` difference.

## 7. Out of scope (adjacent defects, handled separately)

### 7.1 Team quota swallows a business 500 as unassigned

On HTTP 200 + envelope `code:500, success:false`, `validateTeamPlanQuotaAvailability` takes `hasQuotaData=false → coding_plan_not_entitled` as a definite state and writes it to the 24h entry cache (`codingPlanProviderAvailability.ts:381-392`). It should be classified `unknown` (not cached). This account's `org-272fbf` project measured 11 `code:500` on 2026-09-10.

### 7.2 The "missing derived key" reason is asymmetric between Z.AI and BigModel (not changed this time, pending product confirmation)

**Trigger condition**: the signed-in family is zai (`providerFamilyDomain` resolved to zai) **and** the account-level derived key is empty (no plan so none can be derived, or derivation failed).

| Account state | BigModel's reason | Z.AI's reason | Display after this change |
|---|---|---|---|
| Not signed in | `not_connected` (early exit in the resolver, `accountProviderConnectionResolver.ts:111-120`) | same (same early-exit branch) | both sides "Not connected" (未连接), no divergence |
| Signed in + derived key empty | `not_connected` (call-site constant) | `auth_failed` (`resolveMissingZaiApiKeyReason` decides as soon as it sees user_info) | Not connected (未连接) vs **Fetch failed** (获取失败), diverges |
| Signed in + has key + subscription list empty | `not_entitled` | `not_entitled` | both sides "Not activated" (未开通), the fix point of this change |

**Root cause**: in `codingPlanProviderAvailability.ts:140-154` zai passes a dynamic decision while bigmodel passes a constant; `resolveMissingZaiApiKeyReason` (same file :657-662) also reports "no derived key" as `auth_failed`, reusing the semantics of "credentials rejected by the server".

**Fix (not executed)**:

- A: `return userInfo ? "coding_plan_not_connected" : "coding_plan_not_authenticated"`, a one-line alignment, leaving `auth_failed` only for the real 401/403 of `classifyAvailabilityError`;
- B: when the key is missing, query `subscription/list` with the OAuth access token, which brings this state into "Not activated" (未开通) as well (the backend must confirm whether that endpoint accepts an OAuth token).

**Why "it is not visible when signed out" cannot justify leaving it unchanged**: `shouldShowCodingPlanForProviderFamilyDomain` (`useModelProviderNavigation.ts:307-312`) returns true for both families when `providerFamilyDomain` is empty (so both cards show), and filters by family only after the domain is settled; once settled, the domain is not reset by signing out. So the diverging audience = users with a zai domain in the "signed in + derived key empty" state.

**Decision this time**: do not change it (keep the new "Fetch failed" (获取失败) copy for zai in this state); if it is later decided that this copy change should not be introduced, the smallest way to converge is to remove the `credential-failed → unavailable` branch on the UI side so it falls back to `disconnected` (equal to the pre-change behavior), and then this MR's net effect is only "no subscription → Not activated" (未开通).

### 7.3 Other items to confirm (from the 2026-09-10 review)

- After the personal card becomes `notPurchased`, `canDisconnectProvider` changes from false to true (`StatusCards.tsx:255/392/515`, `Detail.tsx:728`), so the "Not activated" (未开通) state exposes a disconnect entry, and product must confirm whether it is wanted.
- `unavailableReason` enters `states`, and the revision in `packages/provider/src/sources.ts:61` is `hash([..., providers, states])`, so a change of a display-only reason also advances the Account snapshot revision and triggers a registry resync; it must be confirmed whether this is acceptable.
- `packages/provider/test/account-provider-resolution.test.ts` does not cover the newly added State projection logic (reason pass-down / `unknown` carry-over / no wrongly carried reason when the layer above has none).

## 8. Implementation status and e2e gap (2026-09-10)

**Implemented** (branch `fix/coding-plan-not-purchased-status`, base `origin/staging`):

- `packages/provider`: `AccountProviderState` / `AccountProviderConnectionResult` gain `unavailableReason`, and `unknown` carries over the previous round;
- `packages/services`: `CodingPlanUnavailableReason` is exported and mapped to an account-domain reason, published with the connection result;
- `packages/shared`: adds `isIndividualCodingPlanModelProviderId`;
- `packages/ui`: `resolveCodingPlanEntitlementState` branches `unavailable + not-entitled → notPurchased` and `credential-failed → unavailable`, effective for the individual plan only;
- Unit tests: 7 new UI cases and 2 new services cases, 50 passing in total (including the existing Start/Team semantic regression guards).

**Verification result**: `pnpm lint` 0 errors; `pnpm typecheck` has an error set **exactly identical** to the pre-change baseline (all 91 are pre-existing stale dist declarations of built-in packages on the branch, unrelated to this change).

**e2e not finished (must not be misreported as verified)**, because the current desktop E2E infrastructure cannot express the state "signed in + no personal plan":

- The upgrade mock can provide the data (`subscription/list` empty + quota returns `当前用户不存在coding plan`, meaning the current user has no coding plan), but under that mock scenario the settings page **does not render the family connection mode selector** (measured: the nav has only `preset:account:bigmodel-start-plan` and two custom providers, and the count of `model-provider-connection-mode-trigger` is 0), so the personal plan card cannot be navigated to;
- The team mock has only the three scenarios `personalOnly` / `teamOnly` / `both`, all containing a plan, so "no plan" cannot be expressed;
- Related existing e2e tests have broken because of the id change in provider-refactor: `coding-plan-upgrade-personal-sold-out` (and the cases using the same `preset:builtin:bigmodel`) failed locally with `model-provider-nav-item-preset:builtin:bigmodel: missing`.

**Landing suggestion**: add a `personalNone` scenario to the team mock (or let the upgrade mock scenario render the family root card), then add a settings page case following the `visible()` pattern of `provider-family-responsive.test.ts` (the nav has hidden copies, so the visible element must be operated); also fix the broken coding-plan e2e test ids separately.
