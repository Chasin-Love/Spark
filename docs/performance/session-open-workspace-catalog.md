# Session Open: CUA Spawn Decoupling and Re-evaluating Directory Reads

## Baseline and Scope

2026-09-10, based on staging `279907140bd7`, only re-applies the early return of the CUA safe reserved tuple.
It does not restore the deferred directory read, and does not restore the old Provider implementation.
The old changes and the CCR01/CCR02 config race reproductions are fully kept in stash `38d1e293`; those tests target the already removed
`readWorkspaceState`/config cache contract, and this round does not port them directly or claim that the new staging passes the old reproductions.

The new staging's `workspace/readPresentation` only returns mode/slash commands and no longer creates a temporary App.
Model candidates come from the Host ModelSelectionView, and the Composer draft intent and session execution config keep their original owners.
So the old conclusion that "deferring the directory read saves about 700ms of a temporary App" no longer applies.
The remaining slash discovery, Host client preparation and protocol queueing cannot be jointly attributed to directory computation, and this round does not adjust UI timing for it.

## Timing and Invariants

```text
CUA: start + original startup tracker
       ├─ Windows waitForTransport -> original transport_ready/deadline
       ├─ safe reservedTransport exists and no unavailable marker -> return tuple immediately
       └─ no reservation -> original bounded wait, timeout check and fail-closed
```

- The UI's directory read, Composer initialization and submit timing stay as in staging.
- CUA keeps warm health, the admission marker, failure backoff and the background startup tracker.
  An early return does not mean the Helper is available; a full startup failure still only limits later spawns and does not reclaim existing Agents.
- No new timer, scheduling layer, protocol, state owner, persistence or cross-module interface.
- The desktop continuous and mobile replayable delivery, gap and owner boundaries are each unchanged.
  The transport admission of remote Hosts and Windows is not replaced by the local macOS reserved fast path.

## Verification

1. Test first: a CUA fake timer proves no need to advance 1s when a reservation exists; covers delayed reservation, Windows transport_ready, warm health failure and the original admission/failure lifecycle.
2. After a full-dependency `pnpm bootstrap`, a production build; WDIO starts a standalone Electron and, once App ready and the default workspace directory ready, clicks a real session.
   The primary metric is the actual pointer click to the first conversation row in the viewport, with protocol stages recorded separately.
3. Each of two real sessions is measured 5 times, reporting all samples and medians, interval/cumulative, and not adding the independent medians of stages to pass off as a total median.

## Current Run Records

- Pure staging measured: a6 (Agent already started) 657/669/986/1857/796ms, median 796ms;
  6951 (Agent started after the click) 2919/2211/2704/2452/2705ms, median 2704ms.
- Isolated production package, manifest, WDIO first-visible-row screenshots, logs and stage data: `/tmp/forge-session-staging-ab.KWbOnL`.
- The first isolated package lacked the new Provider config path, causing a startup error; rerun after completing the build/explicit config path.
  The failed-startup smoke/control1 do not count toward the baseline, control2 is a warm-up preflight, and round1-5 are the formal samples.
- After optimization: a6 is 721/766/862/628/819ms; 6951 is 1483/1390/2361/1272/1476ms.
  All 10 runs got the target session visible row, and the snapshot row count was stable before/after at 295 / 25 respectively.
- The two groups ran serially, each group alternating session order; this is not a randomly interleaved A/B and not a stability SLA.
  The two UI entry files and the CLI bundle hash are the same before and after; the only production code change is the CUA env fast path in services.

### Median Comparison (ms)

| Metric | staging | After CUA optimization | Difference (after − before) |
| --- | ---: | ---: | ---: |
| a6 click → first visible row (Agent reused) | 796 | 766 | -30 |
| 6951 click → first visible row (Agent spawned) | 2704 | 1476 | -1228 |
| 6951 command resolved → spawn preflight (Host sub-stage) | 1051 | 60 | -991 |
| 6951 Host prepare | 1775 | 770 | -1005 |
| 6951 CLI request → ACK | 566 | 541 | -25 |
| 6951 session restore (request → ACK sub-stage) | 343 | 330 | -13 |
| 6951 ACK → visible row (residual, including instrumentation gaps) | 225 | 115 | -110 |

Each row takes its median independently, and parent-child relationships exist, so they cannot be summed. The end-to-end reduction is about 45%, and what can be clearly attributed is the elimination of the Host's
fixed wait of about 1s; the other difference of about 0.2s cannot all be counted as CUA gain. a6 already has an Agent, and the 30ms
difference is not taken as a definite gain. In the 2361ms slow sample of 6951, preflight is only 60ms and Host prepare is 1429ms,
so the long wait happened after preflight and cannot be used to judge the fast path as failed.

### Same-Round interval / cumulative Comparison (ms)

Take the runs whose first visible row sits exactly at each group median: baseline 6951 round3, optimized 6951 round5.
Cumulative is the arithmetic accumulation of the measured stages in the same round, with the time not covered between instrumentation listed separately; the visible row uses an independent DOM endpoint,
and the interactive endpoint is not passed off as the visible endpoint.

| Stage | staging interval | staging cumulative | optimized interval | optimized cumulative |
| --- | ---: | ---: | ---: | ---: |
| click → acquire | 55 | 55 | 52 | 52 |
| Renderer prepare | 0 | 55 | 0 | 52 |
| Host prepare | 1775 | 1830 | 770 | 822 |
| CLI request → ACK | 644 | 2474 | 526 | 1348 |
| initial frame transport + snapshot apply | 5 | 2479 | 2 | 1350 |
| React render | 92 | 2571 | 56 | 1406 |
| paint → interactive | 134 | 2705 | 35 | 1441 |
| Unallocated instrumentation gap (fills in the independent click → interactive) | 11 | 2716 | 41 | 1482 |

The independent DOM visible endpoints are 2704 / 1476ms respectively. The interval/cumulative of the other rounds are saved in their own
`runs/<variant>-<session>-roundN/profile.md`; the raw samples and summary are in `results.json`.

### Remaining Room for Deferring the read

The workspace presentation of a6 is already warmed up, and the click window has no directory request. 6951 still has the directory read before resume,
but the median residual of `CLI request → ACK` minus restore is only 223 → 211ms; this also includes request queueing and
other subscribe handling, is not pure directory time, and deferral cannot be promised to save it all. The Host's whole
`readWorkspacePresentation` time includes Agent startup, so the roughly 1s of Host preparation especially must not be double counted as directory cost.
For now keep staging's directory read order, and evaluate deferral only when later independent evidence shows the gain is worth it.

### Verification and Limits

- The new zero-time-advance unit test fails on the original code and passes after optimization; the CUA env, producer resolver, Helper Host,
  Windows Host and service dispose total 144 unit tests passed.
- `pnpm typecheck`, Desktop `typecheck:e2e`, `pnpm architecture:check --changed` and the changed-TS format check passed.
  `pnpm lint` is 0 errors / 43 warnings in unchanged files; `git diff --check` passed.
- `check-workspace-freshness` errors because it is 1 commit behind the old experiment `origin/feat/session_opt`; this round uses the user-specified
  fetched `origin/staging` / HEAD `279907140bd7` as the baseline, with no old experiment commits mixed in.
- This round's WDIO is a real local session-open benchmark, not a full E2E of CUA permissions/actual tool calls.
  Windows real devices, phone remote control and actual CUA calls were not rerun, and zero risk end to end on all platforms is not claimed.
- The fast path applies only to an already safely reserved transport; for a first start that has not yet published a reservation, warm health and Windows
  transport_ready may still have the original bounded wait, with no new polling, cache or wider admission.
- This round does not auto-commit or push, and the old stash is kept.
