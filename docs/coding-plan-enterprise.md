# Enterprise Coding Plan Integration

## Scope

The settings page's BigModel coding-plan purchase panel supports switching between `Personal / Team`. The personal page keeps the personal Coding Plan's new purchase-panel state machine; the Team page reuses the same popup panel, chaining the enterprise plan purchase loop as `planSelect -> billingCycleSelect -> paymentConfirm -> payment -> success`, no longer opening the old second-level confirmation dialog and QR-code dialog.

## Enterprise Page Rules

- Product sources:
  - The `planSelect` team-version list only shows base plan cards, reading public pricing: `GET /campaign/partner/enterprise/pricing`
  - `billingCycleSelect` plan configuration enters the purchase chain, re-reading logged-in pricing by the same `tier`: `GET /subscription/enterprise/v2/pricing`
  - Plan configuration has no public-interface fallback; when logged-in pricing fails, show the loading/error state and never reuse the list page's public data.
- Product tiers are shown as returned by the interface; the frontend does not restrict the visible range of `LITE` / `PRO` / `MAX`.
- `subscribePeriod` keeps mapping to the month/quarter/year groups; a quarter returned by the interface may be shown, but the UI does not actively create a quarterly entry.
- `subscribeMode` is shown as the purchase method:
  - `CONTINUOUS`: continuous monthly / continuous annual
  - `ONE_TIME`: monthly procurement
- Single-payment annual-procurement products are no longer sold; the frontend must filter `ONE_TIME + YEARLY`, never showing or allowing selection even if the interface still returns it.
- The enterprise page's right-side purchase-method switch dedupes by `subscribeMode + subscribePeriod`, with button copy using only the interface-delivered `purchaseMethodName`; the display order is fixed as 连续包月 (Continuous Monthly), 连续包年 (Continuous Annual), 按月采购 (Monthly Purchase). At desktop width the three options lay out horizontally, wrapping adaptively on narrow screens.
- The plan configuration layout is fixed as: plan seats, service method, balance deduction, continue payment; when neither bonus nor cash balance has usable data or both are unselectable, the balance-deduction area is not shown.
- The plan seats block merges the Team Standard/Team Premium plan chosen in step one, the interface price and the seat count; the left shows the plan name and per-seat monthly price, the right shows a bordered stepper input for the seat count, using a smaller radius than the plan card. The config page no longer offers plan switching; the user must return to step one to change plans. No locally hardcoded benefit copy is shown.
- The seat count range is `2~10000`, default `2`. The seat input allows manual typing without immediate interception; it validates on blur, going back to `2` below the minimum, `10000` above the maximum, and reverting to the previous legal value for empty or non-numeric input.
- The service method shows Continuous Monthly, Continuous Annual and Monthly Purchase by `subscribeMode + subscribePeriod`; annual payment shows a discount corner badge when a renewal discount exists.
- The `ONE_TIME + MONTHLY` procurement duration always shows on the same row to the right of the "Monthly Purchase" tab, using a small ghost dropdown, shown even when Monthly Purchase is not currently selected. Only `1 / 3 / 6 / 12` months are allowed, default `1`. The dropdown trigger only shows the current month count; when the user changes the month count while Monthly Purchase is not selected, Monthly Purchase becomes selected at the same time, and the chosen `duration` participates in calculation and ordering. Users must no longer be allowed to type arbitrary month counts, and the procurement-duration control is no longer shown separately under the service-method options. The 12-month 10%-off campaign is not live yet, so the 10%-off mark is currently not shown in the menu or title; enable it after the campaign goes live.
- The auto-renewal authorization copy to the right of the service method only shows when `CONTINUOUS` continuous subscription is selected; it is not shown for `ONE_TIME` monthly procurement.
- The plan configuration page reads `GET /subscription/enterprise/v2/balance`, letting the user choose whether to use bonus and cash balance for deduction. The frontend passes the selected available amounts to the calculation interface; the actual deduction follows the calculation response's `giveDeductAmount` and `balanceDeductAmount`. When both bonus and cash balance are unavailable, the selected deduction state must be cleared, avoiding old deduction choices being carried into calculation or ordering after the panel is hidden.
- The "去充值" (Top Up) next to the cash balance jumps to the BigModel recharge center: `https://bigmodel.cn/finance-center/finance/pay`.
- The continue-payment area wraps the config summary and continue-payment button in a square-cornered sticky-bottom container. When floating sticky, a divider shows at the top; when scrolled to the bottom and back at its natural position, the divider hides. The container always uses a vertical structure: the config summary and price on top, a full-width continue-payment button below, so desktop and narrow screens both have stable click areas for amount and button. The summary's left side shows "plan · service method · seats · one-time procurement duration", e.g. "Team Standard · Monthly Purchase · 2 seats · 1 month", in normal body color; the summary's right-side amount uses the plan card price format, the amount shown large, the currency and "from" small, preferring the calculation-returned `thirdPayAmount`. During calculation it shows "Calculating"; with no calculation result, the current product unit price times seats and duration is used as a placeholder price.
- The confirm-payment page style aligns with the personal confirm-payment page, arranged vertically as "amount card, agreement checkbox, continue-payment button"; the agreement checkbox area uses the same `px-3` inset left and right as the personal page, and the button is not separately pinned to the bottom; Team only shows fixed content. The amount card's top shows the purchased plan, i.e. the Team Standard/Team Premium chosen in step one; the amount detail order is fixed as seat count, service method, original order price, discount, divider, actual amount paid; the original order price takes `totalOriginalAmount`, the discount takes `totalOriginalAmount - totalPayAmount`, the actual amount paid takes `thirdPayAmount`, whose amount format aligns with the plan list card price format. Before paying, the "Team Plan Purchase Agreement" must be checked; the agreement link is `https://docs.bigmodel.cn/cn/terms/subscription-agreement-team`.
- The payment-success page uses the same summary card style for personal and Team. Personal shows plan, service method, service period, actual amount paid and status; Team shows plan, seat count, service method, service period, actual amount paid and status. A Team one-time procurement's service period shows as "count + period unit", e.g. `3月` (3 months); a continuous subscription shows as "auto-renews every period". The paid amount takes the actual third-party payment amount from the payment-confirmation context, formatted consistently with the plan card amount.
- Selecting a Team plan from the list must first query pending-payment orders. With no pending order, enter plan configuration normally; with a pending order, pop a dialog saying "You have an unpaid order, continue?", offering 「取消订单」 (Cancel Order) and 「继续支付」 (Continue Payment). "Cancel Order" calls the cancel interface and then enters the plan configuration the user just clicked; "Continue Payment" goes straight to the confirm-payment page, which shows the pending order's product, seats and amount, and finally calls the continue-payment interface to get the QR code, never recreating the order.
- After a Team-created order enters the payment page, if the user returns to the confirm-payment page and then clicks back to plan configuration, the pending-order prompt must pop; silently returning to the configuration page is not allowed. When the user picks "Cancel Order", call `POST /subscription/enterprise/v2/order/{orderNo}/cancel`; after a successful cancel, clear this order's restore state and return to plan configuration; when the user picks "Continue Payment", stay on the confirm-payment page, and the next continue-payment reuses this already-created order by calling the continue-payment interface, never creating a new order.

## Purchase Loop

The enterprise purchase's default seat count is `2`, and `ONE_TIME` defaults to a procurement duration of `1`. The plan configuration page does not use balance/bonus deduction by default; after the user enables deduction, calculation and ordering pass the corresponding `giveAmount` and `balanceDeductAmount`.

Purchase flow:

1. When picking a plan in the team plan list, first call `GET /subscription/enterprise/v2/orders/pending` to query pending-payment orders.
2. With no pending order, enter plan configuration and call `GET /subscription/enterprise/v2/balance` to read bonus and cash balance.
3. `POST /subscription/enterprise/v2/order/calculate` to calculate.
4. After user confirmation, `POST /subscription/enterprise/v2/order` to place the order.
5. The order passes back the calculation-returned `totalOriginalAmount`, `totalPayAmount`, `thirdPayAmount` verbatim, plus the `giveAmount` and `balanceDeductAmount` used this time.
6. With a pending order, show the prompt dialog; the user picking "Cancel Order" calls `POST /subscription/enterprise/v2/order/{orderNo}/cancel` and then enters plan configuration.
7. The user picking "Continue Payment" goes straight to the confirm-payment page based on the pending order's `productId` and `seatCount`; after confirmation, call `POST /subscription/enterprise/v2/order/{orderNo}/pay`, whose response structure matches order creation.
8. After a newly created order enters the payment page, returning to the confirm-payment page and clicking back to plan configuration pops the prompt; canceling the order returns to plan configuration, while continuing payment stays on the confirmation page and reuses this already-created order.
9. The payment QR code content prefers `payUrl`; `alipayJumpSchema` is only the fallback content for mobile direct jumps to Alipay, not the preferred PC scan QR code.
10. `GET /subscription/enterprise/v2/order/{orderNo}/status` polls the payment status.
11. `SUCCESS` counts as payment success; `FAIL`, `CLOSED`, `CANCELLED` count as failure or closure.
12. On success, refresh the enterprise pricing and the personal Coding Plan benefit snapshots.

## Purchase Analytics Amounts

Team purchase's `purchase_pay_ck` and `purchase_result` use the same calculated amount snapshot.
The snapshot keeps every Amount semantic returned by `order/calculate`:

- `totalOriginalAmount` takes `totalOriginalAmount`.
- `campaignDiscountAmount` takes `campaignDiscountAmount`.
- `totalPayAmount` takes `totalPayAmount`.
- `giveAmount` takes `giveDeductAmount`.
- `cashAmount` takes `balanceDeductAmount`.
- `thirdPartyAmount` takes `thirdPayAmount`.
- The team interface does not provide `refundAmount` / `residualAmount`; both are reported as empty strings.

A successful payment's order status response returns no amounts, so the result analytics must reuse the snapshot frozen before payment,
never recalculating after success. A historical pending order can only confirm `pendingOrder.amount`, recorded as
`thirdPartyAmount`; other unconfirmable amount fields stay empty strings.

## Not Included for Now

The first version does not implement cancel-renewal, resume-renewal, renewal, a full pending-order list page or enterprise member seat management, and does not support manually entering balance or bonus deduction amounts. The team purchase entry only handles interception, cancellation and continue-payment recovery of a single pending order.
