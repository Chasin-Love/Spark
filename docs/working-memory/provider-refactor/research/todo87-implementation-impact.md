# Todo87 Implementation Impact Record

## Feature Summary

Intent: restore the same-model experience after a D02 account switch, keeping the reworked original-selection/execution-selection boundary. Capabilities, rulings and pruning are in Todo87; this is the implementation-handoff. The change layers are option-source, validation, recovery, commit-effect; no schema change. Seeds: ModelSelectionFacade, useDraftConfigControl, dispatchCronRun. Excluded: pre-send sync, off-peak cross-account ticket swap, reinterpreting historical/pinned requests.

## UI Surface Matrix

| Scenario/entry | Shared implementation | Original intent owner / initialization | Gate, commit and persistence boundaries | Isolation |
| --- | --- | --- | --- | --- |
| Composer / SessionPane | Selection Service with input + shared hook | scope draft; Session seeds only on first run, a new draft follows Recent/Configured Default | View-derived; only an accepted value takes effect, an edit during ACK does not overwrite | workspaceIdentity, Session; continuous/replayable unchanged |
| Scheduled task edit / AutomationEditView | Same Service/hook | The form's original selection; the existing follow-Workspace mode is kept | Only an active save changes long-term config; the run is resolved and pinned before the first background dispatch | Form and run never write each other |
| Bot / Wiki | Same Service | Each domain's own selection | Resolved when preparing a new execution; already-pinned executions excluded | Plain chat intent unchanged |
| Explicit Subagent | Keep the existing Agent validation | Profile explicit selection | No account mapping this round; the user ruled that a separate protocol integration is designed later | An unspecified model keeps inheriting Parent |
| Off-peak list/execution | Original identity read-only validation | Task's original selection + claimed Ticket | Non-terminal execution checks kept; reads never clear the store | No Provider/Ticket swap across Z.AI/BigModel |

## Shared And Divergent Behavior

Shared: the candidate source, same-ID matching, invalidating a stale tier to empty, and input/Host generation isolation. Different: each domain's commit and save boundaries. The UI does not share one consumer's effectiveSelection; the plain menu keeps filtering hidden, and off-peak uses the original hidden Provider only on the restricted path. Initializing a brand-new selection is not the same as repairing an existing intent.

## Feature Relationships

| Level | Relationship | Conditions and evidence |
| --- | --- | --- |
| must-inspect | Account/Config → Registry Snapshot → Facade → Service/hook → Composer | Same-snapshot account state; `providerRuntime.ts`, `facades.ts` |
| must-inspect | scheduler → Host → run pinning → dispatch | Changed to pin after the Host's first dispatch resolution; scheduler/manual claim does not freeze early, and an existing run is not re-mapped |
| must-inspect | OffPeak list/get/sync → repairLegacyModelSelections | An existing new selection only derives diagnostics, no longer invalidated by a read; the true legacy-structure migration stays |
| should-inspect | Bot/Wiki preparation → Service | Not only the settings control is modified |
| conditional | Explicit Subagent override | No override inherits Parent, unaffected by the current account recalculation |

## State Owners And Commit Sinks

| State | Authoritative owner | Write boundary |
| --- | --- | --- |
| Account/Registry | Target Host applied snapshot | Source refresh, not caller persistence |
| Composer original intent | Renderer scope draft | User edits; the accepted callback matching the original intent; Root promotion |
| Effective selection | Single read/consumer | Not persisted directly, not broadcast as a global selection |
| Scheduled run | AutomationRepo | Pinned on first run; an existing run's retry is not re-mapped |
| Active Model/Submission | CLI / this submission | Once pinned, only validated by the Registry, never silently swapping models |

## Must-Preserve Invariants

No persistence migration is added; an empty original intent gets no default backfill; a transient failure is not disguised as empty; no Provider same-name guessing; no pre-send sync is introduced; both ends still share the Host, with the delivery profile unchanged. Verification maps to SR87-01..14; actual results are recorded in the Todo85 audit table, and an unexecuted E2E does not count as passed.

## Codegraph Evidence

The codegraph tool was unavailable this round; rg/read traced 1-2 hops from the seeds above. The Service's direct callers are the UI hook, Bot and Host automation; all Composer original-selection writes funnel through useDraftConfigControl. This table does not pose as graph query results.

## Graph Drift Candidates / Graph Delta

The unified effective selection has its implementation and exact code seeds marked in the Feature Graph; Composer, Automation, Bot and Wiki are wired in, Off-Peak is read-only protected, and explicit Subagent is excluded per the user ruling. codegraph was unavailable; the YAML and file/symbol seeds were verified, with no false claim of a completed index query.

## Unresolved Questions

Explicit Subagent is confirmed to lack the Host account fact; the user ruled to keep the original validation this round and wire it in separately later. No protocol extension, and no half-done behavior that only auto-maps on the settings page.

## Planning Handoff

Spec: selection-state.md has the implementation contract appended; catalog/coverage: SR87 is updated per real evidence; E2E ran on Air, with new candidates kept pending for manual promotion; decisions, commits and reports are in the Todo85 audit table. Not every boundary needs the full Electron permutation.
## Wiki new-generation and backfill boundaries (2026-09-07)

A new generation (including a new round triggered by task_complete) resolves the generation settings' original selection at start and pins this round's config; later page requests reuse that config. Backfilling a failed page of the same Wiki keeps using the historical generation selection, never re-mapping to the current account. Reads/displays modify neither Wiki, chat nor Recent. ModelClient separately provides new-generation config resolution and existing pinned-config reads; both share the target Host read and config projection, with no separate account matching rule.
