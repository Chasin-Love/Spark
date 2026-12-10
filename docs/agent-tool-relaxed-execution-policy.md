# Agent tool relaxed execution policy

## Background

The 2026-06-29 log investigation showed that the first-layer cause of consecutive subagent failures was not same-type `Agent` tool calls being rejected, but:

- `TodoWriteInputSchema` rejecting multiple `in_progress` todos at the schema layer, causing `TodoWrite` to fail;
- after an earlier non-`concurrentSafe` tool failed, `executeToolSchedule` produced skipped results for the later scheduling groups and stopped executing.

Both policies cut off the follow-up tool calls the model had produced in one go. To let the agent keep executing the follow-up tool calls the model already scheduled, this change relaxes these two local policies.

## Behavior

- `TodoWrite` no longer hard-rejects multiple `in_progress` todos at the runtime schema layer. `summary.inProgress` keeps counting the real number.
- `TodoWrite`'s provider-visible description stays as-is; the model is not actively prompted to write multiple `in_progress`.
- Tool scheduling executes in the existing `parallelGroups` order. After an ordinary failure in one group, later groups are no longer automatically skipped; whether a later tool can run is still decided by its own permission, cancellation signal, handler errors and scheduling group.
- `turnControl.stopTurnAfterResult` is an explicit turn boundary. When a tool result asks to stop the current turn, later scheduling groups do not run their real handlers, and cancellation results are generated to close the provider-visible tool call history.

## Non-goals

- No change to the todo storage structure, and no id-based task store is introduced.
- No extension of the UI/TUI summary display policy; if the interface currently highlights only one `in_progress`, this change does not alter that display semantics.
- The old policy code is not deleted. The old validation and skip branches are kept as comments for later comparison or rollback.

## Acceptance

- A `TodoWrite` with multiple `in_progress` can be written and read back successfully.
- In plan mode, when an earlier write tool is denied by permission, later read-only tools still execute and return their real results to the model.
