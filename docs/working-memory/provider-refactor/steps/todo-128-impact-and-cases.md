# Todo128 impact surface and acceptance boundaries

## Feature Summary

| Field | Value |
| --- | --- |
| Intent / capability | startup only signals readiness; idle-time eligibility reads the current Registry and refreshes serially |
| Change layer / mode | validation、option-source；planning |
| Seeds | ProviderRuntime、NodeProviderConfigRuntime、NodeProviderRegistryRuntime、ProviderRegistryService、offPeakTaskStore |
| Existing docs | Todo128、docs/off-peak-task/spec.md |
| Out of scope | Composer, persistence, account sync refactor, idle-time remote support, actual number-taking rules |

## UI Surface Matrix

| Scenario / entry | Shared implementation | Display/draft | Default | Guard | Commit / authority | Mode / isolation |
| --- | --- | --- | --- | --- | --- | --- |
| Automations creation entry | Store + Provider Settings completion notice | Store eligibility; the form draft is independent | no-eligibility default | current connection supports it and quota is ready | getCodingPlanSupport → getTakeNumberAvailability; Host Registry/server | existing desktop-local scope only; scheduled tasks unaffected |
| OffPeakNewTaskEntry | same Store/refresh Hook | banner and navigation draft | existing template | navigation uses any plan; does not replace creation validation | navigation only, no number-taking | currently unmounted; the fix does not reopen the entry |

## Shared And Divergent Behavior

| Concern | Shared | Different / reason |
| --- | --- | --- |
| UI / option source | latest completed Provider facts | layout unchanged; home page and creation gate differ |
| Default / validation | unconfirmed means no pass-through; eligibility and quota same generation | home navigation is not number-taking |
| Commit / persistence | no new cache, no database change | actual number-taking is still verified by the Host server; Ticket binding unchanged |

## Feature Relationships

| Rank | Edge | Why / evidence |
| --- | --- | --- |
| must-inspect | start → idle-time credential resolution | node.ts currently consumes the stale snapshot of the first Promise |
| must-inspect | Registry → ProviderSettings.onDidChange → idle re-check | the Facade's View notification is based on the published snapshot |
| must-inspect | page init/connection change/manual refresh → Store | currently three concurrent paths that may stitch eligibility and quota together |
| should-inspect | Node startup → Protocol startup log | after the return value becomes void, explicitly read the snapshot once |
| invariant-only | creation/dispatch/auth | same credential resolution closure; eligibility not loosened |
| invariant-only | Web shared-host / workspace identity | no new Host, no change to continuous/replayable |

## State Owners And Commit Sinks

| Fact | Owner | Mirror / sink |
| --- | --- | --- |
| current model eligibility | Registry | Store only keeps the sanitized support result |
| number-taking quota | server | Store same-generation result; not persisted |
| startup readiness | Runtime lifecycle Promise<void> | does not act as a data cache |
| connection selection | Settings | UI only compares, never writes back or rolls back a connection |

## Must-Preserve Invariants

Startup dedup, retry-after-failure, dispose and background refresh are unchanged. API Key and account model eligibility are not loosened. Only the latest generation of eligibility/quota may publish together; old success, failure and finally do not open the gate. Unknown state means no entry. Send and sync gain no new waits.

## Codegraph Evidence

This environment has no Codegraph tool and no Codegraph scan was run; the dep:refs ProviderRegistryService reference report (/tmp/provider128-refs.log) and precise rg call checks were used instead. Depth 2: Runtime→consuming closure→idle service; Store→two entries→creation gate. Static hits must not be written up as runtime verification.

## Graph Drift Candidates

The diagram's "Provider without enabled" and the old plan model list are outdated and are owned separately by their Todos; this work does not piggyback-expand them. Only the confirmed startup/idle refresh relationship is added.

## Graph Delta

confirmed: the Provider Registry and idle Store nodes gain lifecycle/eligibility same-generation constraints plus a completion-notification edge; per Todo128's confirmed decisions.

## Unresolved Questions

No new product decisions. Air real-device availability is only a verification prerequisite, does not block independent development, and unmeasured is not treated as passing.

## Planning Handoff

The spec follows Todo128 sections 2-5 and this page; below are the merged case catalog, coverage matrix and decision table. UI cases enter the pending regression, sharing the real Store/Hook with a controlled server; final real-device results are recorded separately.

## Clarification Log / Boundary Decisions

The user already confirmed: the four starts return void; unify idle eligibility refresh; do not touch Composer/sync/eligibility rules. So these questions are not repeated.

## Domain Scope / High-Risk Cross-Products

Two domains: Provider lifecycle and idle validation. Focus: first not-ready x late-arriving account; connection switch x late old eligibility/quota/error; dual entries x the same notification. The full cross-product of all ends and all accounts is excluded.

## Concept Map / State Owners / Dimensions

start means ready, not latest business data; the Registry is the fact; the Store is the display. State axis: uninitialized/checking/ready/error; event axis: init/completion notice/connection change/manual refresh; an old request may end at the eligibility or quota stage. Owners are in the table above.

## Candidate Combinations / Accepted Cases

| ID | Setup → action | Assertions | Evidence / E2E |
| --- | --- | --- | --- |
| S1 | four Runtimes start concurrently; start again after modifying Personal | void; read interface returns latest; no duplicate resources | unit test |
| S2 | startup failure/dispose | original retry/dispose boundaries kept | existing tests + types |
| Q1 | cold start with no plan → Registry Team ready notice | no page reopen needed; support and quota update in one shot | Store + pending UI |
| Q2 | old support/quota in flight → connection change | serial merged re-check; old success/error does not overwrite; no intermediate ready | Store |
| Q3 | both entries initialize together / receive the same revision | shared check, no duplicate concurrent quota queries | Store + pending UI |
| Q4 | manual refresh, eligibility false→true / true→false | eligibility first, then quota; failure does not open creation | Store + pending UI |
| Q5 | no gray release/no eligibility/quota error | entry stays blocked; later notices can still recover | Store |

## Pruning Decisions / Questions For User

No real number-taking, Ticket cancellation or real account setting changes are run; the user did not ask to widen that permission. Phone idle creation and Composer submit are excluded. No open questions.

## Matrix Backfill / E2E Handoff Notes

This page maintains the S1-Q5 matrix; Store unit tests reuse delayed Promises, never sleep; browser pending cases reuse the shared Hook/Store and controlled service events. Files use temp directories and the Provider network is not simulated. No replay provider fixture is needed (this group sends no model requests). If Air is unreachable, record the verification limit honestly; it is not implementation-success evidence.
