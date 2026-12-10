# Static Plan Config and Purchase Banner Display

2026-09-14: phase one only removes the fallback, without adding Provider ID compatibility.

- The individual banner is decided by the valid product prices of the current provider in codingPlanStaticProducts; it is hidden while loading, on missing fields, key mismatch, request failure or no valid price. The existing display semantics for explicit sold-out are kept.
- Remove the fixed individual 49-yuan and generic team 598-yuan banners. Keep the outer plan card, the login entry and valid trial plans.
- The team purchase banner must have a corresponding static catalog in codingPlanStaticTeamProducts; the live pricing catalog cannot substitute. The purchased-team status query still uses live pricing.
- The existing hook holds the config state and Detail only derives display; no caches, timers or new APIs are introduced.
- Desktop and mobile Web, light/dark themes and Chinese/English share the same display conditions, without changing the continuous/replayable chains.
- This phase matches the existing providerId exactly, without changing server config or adding builtin/account aliases or migrations.

```mermaid
flowchart LR
  A[static plan config] --> B{matching catalog and valid prices}
  B -->|yes| C[show the matching banner]
  B -->|no| D[hide the banner, keep the outer card]
```

Verification: unit tests cover empty catalog with no fixed prices, no banners rendered for individual/team without config, and valid trial plans kept; browser regression covers the missing-config state on desktop/mobile in light and dark themes.

Browser case: `packages/ui/test/browser/manual-review/pending/coding-plan-no-fallback.test.mjs`. Precondition: open BigModel model settings in Spark Dev while logged out, with the public config lacking a usable builtin/account product catalog; run `node --test <case path>`, covering 390/1200 widths and light/dark themes, checking that the login entry is still present and the individual/team banners and fixed prices are all absent. This case is a manual development-app regression and is not auto-promoted to CI.

## Phase two: static config key compatibility

Compatibility exists only at the Service client/configs unwrap boundary, with both individual and team catalogs mapped by family. The own key builtin:{family}-coding-plan is read first; only when that key is absent is account:{family}-individual-coding-plan read; the key returned to the UI is uniformly the latter (the existing contract of the team catalog is also the individual provider bucket). An explicit empty array wins; the two catalogs are never merged, and a new catalog never revives products closed by the old one. No other namespaces are compatible, and the runtime Provider identity is unchanged. When neither key exists, that bucket is not created, continuing the phase-one hidden-banner rule.

Verification matrix: two configs x two families x old-key-only/new-key-only/both-keys-conflict/old-key-empty-array/both-keys-missing; verified through the real Service interface, also checking that no OAuth is needed.

Phase-two production verification: with app_version=3.12.1 and platform=darwin-arm64 specified, the real response parsed by Service yields 9 individual items each for BigModel/Z.ai and 8 team BigModel items / 0 Z.ai items. The dev environment default config request returns differently from this request, missing the static product fields, so UI verification of valid product banners is not claimed complete on that basis.

## Logged-out team catalog loading fix

Cause: the team hook's enabled depends on soldOutVisible (the purchase login credential), so the static catalog is never read while logged out. After the fixed team banner was removed, no real catalog replaced it.

The settings page logged-out team banner uses the existing hook's staticOnly mode: getStaticTeamProducts → current provider bucket → static price grouping → banner; no public or authenticated pricing is requested. After login staticOnly=false, keeping the original static catalog + live pricing chain. A missing catalog still hides the banner, and clicking a static banner still requires login first. Other callers keep their default behavior; desktop/mobile data transfer and caching are unchanged. Browser regression must verify that the logged-out, individual and real team banners all display, with prices consistent with the static catalog.

User confirmation: show only one "team plan" banner. Merge all team tiers from the valid static catalog and take the lowest valid price; no separate standard/premium entries; the click passes team audience without preselecting a tier.

The plan purchase banner does not show the 150% quota campaign badge; the individual/team/trial entries each present only the name, actual price or quota, and description. The badge on the outer status card is out of scope for this change.
