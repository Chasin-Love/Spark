# Session-side cron interval tasks (`intervalUnit` / `interval`)

## Goal

When a chat session creates or modifies an "every N minutes / hours / days / weeks / months / years" task through `CronCreate` or `CronUpdate`, it must keep the same scheduling semantics as the scheduled-task UI's "custom repeat":

- Units support `minute`, `hourly`, `daily`, `weekly`, `monthly`, `yearly`.
- `interval` must be an **integer from 1-200**; `0`, negative numbers, decimals, and values over `200` must be rejected at the contract, protocol, and service boundaries.
- The real repeat semantics are governed by the persisted `scheduleRule`; `cronExpr` is kept only as a legal compatibility expression and must not change the real frequency because of a cron field's step-size limit.
- The return values of `CronList`, `CronCreate`, and `CronUpdate` must carry `scheduleRule` back, so the session card can display the real frequency instead of misreading the compatibility cron as "every hour".

The input range and semantics of the UI custom repeat are this feature's source of truth: `docs/ui/scheduled-tasks-main-view.md`.

## Root cause

Standard five-field cron has a step-size limit per field: 59 for minutes, 24 for hours, 31 for days, 12 for months. So the following expressions are invalid:

- Every 61 minutes: `*/61 * * * *`
- Every 31 hours: `49 */31 * * *`
- Every 32 days: `0 9 */32 * *`
- Every 13 months: `0 9 15 */13 *`

If an interval over the limit is written directly into cron, the service layer rejects the task at `isValidCronExpr` validation; silently rewriting it to an every-minute/every-hour cron would wrongly change the task's frequency.

## Controlled input model

The cron tools keep `cron` and add a paired set of optional fields:

```ts
intervalUnit: "minute" | "hourly" | "daily" | "weekly" | "monthly" | "yearly";
interval: 1..200;
```

`intervalUnit + interval` expresses the UI's "custom repeat" semantics; the model must not be allowed to submit an internal `scheduleRule` directly.

### Usage rules

1. When the user says "every N units", the tool must submit **both** interval fields, even when `N` happens to be expressible in cron (e.g. every 20 hours). This advances by `scheduleRule.anchorAt` like the UI custom repeat, instead of degrading into wall-clock cron.
2. `cron` remains required, specifying the time, weekday, day-of-month, or month in the compatibility expression; it must be a legal five-field cron and serves only as the display/compatibility carrier of `scheduleRule`.
3. The carrier cannot be combined with the one-shot relative delays `delayMinutes` / `relativeDelayMinutes`.
4. The carrier can be combined with the existing `recurring` / `maxRuns`; it only defines "how the next run is computed", and a finite run count is still governed by the existing lifecycle rules.
5. A plain cron without a carrier keeps its old semantics, avoiding changes to existing absolute-date, weekday, or calendar-type tasks.

### Legal compatibility crons

The server executes the real interval by `scheduleRule`; the caller only needs to provide a legal cron without out-of-range steps:

| Real semantics | carrier | Legal compatibility cron example |
| --- | --- | --- |
| Every 200 minutes | `minute`, `200` | `* * * * *` |
| At minute 49 of every 31 hours | `hourly`, `31` | `49 * * * *` |
| Every 40 days at 09:00 | `daily`, `40` | `0 9 * * *` |
| Every 8 weeks on Mon/Wed/Fri at 09:00 | `weekly`, `8` | `0 9 * * 1,3,5` |
| On the 15th of every 13 months at 09:00 | `monthly`, `13` | `0 9 15 * *` |
| Every 2 years on June 15 at 09:00 | `yearly`, `2` | `0 9 15 6 *` |

## Data flow

```text
CronCreate / CronUpdate
  { cron, intervalUnit, interval }
             |
             v
contract + protocol
  pair + 1..200 + recurrence invariant validation
             |
             v
Host AutomationService
  buildIntervalScheduleRule(intervalUnit, interval, cronExpr, Date.now())
             |
             +--> scheduleRule       (the authoritative real schedule)
             +--> cronExpr           (legal compatibility/display)
             |
             v
computeScheduleRuleNextRunAt(scheduleRule)
             |
             v
Persist / return scheduleRule
             |
             v
Session card describeAutomationCardSchedule
  reads scheduleRule first, displaying the real "every N units"
```

## Multi-client and legacy-Host boundary

This feature only extends the existing app <-> agent automation protocol; the session message links of desktop continuous and mobile remote replayable are unchanged. A remote workspace still handles requests through its existing host attachment.

When a legacy Host's strict schema does not recognize the new fields, it must not degrade into creating a plain-cron task, because that would wrongly write a real 31-hour or 40-day frequency as every hour/day. Such requests must fail with a clear notice that the Host does not support the interval carrier; legacy CronCreate/CronUpdate without a carrier stay compatible.

## Verification requirements

1. Contract / protocol: `1` and `200` are legal; `0`, `201`, decimals, a missing paired field, and mixing with a relative delay are all illegal; finite-run tasks can carry the carrier.
2. Both Create and Update cover the full contract → port → protocol → Host → service pass-through chain.
3. Cover at least `61/200` minutes, `25/200` hours, `32/200` days, `13/200` months, `2/200` years; every compatibility cron must pass cron validation, and the next run time is computed from the real `scheduleRule`.
4. The outputs of Create / Update / List all carry `scheduleRule` back, and the session creation-success card displays the real frequency.
5. Regression-test the UI custom repeat's `1-200` constraint and the compatibility cron when a cron field's limit is exceeded.
