# BigModel Coding Plan subscription purchase integration

Date: 2026-05-28

## Scope

The plan list on the BigModel / Z.AI Coding Plan settings page is driven by `codingPlanStaticProducts` returned by the remote `GET https://zcode.z.ai/api/v1/client/configs`. The remote config stores the plan identity, name, description, period, entitlements, currency and a static price snapshot; the real price, current period, purchasability, sold-out and disabled state are still decided by the runtime `POST /pay/batch-preview`.

When `batch-preview` fails, the user is not logged in, or a static `productId` is not returned, the list still shows the static plan information and the static price snapshot; when the real preview state is not obtained, clicking subscribe goes through the login/connect flow first, and does not infer a real purchasable state.

Z.AI Coding Plan reuses the same set of `/api/biz` business API protocol, with the host switched to `https://api.z.ai`.

## Plan config

The plan config is grouped by provider, and the service layer `codingPlanSubscriptionService.getStaticProducts()` fetches it from the Spark client config; the frontend only does a one-day in-memory cache, the Start free SKU merge and the `batch-preview` live state merge, and does not hardcode the Lite / Pro / Max descriptions locally:

- `productId`: the backend product ID, used to align with `batch-preview`, `preview` and the purchase API.
- `productName`: the plan name, used for Lite / Pro / Max grouping and the card title.
- `productSmallTitle`: the plan subtitle.
- `equity`: the plan entitlement summary array, each element being `{ text, tooltip? }`, shown as one entitlement line with a star icon.
- `description`: the plan entitlement copy array, each element being `{ text, tooltip? }`, matching one line of notes below the divider; the consumer still stays compatible with historical strings.
- `productEquityList`: an optional entitlement structure kept compatible with historical product config; new config no longer needs to deliver it.
- `priceUnit`: the billing period, `month` / `quarter` / `year`.
- `displayOrder`: the static sort field, kept aligned with `/product/info`.
- `priceCurrency`: the currency, `CNY` for BigModel and `USD` for Z.AI.
- `originalAmount`: the static original amount snapshot, from `batch-preview`.
- `discountAmount`: the static snapshot of the discounted amount / discount-related amount, keeping the original semantics of the API.
- `payAmount`: the static payable amount snapshot, for display reference only.
- `monthlyOriginalAmount`: the static monthly average original amount snapshot.
- `monthlyRenewAmount`: the static monthly average renewal amount snapshot.
- `monthlyPayAmount`: the static monthly average payable amount snapshot, used as the monthly average display reference for quarterly/yearly plans.
- `renewAmount`: the static renewal amount snapshot.

### Data adaptation for the current plan selection card

`codingPlanStaticProducts` should adapt first to the existing information hierarchy of the current plan selection card, and add no field used only by a new layout:

- Keep the two provider groups `builtin:bigmodel-coding-plan` and `builtin:zai-coding-plan`.
- Keep an independent `productId` for each Lite / Pro / Max plan per `month` / `quarter` / `year`.
- The plan name still uses `productName`, the period uses `priceUnit`, and the currency and static price keep using the existing price fields.
- The entitlements beside the star icon are written into `equity: Array<{ text: string; tooltip?: string }>`, which can be one line for a personal plan and two lines for a team plan; the ordinary notes below the divider are written into `description` of the same structure. When an explanation is needed `tooltip` is delivered, otherwise the field is omitted. New config does not deliver `productEquityList` again; string arrays, a string `description` and `productEquityList` can still be read compatibly by the consumer.
- Copy and static prices follow the same data source principle: when `equity`, `description` or the Start Plan copy is missing it stays empty, and does not fall back to frontend hardcoded copy.
- BigModel uses Chinese entitlement copy and Z.AI uses English entitlement copy; plans of the same tier in different periods reuse the same entitlement copy.
- The personal plan `description` keeps the complete card notes from before the migration: Lite three lines, Pro four lines, Max three lines; when migrating the remote product identity and price, the simplified remote description must not overwrite this set of card copy.
- Do not change the card layout, information order or interaction through config.

A full response example that can be published is in
[`packages/desktop/test/e2e/fixtures/coding-plan-client-configs.json`](../packages/desktop/test/e2e/fixtures/coding-plan-client-configs.json)。

The config fields are deliberately aligned with the display fields of `/product/info`, while the price fields take only the snapshot of the same-named fields of `batch-preview`, and do not take the product detail prices such as `salePrice` / `originalPrice`, to avoid treating a non-real-time amount from the product detail API as the real payable price.

### Start Plan config

Start Plan is not a payable SKU and keeps using a separate `configs.startPlanPreview`, not put into
`codingPlanStaticProducts` or `codingPlanStaticTeamProducts`. The current protocol is
provider-neutral, and BigModel and Z.AI share the same free quota definition:

- `planId`: the Start Plan identity.
- `name`: the remote plan name.
- `entitlements`: describes the free quota per model, including `grantUnits`, `meter`, `period`,
  `showName` and `unitType`.

The quota summary and details of the card are computed from `entitlements`, with BigModel using the Chinese format and Z.AI the
English format, to avoid duplicating in the config the `equity` and
`description` that can be derived from the structured quota. When `startPlanPreview` is missing, Start Plan is not shown.

### Team plan config

The static card data of team plans is placed in
`configs.codingPlanStaticTeamProducts`, and like personal plans is grouped by provider:

- `builtin:bigmodel-coding-plan`: the BigModel team plan array.
- `builtin:zai-coding-plan`: the Z.AI team plan array; there is currently no Z.AI team plan, and an empty array is delivered explicitly.

Each team plan keeps the `productId`, `tier`, `subscribeMode`,
`subscribePeriod`, purchase method and static price returned by the enterprise pricing, and adds the display fields the current plan selection card needs:

- `productName`: the Chinese display name, with `PRO` being “标准版” (Standard) and `MAX` being “高级版” (Advanced).
- `equity`: the array of quota entitlement objects with a star icon; the team card currently has two lines, showing the 5 hour and weekly quotas respectively.
- `description`: the array of ordinary entitlement objects below the divider.

The team static config serves as the data source for config service publishing and client static card integration; the current enterprise product runtime
is still driven by the pricing API. After the client integrates the static fallback, the product purchasable state, subscription state and live price are still decided by
`/campaign/partner/enterprise/pricing` or
`/subscription/enterprise/v2/pricing`, and are not inferred from the static snapshot.

### Test environment

When local development needs to verify test data, start the app with `SPARK_ENV=test`. The client will request
`https://zcode.z.ai/api/v1/client/configs`, and automatically append the `app_version` and
`platform` parameters. There is no longer a separate client-config mock command or dedicated environment variable locally.

## API chain

- The BigModel API main domain follows the environment: production is `https://bigmodel.cn`, and `SPARK_ENV=test` is `https://bigmodel.cn`.
- `POST /api/biz/pay/batch-preview`: reads the plan prices and purchasable state visible to the current account.
- `GET /api/biz/product/info?productId=...`: used only to manually pull product display fields when maintaining the static catalog, and the runtime plan list no longer depends on it.
- `POST /api/biz/pay/preview`: after clicking a plan, computes a trial quote and gets `bizId`.
- `POST /api/biz/pay/create-sign`: first purchase or a renew repurchase.
- `POST /api/biz/pay/product/update/sign`: changes the plan when a subscription already exists.
- `GET /api/biz/pay/check?bizId=...`: polls the result after payment.
- `GET /api/biz/pay/check-pending-orders`: checks unfinished orders before purchase.

Z.AI uses the same paths:

- `POST https://api.z.ai/api/biz/pay/batch-preview`
- `GET https://api.z.ai/api/biz/product/info?productId=...`
- `POST https://api.z.ai/api/biz/pay/preview`
- `POST https://api.z.ai/api/biz/pay/create-sign`
- `POST https://api.z.ai/api/biz/pay/product/update/sign`
- `GET https://api.z.ai/api/biz/pay/check?bizId=...`
- `GET https://api.z.ai/api/biz/pay/check-pending-orders`

## Authentication

The subscription purchase API uses the OAuth login state of the matching brand.

BigModel：

```http
Authorization: <oauth accessToken>
Content-Type: application/json
```

Do not add the `Bearer` prefix. `Bearer` is used only for model/API Key type APIs, and does not apply to the BigModel `/pay` and `/api/biz` login-state business APIs.

Z.AI：

```http
Authorization: <zai business accessToken>
Content-Type: application/json
```

After a Z.AI login succeeds, it first uses the OAuth access token to call `POST https://api.z.ai/api/auth/z/login` to exchange a business token, and persists that business token directly to `oauth:zai:access_token`. The later `/api/biz/*` and `/api/pay/*` chains read only this one persisted business token, no longer use a separate cache key, and no longer fall back to the raw OAuth token. The Z.AI monitor usage API still keeps using the `authorization` header with the provider API key, and the two chains must not be mixed.

## UI behavior

- The "升级" (Upgrade) entry of the avatar menu follows the currently selected Coding Plan or the current usage source first; when in API Key mode there is no Coding Plan entitlement to derive from, it must fall back by `providerFamilyDomain`: the BigModel domain shows BigModel plans and the Z.AI domain shows Z.AI plans, and falling back across brands is forbidden.
- BigModel not connected: show the connect entry.
- Connected and loading: show the static plan list and the loading state.
- `batch-preview` fails to load: do not additionally show the "连接后查看套餐" (view plans after connecting) hint card, keep the static plan list and the static price snapshot; clicking subscribe enters the login/connect flow.
- `batch-preview` does not return a static `productId`: that plan can show the static price snapshot; clicking subscribe enters the login/connect flow.
- Static catalog empty: show the empty state.
- Clicking purchase first calls `preview`; if the backend returns a security verification requirement, the official version's security check completes the verification and then automatically retries the same `preview`.
- When `preview`, an order quote or a payment-related API returns an HTML/WAF page, non-JSON or an unparseable response, the UI does not show the raw response content, and uniformly prompts "系统繁忙，请稍后再试。" (System busy, please try again later.).
- After `create-sign` / `update-sign` returns the Alipay `sign`, the UI converts the full `sign` into a QR code and polls `pay/check`.
- After payment succeeds, refresh the Coding Plan entitlements and the model provider config.
- Z.AI not logged in or the API unavailable: keep the static plan list, which can show the static price snapshot; clicking subscribe enters the login flow.
- Z.AI `batch-preview` succeeds: the static plan list merges the real prices and button state returned by the API, and uses the API purchase chain.

## Purchase tracking

The personal Coding Plan payment chain reports `purchase_pay_ck` and `purchase_result`. `product_name` uniformly uses the "plan name / billing period" format (「套餐名 / 计费周期」), for example `GLM Coding Lite / month` in the English UI and `GLM Coding Lite / 月` in the Chinese UI; BigModel and Z.AI use the same display rule. The plan name comes first from the single-product `preview`, and when missing falls back to the `productName` after merging the static product config, to avoid the tracking degrading to `productId` when `/pay/batch-preview` does not return `productName`. `billing_period` still keeps the machine-analyzable enum `month` / `quarter` / `year`. Amount tracking no longer reports the vague `amount`, and instead freezes the `cashAmount` / `giveAmount` / `thirdPartyAmount` / `refundAmount` / `residualAmount` returned by the single-product `preview`; a missing field stays an empty string, and is not back-derived from other amounts.

## Z.AI overseas payment confirmation page

Z.AI overseas Coding Plan uses a single-page confirm-style checkout, and no longer hangs the PayPal and Stripe payment actions directly on the payment method buttons.

- The top shows the `Payment` quote area, with amounts from the same `preview`: the paid amount prefers `thirdPartyAmount`, the campaign discount comes from `campaignDiscountDetails`, the remaining value of the existing plan prefers `refundAmount` / `residualAmount`, and when missing it falls back to "original price - campaign discount - paid amount".
- `Payment Method` is only responsible for choosing the payment method: PayPal or Credit Card / Debit Card.
- The Stripe card list is read from `/stripe/query`. The main confirmation page shows only the currently selected card and the `Add card` / `Change card` entry.
- `Add card` / `Change card` opens the card management dialog. In the dialog one can select an existing card, delete a card, and add a card with Stripe Elements; adding a card only calls `/stripe/bind` to bind the card, and does not charge immediately.
- Only after the user ticks the recurring charge authorization and clicks `Confirm` is the payment executed: the PayPal branch runs setup/subscribe, and the Stripe branch calls `/stripe/pay` with the selected `paymentMethodId`.
- The Stripe publishable key is read first from `VITE_ZAI_STRIPE_PUBLISHABLE_KEY`, and when not configured falls back to the publishable key publicly used by the Z.AI official payment page, so that the default build can show Stripe Elements.
- Stripe.js must be initialized on demand following the overseas payment state. At app startup, with the plan page rendered permanently, and when `overseasPaymentDialog=null`, Stripe.js must not be loaded, and the `js.stripe.com` / `m.stripe.network` iframes must not be created; Stripe may be initialized only after the user enters Z.AI overseas payment and `overseasPaymentDialog` is created, so that Electron does not create an extra cross-origin renderer process when nothing is being paid.
- The Stripe Elements for card number, expiry and CVC are mounted only while the `Add card` / `Change card` card management dialog is open. After the payment flow closes, the app-side payment components are unmounted; whether the risk-control iframe already created by Stripe.js stays resident is managed by the Stripe SDK, and actively destroying third-party global state is not a duty of the payment flow.
