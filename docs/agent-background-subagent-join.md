# Background Agent Join - historical note

This document records the old interim plan from around 2026-06: converging the background subagent back into "wait and join within the current main turn" behavior.

That plan is deprecated and is no longer an implementation goal. The new execution plan lives at:

- `apps/spark-cli/docs/design/v2/tool/07-subagent-background-plan.md`

## Why it was deprecated

- The current goal is not to make the main turn wait for the background subagent to finish before ending, but to let the main turn end normally first.
- When the background local_agent finishes, it should wake the main agent automatically through `<task-notification>` to continue handling the result.
- The old plan explicitly ruled out idle wake, the opposite of the current goal.
- Continuing to follow the old plan would mask real lifecycle problems such as fake running / fake notified.

## Current constraints

- The `Agent` / profile-backed subagent system continues to be reused.
- If a fix within the existing system needs patches everywhere or several state machines to maintain, upgrading to a full refactor is allowed; but the trigger reasons, replacement boundaries and regression tests must be written down first.
- No new manual background agent management entry point.
- No automatic commits.
