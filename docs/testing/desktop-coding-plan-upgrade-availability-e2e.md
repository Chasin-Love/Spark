# Desktop Coding Plan Upgrade Availability E2E

Date: 2026-07-03

## Coverage goal

Simulate a BigModel account that is logged in but has no personal Coding Plan entitlement: the user enters the
`Upgrade Coding Plan` purchase page from the upgrade entry on the settings page or the sidebar avatar menu. Personal plan data comes from the local E2E fixture server,
with no access to the real BigModel / Spark backends.

The account fixture provides parseable personal projects and project credentials; the subscription list is empty, and the entitlement API explicitly returns no plan.
An empty project list must not be used to simulate no entitlement, or the account state becomes query-failed instead of logged-in-but-not-subscribed.

A mixed suite may reuse the mock origin determined before the build, but every worker must explicitly reset the scenario and the marketing switch.
Only `marketing-touch-*` workers enable the marketing fixture; purchase cases return empty placements and must not inherit the previous case's
Popup, Banner, or pending claim. Re-enabling marketing uses fresh fixture state.

```text
worker spec -> reset(scenario, marketingTouch) -> same mock origin
  purchase cases: empty placements                marketing cases: fresh placement state
```

## Case: all BigModel personal plans sold out

| Field | Content |
| --- | --- |
| Spec | `packages/desktop/test/e2e/coding-plan/upgrade/coding-plan-upgrade-personal-sold-out.test.ts` |
| Data source | `BigModel Coding Plan E2E mock server` |
| Status | verified |

### Setup

1. The E2E isolated HOME contains only BigModel OAuth credentials, meaning the account is logged in, with no other account families.
2. Write the BigModel Coding Plan provider, keeping the unsubscribed state.
3. Point `SPARK_TEST_BASE_URL` and `BIGMODEL_TEST_API_BASE_URL` at the local mock server.
4. `client/configs` returns the BigModel personal Lite / Pro / Max static plans.
5. `pay/batch-preview` returns the same batch of personal plans, each SKU with `soldOut=true`.

### Action

1. Open the default workspace.
2. Open the model provider section of settings and enter the BigModel brand entry by the shared Provider ID.
3. Wait for the subscription entry to be clickable, confirm the purchase webview has not opened yet, then click the subscription entry.

The brand entry no longer offers the legacy API Key connection mode, so the deleted mode switch is no longer used to create a sync wait.
The subscribe button's loading and disabled states during sync are kept by `packages/ui/test/modelProviderCodingPlan.test.ts`
in its corresponding unit tests; this E2E only verifies the interaction from the current subscription entry to the sold-out page.

### Assert

- The current subscription entry opens a visible Coding Plan webview with the product's window controls.
- The local purchase-page fixture shows "已售罄" or "Sold out".
- SKU button disabling and period selection on the real external purchase site are outside this local HTML fixture's verification scope.

## Case: BigModel personal plan API system busy

| Field | Content |
| --- | --- |
| Spec | `packages/desktop/test/e2e/coding-plan/upgrade/coding-plan-upgrade-personal-system-busy.test.ts` |
| Data source | `BigModel Coding Plan E2E mock server` |
| Status | verified |

### Setup

1. The E2E isolated HOME contains BigModel OAuth credentials, meaning the account is logged in.
2. Write the BigModel Coding Plan provider, keeping the unsubscribed state.
3. `client/configs` returns static personal plans, ensuring the purchase page has cards to display.
4. `pay/batch-preview` returns a business failure, normalized by the service to `coding_plan_system_busy`.

### Action

1. Open the default workspace.
2. Click the account avatar menu in the sidebar footer.
3. Click the `Upgrade Coding Plan` entry to open the purchase page.

### Assert

- The page still shows the static personal plan cards instead of a blank page or infinite loading.
- The Lite / Pro / Max personal plan buttons use button-specific copy: Chinese "订阅繁忙", English "System busy".
- These buttons are disabled and cannot enter the period-selection page.

## Non-covered items

- Real payment, QR codes, Stripe / PayPal, or team plan ordering are not covered.
- The mobile `/remote` replayable link is not covered; this case only verifies the desktop local sidebar upgrade entry and the purchase-page UI.
- Real online inventory or real BigModel account entitlements are not verified, keeping the stable regression unaffected by online state.

## Verification commands

The upgrade page's local mock origin is written into the renderer build artifact. A new run must build normally and cannot reuse
the previous run's `SPARK_E2E_SKIP_BUILD=1` artifact, or the webview would visit the old, already-closed port.

- `pnpm --filter @spark/desktop typecheck:e2e`
- `pnpm typecheck`
- `pnpm lint`
- `pnpm test:e2e -- --spec ./test/e2e/coding-plan/upgrade/coding-plan-upgrade-personal-sold-out.test.ts`
- `pnpm test:e2e -- --spec ./test/e2e/coding-plan/upgrade/coding-plan-upgrade-personal-system-busy.test.ts`
