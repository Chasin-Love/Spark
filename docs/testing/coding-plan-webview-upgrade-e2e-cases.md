# Coding Plan Webview Upgrade E2E Cases

This doc records the E2E cases the desktop side needs after the Coding Plan upgrade entry moved to the official-site embedded webview. The scope is limited to the desktop local workspace; the interfaces use the WDIO case-local mock server, never touching the real BigModel / Z.AI plan APIs.

## Coverage principles

- Every case must have its own setup, action and assert; "the webview opened" never counts as purchase-completion coverage.
- After the upgrade page opens, assert the Windows/Linux minimize, maximize and close window buttons are visible with their hit areas uncovered; macOS does not show this group of self-drawn buttons. The difference between a button command and closing the web page is regressed by `overlayWindowControls.test.ts`.
- After the official-site webview completes payment, the App's business semantics are: close the upgrade webview first, then refresh the current Coding Plan provider.
- The provider refresh goes through the current ProviderSettingsService / Account credential boundary, covering at least `subscription/list` and the enterprise plan query after purchase completion; account credentials must never be written into the Personal Provider Config.
- This case group sends no model request and generates no DeepSeek provider replay fixture.
- CPUW-01 starts with Personal/Start entitlements, which must resolve through the real Account control plane: the initial customerInfo provides the organization/project, the controlled mock profile keeps the JWT for querying Start, and the old Personal apiKey is never used to fake an account connection. The inventory loading/error copy covers both Chinese and English launch languages.

## Accepted Cases

The current auth follows the [PAT spec](../model-provider-project-access-token.md): after account initialization queries/creates the dedicated Key ID, a PAT is issued, and Copy Secret has been removed. CPUW-01 checks the PAT request and Copy=0, that the entry full inventory and the WebView share one funnel, and that refresh/reload does not report twice; CPUW-01/03 also assert account credentials never leak into the Personal Config. The request ledger position is frozen before purchase completion, and only the entitlement refresh after it is checked; a startup request must never pose as purchase-callback evidence. A valid PAT may be reused, with no re-issuance required after purchase.

This example's mock PAT is valid for 10 minutes, and the post-purchase subscription query reuses the PAT this example already issued; the enterprise catalog keeps using the current family's OAuth. The two request kinds are checked separately, with no credential content printed.

Current regression: 2026-10-14 macOS Electron, CPUW-01/03 both passed in `desktop-e2e-tests-only-20261014c` (2 passed, 0 failed). The evidence is the `summary.json` in the same-named local artifact directory; it does not mean all desktop E2E or Windows/Linux is verified.

| Case    | Scenario                                                                         | Setup                                                                                     | Action                                       | Assertions                                                                                       |
| ------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| CPUW-01 | The official-site webview notifies the App to close the upgrade dialog and refresh the current provider | Logged into BigModel, current connection is the personal Coding Plan; the local mock supports the dedicated Key ID/PAT and the purchase-completion signal | Open the upgrade webview from the avatar menu, trigger purchase completion | webview closed; subscription and enterprise plans queried after completion; PAT issued at initialization, Copy=0, no account credentials in Personal Config |
| CPUW-02 | An official-site webview external-link/load failure does not fall back to the old built-in purchase panel | The mock official page fails to load or the API returns system busy | Open the upgrade entry | The App shows the webview shell or the load-failure fallback; the old `CodingPlanPurchasePanel` personal plan button is not rendered |
| CPUW-03 | The Z.ai official-site webview notifies the App to close the upgrade dialog and refresh the current provider and Team Plan products | Logged into Z.ai, the webview injects that family's OAuth and JWT, no BigModel credentials injected | Open the upgrade webview from the avatar menu, trigger Z.ai purchase completion | webview closed; subscription and enterprise plans queried with Z.ai credentials after completion; no account credentials in Personal Config |

## Pruned Cases

| Decision | Pruned combinations                 | Reason                                                                                                        | Representative coverage                                                                                                                   |
| -------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| CPUW-P01 | Z.AI PayPal / Stripe real payment completion | Needs real third-party payment authorization, cannot run stably in desktop CI; the App-side completion semantics are covered by the Z.ai mock webview completion | CPUW-03 covers the Z.ai bridge + App close/refresh; the payment method internals keep unit/component tests |
| CPUW-P02 | Mobile `/remote` webview completion | Phone remote control creates no separate official-site purchase webview; the current upgrade webview is a desktop renderer local overlay | CPUW-01 keeps desktop local scope; the remote Environment's Provider Runtime independently owns config and Registry, and cross-Environment Provisioning is not verified by this case |
| CPUW-P03 | Enterprise Team Plan webview full purchase | The current official-site completion signal's close/refresh semantics to the App match the personal plan; the enterprise product refresh only needs the `refreshTeamPlanProducts` unit coverage asserted | `modelProviderCodingPlan.test.ts` covers the Team products refresh; CPUW-01 covers the real webview IPC |

## Fixture Contract

- The WDIO mock server handles:
  - `/coding-plan`: simulates the official-site embedded page.
  - `/api/v2/releases/latest`
  - `/api/v1/client/configs`
  - `/api/biz/customer/getCustomerInfo`
  - `/api/biz/v1/organization/:organizationId/projects/:projectId/api_keys`
  - `/api/biz/v1/organization/:organizationId/projects/:projectId/api_keys/:apiKeyId/access_tokens`
  - `/api/biz/subscription/list`
  - `/api/monitor/usage/quota/limit`
- The mock server provides `/__e2e/coding-plan/requests` for specs to assert requests.
- `CPUW-01` / `CPUW-03` use `fast-text` timing, not depending on real streaming model requests.
- The Coding Plan webview origin is a Vite build-time constant. Both a targeted run and the default full glob must start
  the same shard-owned mock origin before the desktop build; the origin cannot wait until the worker `beforeSession`
  to be injected.
- The same full shard may run sold-out, system-busy and refresh-provider in sequence. The mock origin
  stays unchanged for the shard's lifetime, and each upgrade worker, through the test control endpoint
  before starting Electron, resets `scenario`, the purchase state and the request ledger; other workers must not close the launcher-owned server.
