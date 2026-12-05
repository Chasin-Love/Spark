# Plan Mode E2E Coverage Plan

## Scope

Plan mode's end-to-end acceptance surface is the user action path and the provider-visible request body in a desktop-local `desktop-continuous` session; internal implementation structure is not an acceptance target. The current E2E uses a synthetic DeepSeek replay fixture to pin model tool calls, so whether a real model picks a tool does not leak into product semantics assertions.

## Existing Coverage

- `conversation-session-tool-cross-product.test.ts` already covers `EnterPlanMode` succeeding into a tool block, and the plain tool display boundary of `ExitPlanMode` failing fast outside plan mode.
- `conversation-session-plan-approval-feedback-user-message.test.ts` covers that after `ExitPlanMode` is rejected with custom feedback from the user, the feedback enters the next provider request as a real user message.
- `conversation-session-plan-file-compact-continuity.test.ts` covers that after `ExitPlanMode` approval, the plan text is written to `.spark/plans` and returns to the provider-visible context through `plan_file_reference` after a manual `/compact`.

## Added Coverage

`conversation-session-plan-mode-capabilities.test.ts` fills in two plan mode capability boundaries:

1. When `ExitPlanMode` is rejected by the user without feedback, the current turn must stop and must not keep sending provider requests with the `ExitPlanMode` tool_result; later plain user input stays in plan mode and carries the plan mode active reminder in the provider-visible context.
2. In plan mode, when one assistant reply calls a write tool and then a read-only tool, the write tool must be rejected with `mode.plan.nonReadOnly` without hitting disk, and the later read-only tool must still execute and return the real tool_result to the model.

## Out Of Scope

- Mobile `web-remote-replayable` snapshot/gap recovery is not inferred from this group.
- Approval delegation for `ExitPlanMode` triggered inside a sub-agent is not inferred from this group; it belongs to the later subagent human-in-the-loop delegate combination.
- Whether a plan file save failure blocks exiting plan mode is already covered by core unit tests; E2E only covers normal file continuity after user approval.
