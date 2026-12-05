# Model Provider Welcome initial-selection policy

## Background

WelcomeScreen carries both the account OAuth login and the API Key configuration entry. The two entries have different user intent:

- OAuth login means the user wants to use their account plan entitlements.
- The API Key entry means the user wants to configure an API Key for the same brand.

The connection method writes the family mode / selected key and affects which group of models under the same family the input-box model menu shows, so initialization can only happen under an explicit entry intent.

The left navigation of the Model Provider settings page only selects a provider family or a custom provider. Start Plan / Coding Plan / Team Plan / API Key are connection methods within the same family and should switch through the "connection method" menu in the right detail area. The WelcomeScreen entry must decide both the left family and the right connection method; after login, the provider, personal plan entitlements, Start Plan fallback entitlements, and team plan results refresh asynchronously, so selecting in the first frame of the settings page would wrongly pick API Key or the personal plan (Coding Plan).

## Rules

WelcomeScreen does not wait for the plan queries to finish and keeps the existing app-entry pace. It only writes a one-shot initial-selection intent, consumed by the Model Provider settings page.

### Navigation and connection-method layering

- The left side navigation only shows provider families / custom providers:
  - Z.ai
  - BigModel
  - Other built-in providers
  - Custom provider
- The right "connection method" menu shows the switchable connection methods within the same family:
  - Individual Plan (personal)
  - Team Plan (team, one item per fetched team plan)
  - API Key
- Start Plan is not shown as a logged-out connection method; it enters the connection-method menu only when, after login, a Start Plan entitlement is confirmed and there is no personal/team plan entitlement.
- Multiple team Coding Plans do not generate multiple side-navigation entries; they are only multiple options in the right connection-method menu.
- After the side navigation selects a family, the right detail renders the corresponding Plan Card or API Key form by the current family's connection-method selection.

### OAuth login entry

When the user chooses Z.ai or BigModel OAuth login through WelcomeScreen, the Model Provider settings page first selects the corresponding family's side-navigation entry, then waits within the same family until the connection-method state is decidable, and selects once by this priority:

1. Personal plan (Coding Plan, personal): has a personal Coding Plan entitlement.
2. Team plan (Coding Plan, team): the first team item in the team-plan fetch result.
3. Start Plan: has a Start Plan entitlement.
4. Personal plan (Coding Plan, personal): with no entitlements at all, still falls back to the personal Coding entry.

Full state matrix:

| Start | personal Coding | team Coding | post-login `modelProviderFamilySelectedKeys[family]` |
| ----- | ----------- | ----------- | ------------------------------------------------ |
| yes   | yes         | yes         | personal Coding                                  |
| yes   | yes         | no          | personal Coding                                  |
| yes   | no          | yes         | team Coding                                      |
| yes   | no          | no          | Start                                            |
| no    | yes         | yes         | personal Coding                                  |
| no    | yes         | no          | personal Coding                                  |
| no    | no          | yes         | team Coding                                      |
| no    | no          | no          | personal Coding fallback                         |

When multiple team plans are available at once, use the first `subscribed === true` team in backend-returned order; when that team has multiple projects, use `teamProjects[0]`, and when there is no project ID, fall back in turn to the product-level `projectId` and `"0"`, keeping the selected key stable.

The Start Plan query depends on the personal plan (Coding Plan) result. Only when the personal plan is confirmed to have no entitlement, the team plan is unavailable or decided, and the Start Plan fallback query has finished, is Start Plan considered decidable.

The settings page no longer owns independent connection-method initialization write-back logic. When the settings page reopens or Team Plan returns asynchronously, it must first restore the historical `modelProviderFamilySelectedKeys[family]`; only when the user manually switches the connection method on the settings page does it write new `modelProviderFamilyModes[family]` and `modelProviderFamilySelectedKeys[family]`.

Automatic connection-method updates after reconnect are owned uniformly by the Root OAuth callback. OAuth jumps to the unified login entry, and the settings page may stay mounted, go to the background, or be unmounted and remounted; so the post-login background selected-key refresh must land in shared settings, not depend on whether the settings page is mounted.

After the OAuth callback succeeds, Root must also best-effort refresh the current account's connection-method settings in the background. Once the callback chain finishes the provider key refresh, it should read the latest provider, personal Coding/Start entitlement, and BigModel Team pricing, and write `modelProviderFamilyModes[family]` and `modelProviderFamilySelectedKeys[family]` by the same priority. A failure of this background write must not roll back the login state, but it must be logged; the settings page only reads the written historical selected key and no longer consumes the initial selection intent for a second override.

### API Key entry

When the user chooses Z.ai or BigModel through the WelcomeScreen API Key entry, the Model Provider settings page selects the same family's side-navigation entry and directly selects API Key in the right connection methods, unaffected by Start Plan, personal plan, or team plan entitlements.

API Key login only requires writing `modelProviderFamilyModes[family] = "apiKey"`; the input box and settings page see API Key mode and show the same family's API Key entry directly, without depending on the OAuth selected key.

## Boundaries

- The initial-selection intent is consumed only once, and after consumption it never grabs the user's manual choice because of a later entitlement refresh.
- Opening the settings page normally does not write the WelcomeScreen initial-selection intent; it keeps using the existing selection, saved family mode, and fallback behavior, and must not re-select the right connection method by plan-entitlement priority.
- The entry intent only scopes the current family and never cross-selects between Z.ai / BigModel.
