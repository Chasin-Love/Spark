# Todo140: Off-peak model list and vision/search capability update

Status: implemented, batch verification and review done (2026-09-12); Built-in revision 25, live config not published.

2026-09-12 implementation wiring: only the two Built-in off-peak member tables, their exact enable rules and the off-peak site search bit changed, revision 24→25; the default catalog and final capabilities were verified through the real Resolver→Registry→off-peak selection View, reusing the existing dispatch/Ticket tests, with no UI interaction expansion.

## Confirmed scope

Both `account:zai-offpeak-idle-plan` and `account:bigmodel-offpeak-idle-plan` are adjusted together:

| Item               | Target                                                                             |
| ------------------ | ---------------------------------------------------------------------------------- |
| Built-in model list | keep only `GLM-5.3` and `GLM-5.3-Flash`, both enabled by default; remove `GLM-5.2` and `GLM-5-Turbo` |
| GLM-5.3 vision     | no image/video input, configured per the plain API's real capabilities, never taking the Coding Plan bridged capability claim |
| GLM-5.3-Flash vision | keeps the plain API's existing image/video/PDF capabilities |
| Built-in search    | `supportsNativeWebSearch` off for both models |

This adjusts the capability config itself, never adding a frontend badge-hiding special case.

## Current situation and implementation direction

- Both off-peak plans' `builtinModelIds` are currently Flash, 5.2, Turbo, each with matching enabled rules, missing 5.3. The list and its rules must be settled together.
- GLM-5.3's generic rule already disables image/video, and Flash's dedicated rule enables image/video/PDF; prefer reusing existing rules, never copying the whole plain API config, never adding redundant same-value overrides.
- The off-peak site `https://zcode.z.ai/api/v1/off-peak/anthropic` currently has both search and MCS on; only search turns off, MCS stays.
- The main edit is `config/provider/zcode-builtin.json`, incrementing the revision off the latest baseline at implementation time to avoid clobbering parallel config updates. Sync the related config spec and tests.

## Boundaries not changed

- Off-peak keeps using `anthropic-messages` and the existing endpoint; parameter mapping, MCS, account auth, Ticket binding, retry and scheduling are unchanged.
- The "plain API also enables MCS" discussion was withdrawn; this Todo never touches the plain API's MCS.
- Never change the model lists or capabilities of the plain API, personal/team Coding Plan or Start Plan; never delete the 5.2/Turbo global model rules, which other Providers may still use.
- Never silently map old model IDs to new ones, never change historical messages, statistics, user personal config or running tasks. At implementation time, check whether off-peak dispatch has old-model hardcoding/persisted-selection dependencies; record anything the existing rules cannot handle, and never use the occasion to add a data migration.
- Never publish live config, never modify real user data.

## Execution and acceptance

- [x] First add real Built-in parsing tests covering both off-peak plans' exact model lists, default enabled state and old/new model retention, then change the config.
- [x] Verify the final resolved result: 5.3 has no image/video; Flash has image/video/PDF; both have no built-in search and keep MCS, the Anthropic parameter mapping and the context/output/reasoning-level rules.
- [x] Regress the adjacent Providers: the plain API, Coding Plan and Start configs are unaffected, especially the plain API's MCS and the plan search never changing along.
- [x] Check old-model assumptions in the off-peak consumption chain and tests, verifying new tasks can use the new list; keep the Ticket, credential and bound-execution boundaries, never verifying only that the JSON parses.
- [x] Batch-run the related config/dispatch tests, typecheck, lint and architecture check; review item by item afterwards, recording the actual verification scope, limits and the commit. If a UI interaction change turns out necessary, add the corresponding cases, never redoing the UI for this config change.

## 2026-09-12 implementation and re-review

The real Built-in→Resolver→Registry→off-peak View and adjacent MCS config tests passed, and the existing dispatch/auth/retry regression passed; the live off-peak service's new model supply was not verified online.

For batch evidence, pre-existing failure classification and multi-end limits see [this round's re-review record](../research/todos-136-139-140-review-20260912.md). Untested scope is never written up as passing; no auto-push.
