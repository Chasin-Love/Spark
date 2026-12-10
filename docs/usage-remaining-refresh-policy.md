# Usage Remaining refresh policy

Date: 2026-06-13 (updated 2026-08-14 to on-access refresh)

## Background

The footer plan badge, the Coding Plan remaining quota in the composer context panel, and the Start Plan balance all come from `useUsageEntitlement`. These numbers drive the user's judgment on whether they can still start tasks, so they need a unified refresh policy, avoiding inconsistent refresh timing across entries and avoiding amplified quota / billing requests when several components mount at once.

## Policy

- Remaining usage is uniformly "cache first + corrected on user access": conversation Context triggers on hover/open, the model provider plan card and the Usage page Coding Plan tab trigger on open. The sidebar footer plan badge is a permanent entry, triggering the same access probe when visible/mounted, never relying on the user warming another entry first.
- All three entries echo the cached snapshot of the same account/plan scope on the first frame; background correction never blocks the panel, and loading shows only with no cache.
- Automatic access refresh shares a 1-minute freshness window keyed by `usageStatsService + providerId + organizationId + projectId + provider credential fingerprint`. Once any entry has just requested, repeated hovers or opening other entries within 1 minute never re-request.
- Usage refresh must follow the entitlement scheduling state:
  - `unknown` / `active` / `none` / `unavailable` all allow user-access-triggered correction, bounded by the shared 1-minute freshness window.
  - A user manual refresh, login/token/provider fingerprint change or purchase success may force-bypass the freshness window, re-probing `none` or `unavailable`.
- When the same brand account has both Coding Plan and Start Plan entries, entitlement scheduling must be mutually exclusive:
  - As long as the Coding Plan provider is configured, query Coding Plan first.
  - When Coding Plan already has quota / subscription / remaining, handle only Coding Plan, never querying or showing the same brand's Start Plan balance.
  - Only when the Coding Plan provider is unconfigured, or the server explicitly returns `no_plan`, may the same-brand Start Plan serve as the fallback entry.
  - A Coding Plan query in flight, a network error, an expired token or an `unavailable` state must not degrade to Start Plan, avoiding misreading "temporarily unreachable" as "no Coding entitlement".
- Remaining usage no longer refreshes on task start, completion, failure or stop, and the 5-minute / idle-30-minute polling and the `nextResetTime` timer no longer run.
- Context calls with `reason=access`, `silent=true` every time it goes from closed to open; repeated hovers must not reset or extend the panel display, and only the shared freshness window decides whether to request.
- The model provider plan card, the Usage page Coding Plan tab and the sidebar footer call the same `reason=access`, `silent=true` when opened/visible; Usage trend data uses the same 1-minute access freshness window under the same scope.
- A user manual refresh, login success, token/provider fingerprint change or purchase success may re-probe the `none` state; these explicit actions handle the just-purchased or just-restored-login scenarios.
- Backoff after a request failure: 30 s, 60 s, 120 s, 300 s, resetting on success.
- The same service instance, same provider request parameters and same provider fingerprint share one latest snapshot; once any entry refreshes successfully, the other mounted entries show it in sync.
- Identical simultaneous requests keep reusing the in-flight Promise, avoiding concurrent duplicate requests.

## Boundaries

- The Coding Plan Usage panel's quota is core data: a quota network failure errors the whole panel; activity / usage-detail / model-performance-day are optional data faces, and a single-leg network/HTTP failure only clears that area with a service-layer warn, never taking down the whole panel. An HTTP 200 with a failed business envelope (like token expired) still throws wholesale, avoiding disguising an auth error as empty usage.
- `nextResetTime` is the quota reset time, not the data generation time.
- `UsageEntitlementSnapshot.generatedAt` is when the snapshot was generated locally.
- A cached `no_plan` may stop automatic, polling and task-lifecycle refreshes, but must never permanently seal off manual refresh or re-probing after a login/token/provider fingerprint change or purchase success.
- The Usage page Coding chart's on-open auto refresh is bounded by the 1-minute access freshness window; a user clicking refresh still force-fetches.
- Both desktop and Web trigger the service layer through UI hook dependency injection, never touching local files or credentials directly.
- Desktop `desktop-continuous` and phone `web-remote-replayable` are each triggered only by their own renderer's user access. Quota state stays in the UI / shared host services, never sinking to the relay or desktop main, and never changing either end's stream recovery boundary.
