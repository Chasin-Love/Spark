# Todo 73: Sidebar Account Plan Badge Decoupled from Individual/Team Entitlement

> Verification ownership update (2026-09-09): this doc's remaining under-tested/failed/manual-graduation items are uniformly handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification scheduling in this doc; historical evidence kept, handover does not mean tests passed.

> Sidebar graphic E2E under-testing has been uniformly moved to Todo 78; this Todo keeps the feature implementation and unit test records.

> Status: completed (related unit tests, typecheck and lint passed; desktop graphic E2E pending rerun in a Mac environment).
>
> Source: 2026-09-03 MacBook Air on-device feedback: the individual tier / Team badge next to the username at bottom left disappeared.
>
> Relationship: Provider Account Access consumer closeout; does not depend on Todo 68-72's implementation, and this landing does not modify code.

## 1. Confirmed Problem and Evidence

The badge component still exists; it is not that the designer's `fix/model-settings-ui-polish` branch deleted the badge, nor the CSS issue found this time.

Air's `~/.spark/v2/logs/2026-09-03.log` recorded at 15:51:36.836 the account sync result:

- `account:bigmodel-individual-coding-plan.access.entitled = false`；
- `account:bigmodel-team-coding-plan.access.entitled = true`。

The team quota query succeeded in the same period. This shows the account does have team entitlement, so the badge disappearance cannot be explained as having no plan.
This evidence is logs and code; post-fix Air verification is not yet done, and no CDP snapshot of the current component's in-memory state was taken.

`WorkspaceSidebarFooterUsageSummary.tsx` calls
`resolveEntitledAccountProviderAccessFingerprint()` with the Individual Provider, yet treats this fingerprint as
the enabled precondition of `useEnterpriseCodingPlanProducts()`. With no individual entitlement it returns an empty string, and the team query is shut off.
Then `subscribedTeamProducts` is empty and the avatar badge returns null. Z.ai has a symmetric problem.

```text
No individual plan entitlement
        |
        v
Individual fingerprint is empty
        |
        v
Team pricing query disabled
        |
        v
Team badge data is empty even when Team Provider.entitled = true
```

Historically the individual Provider query gate was kept; after the Provider refactor split individual/team identities, the decoupling was not synced.
`bec05c983c` further uniformly tightened read interfaces to entitled semantics, and the current wrong dependency persists.
The fix is not to loosen `resolveEntitledAccountProviderAccess()`, but that the caller should read the facts of the correct product.

## 2. Confirmed Behavior and State Ownership

```text
Current account Family + Ready ProviderSettingsView
        |
        +--> Individual access.entitled + individual tier query --> individual tier badge
        |
        `--> Team access.entitled --------------------> Team badge candidate

Display priority: confirmed individual tier first, otherwise Team per the existing loading rules; neither means nothing shown.
```

- The Team badge directly consumes the same Family's Team Provider `effectiveConfig.access.entitled`; it does not require an individual plan,
  currently selected Team, executable model or API Key, nor pricing success as a precondition of account team identity.
- The individual tier keeps using the existing individual entitlement snapshot and tier formatting; no new tier inference or substitute copy.
- Keep the existing priority protection during individual query loading; not Ready / read failure is not treated as confirmed no-entitlement.
- Current account Family isolation unchanged; after switching Family, logging out or entitlement refresh, badges are re-derived; no other Family's stale Team state shown.
- Badges are display only, not writing back to Account Overlay, not changing model selection/credentials/quota, and adding no persisted state or polling.
- Team pricing still owns organization, project, price and upgrade entry information; just because the avatar no longer depends on it, do not delete all related queries.

## 3. Impact Surface (Impact Brief)

Mode: planning; layer: presentation / validation. Scope limited to the account plan badge and the necessary adjustments of its shared hooks.

| Entry / priority | Shared implementation and data | This round's boundary |
| --- | --- | --- |
| Avatar badge, must-inspect | `WorkspaceSidebarFooter` → `useWorkspaceSidebarFooterUsageSummaryState` → `resolveSidebarFooterProfilePlanBadge` | Changed to independently read individual/team facts, keeping existing styles and i18n |
| Footer quota and upgrade, must-inspect | Same UsageSummary hook, `teamSources`, `currentUsageSource` | Team query does not depend on individual entitlement; organization/project sources do not degrade into individual sources |
| Provider Settings plan card, should-inspect | Account Access helper, enterprise pricing hook | Keep existing account and plan card behavior, do not globally loosen the helper |
| Desktop/Web/phone/remote, invariant-only | Existing hooks, service injection and Family boundaries | Reuse current account fact sources, no new runtime or direct platform API; task continuous/replayable chains unchanged |

Authoritative facts come from the account service, projected via Account Overlay / ProviderSettingsView; tier and price keep their own existing services and caches.
The badge has no Composer draft, default model inheritance, submit command or persistence landing. Entries share data, not all display conditions.

No codegraph tooling available this round; evidence uses the previous round's direct source, caller and git history checks; scope is the two layers Footer to hooks/helper.
The existing test `packages/ui/test/workspaceSidebarFooterWebRemoteControlTooltip.test.ts` already covers badge rules,
but cannot substitute the component/hook regression of "with team-only entitlement, upstream actually feeds Team facts".

Graph drift / proposed delta: `capability.plan-entitlements` should add the Footer badge entry and the invariant that Team does not depend on Individual.
The graph file is currently being modified by another task, no parallel editing for now; on implementation, supplement in the same direction and run the graph integrity check.
The old Provider ID / enabled / apiKey descriptions in the related fact doc `docs/usage-stats-app-coding-plan-split.md` are not the current contract;
do not restore the old design from it; this Todo does not expand into a full usage-stats design rewrite.

## 4. Execution Checklist

- [ ] Add the regression first: in a real-shaped ProviderSettingsView with individual false / team true, mount Footer, assert the Team badge appears.
- [ ] Read the same Family's individual/team Account Access separately, fixing badge input and the team query gate, removing misleading variables/comments.
- [ ] Check the dependencies of memos like `teamSources`: reading Team Access must subscribe to Team fact changes, not only depend on Individual Access.
- [ ] Keep the pricing queries needed by the quota/upgrade entry; with no individual entitlement, subscribed team projects still build normally, no duplicate queries added.
- [ ] Update related spec/graph and tests, making clear Account identity, tier and project price are different facts; do not build a new state model.
- [ ] Add interaction E2E, run affected unit tests, `pnpm typecheck`, `pnpm lint`; verify on the MacBook Air and record the commit hash, screenshots and redacted logs.

## 5. Acceptance Cases and Handover

Confirmed dimensions are only Family, individual/team entitlement, loading/refresh state; unrelated combinations of model, reasoning, task queue not expanded.

| Case | Setup and action | Expectation and evidence |
| --- | --- | --- |
| 73-01 | BigModel individual false, team true; cold-start sidebar | Shows Team; component/hook regression + E2E + Air |
| 73-02 | Z.ai likewise team-only entitlement | Shows Team; component/hook regression |
| 73-03 | Has individual tier, paired with and without team entitlement | Individual tier shown first in both; existing rules regression |
| 73-04 | Neither has entitlement, or only Start Plan | No fabricated individual tier/Team; unit test |
| 73-05 | Switch from a Family with Team to another Family without entitlement, or log out | No stale Team badge; component test |
| 73-06 | Individual query loading, Provider View not Ready/failed, then recovers; team entitlement changes alone | Unknown not treated as confirmed no-entitlement; after recovery display per the latest facts, not relying on refreshing the whole page |
| 73-07 | With Team only, open the Footer quota/upgrade entry; pricing fails | On success keep the correct organization/project; on failure follow existing error handling, not erasing the confirmed Team identity |

Pruning: no model requests, no new provider replay fixture; Session/Submission unchanged, conversation state space not expanded.
E2E controls entitlement returns on top of the existing account/Provider fixtures, waiting for observable state, no fixed sleeps.
Light/dark themes, Chinese/English and narrow screens get representative checks; the badge visual design is not redone. Remote scenarios keep the existing account source isolation.
Cases, coverage and E2E states are all planned, archived per e2e-case-lifecycle on implementation; this log investigation must not be written up as fix verification passed.
Nothing currently needs user adjudication again. Detailed test file locations and Air execution time are decided at implementation.
