# Bash Background Parity Plan Superseded

This initial plan is superseded by a new refactor plan:

- `docs/superpowers/plans/2026-07-01-bash-background-refactor.md`

Final direction:

- Bash timeout auto-background is Bash's own execution path.
- Explicit `run_in_background: true` and timeout auto-background reuse the existing background completion / notification / runtime command queue.
- The public execution contract keeps only the existing `run`, `start`, `getBackgroundTask`, `cancelBackgroundTask` boundaries.
- No new manual background operation entry, control tool, UI 2-second hint or second wake/notification mechanism.
