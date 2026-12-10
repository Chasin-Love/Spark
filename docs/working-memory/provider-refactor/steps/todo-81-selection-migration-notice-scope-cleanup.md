# Todo 81: model selection migration notice scoped down per scenario

> Status: completed
>
> Date: 2026-09-04

## Background

When a model or Reasoning selection goes stale, different features behave differently afterward. The plain Composer no longer needs to expose historical selection migration failures to the user; an already-finished idle task will never run again, and continuing to show "needs repair" only creates a sense of anomaly. Idle tasks that may still run and scheduled tasks must keep the notice and protection, so a wrong selection is not silently used later.

## Goal

```text
plain Composer
  selection stale  -> left empty, no migration notice popped

finished idle task
  selection stale  -> no repair-required shown, normal final state kept

not-yet-run / paused / still-resumable idle task
  selection stale  -> notice kept, wrong scheduling blocked

scheduled task
  selection stale  -> notice kept, re-selection required
```

## Implementation scope

- Complete Todo 81's actual Composer scoping: when the model is stale, leave it empty; when Reasoning is stale, keep the model and clear Reasoning; no migration-failure toast, dialog or banner is shown.
- Adjust the stale-state display of idle tasks: the `modelSelectionIssue` notice is kept only for tasks that may still run; completed, failed and canceled historical tasks no longer show it.
- Keep the scheduling protection for not-yet-run idle tasks; hiding the notice must not silently execute an invalid model.
- Keep the scheduled tasks' existing stale notice, save protection and execution protection.
- Clean up redundant branches and tests serving only the Composer or finished-idle-task notices; do not delete the normal operation error feedback of Wiki, Bot, Subagent, title, Goal or Git.
- Do not change the Provider/Model identity migration rules, do not add another set of selection state, and do not turn Wiki's explicit-selection-unavailable notice into Composer semantics.

## Acceptance

- After the Composer's model or Reasoning selection goes stale, no migration-repair notice pops up, and sending works normally after picking a valid config again.
- Completed, failed and canceled historical idle tasks display in their original final states and no longer show the model selection repair error.
- Not-yet-run, paused or still-resumable idle tasks still show the stale notice and are not scheduled.
- Scheduled tasks still show the stale notice, and saving or executing continues only after a valid model is picked again.
- The existing real execution error feedback of Wiki, Bot, Subagent, title, Goal and Git is unchanged.
- Add or update targeted tests for Composer, idle tasks and scheduled tasks, and confirm no stale selection is masked by loosened assertions.

## Relationship with existing Todos

- This Todo has absorbed the earlier Composer draft's scope and no longer keeps a separate Composer to-do item.
- Todo 70 owns Session legacy data reading, the empty-state restore after a stale selection, and not blocking history opening; this Todo owns those results no longer showing a migration-repair notice in the Composer.
- Todo 72 owns legacy Provider/Model identity migration and the safety boundary of task selection; this Todo owns the notice difference between an idle task's final and runnable states, without changing migration rules.

## Implementation record (2026-09-04)

- Added `shouldShowOffPeakModelSelectionIssue`; only queued, paused and running tasks, the three kinds that may still execute, show "model configuration needs updating".
- completed, failed and cancelled final-state tasks keep their original records and final-state copy, but no longer show the repair-required notice that would mislead users.
- The list card and edit page share the same judgment, and the scheduling layer's blocking of invalid Selections is unchanged.
- Targeted tests passed: 3 files, 39 tests passed; then `pnpm typecheck` and `pnpm lint` passed (0 errors).
