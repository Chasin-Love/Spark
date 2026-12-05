# Goal Manual Review Case Coverage

## Background

Goal-related e2e already covers some automated assertions, but several state combinations still lack an auto-runnable manual-acceptance entry. The current need is not to turn all these combinations into hard-assertion e2e, but first to let the cases run automatically to an observable state and land UI, queue, network and runtime evidence in artifacts for item-by-item manual acceptance.

## Scope

This round fills in the manual-review cases on non-error paths:

- Setting a goal when completed with no goal: observe the UI target, network requests, runtime state and persistence clues.
- Updating the goal when completed with an existing goal: observe whether the target replacement keeps only the current target.
- Sending `/goal` while running with no goal / an existing goal: observe queue-only, no immediate request, and the target updating when later consumed.
- goal continuation stopped: observe the completed/interrupted semantics, no paused, the queue kept and not auto-consumed by default.
- goal verification stage: observe that the UI shows no standalone validating forbidden state, and collect the compact/fork/edit control states.
- Multiple goals, plain text and `/compact` mixed in the queue: observe order, goal kind, edit, delete, reorder and "guide now" consumption.
- manual / auto compact combined with a queued goal: observe the current state on success, stop and failure-not-triggered; the failure path is not forced through assertions.
- fork/edit/session switch combinations: observe controls disabled while the goal runs, controls restored after completion, target semantics after editing an old query, and goal/queue/model not crossing over after a session switch.

Error paths are explicitly not covered this round: 429, 503, SSE interruption, sidecar failure, network loss, full disk.

## Implementation strategy

- Extend `packages/desktop/test/e2e/conversation-session/manual-review/pending/conversation-session-goal-run-cases.test.ts`.
- Keep the `SPARK_E2E_MANUAL_REVIEW=1` and capture mode entries, continuing to generate each step's screenshot, chat root, queue, messages, tool blocks and network summary.
- For unstable scenarios or ones needing real failure injection, use an "observe but do not fail" policy: wait a short window, and if the target state is not observed, write the unobserved state into the artifact and let the case continue.
- Enhance the manual review summary's request digest to show whether recent model requests contain `/goal`, the goal marker and the compact sentinel, helping manual judgment of whether the protocol layer passes `/goal` through as a plain user message.

## Acceptance method

After running the manual-review spec, manually inspect `manual-review/goal-run-cases/<case>/summary.md`:

- Whether `chat.targetObjective` / `chat.targetStatus` matches the current case.
- Whether the `queue`'s `kind` and order match expectations.
- Whether the goal requests in `network.recentModelRequests` match protocol expectations.
- Whether `messages` hides the goal continuation/system reminder.
- Whether the control states, store snapshot and compact marker in `details` match the product definition.
