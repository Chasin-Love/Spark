# Bugfix 07: Coding Plan Entitlement Refresh Triggers a Render Loop in the Provider Settings Page

> Status: completed
>
> Date: 2026-08-28
>
> Source: React #185 (Maximum update depth exceeded) on a real macOS Provider Settings device

## 1. Problem

After a user enters Coding Plan / Team Plan in model settings, the whole Provider settings area may be replaced by the Scoped Error Boundary
with a React #185 error page. The production component stack lands in `ModelProviderSection`, with no SQLite, model request or
`reasoningLevel` call chain.

This is not database corruption, nor caused by the `reasoningLevel -> variant` usage persistence mapping. `ControlHintTooltip`
appears at the top of the component stack because the Provider settings layout's refresh button uses that component; a standalone reproduction of the same Tooltip/Select structure formed no loop.

## 2. Root Cause

After the Family entitlement orchestration refactor, `useProviderFamilyEntitlements` returns a new plain object on every render;
the final `useMemo` of `useCodingPlanEntitlements` in turn takes the whole `zaiFamily` and `bigmodelFamily` objects as dependencies,
so even equivalent entitlement facts lose reference stability.

Provider navigation is projected from the entitlement result. Every change of the entitlement object recreates the nav items and `selectedNavItem`. The plan-access refresh effect
depends on the whole `selectedNavItem`, so it misjudges "a loading/snapshot display update of the same plan" as "the user reopened the plan".

```text
Family Hook returns a new object each time
        |
        v
Entitlement result returns a new object each time
        |
        v
Navigation re-projects selectedNavItem
        |
        v
Plan-access effect refreshes again
        |
        v
Entitlement setState renders again
        |
        `------------------------> React #185
```

The generic entitlement Hook still produces an equivalent state object when the freshness window hits, which amplifies the wrong dependency but is not this issue's root cause;
this Bugfix does not use a generic setState defense to mask the Provider settings page's wrong trigger semantics.

## 3. Fix Principles

### 3.1 Family entitlement results stay stable by real facts

- The return object of `useProviderFamilyEntitlements` depends on the actual provider id, fingerprint, enabled and the four entitlement result fields;
- When inputs and entitlement facts are unchanged, the Family result and the final `useCodingPlanEntitlements` result keep stable references;
- Keep the unified Family orchestration; do not fall back to two duplicate Z.ai / BigModel implementations.

### 3.2 Plan-access refresh responds only to selection identity change

```text
selectedPlanKey: null -> plan A  --> refresh once
selectedPlanKey: plan A -> plan A --> no refresh
plan A loading/snapshot change   --> no refresh
selectedPlanKey: plan A -> plan B --> refresh once
```

- The effect depends only on `selectedPlanKey` and a stable refresh function;
- It does not depend on the whole `selectedNavItem`, which contains volatile fields such as quota, status and Provider projection;
- No maximum refresh count, boolean lock, timer or exception swallowing is added.

## 4. Tests

Write failing tests first, then implement the fix:

- When the same Provider Settings View and an equivalent connection selection re-render, the entitlement Hook's returned references do not change;
- When Coding Plan is selected the first time, one access refresh is triggered;
- When the same plan object is re-projected or entitlement loading/snapshot updates, it is not triggered again;
- When Coding Plan switches to Team Plan or another Family, exactly one more refresh occurs;
- API Key / Personal Provider does not trigger plan-entitlement access refresh;
- Existing Z.ai, BigModel, Start Plan and Team Plan entitlement query and cache identity tests keep passing.

## 5. Completion Criteria

- The Provider settings page no longer shows React #185 caused by plan-entitlement refresh;
- Plan-access refresh semantics are closed from "object change" to "selection identity change";
- The Hook return values after the Family refactor have stable references;
- SQLite, `reasoningLevel`, the Provider Registry and the model execution chain are not modified;
- UI targeted tests, `pnpm typecheck`, `pnpm lint` and the format check pass;
- The macOS dev runtime entering the BigModel/Z.ai Individual/Team Plan pages no longer crashes.

## 6. Implementation Result

- The Family entitlement Hook now produces a new reference only when the real Provider, access identity or entitlement facts change;
- Plan-access refresh is closed from the whole navigation object to the stable `selectedPlanKey`;
- API Key / Personal Provider does not trigger plan access refresh, and quota and loading updates of the same plan do not refresh repeatedly;
- The existing boundaries of Family unified orchestration, Provider Registry, SQLite and `reasoningLevel` are kept, with no loop-count gate or exception fallback added;
- 4 related test files, 242 tests in total pass, and root `pnpm typecheck` and `pnpm lint` pass;
- Full unit tests pass 12,717; 2 pre-existing failures remain, located in the macOS notarize script and SessionPane
  draft prewarm admission, with no file or call-chain intersection with this Provider entitlement Hook change;
- The repo-wide `pnpm fmt:check` is still blocked by pre-existing Electron fiddle HTML syntax and the GB2312 fixture; this change's files pass the format check on their own.
- The existing `CTP-02` E2E exactly covers opening the settings page and switching to Team Plan; the local production build passes, but Linux lacks
  `xvfb-run`, so the Chrome session exited before running the case; macOS run verification still needs to be re-run in an environment that can launch the desktop app.
