# Coding Plan Upgrade Entry Decoupling

## Background

Historically, several entries clicking "upgrade Coding Plan" all jumped to the Model Provider settings page, then used the upgrade fields on the Model Provider target to make `ModelProviderSection` select the corresponding provider and expand the purchase panel. That bound the purchase flow to the model config page's navigation state, making external upgrade entries depend on the provider family's selected key, the connection-mode fallback and the settings page hydration timing.

## Goals

- The "upgrade Coding Plan" entry is carried by one UI-level dialog capability, never mounted as an external jump intent on `SettingsPage`, `App`, the workspace shell or `ModelProviderSection`.
- Upgrade entries no longer use the `codingPlanUpgrade*` settings intent; entry components call `useCodingPlanUpgradeDialog().openCodingPlanUpgrade(target)` directly.
- The old Model Provider / Settings upgrade jump fields keep no compatibility; the upgrade action must be invoked directly by the actual entry.
- The Model Provider settings page keeps only provider config, connection-mode switching and status card display; the Subscribe / Upgrade inside a status card is just a local entry, never a host for external entries.
- External entries no longer open Settings; closing the upgrade panel naturally leaves the user in the current workspace.

## Interaction chain

Unified entry:

```text
Sidebar / Chat quota / Input toolbar / Settings model provider status card
  -> useCodingPlanUpgradeDialog().openCodingPlanUpgrade({ providerId })
  -> CodingPlanUpgradeDialog
```

## Implementation constraints

- `SettingsPage` does not recognize `codingPlanUpgradeProviderId` / `codingPlanUpgradeReturnTarget` / `codingPlanUpgradeFunnelContext` as upgrade entries.
- `ModelProviderSection` only receives the plain `modelProviderId` locating intent, never the upgrade purchase intent.
- The standalone upgrade host uses the provider id to resolve the OAuth provider, the product source provider, the current plan status and the purchase token status.
- When Start Plan opens the upgrade, the product list must map to the same-family paid Coding Plan provider.
- After the purchase completes, refresh the provider list and entitlement status, so Settings / Usage never shows the old plan after the panel closes.
- A workspace-external entry must not switch to Settings just to open the upgrade panel; the entry only calls the dialog capability and naturally stays in the current context after closing.
- The Subscribe / Upgrade on a Settings-internal status card calls the dialog capability directly, holding no purchase dialog state and passing no purchase dialog props upward.

## Todo103 integration boundaries

- Keep staging's direction of removing the native purchase panel and uniformly using the official-site WebView; native SKU selection, payment polling and dedicated telemetry are not restored as client features.
- Keep the still-used product source resolution, enterprise tier display, entry telemetry and post-purchase refresh; the Start upgrade points to the same-domain concrete Individual Provider, never restoring the old Coding Plan identity.
- The settings page uses ProviderSettingsView and the Personal write interface; template creation, dynamic model edit/sort and manual switching of broken connections do not regress because the purchase UI was removed.
- A Team status card starting an upgrade still specifies the team audience; a normal status card defaults to personal. A Team key already passed by a concrete team purchase entry stays. Removing the native panel must not silently turn a Team upgrade into a personal purchase.
- Verify jointly by entry, purchase host and completion refresh; tests dedicated to the native components retire with their feature, while tests still used by the current entries stay.
- All-connection plan stats reuse the root Environment's ProviderSettingsView and the plan read-only queries, never reading the old Provider.apiKey and never requiring current/executable. Start and concrete Individual are queried separately, and Team uses the existing authenticated pricing; a failed first Settings read is not let through as an empty list, and a retry still only loads data.
