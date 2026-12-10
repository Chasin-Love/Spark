# Todo 112: Official GLM Real Model ID Case Unification

> Status: official ID normalization, incremental migration and rollback-boundary verification complete. 2026-09-10. Implementation/test evidence, per-boundary re-review and real-environment limits are in [this batch delivery review](./provider-todos-105-113-delivery-review.md).

## 1. Goals and Boundaries

The user asked to unify the real `modelId` of official GLM, not to add display names or only polish the UI. The target style is `GLM-5.3`, `GLM-5.3-Flash`, `GLM-5.2`, `GLM-5-Turbo`; new selections, saves and actual requests use the unified IDs.

- Only the Z.ai/BigModel official templates and official account model sources are handled; third-party/aggregator entries like OpenRouter, OpenCode and MiniMax are unchanged, and custom Providers are not globally rewritten by model name.
- Quota cards, balance hints, plan marketing copy and their formatting functions are out of scope.
- No display-name field is added, and no global case conversion is added to the UI, Registry generic comparison or request Adapter.
- Provider ID, Access, protocol, Base URL, reasoning tiers and model capabilities are unchanged. Model additions/removals are owned by their Todos; do not use this case cleanup to restore models ruled for deletion.

## 2. Current Facts and the Places That Must Change

### 2.1 Official Templates: Change the List and the Exact Rules Together

In `config/provider/forge-builtin.json`, `zai-api` and `bigmodel-api` currently each have 21 lowercase GLM members, 42 GLM `templateModelRules` in total.

- Change the `builtinModelIds` of both templates and the corresponding `templateModelRules[].modelId`; the latter matches strictly, so changing only the list is not enough.
- For example `glm-5.3` → `GLM-5.3`, `glm-5.3-flash` → `GLM-5.3-Flash`, `glm-5-turbo` → `GLM-5-Turbo`.
- Before implementation, list the target spelling of every in-scope model, covering the other GLM models and the FlashX, Air, vision and date suffixes; do not guess canonical spellings with a blanket `toUpperCase()`, and do not change version numbers, separator structure or drop suffixes.
- The current list and rules are only the investigation baseline. Coordinate with the four-template split of [Todo111](./todo-111-zhipu-coding-plan-api-key-and-standard-api-templates.md): update the lists and exact rules of the official plain API/Coding Plan API by the final template identities, without reintroducing old templates or repeating the rename.

### 2.2 Start: Unify at the Official Model-List Entry

`resolveZaiStartPlanBalanceModelIds()` in `packages/services/src/model-provider/zaiStartPlanBilling.ts` extracts `model:<id>` from the balance `capabilities`, falling back to `show_name`; it currently only dedupes case-insensitively and the output keeps the original spelling.

`codingPlanProviderAvailability.ts` hands the result to account resolution, and `packages/provider/src/account-provider-resolution.ts` then uses it to replace the Start static `builtinModelIds`. So changing only the Built-in JSON is ineffective; lowercase can still appear after a refresh.

```text
official Start balance response (original data kept)
    -> extract the model IDs from capabilities
    -> normalize and dedupe known official GLM IDs
    -> Account Provider model list
    -> Registry / model selection
    -> saves and actual requests use the normalized real IDs
```

- Handle the target spelling of known GLM at this official-list boundary and keep unknown models as-is; do not rewrite the balance response, and do not let normalization spread to other Providers or quota display.
- Keep the existing entitlement, empty-list, pending and dedup semantics; the mapping must not add models the server has not granted.
- The Individual/Team and Off-Peak account static lists already use the uppercase style above; checking consistency is enough. Do not change bound Off-Peak Tickets, pinned executions or their model identities.

### 2.3 Shared Consumption Chain Unchanged

- The recommendation rule `modelMatch` in `packages/provider/src/config/model-config.ts` already ignores case, so the generic rule needs no rewrite; template/Provider exact rules still match strictly.
- `effective-model-selection.ts`, model validation and the Registry keep comparing by exact identity; this official-list cleanup must not relax matching for all vendors.
- The settings list and chat/automation/Subagent/Wiki share the Registry/Selection View results; no per-place display conversion is added, and each draft, save timing and persistence ownership is unchanged.
- The Adapter currently passes the bound `modelId` to the SDK as-is; keep that behavior, with no "display uppercase, request secretly back to lowercase" bypass.

## 3. Ruled Compatibility Boundaries

### 3.1 Existing Lowercase Selections and Personal Overrides

Old lowercase Selections, personal model exact overrides and personal members/ordering do not auto-update with the Built-in rename. With strict matching of the new list, these old references may become invalid or stop taking effect.

- The Todo111 "no migration" ruling is limited to the two templates not yet in use; it does not automatically expand to all Start historical selections and user personal config.
- User supplementary ruling: at the existing-selection migration entry, case-normalize old model IDs that clearly belong to official GLM by the rename table fixed this round, making migration more robust; do not expand to third-party, custom Providers or shared runtime matching, and do not build a new migration system for it.
- This round does not additionally extend migration of personal model exact overrides/members/ordering, does not conflate it with old Selection migration, and no longer lists it as a pending item.
- Either way, the actual executed models in historical messages and the usage statistics are not rewritten to the new naming; running executions are not revoked or re-modelled.

### 3.2 Official Endpoint Acceptance

Changing the real ID changes the `model` in actual requests. The user has explicitly confirmed the official endpoint accepts the target case this round; that is the implementation precondition, with no repeated ruling and no online compatibility proof as the start/finish gate.

- Implementation still verifies the list, exact rules, migration result and final request ID are consistent; do not quietly switch to a display-name scheme or runtime lowercasing.
- The evidence for this item is user confirmation, not a real-machine request verification this round; if implementation turns up contrary real evidence, record the concrete problem then, without pre-expanding third-party compatibility scope.

## 4. Implementation, Tests and Done Criteria

Landing note: Todo109 has frozen the database conversion into a checksummed migration; historical scripts must not be modified.
Append Agent `0021` / App `0003` to the existing library-level mechanism, touching only the current `session_entry`
`runtime/model_selection.modelSelection.modelId` and `automations.model_selection.modelId`.
Only explicit official account IDs are accepted; Personal IDs, historical message/part, automation_runs,
session_input, Off-Peak Tickets, old fields and timestamps are untouched. The migration SQL freezes constants and does not depend on the live recommendation catalog.
Non-database old Subagent / Bot / Wiki imports keep doing the same known-ID normalization at their own existing migration entries.

Implementation exact-spelling table (case only; versions, separators and digits unchanged): `GLM-5.3`, `GLM-5.3-Flash`,
`GLM-5V-Turbo`、`GLM-5.2`、`GLM-5.1`、`GLM-5.1-Highspeed`、`GLM-5`、`GLM-5-Turbo`、
`GLM-4.7`、`GLM-4.7-FlashX`、`GLM-4.7-Flash`、`GLM-4.6`、`GLM-4.5-Air`、`GLM-4.5`、
`GLM-4.6V`、`GLM-4.6V-Flash`、`GLM-4.6V-FlashX`、`GLM-4.1V-Thinking-FlashX`、
`GLM-4.1V-Thinking-Flash`、`GLM-4-FlashX-250414`、`GLM-4-Flash-250414`、`GLM-4V-Flash`。
The plain templates `zai-standard-api` / `bigmodel-standard-api` use the original wide catalog; the plan templates `zai-api` /
`bigmodel-api` keep only the two models Todo111 confirmed. Non-GLM members stay as-is; unknown GLM spellings are not guessed.

- [x] Update the relevant spec first, listing the exact rename table of every in-scope GLM and the final template ownership.
- [x] Add discriminating tests first, then implement the list/exact rules and the Start list entry change; cover case variants, duplicate entries, unknown models, empty lists and the capability set not expanding.
- [x] Official template members correspond to exact rules; the existing enable/disable, capability and reasoning config are unchanged; third-party same-name GLM, custom models and non-GLM are unchanged.
- [x] Check the shared selection still matches exactly, with personal overrides and old selections handled by the final ruling; historical messages/usage statistics are unchanged and no new Selection execution bypass is introduced.
- [x] Targeted interactive E2E checks that official settings/model picking shows the real ID and that actual binding and wire use the same ID; local and remote reuse the original delivery chain, without changing the desktop continuous/mobile replayable boundary.
- [x] The whole batch runs the related unit tests, typecheck, lint and request-ID assertions, without repeating the full regression per model; official endpoint case acceptance follows the user confirmation, with no extra online acceptance gate.
- [x] Review every rename destination, the official-scope limit and the Todo111 intersection; commit code and evidence without auto-pushing.

Completion is declared only after all approved scope is implemented, reviewed and verified; there is no pending ruling, and the migration scope is not expanded by closure discussions.

## 5. Investigation Record

This investigation used the impact-only mode of feature-boundary-planner and derived the impact scope above through config enumeration and exact-reference static checks; no codegraph tool was available and no tests were run. A later feature graph should add the source relation of "official Start model-list normalization" to the Registry; this round did not modify the graph. The investigation is not real-machine proof of endpoint case compatibility.
