# Task List Permission Pill Style

## Background

The plain TaskList renders the "等待确认" ("awaiting confirmation") state with the `Badge` component, a `rounded-full` pill by default. The grouped task row renders the same state with a hand-written `span rounded-sm`, making the same task state visually inconsistent across list views.

## Goals

- The grouped task row's "等待确认" ("awaiting confirmation") reuses the `Badge` component.
- Keep the success color semantics and hover-hide behavior unchanged.
- Do not change task selection, drag, archive or permission state judgment logic.

## Compatibility constraints

- The desktop sidebar, the global grouped task view, and light/dark themes use a consistent pill style.
- Only the UI label appearance changes; the Spark session / task realtime message flow does not.
