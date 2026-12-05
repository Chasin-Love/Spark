# Coding Plan Quota Reset Branch Review and Joint-Debugging Record

> Branch: `codex/feat-quota-reset-ui` (base `staging`)
> Review date: 2026-08-12 ｜ Reviewers: team members + Spark agent
> Status: **branch review record** (updated with joint-debugging and fix progress)

## 0. Scope and Method

- Full diff: 30+ files, +4798/-58 (services / shared / ui / tests / spec)
- Method: layered diff close-reading + full-text verification of core source files + historical commit tracing (`git log -S`) + live-run verification
  (provider/hook/lib/component tests 29+52 cases, `pnpm typecheck`, `pnpm lint`)
- Automated verification conclusion: this branch's related tests all green, typecheck passed, changed files lint 0 warnings 0 errors

## 1. Architecture Snapshot (Current Implementation)

```text
UI components (packages/ui/components/coding-plan-quota-reset/*)
  └─ useCodingPlanQuotaResetUi (hook, 60s polling + inflight dedup + 1.5s cache)
       ├─ zustand in-window sharing (codingPlanQuotaResetUiBySource, no broadcast, no persistence)
       ├─ lib/codingPlanQuotaResetUi (state-machine pure functions available/processing/completed)
       └─ IUsageStatsService ── BigModelUsageQuotaProvider
            ├─ Authorization: spark JWT（credentials["sparkjwttoken"]）
            ├─ X-Bigmodel-Authorization: MaaS login-state JWT (credentials["oauth:bigmodel:access_token"])
            ├─ TEAM scope: Bigmodel-Organization / Bigmodel-Project
            └─ GET /status  POST /opportunity  POST /use  POST /history/read
                   base: /api/v1/coding-plan/reset  (snake_case envelope, Unix milliseconds)
```

## 2. Joint-Debugging Contract Change Record (Timeline)

| Date  | Change | Commit | Note |
| ----- | ---------------------------------------------------------------------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| 08-12 | `X-Bigmodel-Authorization` switched from the Coding Plan API key to the **MaaS login-state JWT** (`oauth:bigmodel:access_token`, passed directly without Bearer) | `6a06e7e8dd` | Backend identifies the user by JWT; provider parsing keeps only two uses: "confirm Coding Plan is configured + derive Team scope"; Team no longer copies the project API key |
| 08-12 | envelope business errors' error message appends ` (x-request-id:xxx)` | `3cc99c4f69` | RPC FAIL logs and UI warns can be reconciled directly with the backend by request-id; the prefix contract unchanged; message as-is when the header is absent |

## 3. Joint-Debugging Runtime Observations (`~/.spark/v2/logs/2026-08-12.log`)

- 500+ `[coding-plan-reset] status refresh failed` entries that day, **none succeeded**.
- Error evolution: `bigmodel_coding_plan_api_key_required` (11-13h, key not in place) → 2007 (main) + 3101/429/zcode_jwt_required mixed.
- **2007 persists after the JWT fix (16:07 bundle / 16:14 process)** (41 entries, including the latest at 16:26:28.680),
  and 0 `maas_jwt_required` entries (guard not triggered) ⇒ the request was sent with the MaaS JWT, **2007 is a backend → MAAS link problem**, pending backend investigation by request-id.
- 429 occurred 11 times: the 60s polling under the four-interface rate limit should not trigger it; suspected multi-entry/multi-tab concurrent replay; low frequency, not blocking for now.

## 4. Static Review Issue List

### ✅ Fixed This Round (1)

1. **Spec out of sync with implementation** — fixed
   `docs/coding-plan-quota-reset-ui.md` has been updated to the current facts: the UI does not maintain `nextTryAt` or a local cooldown for bare 429s;
   with no opportunity, the next 60-second visible poll re-judges. The Service still keeps the `nextTryAt` mapping, as an interface contract and joint-debugging observable field.

### 🟡 Recommended Fixes (4)

2. **use accepted but unconfirmed for 2.5s → false "Reset Failed" report** — `useCodingPlanQuotaResetUi.ts:653-676`
   The backend has consumed it, and only the status confirmation timing out takes the failure branch (toast + restore available); the poll 60s later shows completed again.
   Suggest the `useAccepted` branch and the failure branch use different copy/duration.
3. **Optimistic 100% override dwell time depends on `onEntitlementRefresh`** — `codingPlanQuotaResetUi.ts:272-284`
   `quotaOverridePending` only flips to false when the refresh succeeds; when the caller passes no callback or the refresh chain fails,
   quota stays overridden at 100% remaining during completed (fake data). The wiring of all mount entries needs checking.
4. **"Late completed" for unread old history** — product-semantics confirmation item
   `has_unread_history` does not distinguish seconds-ago from overnight; a first mount after overnight still enters completed (hint + brief 100% override),
   lib's existing bugfix only guards the pure-old-history case of `has_unread_history=false`.
5. **The bare-429 cooldown fallback was wholly removed on the client** (`a80ef94c6d`) — needs written confirmation with the backend:
   the backend accepts the client behavior of retrying /opportunity with a fresh idempotency key every 60s (the quota double-grant risk on timeout is borne by the backend).

### 🔵 Optional Optimizations

6. `buildTypeController` rebuilds the object every render (`useCodingPlanQuotaResetUi.ts:686-705`) — current consumers only destructure fields, harmless; suggest useMemo or a comment convention.
7. confetti `zIndex:"100"` hardcoded (`codingPlanQuotaResetConfetti.ts:30`) — not tokenized per DESIGN.md layers.
8. `formatCountdown`'s `locale === "zh-CN"` hardcoded (`CodingPlanQuotaResetOpportunity.tsx:16`).
9. The hook is 700 lines + `eslint-disable max-lines`; suggest adding 1 regression test for "polling uninterrupted after 429/3301, correct final state".
10. Clicking use within the 60s window between coupon expiry (local clock) and the next status filtering gets rejected by MAAS (2007 toast).

### Passed Checks

- Tests/typecheck/lint all green; i18n en-US/zh-CN keys fully aligned; logging conventions compliant (UI → `@/logger.js`, services → `createServiceLogger`);
  DESIGN.md token compliance, confetti dual-theme + `prefers-reduced-motion` defense;
  effects deps/cleanup complete, WeakMap cache leak-free, UUID three-level degradation correct;
  FIVE_HOUR/WEEK dual-type `ownsUnread` attribution logic correct; no layering boundary violations; commits follow Conventional Commits.

## 5. Residual Risk Analysis Once the Interface Works (2026-08-12 analysis)

The main flow closes; the following are problems that could still surface when the interface fully works, already included in section 4; only joint-debugging case priorities listed here:

| Priority | Case                             | Expected verification point                                       |
| ------ | -------------------------------- | ------------------------------------------------------------------ |
| P0     | Click "Reset" → send a message immediately | Whether the new quota is consumable right after MAAS consumption (consistency of UI optimistic 100% with real rate limiting) |
| P0     | use succeeds but status confirmation is slow | Whether the contradictory feedback of "failure toast then completed" reproduces |
| P1     | Overnight unread history first mount | Whether the completed judgment and 100% override flicker match product expectations |
| P1     | Two windows click "Reset" simultaneously (2-coupon scenario) | Whether MAAS earliest-expiry consumption leads to double-coupon use; product semantics confirmation |
| P2     | status click near a coupon's expiry | The toast experience of use rejected by MAAS at the expiry instant |

## 6. Backend Alignment Outstanding Issues

1. manual/auto consumption source: the status interface cannot distinguish (MAAS query carries no source, SPARK status does not read from the MySQL ledger).
   If the product requires showing the source, the plan is "query the latest use ledger by scope + exact used_at equality match + null fallback";
   the backend says "hard to distinguish"; pending pushing per the real/fake difficulty list (see conversation record) or degrading to frontend local inference.
2. 2007 localization: waiting for the backend to check gateway logs by 16:26:28.680 / `GET /status` / personal scope;
   after the new commit `3cc99c4f69`, reconciliation can go directly by the x-request-id in logs.
