# Usage Stats E2E Case Catalog

## Goal

This catalog defines the Desktop E2E contract for behavior added or changed on the `fix/usage-remaining-refresh` branch. Coverage includes
App Usage, personal/team Coding Plan, access refresh, Context/Footer/Provider Settings cross-entry synchronization,
and error recovery stably observable through the real renderer, host and CLI chain.

This document only counts scenarios with independent setup, action and assertion as coverage. Pure mapping, date math and chart data cleaning
keep focused tests as their primary evidence; the E2E coverage report is only used to find execution gaps, not to replace behavior assertions.

## State Dimensions and Suggested Pruning

| Dimension             | Value                                                       | Suggested decision                                   | Reason                                             |
| --------------------- | ----------------------------------------------------------- | ------------------------------------------------------ | -------------------------------------------------- |
| Data domain           | App Usage / Coding Plan quota / activity / credit / health  | Include all                                          | The branch changes UI, service and CLI aggregation |
| Plan source           | Z.AI Personal / BigModel Personal / BigModel Team           | Full coverage for BigModel Personal and Team; Z.AI as source-isolation representative sample | Avoid a brand cartesian product over the shared mapper |
| Entry                 | Usage / Context / Footer / Provider Settings                | Include all                                          | Shared access freshness and snapshot are this branch's core contract |
| Result                | success / empty / business error / network error / recovery | Include all high-value paths                         | Hits error classification, cache cleanup, force refresh |
| range                 | today / 7d / 30d / all                                      | At least one per semantic; not multiplied by each source | range changes requests and display, but is orthogonal to brand |
| client                | desktop-continuous / web-remote-replayable                  | Desktop complete; phone keeps only shared-host invariants | Usage does not enter task replayable state |
| viewport/theme/locale | desktop / narrow; light / dark; zh / en                     | One representative sample per axis, no full combination | Display compatibility needs evidence, but is orthogonal to data source |
| timing                | fast / in-flight / freshness / retry                        | Include all                                          | Concurrency and refresh strategy are this branch's high-risk paths |

The user has confirmed D1-D4; the pruning above has been the accepted planning boundary since 2026-08-17. The historical
`proposed` statuses in the tables below are uniformly promoted to `accepted`; only cases implemented and passing independent assertions can be further marked
`covered`。

## App Usage

| Case                     | Setup                                                            | Action                            | Assertions                                                                         | Status       |
| ------------------------ | ---------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------- | ------------ |
| US-AU-01 empty           | No usage facts in the isolated HOME                                | Open Settings > Usage > App Usage | The overall summary, Token Activity, trend and model distribution show a definite empty state, with no remote plan request | formal-green |
| US-AU-02 mixed history   | Seed multiple sessions: new-version usage, old character fallback, cross-day and multi-model | Open App Usage | Overall Tokens, sessions, active days, longest session and consecutive days correct; old data neither lost nor duplicated | formal-green |
| US-AU-03 range isolation | Seed data older than 30 days                                       | Switch 7d / 30d                   | The overall summary and 52-week activity stay unchanged; trend and model distribution show only the current range | formal-green |
| US-AU-04 activity modes  | Seed sparse dates, cross-month and zero-value weeks                | Switch daily/weekly/cumulative and hover | Sunday start, 52 weeks, month labels, column highlight, two-line tooltip and cumulative monotonicity correct | formal-green |
| US-AU-05 chart extremes  | Seed more than 7 models, unknown models and extreme tokens         | View the trend and model pie chart | Empty dates zero-filled, first/last axis not clipped, Top models and "Other Models" aggregation correct | formal-green |

## Coding Plan Data and Sources

| Case                                | Setup                                                              | Action                      | Assertions                                                                                                                                                                                                                        | Status                 |
| ----------------------------------- | ------------------------------------------------------------------ | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| US-CP-01 personal credit            | BigModel personal plan, quota + credit activity/detail/performance succeed | Open personal Coding Plan | remaining percentage, KPIs, stacked model bars, tool usage and health all come from the matching interfaces; the Peak tokens body does not append a date, hovering the info icon shows the peak date; Token Activity hover shows the remote real Token and `mcpCalls` tool counts, never displaying missing rounds as `0 轮消息` (0 message rounds) | covered                |
| US-CP-02 team scope                 | Team pricing includes organization/project, all usage interfaces succeed   | Open the Team tab               | Requests carry organization/project, and the UI does not mix in personal sources                                                                                                                                                                                  | covered                |
| US-CP-03 source switching           | Seed personal and two team sources at once                                 | Switch tabs in turn             | Each tab's quota/model/tool is independent; personal requests carry no team header                                                                                                                                                                                | covered                |
| US-CP-04 range switching            | The three ranges return different markers                                  | Switch today/7d/30d             | Request dates match the UI range; the old range only does a local transition and does not enter the new scope's shared cache                                                                                                                                      | covered                |
| US-CP-05 legacy fallback            | credit interface unavailable, legacy monitor succeeds                      | Open Coding Plan                | Shows the legacy trend, hides the new-version-only credit KPIs, does not fall back to App Usage                                                                                                                                                                   | focused-test           |
| US-CP-06 optional failures          | quota succeeds, activity/detail/performance fail respectively              | Open the page per scenario      | Only the corresponding optional area is cleared, the other areas stay                                                                                                                                                                                             | covered-representative |
| US-CP-07 fatal failures             | Three scenarios: quota network failure, HTTP 200 business failure, token invalidation | Open the page and retry | Whole-page error; business errors do not masquerade as an empty state or a credential generic; data shows after recovery                                                                                                                                           | covered-representative |
| US-CP-08 team availability recovery | Team quota fails with network/business failure first, then succeeds        | Reopen/force refresh            | Failure does not write the 24h success cache; after recovery provider/tab become available in sync                                                                                                                                                                | proposed               |
| US-CP-09 reset presentation         | 5h, week, MCP limit with/without reset time                                | View Usage and Provider Card    | All Usage stats quotas show month-day + time; the Provider Card keeps its existing compact format; missing values are hidden; the three-color order is correct                                                                                                       | covered-representative |

## Access Refresh and Cross-Entry Synchronization

| Case                             | Setup                                  | Action                                                            | Assertions                                                    | Status   |
| -------------------------------- | -------------------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- | -------- |
| US-RF-01 freshness               | Countable quota server, successful snapshot already present | Visit Footer, Context, Usage and Provider Card in turn within 60 seconds, then advance time | One request the first time; no repeat within the window; a new request after expiry | proposed |
| US-RF-02 in-flight success       | The first same-scope request stays pending                  | Mount two entries at once, then complete the request             | Only one underlying request; both entries receive the same snapshot | proposed |
| US-RF-03 in-flight failure       | The first same-scope request stays pending, then fails      | Mount two entries at once                                        | Only one underlying request; both entries receive the error and the pending cache is cleaned | proposed |
| US-RF-04 force triggers          | cached `none/unavailable`                                   | Trigger manual refresh, token/fingerprint change and purchase success respectively | All bypass freshness and re-probe                        | proposed |
| US-RF-05 retry backoff           | The server fails repeatedly, then succeeds                  | Visit at 30/60/120/300 seconds                                   | The backoff sequence is correct and clears after success; access freshness does not mask the recovery window | proposed |
| US-SY-01 cold footer             | Logged in with provider configured, settings not opened     | Start the workspace                                              | The Footer proactively probes and shows the quota, not depending on other entries warming up | proposed |
| US-SY-02 context feedback        | Cache present, access requests succeed/fail in turn         | Hover Context                                                    | loading→1-second success tick→details; on failure the cache is kept and a warning tooltip shows | proposed |
| US-SY-03 context empty recovery  | No cache and the first request fails                        | Hover, click retry                                               | Shows a notice and a retry button; on success replaced by the quota bar | proposed |
| US-SY-04 mounted synchronization | Footer, Context and Usage mounted at the same time          | Force-refresh from any entry                                     | The other entries show the same-scope new snapshot without remounting | proposed |

## Coding Plan / Start Plan Mutual Exclusion

| Case                               | Setup                                         | Action              | Assertions                                  | Status |
| ---------------------------------- | --------------------------------------------- | ------------------- | ------------------------------------------- | ------ |
| US-SP-01 coding preferred          | Coding Plan has quota while a Start Plan also exists | Open Context/Footer | Only query and show Coding Plan, never show Start Plan |
| US-SP-02 explicit no-plan fallback | Coding Plan explicitly `no_plan`, Start Plan available | Open Context | Allowed to query and show Start Plan                   |
| US-SP-03 no transient fallback     | Coding Plan pending/network/token/unavailable        | Open Context | No transient state degrades to Start Plan              |
| US-SP-04 start access              | Start Plan only, countable balance server            | First/repeated hover | Request on the first; reuse within 60 seconds; a cached silent refresh does not flash empty |

## Compatibility and Architecture Invariants

| Case                      | Setup                                    | Action                          | Assertions                                                          | Status   |
| ------------------------- | ---------------------------------------- | ------------------------------- | ------------------------------------------------------------------- | -------- |
| US-CM-01 narrow viewport  | Narrow renderer viewport + dense data                | Operate Usage tabs, charts and tooltips | No key control unreachable; activity scrollable; tooltips do not overflow | accepted |
| US-CM-02 theme/locale     | Zai Light/dark and Chinese/English representative samples | Open the four entries in turn | Semantic colors readable, copy without key truncation, errors do not leak raw provider content | accepted |
| US-CM-03 remote invariant | shared-host remote workspace, Usage available        | Open Usage and refresh                    | Uses the injected service; no standalone runtime created, no task replayable snapshot written | accepted |

## Content Explicitly Not Exhausted by GUI E2E

- Every null/NaN/negative/out-of-order field combination of the mapper, covered by services focused tests.
- Every date, timezone and natural-week boundary, covered by CLI/query and UI focused tests.
- The full cartesian product of brand x range x theme x locale x viewport.
- Defensive branches not stably reachable from the UI with no user-observable result.
