# Todo 84: Closeout of Missing Reasoning in Model Selection and Auxiliary-Request Policy

> Verification-ownership update (2026-09-09): this doc's remaining untested/failed/manual-promotion items are uniformly handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification scheduling in this doc; historical evidence is kept, and the handoff does not mean the tests passed.

> Status: fixes and phase acceptance completed by Todo 88 R11; status synced 2026-09-08. Active model selection taking the highest tier is implemented and no longer a to-develop item; items not run full-stack remain recorded per Todo 88, not claimed as all passing.
>
> Date: 2026-09-05
>
> Relationship: closes out the scattered agreements about missing/invalid Reasoning and auxiliary calls in Todo 58, Todo 60, Todo 63, Todo 70 and Todo 81.

## Background

2026-09-07 user's explicit correction: when the user actively selects a new model, use that model's currently highest ordered tier `values.at(-1)`. On history restore, missing persisted selection or invalid tier, keep the model identity and clear the tier.

The two are different product actions and must not have their semantics merged for a unified implementation. The active model-selection entry explicitly constructs a complete Selection, which is not the same as adding a default to the Option Spec, and ModelFactory or the request layer is not allowed to secretly fill values. Auxiliary requests still use the lowest tier at their own call sites.

## Final Rules

### 1. Distinguish Active Model Selection from Restoring an Existing Selection

```text
the user actively selects a new model
    -> use the target model's highest Reasoning tier
    -> form a new Selection containing that tier

restore or re-validate an existing Selection
    -> keep valid values and clear invalid parts per the diagram below
```

```text
Model Selection
      |
      v
current Registry validation
      |
  +---+----------------------+
  |                          |
Provider/Model invalid       Provider/Model valid
  |                          |
clear the whole Selection       validate reasoning
                             |
                    +--------+--------+
                    |                 |
                 valid              missing/invalid
                    |                 |
                 keep             keep Provider/Model
                                 clear reasoning
```

- When the user actively switches model, take the target model's `values.at(-1)` without carrying the source model's tier; when no legal candidate tier exists, no tier may be forged.
- Reading a persisted Selection, reading a history Selection, and re-validating an existing selection after a config refresh all follow the leave-empty rule above, without filling the highest tier.
- This ruling does not separately change a brand-new Composer's initial model, Recent or Configured Default priority, nor the same-model/same-tier handoff rules on account switch.
- A Selection with empty Reasoning must not enter ordinary model execution; Composer waits for the user to re-select a tier.
- When the Provider or Model does not exist, identity must not be guessed; clear the whole Selection.
- An ordinary Composer only shows an invalid Reasoning as empty, without popping a generalized migration-failure notice; executable tasks (such as Automation, Off-Peak that could still run) point out at their original error locations that they cannot continue, following Todo 81's scenario-scoped prompting range.

### 2. Auxiliary Requests Independently and Explicitly Choose a Tier

An auxiliary request is not fixing or completing Model Selection; it explicitly constructs temporary request parameters within one call:

```text
auxiliary calls
  |
  +-- Title
  +-- Memory / Recall
  +-- Connectivity Test
  +-- Goal Completion Verification
  +-- other requests explicitly marked as sidecar
  |
  `--> reasoning = optionSpecs.reasoningLevel.values[0]
      maxOutputTokens = the budget explicitly capped by the caller
```

- Auxiliary calls must not write back to Composer, Session or the persisted Selection.
- The lowest-tier policy only appears when an auxiliary call constructs its parameters; it must not sink down into a Model Selection default.
- Ordinary Goal main execution and Goal continuation are not low-cost auxiliary requests and keep using the current full Model Selection; only Goal Completion Verification uses the auxiliary policy.
- The connection test keeps explicitly using the lowest tier, independent of the current Composer's reasoning state.

## Implementation Scope (closed out by Todo 88; acceptance requirements kept)

1. Restore the shared construction entry and its call sites for taking the highest Reasoning tier on active user model selection, adding tests distinguishing it from history-restore leave-empty; do not sink the fill-down to the execution layer.
2. Ensure all ordinary Selections require a valid Reasoning before entering execution; forbid ModelFactory or other lower layers from silently filling a tier.
3. Keep and unify the recovery semantics of "whole Selection cleared when Provider/Model invalid; only Reasoning cleared when Reasoning invalid".
4. Check Composer, Session restore, Model Selection View, Automation, Off-Peak, Subagent, Bot, Repo Wiki and other consumers, preventing each from re-guessing or completing Reasoning on its own.
5. Pin down the call sites and test boundaries of auxiliary requests, especially confirming Goal main execution does not accidentally go through `auxiliaryModelOptions` and only Goal Completion Verification uses the lowest tier.
6. Clean up naming, comments, docs and tests related to the old "highest-tier default fill" rule, avoiding keeping bridge logic.

## Acceptance Criteria

- After the user actively selects a new model, the default tier is that model's current highest tier; when persisted/history restore or existing-selection validation finds missing or invalid Reasoning it stays empty, with no automatic downgrade or upgrade.
- When Provider/Model is invalid the whole Selection is empty; when only Reasoning is invalid the model identity is still kept.
- Composer can recognize empty Reasoning and ask the user to re-select, but does not show an unfixable generalized migration notice.
- Automation, continuable Off-Peak and similar tasks do not run with an empty Selection and give an understandable error at the original task location.
- Ordinary Goal setup and Goal continuation use the current full Selection; Goal Completion Verification uses the lowest Reasoning and its own output budget.
- Title, Memory, Connectivity and other auxiliary requests still explicitly pass the lowest tier and modify no persisted Selection.
- Targeted tests covering creation, persisted restore, Registry changes, Composer, Goal, Automation and the connection test pass, with full typecheck, lint and existing E2E regression passing.

## Implementation Record (2026-09-05)

The following is the historical record of the original implementation and does not represent current behavior. `a43049c265d` once removed the highest-tier fill on active model selection; that behavior has been corrected by Todo 88 R11 per the 2026-09-07 new ruling, and the closure basis is the later acceptance, not the old test results below.

- Ordinary Selection normalization changed to `normalizeModelSelection`: Provider/Model identity kept, Reasoning cleared when missing or invalid; the Registry order fallback and the automatic highest-tier pick were removed.
- Composer, Repo Wiki, Session Facade and Registry selection entries no longer auto-materialize the highest Reasoning; a model switch may save the model identity first, and Reasoning must then be explicitly selected before execution.
- `resolveRegistryThoughtLevel` no longer falls back to the highest tier on missing or illegal values; `setModel` only allows staging a missing Reasoning at the UI selection boundary, without loosening the execution validation of the formal Runtime/ModelFactory.
- The lowest-tier policy of `auxiliaryModelOptions` is kept; Goal main execution and continuation unchanged, Goal Completion Verification keeps using the auxiliary policy.
- Targeted tests passed: Provider 7 tests, Bootstrap 35 tests, UI 36 tests, Core 84 tests; `pnpm typecheck` and `pnpm lint` passed (lint keeps the workspace's pre-existing warnings, no errors).

## Follow-up Fixes and Closeout (2026-09-08 Status Sync)

- [Todo 88's R11](todo-88-provider-audit-regression-repair.md) has connected the active model selection of Composer, scheduled tasks, idle tasks, Subagent and Wiki to the shared highest-tier construction, and completed Bot's two `/model` entries. History restore with a missing tier still stays empty, with no fill in ModelFactory.
- Existing evidence: selection config/Facade/Composer 33 passed; Bot service 93/93; Pro `desktop-e2e-20260907-163541-147` 3/3, plus I20 actual sub-request verification. This only syncs already-recorded results; no tests were rerun this time.
- Limits such as full desktop/mobile runs not executed follow Todo 88. Follow-up migration de-env-ification, original-intent protection and the special audit of old fields are taken over by Todo 96/97, and the highest-tier feature is not re-listed as unimplemented.

## Non-Goals

- Not redesigning the Provider Config layering or the Personal Provider Instance structure; related content is owned by Todo 76.
- Not changing Goal's product semantics, queue semantics or completion-verification flow, only closing out its model-tier ownership.
- Not writing the auxiliary calls' lowest tier into Model Config's `default` field.
