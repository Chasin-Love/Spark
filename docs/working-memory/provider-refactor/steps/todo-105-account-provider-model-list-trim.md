# Todo 105: Trim the Personal/Team Account Provider Preset Model Lists

> Status: implementation, config/Registry verification and item-by-item review complete. 2026-09-10. Implementation/test evidence, per-item boundary review and real-environment limits: see [this batch's delivery review](./provider-todos-105-113-delivery-review.md).

## Confirmed Requirements

- Remove `GLM-5-Turbo` and `GLM-5.2` from the preset model lists of the personal and team Account Providers.
- Scope covers BigModel and Z.ai personal/team Account Providers.

## Scope Boundaries

- This item only adjusts the preset membership of the Providers above; it does not expand into deleting general model capability rules.
- It does not incidentally adjust the lists of Start Plan, Off-Peak or plain API Key Providers.
- It does not clean up user-added models, nor rewrite the Model Selection saved in historical conversations, tasks, etc.

## To Do

- [x] Locate the preset list source of the Providers above and remove these two models.
- [x] Update the list tests, checking other preset models and out-of-scope Providers are unaffected.
- [x] Review the results on the settings page and model selection list; close this item only after implementation and verification complete.

## Implementation Evidence

- Only the four personal/team `builtinModelIds` changed; no model capability/override rule was deleted, and no Start/Off-Peak template list changed.
- `account-model-membership.test.ts` verifies the preset trim for the four Providers, while an explicit Personal addition of 5.2/Turbo still enters the Registry. The list assertions failed before the fix and pass after; Builtin integrity 14 items passed.
- The doc maintenance checklist is synced. No writes or migrations to history/tasks/user config; settings and selectors share the resolved list, with no new UI filtering.
