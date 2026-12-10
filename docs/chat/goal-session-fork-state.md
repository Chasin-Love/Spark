# Goal Session Fork State

## Background

Forking a goal session is not a pure transcript copy. A running goal is expressed by four kinds of persistent state together:

- `session_target`: the goal body, state, budget and cumulative stats.
- model-only `goal-continuation` user message: the boundary input for the model to continue the next goal round.
- assistant message: the visible output of each goal round.
- `target_completion_verification` session entry: verifier lifecycle, iteration, anchor assistant and verification result.

If fork only copies messages and then re-runs `setTarget`, the child gets a new `targetId` and an empty verifier timeline. After the UI filters model-only continuations, multiple assistants look like the same goal iteration and get merged into one assistant by the history projection.

## Semantics

- Forking a goal session must copy the goal state before the fork point, not create a fresh empty goal.
- The child's target identity must align with the copied continuation/verifier metadata.
- Only copy verifier entries whose anchor assistant already entered the child transcript; verifier entries after the fork point must not enter the child.
- A copied verifier entry's `anchorAssistantMessageId` must be rewritten to the child message id.
- The child's goal completion state is derived from the copied verifier results: only a latest copied verifier passed may be `complete`; the child must not be marked complete just because the parent later completes.
- Fork does not copy the parent queue and does not auto-start a new model turn.

## Implementation Constraints

- Fork state copying should happen in the agent core's fork path, because only there are both the transcript cut and the parent-to-child message id map available.
- The bootstrap/protocol layer must not overwrite the child target with `setTarget` after the core fork; `setTarget` semantics create/replace a goal and do not fit a fork state branch.
- Active goal run fields must not be copied to the child, so the child does not inherit the parent's running `activeInputId` / timer.
