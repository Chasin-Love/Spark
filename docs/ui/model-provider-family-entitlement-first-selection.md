# Model Provider Family Entitlement First Selection

The right-side details of the Z.ai / BigModel provider family use the `entitlement snapshot` as the primary source for determining the connection mode. When family data is not ready yet, the UI no longer guesses API Key, Start Plan, Coding Plan, or Team Plan; it shows loading first.

## Rules

- Family details must wait for settings, the provider cache, and the corresponding entitlement snapshot to be ready before rendering the final details.
- `UsageEntitlementSnapshot.context` expresses the plan context used by this entitlement query:
  - `personal` means personal Coding / Start Plan quota.
  - `team` means BigModel Team Plan quota, carrying `organizationId` and `projectId`.
- When the snapshot carries a complete team identity, the Team Plan connection item is generated from the snapshot context first.
- BigModel enterprise pricing / customerInfo only corrects or completes Team Plan metadata: display name, product ID, organization/project name, and subscribed projects the backend clearly has but the snapshot does not cover.
- When correction data arrives late, a Team Plan already derived from entitlement must not disappear, and the UI must not temporarily fall back to Coding Plan.
- A settings read failure is an error state, not a loading state. The UI may show a connection-mode read-failure notice, but must not infer another plan from it.

## Loading boundary

When a Z.ai or BigModel family node is opened, the right-side details keep the existing loading card until:

- app settings finish their first read;
- model providers finish their first read;
- the current family's connection mode can be determined from settings and pending state;
- in OAuth mode, the current family provider's entitlement has finished its first resolution pass or clearly returned an entitlement error;
- the saved selected connection key resolves to a connection item, unless that key is no longer valid for the current family.

Custom providers and Add Provider do not use this family loading boundary.

## Context hover balance display

The "今日余额" (today's balance) and "剩余额度" (remaining quota) in the chat input's context hover must satisfy three conditions at once:

- the model provider actually in use belongs to the corresponding Plan provider;
- the current family connection mode in Settings is the same connection mode;
- the entitlement for the current connection mode has displayable benefits.

Display matrix:

| Model provider in use         | Current connection    | Benefit state | Context hover shows              |
| ----------------------------- | --------------------- | ------------- | -------------------------------- |
| API Key provider              | any                   | any           | neither "今日余额" nor "剩余额度" shown |
| Custom provider               | any                   | any           | neither "今日余额" nor "剩余额度" shown |
| Personal Coding Plan provider | personal Coding Plan  | has personal benefit | shows "剩余额度"          |
| Personal Coding Plan provider | personal Coding Plan  | no personal benefit  | not shown                  |
| BigModel Coding Plan provider | team Coding Plan      | has that team's benefit | shows "剩余额度"     |
| BigModel Coding Plan provider | team Coding Plan      | no benefit for that team | not shown             |
| Start Plan provider           | Start Plan            | has Start benefit | shows "今日余额"               |
| Start Plan provider           | Start Plan            | no Start benefit  | not shown                        |
| Coding Plan provider          | API Key / Start Plan  | any           | not shown                          |
| Start Plan provider           | API Key / Coding Plan | any           | not shown                          |

Implementation principles:

- The connection mode is read from `modelProviderFamilyModes` and `modelProviderFamilySelectedKeys`.
- The provider actually in use is resolved from the toolbar's current model value or supplier key.
- API Key and custom providers neither read nor show Plan balances.
- Personal Coding, team Coding, and Start Plan never cover for each other; the backend entitlement only fills data for the current connection mode.
