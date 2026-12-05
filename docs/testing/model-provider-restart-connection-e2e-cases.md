# Model Provider Restart E2E Cases

## Feature scope

This case group pins the model selection recovery boundary under the desktop's local `desktop-continuous`: after an App restart, it should restore the user's last actually used and still available complete
Provider/Model/Reasoning Selection. The current structured Provider Family Connection Selection keeps deciding the Family's current connection; the legacy
`mode/selectedKey` takes no part in current-run decisions. Todo88 confirmed it is historical data that needs importing; this group restores a cold-start representative of a complete Team identity and verifies the read boundary completes the one-way import.

## State authority

```text
Provider Family Connection Selection
          |
          +-----------------------+
                                  |
Persisted Model Selection         |
├─ providerId                     |
├─ modelId                        |
└─ options.reasoningLevel         |
          +-----------------------+
                                  v
                 App 冷启动 -> Selection View
                                  |
                                  v
                       deferred draft -> 首发请求
```

- The test writes the complete tuple in one shot via `seedPersistedModelSelection(...)`;
- writing model and reasoning in two separate steps is forbidden, to avoid constructing a torn state a user could never produce;
- whether the Provider and model are still available is judged by the official Resolver/Registry/Selection View;
- the Toolbar only provides UI evidence; the actual first-sent request is still responsible for proving the execution identity.

## Accepted cases

2026-09-07 Todo88 R05 addition: beyond the complete legacy Team key, I26 also restarts from a legacy key holding only product/project. It fills the organization from a real `getCustomerInfo` response backed by an isolated OAuth mock, and asserts the complete new-version connection persists, legacy fields are kept, and the original non-first model is unchanged and actually sent. Query failure/ambiguity, no API Key creation, ordinary settings not waiting on the network, and concurrent saves are covered by service tests.

| Catalog      | Case                                        | Setup                                                                    | Action                            | Assertions / evidence                              | Status   |
| ------------ | ------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------- | -------------------------------------------------- | -------- |
| I25 / MP-R01 | restart keeps usable DeepSeek                | complete persisted selection points at usable DeepSeek                     | restart App                       | toolbar, deferred draft, and first request all DeepSeek | covered  |
| I26 / MP-R02 | restart keeps non-first model in Account Provider | Account Provider exposes multiple models; complete persisted selection points at Highspeed | restart App  | no fallback to `models[0]`; toolbar/request both Highspeed | covered  |
| I27 / MP-R03 | legacy Start Plan model falls back to current Coding Plan | Family's current connection is Team Plan; persisted selection points at an unavailable Start Plan | restart App | toolbar/request fall back to the current Team Plan default model | covered  |
| I28 / MP-R04 | unavailable last-selected falls back to current connection | Family's current connection is Team Plan; persisted selection points at a deleted model | restart App | toolbar/request fall back to the current Team Plan default model | covered  |
| I29 / MP-S01 | switching Family connection keeps other Providers' drafts | DeepSeek draft with BigModel pay-as-you-go API as current connection | switch to Team Plan in Settings | DeepSeek draft and first request unchanged   | covered  |
| I30 / MP-S02 | reselecting current Coding Plan keeps other Providers' drafts | DeepSeek draft with Team Plan as current connection | select the same Team Plan again | DeepSeek draft and first request unchanged  | covered  |
| I31 / MP-S03 | Plan reconciliation keeps the non-first model | current Team Plan selection with Highspeed persisted selection  | actively reselect the current Team Plan | toolbar/request keep using Highspeed  | covered  |
| I35 / MP-T01 | Turbo off restart keeps two states           | complete persisted selection is Turbo/off                                  | restart App                       | toolbar/draft show Turbo; thinking options only off/enabled | accepted |
| I36 / MP-T02 | Turbo enabled restart with first send        | complete persisted selection is Turbo/enabled                              | restart and send                  | toolbar/draft/request all Turbo + enabled     | accepted |
| I37 / MP-T03 | Turbo two-state continuous switching         | Turbo deferred draft                                                       | off→enabled→off                   | model never jumps; options stay two-state     | accepted |
| I38 / MP-T04 | isolated workspace default late reply        | Turbo deferred draft                                                       | switch reasoning, then wait for async config sync | draft capability unpolluted by other models | accepted |
| I39 / MP-T05 | GLM-5.2 switching to Turbo atomically updates capability | current GLM-5.2 three-state draft                 | select Turbo                      | model and reasoning options converge to Turbo two-state in one step | accepted |
| I42 / MP-T06 | Turbo switching to GLM-5.2 discards source level | current Turbo/enabled                                               | select GLM-5.2                    | uses the target model's default level; does not inherit Turbo/enabled | accepted |

## Removed legacy cases

Todo88 addition: previously every legacy connection format was treated as unpublished data and deleted/overwritten, missing real user migration. I26/MP-R02 now first verifies a restart with the new-version Team selection, then rewrites it into the legacy mode/selectedKey of the same identity during the exit window, and restarts again to verify the actual model is still usable, the new fields persisted, and the legacy fields are kept only for rollback. API mode never fabricates a plan, and a missing organization never guesses a Team identity; SettingService tests cover these. Its joint behavior with account startup coordination still needs separate acceptance. The I32-I34 removal records below are historical background, not grounds to keep rejecting legacy data.

Only I32-I34 were removed. They verified an unpublished legacy `mode/selectedKey` storage migration, not the product behavior of the current structured Family Selection:

- I32: legacy api-key mode repairing the legacy Coding Plan selectedKey;
- I33: legacy Team Plan selectedKey identity migration;
- I34: legacy selectedKey repair with missing organization.

I27-I31 verify current-connection fallback, Family switching, and model selection recovery, and have been restored per the official structured selection.

## Fixture contract

- Each request uses a stable marker; responses use case-local replay fixtures;
- Restart uses a real Electron reload, proving main/host/renderer/Agent and on-disk state rehydrate;
- Each case asserts at least one layer of runtime evidence among the UI Selection and the real session/request;
- Desktop keeps using the continuous chain; this group introduces no mobile replayable state.

## BR117-F01: remote Built-in download failure does not block account connection

- Pending spec：`settings/providers/provider-builtin-refresh-failure.test.ts`。
- Setup: isolated local account control plane, valid in-package config, valid BigModel login, personal plan as the initial selection;
  the case-local control plane delivers an HTTP Built-in address; the downloader actually requests that address and gets a 500, without overriding the product Active.
- Action: switch to Team via the Settings page, return to Composer, select a Team model, then select the Start model `GLM-5.3`.
- Assert: the config refresh RPC succeeds and a remote failure alert exists; the team selection keeps its complete organization/project identity and was not
  rolled back; Team/Start models remain selectable; the download request really arrived and the local config is not rolled back after its failure.
- This case only proves real desktop-continuous interaction; shared service unit tests cover error classification. It does not claim phone,
  remote workspace, or real paid-model requests are accepted. No external model requests; account responses reuse the local mock.
