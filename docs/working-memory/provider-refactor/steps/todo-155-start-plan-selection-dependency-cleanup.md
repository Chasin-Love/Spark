# Todo155: Start Connection Dependency Cleanup and Plan Label on Model Switch

> Status: first-version issue list, superseded by [Todo156](todo-156-start-plan-followup-final-decisions.md). The 2026-09-16 investigation history is kept but is not the current implementation scope; standing decisions, the team-governance deferral and final verification follow Todo156.
> Source: Air feedback after [Todo154](todo-154-start-plan-independent-provider.md) delivery, the connection-dependency special review and model-switch hint screenshots.
> Review baseline: `f2b40bda8c`, branch `start-plan-independent-provider`. The paths, functions and reproduction conditions below are durably traceable evidence; temporary reports are not the sole basis.

## 1. Goals and State Attribution

Start is already an independent Provider and should not keep requiring the global "connection method" to select Start. Pick the state source by the owner of the displayed fact, instead of mechanically changing every scenario to read the input box.

| Scenario | Correct source |
| ------------------------------------ | ----------------------------------------------------- |
| Input box quota, same-model plan recommendation at submit | The effective Provider and model of the current input box / form |
| Session balance / error hint | The Provider, model and error facts the session actually executed |
| Historical model-switch divider hint | The fromProvider/fromModel and toProvider/toModel in the record |
| Start availability, settings-page entitlement | The current login account and Start's account entitlement, model config |
| Settings page personal/team connection, team usage scope | The global paid connection and the full team identity |

```text
login account → Account Source → Start entitlement / Registry
                                  ↓
input-box effective Provider + model → corresponding quota display / submit recommendation
session executing Provider + model  → session balance / business error hint
before/after identities of the historical switch record → historical plan name display

global personal / team selection → paid access context and team scope
                   not a gate for Start availability or display
```

No new mutable state owner is added; keep the original submission, cache and recovery contracts, and keep the boundary of desktop continuous and phone replayable.

## 2. Issue and Implementation List

### T155-01: Input Box Start Balance Still Requires a Global Start Connection

- [ ] Fix `resolveV4ContextPlanConnection` in `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`: Start is decided by the current effective Provider, without requiring a selection to exist or its kind to be start-plan.
- [ ] Keep the legitimate dependency of personal/team quota on the actual paid scope.
- [ ] Check the final visibility of `contextUsage.tsx` together with the Start hover balance and refresh entry.

Current state: with Start selected in either brand's input box, a global personal, team or unset choice all return none; only the legacy start-plan returns Start. The ring of a new session without context usage disappears; a session with usage can show the ring, but the Start balance is still missing. The ring also carries context usage, so its presence cannot be taken as the Start state itself.

### T155-02: Legacy Team Info Backfill Failure Drags Down Start

- [ ] Fix the whole-brand short-circuit of unresolvedFamilies in `packages/services/src/model-provider/accountProviderConnectionResolver.ts`, so Start queries account entitlement independently.
- [ ] Keep the restriction on paid team queries when the team identity cannot be confirmed; do not guess organization/project and add no migration.

Chain: `settingService.prepareLegacyAccountConnections` → readAccountProviderSettings in `node.ts` → resolver. When a legacy team misses organizationId and backfill fails, the current code marks that brand's Start unknown as well; on a cold start without a successful snapshot, Start may become unselectable. This condition has not been reproduced on a real Air device and cannot explain the earlier Air plan-expiry problem.

### T155-03: Session Balance and Plan Identity Queries Miss accountAccess

- [ ] Fill in the access description of the Start query in `packages/ui/src/v4/useV4SessionQuotaBanner.ts`, sourced from the session's executing Provider.
- [ ] Check and fill in the access description of the Start/paid query in `packages/ui/src/hooks/usePlanIdentitySnapshot.ts`, keeping the original plan-identity statistics meaning.
- [ ] Cover cold cache, refresh and existing cache, to prevent other entries filling the cache and masking the missing parameter.

Current state: useUsageEntitlement forwards the parameters unchanged, and BigModelUsageQuotaProvider does not fill accountAccess from preferredProviderId alone; a Start query missing the parameter returns not_configured, provider=null, quota=null. Balance-driven low-balance/exhausted hints are affected; server-error-driven hints have an independent branch, so it cannot be claimed that all error hints fail.

### T155-04: Start Without Entitlement Shown as Not Connected / Config Missing

- [ ] Jointly fix the state projection of `providerFamilyConnectionVisibility.ts`, `Detail.tsx` and `StatusCards.tsx`.
- [ ] Distinguish not logged in, explicitly no entitlement/expired, pending, query failure and truly missing config; no longer prompt to connect/disconnect Start.
- [ ] Claim, purchase and model management entries show by real conditions, not by disconnected controlling entry visibility.

Current state: Start is excluded from the explicit no-plan branch and falls back to disconnected; details go through the dedicated branch only when available/purchased, and otherwise show accountProviderConfigMissing just because a settings view exists, without judging whether the config is really missing. When fixing the copy, the claim card gate must be checked at the same time, to avoid the entry disappearing.

### T155-05: Team Connection Dropdown Misreads the Personal Provider's current

- [ ] Check the three construction branches of the team navigation item, to avoid replacing only presetId after expanding a personal template while still inheriting the personal provider.
- [ ] `ProviderFamilyModeHeader.tsx` judges selection by the actual team Provider and team identity; when an empty selection is really needed, provide a proper placeholder.

Current state: with personal current=false and the actual team current=true, the dropdown may mistakenly set value to empty; SelectValue has no placeholder and renders an empty box with only an arrow. This control owns the global paid connection and must not be changed to follow the input box's Start selection.

### T155-06: Model Switch Hint Labels the Plan Type

- [ ] User confirmed: the session model-switch hint in the screenshot uses `GLM-5.3(个人套餐)` (personal plan), `GLM-5.3(体验套餐)` (trial plan), `GLM-5.3(团队套餐)` (team plan); other models use the same format.
- [ ] Both before and after sides are labeled by the Provider ID in the record, so the same model across plans stays distinguishable; both BigModel and Z.ai are covered.
- [ ] Do not depend on the current global connection, input-box draft or catalog availability, and do not rewrite historical records; ordinary custom providers keep the original display rules.
- [ ] Support i18n, desktop/phone and dark/light themes; long names wrap normally.
- [ ] When unifying the implementation, check whether the adjacent first-use hint and switch toast share the rule; the draft before the pause already includes these two places, to be reviewed as implementation-scope candidates. Renaming all model menus, input-box labels or Subagent labels together is not required.

Example: `模型已切换 GLM-5.3(团队套餐) → GLM-5.3(体验套餐)` (Model switched: GLM-5.3(team plan) to GLM-5.3(trial plan)).

### T155-07: Clean Up the Deprecated Flow, Keep Compatibility Reads

- [ ] Re-check `manualClaimPlanModelGuideStore` and the Toolbar's old claim guidance: no production caller was found, but the consumer still requires start-plan and auto-selects a model; clean it up as a retired flow, without restoring auto model switching after a claim.
- [ ] Re-check old Start navigation filtering such as `filterStartPlanItemsByEntitlement`: Start is already excluded before production calls; distinguish unreachable branches from effective compatibility paths.
- [ ] Keep the read capability of the old kind:start-plan; the cleanup must not wholesale rewrite session, task, automation or Subagent data.
- [ ] Align the formal spec and feature-graph content that still describes Start as a connection option or as falling back to the personal connection on failure; the new norm follows Todo154's independent-Provider decision.

## 3. Boundaries That Stay Unchanged

- Do not start Todo101's full coexistence of personal/multiple teams, and do not merge the two brands' Provider IDs.
- Start requests keep using the current login account's JWT; without entitlement they do not silently consume paid quota.
- The already-independent main chains of the model menu, exact Start resolution, request auth and submit plan recommendation stay, and regress after the fix.
- Add no complex account race barrier, auto resend, second quota/connection state or extra data migration.
- Task trigger, background execution, run-now and Bot get no new submit recommendation.
- Same-model plan switching keeps the thinking-option compatibility validation; the plan type is display-only and does not change model options.

## 4. Acceptance Matrix

| No. | Scenario and expectation |
| ----- | ---------------------------------------------------------------------------------------------------- |
| SC-01 | Both brands × global personal/team/no selection/historical Start: selecting Start in the input box shows quota by its entitlement |
| SC-02 | New session with zero context and a session with usage: the ring/hover layer is correct; after switching back to paid, quota follows the actual Provider |
| SC-03 | Legacy team organization backfill failure: the team stays restricted, and a logged-in Start with entitlement is independently usable; no migration added |
| SC-04 | Start low balance, exhausted, query failure, cold cache and refresh: access parameters are correct; original error hints do not regress |
| SC-05 | Start not logged in, no plan/expired, pending, unknown and truly missing config are each displayed; the claim entry and model management have no misleading connect copy |
| SC-06 | Team current=true, personal current=false: the dropdown shows the real team; old Start users can still actively pick the only paid plan |
| SC-07 | Both brands and three plan types, switching between same-name/different-name models: both side suffixes are accurate; changing the current connection, a missing catalog or history replay does not change the wrong plan type |
| SC-08 | Ordinary custom Providers keep the original label; Chinese/English, desktop/phone narrow screens and dark/light themes have no truncation or overflow |
| SC-09 | Claiming/browsing Start does not modify the model or the global paid connection; historical settings stay readable, and unavailable Start has no paid fallback |

Before implementing, add failing tests with the real expectations first, then fix the implementation. Necessary checks include root typecheck, lint, architecture:check --changed and the affected tests; interactive E2E runs through Pro admin SSH as the user requested. A desktop narrow screen cannot masquerade as a full phone shared-host E2E, and uncovered items are recorded explicitly; a full review follows at the end.

## 5. Current Evidence and Pause Site

- The special review's existing 5 files with 118 tests pass, but the ring tests still require a global Start, and the legacy team backfill test still asserts Start is unknown; these passes do not prove the independent semantics are correct.
- Eight groups of input validation ran against baseline source functions: for both brands only the legacy start-plan connection returns the Start quota context; the probe of the service method missing accountAccess returns a not_configured empty snapshot.
- Before the pause, only T155-06 had an uncommitted draft: `modelTriggerDisplay.ts`, `ConversationRowView.tsx`, `SessionPane.tsx`, `v4ConversationRowViewTimelineMarker.test.ts`, plus an addition to the formal Start spec. Keep the workspace; it is not a completed delivery.
- That label draft first verified 7 expected failures, and after the change the related 2 files with 28 items pass; the full typecheck, lint, visual/device verification and final review are not done, with no commit or push.
- T155-01 to 05 and 07 are not implemented. Per the user's latest request, this round only records the new TODOs and entry links, and product code is not modified further.
