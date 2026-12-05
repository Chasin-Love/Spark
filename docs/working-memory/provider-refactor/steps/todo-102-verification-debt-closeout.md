# Todo 102: Provider / Selection leftover verification and failure unified close-out

> Status: pending execution; updated 2026-09-09. The single entry for all of this round's Provider / Selection residual under-testing, existing failures, and pending human promotions; all other approved development Todos are closed out and no longer track verification items independently. This update only reassigns ownership; it runs no new acceptance and changes no product code.
> User ruling: create one under-tested Todo and close the old scattered verification entries; existing passing evidence is kept, and untested, failed, and human-promotion items are booked separately.

## 1. Sole execution entry and scope

The independent verification schedules of Todo52, 57, 64, and 78 are closed; residual verification inside other implemented Todos also advances only in this table. Closing means handover, not that an old failure became a pass. Old documents keep their historical results and artifact locations; on conflict, this table and later appended evidence win.

- Takes over all residual verification related to this round's Provider/Selection from Todo34/40/58/60/62/68–79/83–100; already-passing scenes are not re-executed, and the whole-product test backlog is not taken over.
- Todo95C, 97 Wiki migration, 98 formatting, and the approved keyboard isolation fix all finished development, per-item review, and this round's acceptance, and their original development entries are closed. Follow-up verification like real multi-end and pending promotion is only registered in this table, not double-booked in the original Todos.
- Todo11/22/45/80/86 plus Todo101 and standalone CLI account assembly are outside this round's implementation scope; the abandoned Todo15/19 are not revived.
- Web publishing stays with the user; W99-E05 keeps the user's explicit deferral. Without a same-version page, do not re-ask or substitute desktop results.
- 95C's ruling to not consider unpublished Personal config compatibility is settled and no longer a blocker awaiting the user; the old Selection best-effort mapping requirement still holds.

## 2. To-do table

| ID | Source / item | Current exact status | Next step and closing evidence |
| --- | --- | --- | --- |
| V102-01 | Todo78: idle-time home layout, quota pre-gate | the old runs of `off-peak-automations-home-layout` and `off-peak-limit-pre-gate` never reached business assertions, and no later passing record was found | reuse the existing account entitlement/mock, confirm test preconditions before running; do not change the production entitlement gate to make tests pass. Save both specs' actual results |
| V102-02 | Todo57/64/78/89 etc.: real SSH Provider environment verification | old real remote cases have skip/credential-blocked records, and the user once sending a message successfully cannot be extrapolated to all passing | verify the current spec, target machine, artifact version, and isolated data; cover the registered sync/reconnect/workspace isolation contracts, distinguishing infrastructure deployment failures from product failures |
| V102-03 | Todo99 W99-E05: phone shared-host + SSH same Session | the user explicitly deferred; the same-version Web test page is not ready | resume the existing W99-E05 after the user provides the environment; never start another phone Host/Agent, and do not change the continuous/replayable boundary |
| V102-04 | Todo89/90/92/93/94/95C/97/98 etc.: multi-end and visual evidence | Pro representative cases passed; the related phone, Windows, and Chinese-English/light-dark representative combinations are not all measured yet. Todo98's 1200px / 390px screenshots only prove the Electron layout, not real phone Web | first deduplicate by the existing case/matrix, keeping the concrete uncovered items; only fill the relevant representative combinations, never generating a full-combination test matrix or blanket reruns. Real phone shared-host / SSH joint functional verification belongs to V102-03 and is not double-registered |
| V102-05 | Todo85/87/89/90/92/95/96/97/98/99: pending cases and fixture admission | some already ran passing on Air/Pro; still not human-promoted, so not formal CI coverage. Todo98's SC90-01 / F98-03 passed; the existing fixture checker does not support the settings spec domain, so this tool validation cannot be claimed passing | list the related pending specs and existing artifacts, and after human confirmation run the promotion dry-run, fixture validation, and formal replay per the skill; verify the settings checker tool's supported scope first, then handle it as admission needs; Docker admission keeps separate evidence, with no automatic batch promotion |
| V102-06 | Todo88/99: remote Cron denylist | the 2026-09-09 targeted rerun failed: expected Bash + four Crons, actually only Bash; the design doc still requires Cron disabled by default on remote | check the current product contract and historical changes; after the contract is confirmed, test first then fix locally, or record an explicit withdrawal ruling. Never delete assertions to fake a pass, and do not expand into a remote scheduling refactor |
| V102-07 | Todo88 AS03: CLI SEA/TUI dependency closure | the 2026-09-09 targeted rerun failed: the extracted run directory lacks `@spark/shared/src/index.ts` | check the build output and package exports, fix the closure reusing the existing build flow; actually run the extracted run directory's load test. Unrelated to the deferred CLI account architecture change |
| V102-08 | Todo69 etc.: full old-App rollback and real vendor scope | only staged storage compatibility is proven, the full old-App rollback was not completed; mock request evidence also does not prove all real vendors usable | keep the evidence gap and add no release gate unilaterally; if this round expands to a real rollback or account calls, confirm the exact environment and scope first. Do not touch real user configs or probe account risk controls |

## 3. Existing evidence, not relisted as failures

Todo114 (upstream's original Todo105) supplementary under-testing (2026-09-10): Account reason sync and personal-plan missing-Key retry passed 280 targeted tests and four component browser interactions; full Electron and real phone shared-host/SSH are not yet executed. Later, under a business fixture that can express "logged in + missing Key / no personal plan", add the settings-page retry and same-snapshot available-plan sync verification; the original branch's fixture limits are in `docs/coding-plan/connection-status-semantics.md` §8. It belongs to this Todo's remaining verification; component results are not passed off as full-App passes, and already-passed local cases need no rerun.

- Todo78's settings polish, QR reminder, Subagent settings, and plan label already have later passing evidence; the early failures are no longer scheduled independently.
- The idle-time `off-peak-create-manage` later passed 2/2 on Air under Todo85: `desktop-e2e-20260907063653634-p19967-a275f6886f7e448a`. This does not mean V102-01's two different specs passed, nor does it prove cross-account Ticket switching (that behavior is outside the contract).
- Todo84's proactively selecting the top level was completed by Todo88 R11; AS02's corrupted selection handled by inheritance was accepted and is no longer mandatory.
- Todo96's explicit Subagent blocker was resolved by Todo99's Worker-local shared resolution and DI assembly; the old Host RPC approach needs no further discussion.
- Todo99 implemented in commit `b4ffe44db0`; after committing, the Pro rebuild run `desktop-e2e-20260909112629814-p20925-4b9a692d8243878d` passed the Worker spec 3/3. Details in the [Todo99 账本 (Todo99 ledger)](../research/todo99-implementation-review.md); not a substitute for V102-03 evidence.
- Todo95C `2c1addd3d8`: closed-level unification and historical selection mapping done; Pro `desktop-e2e-20260909-121842-573` passed 3/3, no longer listed as a development or test failure.
- Todo97 `9cd1ae31dd`: Wiki one-shot persistence migration done; the related 146 unit tests and Pro `desktop-e2e-20260909-122856-891` passed 1/1, closing the original Wiki migration boundary.
- Todo98 `a5fb82ec4a`: 65 Map ASTs / 505 evaluation groups compared passing, the related 422 tests and Pro `desktop-e2e-20260909-125010-082` passed 2/2. The early keyboard-space triggering ordering and version conflict was reproduced and fixed, not counted as an outstanding failure; the remaining scope belongs only to V102-04 / V102-05.

## 4. Execution rules

```text
old Todos' historical evidence
    -> deduplicated registration in this table
    -> verify current code, existing cases, and test preconditions
    -> passed / not run / environment-blocked / product failure / pending human review
    -> add the corresponding evidence or an explicit deferral; write back to this table
```

1. Prioritize already-runnable local failures and missing preconditions; a single environment blocker does not stop other independent verification.
2. E2E follows the existing catalog, coverage matrix, and `e2e-case-lifecycle`, reading the relevant specs before adding tests; unknown product semantics are not modified, and the sync architecture is not expanded opportunistically.
3. Prefer the MacBook Pro isolated directory, recording source commit/dirty differences, build version, run ID, exact assertions, and artifacts. Protocol-related work must confirm the Host/Worker pairing.
4. A new product bug is reproduced and test-covered before fixing; anything involving a new product ruling is discussed first. Test fixture errors and real bugs are recorded separately; "the original baseline also failed" never counts as fix complete.
5. When code changes, run the related tests, `pnpm typecheck`, and `pnpm lint`; E2E changes add `typecheck:e2e` and fixture checks. Pre-existing warnings are listed separately.
6. Each item records execution, review, commit, and excluded scope; this Todo closes only when everything passes or gets an explicit defer/cancel ruling, never losing open items through endless "handover".

## 5. This delivery

This round only unified task ownership and corrected document status. 95C/97/98 were completed by the independent commits above, not newly implemented by this document operation. No historical tests, failure records, or cases were deleted, no desktop rerun, no pending promotion, and no branch merge or push happened. Deferred Drafts and out-of-scope features stay per their original rulings and are not mislabeled implemented because "everything else closed".

Document close-out checks: root typecheck, lint (39 pre-existing warnings, 0 errors), and desktop typecheck:e2e passed; 100 local Markdown links in the related docs verified valid, and `git diff --check` passed. These only prove this document change's check results and do not mark the table's under-tested items as passing.
