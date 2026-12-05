# Coding Plan Context Panel Display Spec

## Background

The context panel of the input area aggregates the lightweight states of Context window, Coding Plan and Start Plan. It is a narrow floating layer and does not carry full usage details.

## V4 Input-Area Display Boundaries

- The context circle of the V4 composer and the old input bar use the same `ChatContextUsage` display component; the hover panel must aggregate the current context capacity, Coding Plan remaining quota, Start Plan daily balance and cache hit rate.
- Before the first model request completes, the panel may show `0 / current model context capacity`. This value is derived by the UI from the current effective model metadata, only to help the user confirm model capacity; it must not be written back to the authoritative session usage state.
- After the first model request completes, the panel uses `usage.contextWindow` of the v4 session snapshot/delta as the context-capacity authority. `usedTokens` and `maxTokens` come from the Agent runtime projection, and cache hit rate and breakdown are also projected with `usage.contextWindow`.
- The cache hit rate only shows the cumulative hit rate of the main-conversation turns; sidecar requests like title, compact, prompt enhance and target completion must not override the input-bar context meter even when they carry usage or contextWindow.
- On cold-start restore, the transcript-synthesized historical events and the usage seed share the Registry capacity queried precisely by the restored model identity. A missing reasoning tier does not block the metadata query; with no matching model/valid capacity, project contextWindow=null, keeping the real historical usage internally instead of faking a 200k denominator. The final water level comes from the runtime / persisted messages (including the Compact boundary) and must not override new events during restore.

## V4 State Chain

```text
ModelComplete(main_turn)
  -> Agent runtime payload: usage + cacheHit + contextUsageBreakdown
  -> ProductProjection usage.contextWindow
  -> v4 snapshot / delta
  -> V4ComposerToolbar
  -> ChatContextUsage hover panel

Renderer modelProviders / settings / entitlements
  -> current Coding Plan or Start Plan source
  -> ChatContextUsage quota sections
```

- Both Desktop continuous and Web remote replayable consume the same v4 session snapshot/delta; desktop main and external relay hold no context, quota, cache or breakdown business state.
- Mobile `/remote` reuses the existing host/session through shared-host attachment, and on restore only reads the replayable snapshot/delta; it does not start a separate runtime or an independent quota-query authority for the context panel.
- BigModel Team Plan reuses the BigModel Coding Plan provider id, but the quota binds to the team project source. If the current connection method of the input area is Team Plan, it must show the corresponding team project quota by sourceId, never falling back to the personal Coding Plan quota.

## Start Plan Daily Balance

- The Start Plan `Today's balance` and the settings-page Plan Card use the same `UsageEntitlementSnapshot`.
- The remaining percentage and progress bar use `quota.limits[].remaining / quota.limits[].number`, where `remaining` comes from the backend `remaining_units`.
- The balance progress-bar width transition matches the Coding Plan quota bar: `transition-[width] 500ms ease-out`, keeping the `motion-reduce:transition-none` accessibility fallback.
- The settings-page Plan Card shows the plan expiry time on the right of the `Today's balance` title, sourced from `snapshot.subscription.details[0].expireTime`; that time only expresses the plan expiry date and takes no part in quota calculation.
- The small balance card of the settings-page Plan Card displays, in order: model name, remaining percentage + renew time, progress bar, remaining/total; the bottom remaining/total uses full values with thousands commas, not K/M abbreviations; the input-area context panel keeps showing only the percentage, renew time and progress bar, without the plan expiry time.
- `available_units` only means the currently available amount after deducting in-flight reservations, and is not used for the remaining display of `Today's balance`.

### Context Hover Refresh and Loading (Start Plan Symmetric with Coding Plan)

- Start Plan and Coding Plan connection methods are mutually exclusive; the silent access-refresh entry opened by context hover must cover both branches: `codingPlanUsageRemaining.onAccess ?? startPlanBalance.onAccess`, and either one triggers `refreshCodingPlanEntitlements({ silent: true, reason: "access" })`. Start Plan must not rely on passive syncing after a settings-page/sidebar refresh.
- The silent refresh does not set entitlement.loading to true when a cached snapshot exists; the spinner next to the Start Plan title is judged by `loading || refreshing`, where `refreshing` follows the promise triggered by this hover (seq guards against crossing), consistent with the Coding Plan section header refresh-icon semantics.
- When `onAccess` exists, keep the context trigger even before any snapshot, so the first hover can fire the first balance request (aligned with the fallback semantics of the Coding Plan section `onAccess && entitlements.length > 0`).
- The 60-second access sharing window and in-flight merging apply to Start Plan as well; repeated hovering must not amplify billing/balance request volume.

## 5-Hour Quota Reset Time

- The Coding Plan 5-hour quota shows only the reset time, not the date, in the context panel.
- Even when the reset time is not today, keep showing only `HH:mm`.
- The date dimension is left to the Usage page and fuller usage panels, avoiding crowding the context panel in the three-column quota layout.
- Weekly quota and monthly tool quota still show dates.

## Start Plan Shared Balance Snapshot (2026-09-17)

The account availability check and the usage query share `zaiStartPlanBilling`, isolated by ApiClient, credentials and URL.
The same full response is reused within 1 second of a request being made (failures reused too); unfinished requests keep merging.
Queries after a purchase/claim success explicitly invalidate the corresponding record; an old request completing must not override the new record.

```text
account check ─┐
          ├─ balance sole-read owner ─ request/one-second snapshot ─ plans + balances
usage query ─┘                          ├─ account availability
                                        └─ page plans and usage
```

Desktop and mobile share the Host service; the continuous/replayable session boundary is unchanged.
Transport failures like 429 must keep the error and trigger frontend backoff; a subscription already confirmed for the same identity is kept on refresh failure, showing the refresh failure.
With no historical result, Start Plan still uses its own title and offers retry, showing no duplicate error card and not asking for re-login.
Acceptance: sequential/concurrent calls send only one request, refresh works after one second; credential isolation; failure reuse; re-query after invalidation; failure does not override a confirmed subscription.

## Reusing Snapshots When the Purchase-Entry Refresh Fails

The purchase entry judges whether it holds complete usable data, and does not negate a historically successful result because of the latest refresh error.
The authenticated snapshots of Individual/Start and a successfully confirmed `no_plan` remain usable; loading or retry shows only when there is no valid snapshot.
Team results are isolated by family, login identity and business credentials; re-check credentials after a Provider view update; a same-source refresh failure keeps the successful result (including an empty list), while a successful empty list replaces the old plan.
An identity change immediately stops using old results, and an expired async request must not write back. Errors keep being recorded in logs and the original entitlement state.

```text
Individual/Start entitlement hook ─ valid snapshot ─┐
                              ├─ purchase entry: complete data ready, missing data loading/error
team query → entry hook sole owner ┘
           success: replace; failure: keep for the same identity; identity change: invalidate
```

Acceptance covers first failure, refreshing/failure with a snapshot present, no_plan, team empty results, credential changes and account switching.
Desktop and mobile share this hook, without changing the service or session restore protocol.

### Ordering of Purchase Refresh and Old Requests

The shared entitlement policy holds request generations per service instance and freshness identity. A purchase/claim refresh first advances the generation, then requests the service and invalidates the balance cache. Success or failure of an old generation must not update components, shared snapshots, the persistent cache or backoff state; a new-generation normal request must not reuse an old-generation in-flight. Different identities do not affect each other. Desktop and mobile use the same hook rules, without changing the remote-control restore boundary.

```mermaid
sequenceDiagram
    participant A as component A
    participant S as shared entitlement policy
    participant B as component B
    A->>S: normal request (generation 0)
    B->>S: purchase refresh (advancing to generation 1)
    S-->>B: new generation-1 result, broadcast and cached
    S-->>A: late generation-0 result/error, discarded
```

Acceptance: two hooks share an identity, and after the purchase result returns first, neither an old no_plan nor an old failure can override the new result; the pending request of the other identity still takes effect normally; a normal refresh after purchase does not reuse the pre-purchase request.
