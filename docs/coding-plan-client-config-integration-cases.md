# Coding Plan client configs integration cases

Date: 2026-07-23

## Feature/change summary

| Field                 | Value                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------- |
| Change                | "Upgrade Coding Plan" uniformly consumes the personal, team, and Start Plan static data of `client/configs` |
| User-visible surfaces | upgrade page plan selection, personal cycle selection, team plan selection, Start Plan card                  |
| Existing docs         | `docs/bigmodel-coding-plan-subscription.md`、`docs/coding-plan-purchase-panel-flow.md` |
| Existing code owners  | host `codingPlanSubscriptionService`、UI purchase hooks/panel                          |
| Out of scope          | payment protocol, order creation, entitlement, provider registry, and realtime pricing protocol changes    |

## Clarification log

| Round | Question                 | User answer                                   | Boundary fixed                           | Follow-up needed |
| ----- | ------------------------ | --------------------------------------------- | ---------------------------------------- | ---------------- |
| 1     | where static plans and copy come from | use `client/configs`                        | configs is the static catalog source of truth | no        |
| 2     | how local dev reads test data         | use `SPARK_ENV=test`                        | connects to the Spark test environment endpoint | no        |
| 3     | how providers are isolated            | Team distinguishes Z.AI/BigModel; Z.AI currently has no team plans | provider keys match strictly, no cross-brand fallback | no |
| 4     | how Start Plan is handled             | added to the full configs                   | keeps the provider-neutral `startPlanPreview` | no               |
| 5     | personal plan description copy after migration | `description` restores the pre-migration card copy | only the description is restored; product, price, and entitlement are never rolled back | no |

## Boundary decisions

| Boundary      | Decision                     | Includes                                 | Excludes / prunes        | Source        |
| ------------- | ---------------------------- | ---------------------------------------- | ------------------------ | ------------- |
| static catalog | configs is the source of truth          | product identity, name, cycle, static price, card copy | local constants overriding remote | user          |
| missing copy  | stay empty                     | personal/team entitlements, descriptions, and Start copy | front-end hardcoded copy fallback | user          |
| realtime state | preview/pricing override dynamic fields | actual price, purchasable, sold out, subscription state | overriding remote card copy | existing spec |
| test environment | `SPARK_ENV=test`            | the remote test environment `client/configs` | local dev mock            | user          |
| Team provider | exact provider key           | BigModel 8 SKUs, Z.AI empty array           | BigModel → Z.AI fallback | user          |
| Start         | standalone preview           | planId/name/entitlements                 | masquerading as a payment SKU | existing spec |

## Domain scope and high-risk cross-products

| Domain                        | Include? | Reason                                       |
| ----------------------------- | -------- | -------------------------------------------- |
| Model/provider config         | yes      | provider key, static catalog, realtime merge |
| Architecture/process boundary | yes      | the renderer gets host config through a service |
| UI locale/responsive          | yes      | BigModel Chinese, Z.AI English; layout unchanged |
| Mobile remote/replayable      | pruned   | an App-global config service does not change task realtime semantics |

The high-risk combination is `provider × audience × config result × realtime result`. mock and production endpoints
only change the config source, never the merge algorithm.

## State owners

| State / fact  | Authority                                     | Cache/mirror             | Evidence                 |
| ------------- | --------------------------------------------- | ------------------------ | ------------------------ |
| personal static catalog | `client/configs.codingPlanStaticProducts` | host + UI one-day in-memory cache | service result / UI card |
| team static catalog | `client/configs.codingPlanStaticTeamProducts` | host client-config cache | service result / UI card |
| Start Preview | `client/configs.startPlanPreview`             | host + UI cache          | service result / UI card |
| personal realtime state | `batch-preview`                     | UI hook snapshot         | network + card action    |
| team realtime state | enterprise pricing                  | UI hook snapshot         | network + card action    |

## Candidate combinations and pruning

| Candidate ID | Setup                                      | Expected effect                     | Status              |
| ------------ | ------------------------------------------ | ----------------------------------- | ------------------- |
| CPCFG-01     | BigModel personal config + preview success | static copy kept, realtime price/status override | accepted  |
| CPCFG-02     | Z.AI personal config + preview failure     | keep the Z.AI static card, no cross-brand | accepted            |
| CPCFG-03     | BigModel team config + pricing success     | merge static copy and realtime state by productId | accepted            |
| CPCFG-04     | BigModel team config + pricing failure     | keep the static team card and show a refresh error | accepted            |
| CPCFG-05     | Z.AI team empty array                      | show no team products                   | accepted            |
| CPCFG-06     | Start Preview present                      | compute the quota from entitlements     | accepted            |
| CPCFG-07     | Start Preview missing                      | hide Start Plan                         | accepted            |
| CPCFG-08     | mock not explicitly enabled                | access the normal runtime endpoint      | accepted            |
| CPCFG-09     | production build with mock env set         | ignore the mock; local config must never enter production | accepted |
| CPCFG-10     | desktop/mobile/remote workspace            | use the same App-global service result  | pruned by invariant |

## Accepted case list

| Case ID  | Setup                                  | Action           | Assertions                                           | Evidence layers       | Status   |
| -------- | -------------------------------------- | ---------------- | ---------------------------------------------------- | --------------------- | -------- |
| CPCFG-01 | BigModel config + preview fixture      | open the personal upgrade page | name/copy from config, price/button from preview | unit + E2E network/UI | planned  |
| CPCFG-03 | BigModel team config + pricing fixture | switch to team   | both equity and description rows from config, realtime state merged | unit + E2E network/UI | planned  |
| CPCFG-04 | Team pricing failure                     | switch to team   | the static card still exists and shows the error | unit                  | planned  |
| CPCFG-05 | Z.AI team `[]`                         | open the Z.AI upgrade page | no cross-brand team card              | unit                  | planned  |
| CPCFG-06 | Start fixture                          | open the upgrade page | Start name and the 5M entitlement summary are correct | unit + E2E UI | planned  |
| CPCFG-08 | `SPARK_ENV=test`                       | request configs  | uses the test environment endpoint with client params attached | unit    | verified |

## E2E handoff notes

- Provider fixture: reuse `packages/desktop/test/e2e/fixtures/coding-plan-client-configs.json`; copying the product array is forbidden.
- Timing: the in-App client-config cache must be explicitly cleared in tests.
- Desktop/mobile: the purchase page already has a responsive implementation; this change adds no conversation realtime state.
- Review risk: when merging team pricing by `productId`, the raw enterprise product must be kept, and payment params still come from the realtime product.
