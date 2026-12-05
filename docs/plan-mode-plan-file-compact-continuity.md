# Plan Mode Plan File Compact Continuity

## Background

Spark's current `ExitPlanMode` still carries the full plan in the tool input's `plan` field. If compact triggers soon after `ExitPlanMode` is approved, the summary may not keep the full plan, and after compact/resume the model cannot reliably get the approved plan back.

## Goal

Once approved, `ExitPlanMode.plan` must be written synchronously to a deterministic plan file under the workspace root. After a successful compact, the runtime must persist that plan file's path and full content into the post-compact history as a `plan_file_reference` model-only reminder.

## Path contract

The plan file path is:

```text
${workspaceRoot}/.spark/plans/plan-${sanitizedSessionId}.md
```

`workspaceRoot` is the workspace root path; do not use `workingDirectory`, which a Bash `cd` can change. `sanitizedSessionId` keeps only `A-Z`, `a-z`, `0-9`, `.`, `_`, `-`; other characters are replaced with `-`, and leading/trailing `-` are stripped.

## Write contract

`ExitPlanMode` writes the plan file after the user approves and the final input returned by the permission broker is applied. The written content must be the final `plan` raw string, with no trimming, newline padding or other normalization; an empty plan is only used for input validation. Writing uses `FileSystemPort.writeTextFile()` with arguments including `createParents: true`, `atomic: true`, `encoding: "utf8"`. A write failure only affects later compact continuity and does not block the user-approved exit from plan mode.

## Compact contract

After a successful compact, if the deterministic plan file exists and is non-empty, the runtime appends a model-only reminder with source `plan_file_reference` to `postCompactReminderEntries`, in this content format:

```text
A plan file exists from plan mode at: ${planFilePath}

Plan contents:

${planContent}

If this plan is relevant to the current work and not already complete, continue working on it.
```

This reminder is placed before the generic read-state reminders and is persisted together with the compact summary via the existing `persistCompactSummary()`; if any persistence step fails, the existing compact persistence rollback applies.

## Non-goals

- Does not change the provider-visible `ExitPlanMode` input schema.
- Does not implement runtime-injected `plan` / `planFilePath`.
- Does not change the `ExitPlanMode` output shape.
- Adds no UI display.
- Does not add the plan file to the generic read-state reminder.
- Does not handle recovery after the user manually deletes `.spark/plans`.
- Does not implement default plan file retention cleanup within this compact continuity change; if implemented later, it should be driven by a retention period config and clean expired `.md` under the default plans directory, not immediate deletion at `ExitPlanMode`, compact or session end.
