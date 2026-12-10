# Task Snapshot On-Demand Loading (Phase 1)

## Background

When mobile remote control first opens a historical task, `getTaskSnapshot` used to return the whole `messages`, causing noticeable first-screen waits with long histories (transfer, JSON parsing and rendering all affected).

## This Change

- `IForgeTaskService.getTaskSnapshot` supports an optional parameter: `messageLimit?: number`
- The server tail-trims `messages` when assembling the Spark task snapshot:
  - No `messageLimit`: keep the existing full behavior
  - `messageLimit <= 0`: return an empty message array
  - `messageLimit > 0`: return the most recent `messageLimit` messages

## Client Enablement Strategy (Phase 1)

- Enabled only in the Web remote control scenario: `messageLimit = 100`
- Desktop and non-remote scenarios do not pass the parameter by default; behavior unchanged

## Compatibility

- The new parameter is an optional field, not affecting existing callers
- Old callers keep working without changes

## Follow-up Suggestions

- Add a pagination API for historical messages (cursor/beforeId)
- Add a "load earlier messages" entry to the UI chat list
- Gradually switch desktop to on-demand loading (staged rollout)
