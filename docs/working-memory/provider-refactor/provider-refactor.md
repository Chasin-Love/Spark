# Provider Refactor Working Memory

> Status: main implementation wrapped up, entering overall verification
>
> Last updated: 2026-09-09
>
> Current phase: core architecture and settings boundaries have landed; finalizing Design V2 and launch verification

This directory holds the target design, phased implementation and current code research of the Provider refactor. It is the ongoing memory of this macro-level work.

## Document Entry Points

- [Built-in Provider Templates and Model Routine Maintenance](../../builtin-provider-maintenance/README.md): organized 2026-10-14, covering scope, principles, official/test configs, current inventory, official source tracking, manual Key verification and the delivery process. Refactor history stays in this directory, and live maintenance continues from the new entry.

```text
provider-refactor/
├─ provider-refactor.md
│  └─ Current status and overall entry
│
├─ design/
│  └─ design.md
│     └─ Layered design tree from historical evolution
│
├─ design-v2/
│  ├─ design.md
│  │  └─ Single entry of the current core design
│  └─ evidence-and-contradictions.md
│     └─ Historical contradictions, evidence and rulings
│
├─ steps/
│  └─ steps.md
│     └─ Migration route, implementation goals, results and issues
│
├─ plan/
│  └─ plan.md
│     └─ Overall launch plan for merging, automated gates, real verification and final wrap-up
│
├─ research/
│  └─ research.md
│     └─ Dedicated research on current code and protocols
```

- [`design-v2/design.md`](./design-v2/design.md) is the single entry point of the current core design.
- [`design-v2/evidence-and-contradictions.md`](./design-v2/evidence-and-contradictions.md) explains how old material was superseded,
  the current factual basis and what is still unfinished.
- [`design/design.md`](./design/design.md) keeps the layered design from the evolution process, and no longer overrides Design V2 when they conflict.
- [`steps/steps.md`](./steps/steps.md) covers the migration Roadmap, the M1-M3 implementation records and the M4 phase design and implementation results.
- [`plan/plan.md`](./plan/plan.md) fixes the four-phase launch wrap-up direction before the Provider refactor enters Release Candidate.
- [`research/research.md`](./research/research.md) covers the research on current code and protocols, and cites every fact document.

## Current Phase

- [Todo156: Start Independent Provider Follow-up Fixes and Final Page Decisions](./steps/todo-156-start-plan-followup-final-decisions.md): **implemented and self-reviewed, the user has asked to commit and push; baseline failure records kept**. This item covers Start residency, state reuse, connection dependency fixes, the claim flow, the team dropdown, plan labels, the first recommendation on the secondary screen, and the final scope of recommendation balance sharing / on-demand refresh / 60-second validity; team data construction governance is deferred, multi-instance quota cards keep the baseline, and implementation and verification evidence and uncovered items are in §14 of this item.

- [Todo155: Start Connection Dependency Cleanup and Plan Marker on Model Switch](./steps/todo-155-start-plan-selection-dependency-cleanup.md): initial investigation archived, final decisions follow in [Todo156](./steps/todo-156-start-plan-followup-final-decisions.md).

- [Todo138: Empty Model Draft and Model-Layer Reasoning Level Fallback](./steps/todo-138-reasoning-level-ui-and-api-defaults.md): completed; an empty UI draft does not prefill a level, the Model generic fallback is disabled/enabled, and the generic map of the three APIs converts enabled to high; hierarchy and dedicated rules kept. Source revision 23, merged version 24; verification in the body and merge records.

- [Todo137: Hide the Vision Badge for Trial Plan GLM-5.3](./steps/todo-137-start-plan-glm53-vision-badge.md): implemented and passed the display regression; only the shared display scope is extended, and the image capability and the Flash badge are kept.

M1 has unified the `Model` / `ModelRequest` boundary of all production model calls. M2 has unified the source of ordinary long-lived Models:

```text
ProviderConfigService
├─ Spark Built-in Provider Config
├─ Account Provider Config
└─ Personal Provider Config ────────────────┐
                                            ├─> Effective Provider Config
Spark Built-in Model Config Rules ──────────┤
Personal Model Config Rules ────────────────┘
                             |
                             v
            ProviderRegistryService
                     ├─ Provider[] / { modelId, config: ModelConfig }[]
                     └─ createModel(selection)
                                  |
                                  v
                             ModelFactory
                                  |
                                  v
                                Model
                                  |
                                  v
                           ModelRequest
```

Config Overlay, Registry View, Settings/Selection Facade, ModelFactory and Account Provider request-time authentication have entered the production chain. Account Config is synced to the local Worker through a separate process protocol and is no longer extracted back from the Workspace Registry Snapshot; the old Provider Store serves only as a one-time Personal/Account migration input.

On this basis M3 has completed model selection, atomic Submission, Guide/immediate, the Provider settings page and the Model input/output format
wrap-up, and deleted the superseded ModelRef, shared mutable Runtime model state, media capability map and connectivity bypass.

M4 is implemented as designed: a hidden Provider is still a complete Provider in the Registry, and visibility only filters the settings page and the model picker;
the Zhipu account Provider declares its static access mode with `zhipu-account + family + mode` and obtains dynamic authentication at request time; off-peak tasks use
the same Registry, ModelFactory and Model, and do not modify or restore the Session Selection. For the phase process see
[`steps/04-model-execution-cutover.md`](./steps/04-model-execution-cutover.md); the phase-time `request-auth`
term in it has been superseded by Todo 26, and the current contract follows Design V2.

## Current Progress

| Phase | Topic | Status |
| -------- | ------------------------------------- | ------------------------------- |
| M0       | Macro architecture and current-state map | First round done |
| M1       | Model and ModelRequest | Done, MR !2006 merged into staging |
| M2       | Provider config, Registry and Model creation | Done, as the base slice of M3 |
| M3       | Provider architecture switch and Model format wrap-up | Done |
| M4       | Model execution chain, off-peak tasks and Subagent | Done |
| Follow-up wrap-up | Config release, Account and Settings boundaries | Main part implemented; remaining items see Design V2 |
| Separate topic | Environment config and Provisioning | Not part of this Provider Refactor |

## Next Steps

[Todo154: Start Independent Provider and Submit-time Trial Plan Recommendation](./steps/todo-154-start-plan-independent-provider.md): **implemented and reviewed, Pro E2E passed**. The two IDs, the unified name and the brand icon are kept, Start needs no connection and coexists with paid plans; selection data is not migrated, a quota recommendation with the same model and compatible thinking is added at submit/create time, and "do not remind again" is persisted uniformly. The boundaries are settled: Subagent included, immediate run / Bot / background execution excluded, and the paid-expiry notification; see §8 of this item; pre-implementation facts belong to research, the final behavior is synced to the formal Start spec, and Todo101 is not started.

[Todo117](./steps/todo-117-preserve-account-domain-on-provider-save.md) / [Todo118](./steps/todo-118-preserve-legacy-provider-enabled.md): the latest ruling is confirmed, pending implementation. Built-in account Providers drop the disable capability, an existing account false no longer takes effect and an old account disable is not migrated in; manual Key Providers keep enable/disable. The shared judgments on connection, entitlement, credentials and model executability do not change, and no longer wait for a built-in disable source ruling.

[Todo132: Model Option Background Feedback and Vendor Name Edit Fix](./steps/todo-132-model-option-feedback-and-provider-name-edit.md): **pending execution, plan confirmed**. Block options only strengthen the selected background, and text/icon and overlay border are unchanged; the name input does not save at arbitrary times, Enter/blur confirms and Esc discards, and saving other fields must not carry an unconfirmed name. Local boundaries and verification are listed; this round only writes them to disk.

[Todo131: Smart Config Placement and "Restore" Button on the Model Settings Page](./steps/todo-131-model-settings-smart-config-placement-and-restore.md): **pending execution, plan confirmed**. Smart config moves to the right of the model ID container and a "Restore" is added at the bottom left; it only changes the draft and takes effect after saving, an empty ID is usable and only saving disables it. Related to Todo125/130, with responsive layout, async protection and R121 verification; this round only writes it to disk.

[Todo130: Smart Config Switch and Manual Config Field Boundary Fix](./steps/todo-130-manual-model-config-editable-field-boundary.md): **pending execution, plan confirmed**. The switch is disabled only while saving; manual config solidifies only editable fields, and internal mappings/capabilities continue to be resolved by current system rules, fixing the schema, synthesis and save fallback. Handled as expected not to be formally released, compatibility is kept light; no hidden field editor is added, and this round only writes it to disk.

[Todo129: Provider Telemetry Adaptation and Team Plan Recognition Fix](./steps/todo-129-provider-telemetry-compatibility-and-team-classification.md): **pending execution, direction confirmed**. Reports are untouched, the telemetry side restores old IDs on a best-effort basis; verified event by event against the old version, what can be determined is implemented directly, and the few items that cannot be restored keep evidence without blocking the whole. Fixes Team recognition of the two vendors, the false off-peak block on the home page, the BigModel funnel and the success label; the real Provider identity, requests, storage and the old parser are untouched, and this round only writes it to disk.

[Todo128: Provider Start Contract and Off-peak Eligibility Refresh Fix](./steps/todo-128-provider-start-contract-and-offpeak-eligibility.md): **pending execution, plan confirmed**. Unified start waits only for readiness and reads the current snapshot explicitly; fixes the notification after an off-peak eligibility update completes, manual refresh and out-of-order overwrite. Includes Air evidence, all return value consumers and verification requirements; the Todo11 shell refactor is not expanded, the Composer is not changed, and this round only writes it to disk.

[Todo127: Built-in Config Online Release and Update Chain Fix](./steps/todo-127-builtin-online-release.md): **pending execution, detailed plan confirmed**. Written to disk: download 20 seconds / 10 MB, expiry check every minute and normal download every hour, Account alignment and recovery driven by the same check entry, plus the implementation order and tests. Investigation evidence is archived separately, and this round implements no product code.

[Todo113: Recent New Model Catalog and Smart Config Update](./steps/todo-113-new-model-catalog-refresh.md): **second round pending execution**. Per-template catalog and config changes, offline cleanup and aggregation support checks are listed; determined models still need deep research, and uncertain details are verified at execution time. First-batch historical results are kept and not mixed into this round's acceptance.

[Todo126: GLM Vision Badge Display, Flash PDF and Coding Plan API Turbo Default Config](./steps/todo-126-glm-flash-pdf-and-coding-plan-turbo-defaults.md): confirmed and written to disk, pending implementation. Adjusts the generic PDF declaration of Flash and the Turbo default of the two plan API templates; adds a display exception hiding the Coding Plan GLM-5.3 vision badge on the settings page and the model picker menu, keeping the bridged image capability and the Flash vision badge.

[Todo125: Model Settings Page Question-Mark Help and Final Copy](./steps/todo-125-model-settings-help-copy.md): product ruling completed and written to disk, pending implementation. Fixes the final Chinese copy, the title question mark and cross-platform interaction; no unauthorized polishing, no extra hints and no change to config behavior.

[Todo114](./steps/todo-114-account-status-sync-and-key-retry.md) (upstream original Todo105): merged, with Account reason sync completed, Z.ai/BigModel missing-Key classification unified, and the personal plan fetch failure action changed to retry. 280 upstream targeted tests and four groups of component browser tests pass; the remaining verification of the full App / phone chain belongs to Todo102, with specific evidence in Todo114.

For the pre-release Schema special ruling see [Todo104](./steps/todo-104-pre-release-schema-review.md) (m2 original Todo99): the core plan and default choices are merged and kept; Session adds modelSelection and keeps old values, and the Off-Peak / Wiki save local fix is pending implementation. On 6.19 it was tightened to the 13 supporting items this Todo changes and approved. The migration of original Subagent Markdown fields is a readability tradeoff already ruled in Todo97 and is not reopened in this Todo. On 2026-09-10 the user authorized implementation, and the completion status follows the implementation ledger.

M2/M3 have made the configuration, display, selection and execution of ordinary Providers uniformly use the three-layer Config Built-in → Account → Personal,
Built-in + Personal Model Rules and the process-level Registry. For completion see
[`steps/02-provider-config-and-registry-cleanup.md`](./steps/02-provider-config-and-registry-cleanup.md) and
[`steps/03-provider-architecture-cutover-implementation-log.md`](./steps/03-provider-architecture-cutover-implementation-log.md)。

The core architecture and the later completed Todos have formed the current launch wrap-up baseline; Todo 32 has completed the Team/Individual settings page and
Effective Provider boundary wrap-up. Unfinished, deferred and draft items such as Todo 11, 11A, 15, 19, 22 are listed together in
[`design-v2/design.md`](./design-v2/design.md#11-尚未完成但不改变设计的工作), and the current status is no longer to be inferred from old phase numbers.

This launch wrap-up does not expand to Remote Provisioning, the model selection lifecycle, the ordinary Queue,
`modelContextBudget.strategy` or the account product refactor.

## Maintenance Principles

```text
design-v2 how the final system works and how historical contradictions are ruled
design    historical layered design and topic details
steps     how to migrate and what actually happened
plan      how the completed main implementation reaches a releasable state
research  current code and protocol facts
```

Stable conclusions go into design-v2; implementation process and deviations go into steps; factual evidence goes into research. Old material is no longer disguised by silent rewrites as
the final design, and conflicts are recorded uniformly in the research doc of Design V2.

During the evolution of the Provider architecture, design, implementation records, research and historical material are all kept in this Working Memory and are not copied early into the formal `docs` docs. After the corresponding phase completes implementation and verification and forms stable facts, formal docs for long-term maintainers are distilled from the Working Memory; formal docs describe the system that has landed, and Working Memory keeps the evolution process and decision basis.
