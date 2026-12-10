# Start Plan quota bucket reminders

## Confirmed behavior

- The 50% / 20% reminders are removed. Compute `remaining_units / total_units` independently per valid quota bucket of the current model; a reminder may fire when `0 < ratio <= 10%`.
- Campaign buckets and daily buckets never mix percentages. The daily quota copy is "{model} 今日额度剩余 {percent}（{remaining} tokens）。", one-off campaigns use "{model} 活动额度剩余 {percent}（{remaining} tokens）。", and other periods use the neutral "套餐额度" (plan quota), never guessing the period type.
- The same `bucket_id + period_start + period_end` is actually shown only once. The record holds no balance, model, task or local date; one bucket serving several models also never repeats. A new bucket or new period may remind again, without requiring the balance to first recover above 10%.
- The 10% reminder may be dismissed, keeping the upgrade entry. The current display may update with the balance, but after dismissal, a task/model switch or a remount it never reappears; a same-period balance rising then falling back under the threshold does not repeat either. Several qualifying buckets show one by one in server order, and an already-shown bucket never blocks other unreminded buckets.
- Reminder records live in the current client's localStorage (saved per period key, storing no token or account plaintext). They persist across tasks and client restarts; different clients record independently, with no cross-device sync promised. When storage is unavailable, degrade to current-Renderer in-memory dedup. Reading, registering and expiry-cleaning display records use the same snapshot.serverTime (generatedAt when missing) as bucket validity; the device Date.now is not used, and cached snapshots get no extra clock advance. Dismissal only ends the display ownership of a registered record, never re-judging period expiry.
- Only when every valid bucket of the current model is exhausted does it show "{model} 可用额度已用完，可更换其他模型或切换到 Coding Plan 订阅。" An exhausted campaign bucket must never mask a daily bucket still holding a balance.
- When every valid model bucket is exhausted, show "体验套餐可用额度已用完，请切换到 Coding Plan 订阅或等待额度恢复。" Total exhaustion takes priority over model exhaustion; server-side 1005 still directly prompts total exhaustion, and the existing concurrency/rate-limit/MCP branches are unchanged. None of these notices blocks sending.
- The exhaustion copy's guiding action is "切换到 Coding Plan 订阅" (switch to a Coding Plan subscription, personal or team plan), never the "升级" (upgrade) phrasing: switching subscriptions does not change the trial plan (free quota), and avoids the user wrongly thinking upgrading the paid plan tier adds free quota.

## Data and boundaries

`GET /api/v1/forge-plan/billing/balance`'s `balances[]` really returns bucket_id, user_plan_id, period_start, period_end, expires_at. The Service adds optional fields on the existing UsageQuotaLimit; times uniformly convert to milliseconds. The period copy type is resolved from the owning plans[].entitlements[] by user_plan_id (plan_id for old data missing it) and entitlement_id.

Only model usage buckets are read; buckets known expired or not yet effective are excluded. Validity is based on snapshot.serverTime (generatedAt when missing), consistent with the server snapshot, never guessing the device date. Missing fields or non-finite numbers must not be misread as 0; old snapshots lacking bucket_id/valid period never trigger the low-quota one-shot reminder, but exhaustion may still be judged from an explicit remaining value. Period end and bucket expiry are independent meanings; expires_at must not substitute for period identity again.

## State ownership

The old dismissal key contained remainingTokens/remainingPercent, so every balance change re-popped it; the old model judgment only found the first bucket, also falsely reporting model exhaustion.

Pure judgment stays owned by sessionQuotaBannerState; the one-shot display record is owned by the standalone Start Plan reminder store. The original sessionQuotaBannerDismissalStore keeps handling only other errors' session-scoped dismissal, never mixing in period persistence. Only an actually visible Banner is marked; a hidden page, being covered by another error or mere state computation consumes no occurrence.

```text
balance -> Service maps bucket/period/copy type -> per-bucket 10% candidate
                                               |
                                      actually visible Banner -> save period as shown
                                               | same display instance: keep and update balance
                                               | new task/dismissal/restart: no repeat
                                               | new bucket/period: may remind
valid model bucket set -> all exhausted? -> model/total exhaustion (unaffected by reminder records)
```

The shared React UI covers desktop and phone Web, Chinese/English and light/dark themes. Only entitlement data and Renderer display state are added; the Agent protocol, queue, owner, snapshot restore and host attachment are unchanged.

```text
desktop continuous -> original live path -> shared reminder UI
mobile replayable -> original restore path -> shared reminder UI (recorded per client)
```

## Verification

- One bucket at 50/48/47/20/10.1 gives no reminder, 10/9 reminds; the percentage is the computed value, not judged after rounding.
- A 300M campaign bucket and a 5M daily bucket remind independently; one bucket exhausted while the same model's other bucket has balance never reports model exhaustion; model and total exhaustion stay separate.
- Period dedup never varies with balance, ordering, task or model; new periods and new buckets are independent; actual display/dismissal/remount/restart restore and StrictMode verified.
- Missing/abnormal numbers, unknown periods, expired and not-yet-effective buckets produce no false low-quota or exhaustion notices.
- Service mapping, pure state and store unit tests; real browser hook/Banner interaction covering desktop/phone, light/dark and Chinese/English; the test entitlement service replaces the backend, writing no real account data.

### CR-01 period-end time-base regression

With the device clock ahead/behind, or when a cached snapshot's period end is already past on local time, as long as the current snapshot still judges the bucket valid, display must register, dismissal must take effect at once, and task switches and Renderer reloads must not repeat. A new period snapshot allows reminding again. One unified snapshot time, no second dismissal state and no timeout fallback.
