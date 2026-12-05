# Coding Plan limited-time quota campaign hints

Date: 2026-06-12

## Background

`GET https://zcode.z.ai/api/v1/client/configs?app_version=<SPARK_VERSION>&platform=<platform>-<arch>` may return `data.configs.codingPlanBillingDiscount`. This field controls the Coding Plan limited-time quota campaign hints.

## Semantics

- `codingPlanBillingDiscount` field absent: the frontend exposes no campaign UI and shows no badge or banner.
- `codingPlanBillingDiscount` field present: the frontend reads the copy delivered inside the field for the current locale and shows the campaign hints.
- The field is no longer used as a pure campaign switch; without copy for the current locale, the corresponding campaign UI is not shown.
- The new field format is `{"zh-CN": {"cardTitle": "...", "cardBody": "...", "badgeBody": "..."}, "en-US": {...}}`; the frontend hard-codes no fallback copy.
- The copy expresses a quota campaign, not a price discount, so users do not mistake it for a discount on the payment amount.

## Display locations

- The Context usage remaining title shows "剩余额度" (Remaining quota), with the same short badge reused next to the title.
- The Context usage remaining short badge uses compact size and the badge-level `text-ui-xs` font size, keeping the default gradient style so it is not oversized in the compact popover title.
- In Model Settings, the personal plan and team plan status cards show the short badge next to their titles; the Start Plan status card shows no short badge next to its title.
- The top of the Coding Plan plan list shows the campaign banner; the banner icon uses `astroid` and the title font size uses `text-base`.
- At the far right of the campaign banner atop the Coding Plan plan list, `CodingPlanBillingDiscountBadge` shows the short badge and an `info` icon, structured as `<>badge div + info</>`; `info` is a plain icon trigger, not wrapped in a Button; clicking `info` reuses the existing Dialog to show the GLM-5.2 150% quota-benefit conversion rules; the explanatory copy must go through i18n, never hard-coded in the component.
- The short badge on the banner's right uses the `surface` style inside the gradient banner, i.e. `bg-white text-[#191A1D]`, so the default gradient badge does not blend into the banner background and become invisible.
- `CodingPlanBillingDiscountBadge` renders `<>badge div + info</>` by default, no longer switch-controlled; scenes nested inside a button use the pure-badge `CodingPlanBillingDiscountBadgePill`, avoiding a Dialog trigger button nested inside an outer Button.
- The explanation Dialog body renders with the existing Markdown component, text in the `text-foreground` primary color; the title uses a markdown level-2 heading `##`, the conversion rules use a markdown list, and rule items keep the campaign's original copy.
- The Start Plan upgrade button shows the short badge inside, and in the campaign state the same `info` icon trigger shows at the button's right, reusing the explanation Dialog on click; the Start Plan upgrade button in the chat context panel and the upgrade button on the chat-area Start Plan quota banner follow the same rule.
- When Start Plan benefits already exist, the plan card's upgrade button uses the `button-gradient dark:bg-[#484A58]` background.
- The short badge inside the Start Plan upgrade button uses `bg-white text-[#191A1D] rounded-full`, no longer the badge's default gradient background.
- The short badge inside the Start Plan upgrade button shows no `trending-up` icon, only the `150% 配额` (150% quota) copy.
- When the chat-area quota banner's badge embeds into the upgrade button, it uses `pr-px` so the white badge hugs the button's right edge with only a 1px campaign-background border; Model Settings keeps its own card button spacing.
- The chat-area quota banner's campaign upgrade button uses no fixed height; the badge and button content size it naturally, avoiding crowding or clipping between the campaign copy and a fixed `h-6`.
- All campaign short badges uniformly use the badge-level `text-ui-xs` font size and stay on one line without wrapping; compact only shrinks spacing and icons, not the font-size level.
- The provider navigation entries and family headers in Model Settings show no short badge; only positions with clear Coding Plan benefit/plan semantics show it.
- The Coding Plan title in Sidebar usage remaining shows no short badge, avoiding overload of the usage menu title; the input box's context usage popover still shows it.
- The Start Plan plan card/status card titles show no short badge even when Start Plan benefits already exist; Start Plan campaign hints only appear in the upgrade button and the plan list.

## Fetching and caching

- The service layer reads this field through the existing `BigModelCodingPlanSubscriptionProvider.getClientConfigs()`.
- This read must reuse the existing `clientConfigSnapshot` / `clientConfigRequest`, avoiding duplicate on-screen requests from the sidebar, context usage, and settings page.
- Both the `clientConfigSnapshot` and the UI campaign-state cache have a 1-hour TTL; after expiry the next read re-requests `/api/v1/client/configs`.
- The UI lazy-loads campaign state after mount, not blocking the existing usage remaining, Start Plan, and plan list rendering.

## Internationalization and server-delivered copy

- Use `codingPlanBillingDiscount[locale].badgeBody` for the short badge copy; Chinese example: `150% 配额`, English example: `150% Quota`.
- Use `codingPlanBillingDiscount[locale].cardTitle` and `cardBody` for the banner atop the plan list.
- The explanation Dialog on the banner's right uses local i18n copy, dialog width `max-w-lg`, copy area wrapped in `div.p-3.!space-y-3`; the title is "权益规则说明：" (Benefit rules:); the body explains that when a user uses GLM-5.2 models through Coding Plan in Spark, quota consumption is converted at a 0.67 coefficient across the whole period; for the same model call volume, the quota-deduction side counts only 67%, so equivalently the user's usable quota during the campaign is about 1.5x the original; during daily peak hours 14:00-18:00 the coefficient changes from the original 3x to 2x, and off-peak from the original 1x to 0.67x; the quota benefit's end time follows official announcements. The explanation Dialog shows no extra greeting or thanks copy.
- When the server does not deliver the current locale or a required copy is empty, the corresponding campaign UI is not shown.
