# Sidebar Coding Plan Upgrade Entry

## Background

The sidebar avatar menu keeps the Coding Plan upgrade entry, letting users reach the plan purchase/renewal flow reliably from the account menu. The entry no longer depends on quota / remaining / subscription snapshots to decide visibility, so it cannot disappear when signed out, on a plain API Key, or while plan state is unavailable.

## Visibility

The "升级" ("Upgrade") menu item always shows in the avatar menu. It no longer hides for:

- Signed out or OAuth restoring.
- The current model is not Coding Plan.
- The Coding Plan provider is unavailable, unconfigured, or entitlement is loading.
- Entitlement returns `no_plan` / `unavailable` / has plan / Team / Enterprise / Max.

## Behavior

Clicking "升级" ("Upgrade") directly invokes the existing `CodingPlanUpgradeDialog`:

- If the current context resolves a Z.ai / BigModel Coding Plan provider, open that provider.
- If no provider resolves, open the Z.ai Coding Plan by default.
- If the current entitlement reads as Max, the copy still says renew; otherwise it says upgrade.
