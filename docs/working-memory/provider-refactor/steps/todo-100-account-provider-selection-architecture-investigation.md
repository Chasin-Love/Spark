# Todo 100: Account / Provider / Effective Selection chain pure investigation

> Status: investigation complete; 2026-09-09. The follow-up fix scope was decided and finished by Todo99, so this investigation no longer waits on an implementation decision. The facts below are kept as they were during the investigation and do not mean these defects all still exist; the verification debt is handed to Todo102.
> Baseline: `86bbe157c88e8e599694afb53c39f6dac125ac08`, `provider-refactor-e2e-recovery`. Todo99's uncommitted code is a paused experiment, not a finished fix; this item does not modify or roll back that code.

## Goal and priorities

Thoroughly sort out the account, Provider and effective model selection chains across Host and Core Worker: what problems exist now, how much shared mechanism is already in place, how each execution entry consumes it, and what the long-term refactor should look like.

1. Priority: input facts and the applied snapshot are self-consistent; each entry reuses the shared Effective Selection; the resolved result is used correctly for execution without corrupting the original intent.
2. Must check: whether the temporary Account sync is complete, whether dedup and apply-confirmation are real, and whether any Worker lifecycle is missed. The sync mechanism may be deleted later; for now it only needs to be correct and reliable, not thoroughly beautified.
3. Excluded: implementing fixes, repo-wide refactors, standalone terminal CLI feature upgrades, persistence migrations, push/deploy. The standalone CLI only gets its architectural differences recorded.

## Confirmed boundaries

- Host may use full B and Workers may temporarily use full A; mixing A/B inside one process or falsely confirming B is applied is not allowed.
- The original Selection is intent; the effective selection is a temporary result; a frozen current execution must not be reinterpreted.
- Consumers such as explicit Subagents should reuse the shared resolution; implicit inheritance, internal execution overrides and already-bound Off-Peak Tickets keep their original execution ownership.
- Reads, refreshes and failures do not overwrite the persisted original intent; each business's commit and save boundaries are not forcibly unified.
- No new barrier forcing a sync to the latest remote config before every send; workspace isolation, desktop continuous and phone replayable stay unchanged.

## Method and deliverable

Use current fact documents and code as evidence, first searching the existing feature graph for ProviderRegistryService, AccountProviderService, ModelSelectionFacade and the execution entries; when codegraph is unavailable, explicitly use targeted call reading instead and do not claim a graph scan was done. Read-only checks and in-memory verification without real accounts may run; real user state is never accessed or modified.

Record per item: expectation, actual chain, baseline code location, evidence strength, user impact, suggested owner, whether the uncommitted experiment covers it, and what still needs verification/decision. Conclusions distinguish confirmed problems, conditional risks, correct mechanisms and undecided designs; reachability alone is not treated as an actual bug.

Execution report: [调查结果与目标架构 (Investigation results and target architecture)](../research/todo100-account-provider-selection-investigation.md). The report must include an architecture diagram, a per-entry consumption table, a problem list, the target architecture, the split between minimal fixes and long-term refactor, and verification gaps.

| ID | Item | Done criteria | Status |
| --- | --- | --- | --- |
| I01 | Process and service assembly | Distinguish Host, managed Workers, standalone CLI, SSH environments; list shared/forked implementations | Done: report section 2 |
| I02 | Account fact production and publishing | Check config/connection/identity changes, refresh serialization, stale results and last-known-good | Done: sections 3, 7; async identity mixing listed as a risk, not claimed as reproduced |
| I03 | Provider applied snapshot | Check source version matching, state/model consistency, notification and snapshot consumption | Done: section 3, P100-01/02 |
| I04 | Temporary sync correctness | First/event/on-demand triggers, field completeness, ack, dedup/ordering/failure, different Worker lifecycles | Done: section 6; keep the existing queue, do not suggest rebuilding a sync platform first |
| I05 | Session / Composer | Original intent → shared resolution → commit → final Model, caching and save boundaries | Done: sections 3, 5; the existing shared Hook/execution freeze is correct |
| I06 | Automation / Bot / Wiki | Each target Host, resolution/dispatch points, freeze and config save boundaries | Done: section 5; P100-04/05 record the Bot later-turn and attachment-passing gaps respectively |
| I07 | Subagent / Workflow | Explicit/implicit/override/nested and actual requests; checking only the settings page is not enough | Static chain done: P100-03, section 5; real child network verification not yet run |
| I08 | Request auth and other internal model calls | Exact execution, account binding, auxiliary models, inheritance and Ticket exceptions | Done: section 5; dynamic auth was not mistakenly changed into model selection, and Tickets were not rebound |
| I09 | Evidence and trial-change review | Verify confirmed problems; distinguish baseline from the paused experiment; list unverified scope | Done: section 10; 52 existing unit tests pass, the ACK difference is reproduced in memory; the trial change stays paused |
| I10 | Target architecture and suggested order | Shared service boundaries, removability of the temporary sync, minimal fixes and undecided items | Done: sections 8/9; pure shared resolution + applied snapshot + explicit new-dispatch/frozen-execution boundaries |

Done criteria: every investigation item above has a result with evidence, and "needs more checking" cannot substitute for a conclusion; any real-account/real-device verification not run must be listed explicitly. Completing the investigation does not mean the product problems are fixed, nor does it automatically authorize continuing Todo99.

## Execution conclusion

- Three state/consumption gaps confirmed: sync drops states, ACK does not mean a real applied snapshot, and explicit Subagents do not reuse the shared resolution.
- Also confirmed the attachment dispatch branch fails to pass model selection/execution context; Bot first creation is wired to resolution, but later messages of existing tasks are not, and this must be closed off along the new-turn/already-accepted-input boundary.
- Registry/Facade/Hook already have fairly complete consistency protection, so a rewrite is not recommended; the Account upstream query scope race is still a risk pending runtime verification and must not be exaggerated into proven global chaos.
- This item only changed the investigation Todo, index, pause note and result report. The product trial change was not continued, committed or pushed.
