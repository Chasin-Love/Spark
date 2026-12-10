# Agent Step Message Scope E2E Design

> Status (2026-07-15): the fix is implemented, and this doc is kept as a historical E2E design record. The original formal E2E moved with the V4 test migration
> into `manual-review/pending`; current automated coverage facts follow
> `docs/testing/conversation-session-e2e-coverage-matrix.md`.

## Feature Summary

| Field | Value |
| --- | --- |
| Change | Fix `message_completion` wrongly accumulating the whole session history, and lock the message scope with a failure-reproducing E2E |
| User-visible surfaces | No new UI behavior; verify the `agent_trace` payload of `/report` |
| Existing docs | `docs/monitoring/business-monitoring.md`、`docs/monitoring/performance-telemetry-catalog.md`、`docs/conversation-session-case-catalog.md` |
| Existing code owners | `packages/ui/src/lib/messageTelemetry.ts`、`packages/ui/src/hooks/useForgeChat.ts`、`packages/ui/src/hooks/taskStreamEventHandlers.ts` |
| Out of scope | queue/stop, cross-session, phone replayable recovery protocol, real telemetry server receipt |

## Clarification Log

| Round | Question | User answer | Boundary fixed | Follow-up needed |
| --- | --- | --- | --- | --- |
| 1 | Cover the history accumulation issue (A), or also the active tool step not closed (A+B) | A | Verify only the message scope of `agent_step_cnt` | no |
| 2 | Use log reconciliation, a preload mock, or an endpoint rewrite | Log reconciliation | Reconcile preferably from local observable evidence, not depending on the external telemetry server | no |
| 3 | The production renderer disables local logs, so the originally planned payload cannot be read | Use the call history of the Electron `net.fetch` mock as equivalent and stronger local evidence | Reconcile the actual HTTP transport input of the main process, without re-enabling production logs for the test | no |

## Boundary Decisions

| Boundary | Decision | Includes | Excludes / prunes | Source |
| --- | --- | --- | --- | --- |
| Client chain | `desktop-continuous` | Normal session stream of the desktop renderer | `web-remote-replayable`, snapshot/gap recovery | user |
| Conversation shape | Two consecutive turns in the same session | The second turn must see the first turn history | Cross-session, fork/edit/compact | user |
| Step shape | One ordinary generation step per turn | Deterministic plain-text replay | reasoning, tool call, permission/elicitation | design |
| Reconciliation key | `talkId + messageId` | The same completion and its per-step events | Aggregating by talkId only | monitoring spec |
| Evidence | Parameters of the Electron main process telemetry fetch call | `agent_step`, `message_completion` in the final HTTP body | Result persisted by the external telemetry server | code constraint + user-approved local reconciliation |

## Domain Scope

| Domain | Include? | Why it can change behavior | Primary sources |
| --- | --- | --- | --- |
| Conversation/session behavior | yes | Must prove the two turns belong to the same session and both complete | conversation catalog/workflow |
| Monitoring/telemetry | yes | The field under test and the per-event reconciliation both belong to `/report agent_trace` | monitoring specs |
| Provider replay | yes | The two turns need deterministic, tool-free plain-text responses | E2E fixture workflow |
| Mobile remote/replayable | no | The message scope defect reproduces without the recovery chain | user pruning |

## Concept Map And State Owners

| Concept | State owner | Evidence |
| --- | --- | --- |
| Current prompt telemetry | UI `activePromptTelemetryByTask` | `messageId` of the completion |
| agent step lifecycle | UI `agentStepTelemetryByTask` | `agent_step` payload of the same `talkId + messageId` |
| session message history | Agent runtime/session + UI projection | The first turn is complete before the second is sent; same `talkId` |
| telemetry transport input | renderer `reportAppTelemetryEvent` → main `createDesktopTelemetryFetch(net)` | Final request body in the Electron `net.fetch` mock calls |
| E2E observation boundary | WDIO Electron service | `browser.electron.mock("net", "fetch")` call history |

## Production Fix Design

`message_completion` and each `agent_step` must share the same active prompt lifecycle:

1. When `activatePromptTelemetry()` activates a user message, it initializes this turn's step aggregation and the loop numbering from `1`:
   `loop_index`.
2. Each step accumulates only once, when `finalizeAgentStep()` closes it; therefore
   `agent_step_cnt` equals the number of `agent_step`s actually reported for the current `message_id`.
3. A closed `tool_call` step also accumulates `tool_call_total`; a failed or timed-out tool accumulates
   `tool_call_failed`, and the first tool error of this turn is kept as the completion failure fallback.
4. `finalizePromptTelemetry()` reads only the aggregates in the active prompt, and no longer scans
   the whole session `taskMessages`.
5. Delete `FinalizePromptTelemetryInput.taskMessages` and the two history scanning helpers; callers
   no longer read the message store for completion counting.

The above state is held by `PromptTelemetryState`, and `AgentStepTelemetryState` continues to be responsible only for the active step
and `loop_index`. Counting happens at the unified step close exit, so the completion aggregate and the actual per-step
events share one source, avoiding inferring the streaming lifecycle back from the final message projection.

### Counting Invariants

- For any `talk_id + message_id`, `agent_step_cnt` equals the number of `agent_step`s actually produced.
- The `loop_index` of the same message increases continuously from `1`; after a new prompt is activated it restarts from `1`.
- `tool_call_total` equals the number of terminal steps with `step_type=tool_call` in the current message.
- `tool_call_failed` equals the number of those with `status=fail/timeout`.
- No step or tool of a previous message may enter the completion of a later turn.

### Compatibility Boundary

- This fix only changes the UI telemetry aggregation source, and does not modify stream, snapshot, queue, owner,
  relay, host or protocol.
- desktop continuous and web remote replayable both aggregate by their own activated prompt; the
  replayable recovery semantics are not spread into the desktop main chain.
- Out-of-order tool events still follow the existing fallback step and permission waiting attribution; counting happens only when that
  fallback step finally closes.

## Candidate Combinations And Pruning

| Candidate ID | State | Event | Expected effect | Status | Reason |
| --- | --- | --- | --- | --- | --- |
| R01 | Same desktop session, first turn complete | Second turn plain text completes | The second turn `agent_step_cnt` equals the actual step count 1 of the same message | accepted | Minimal stable production defect reproduction |
| R02 | Same session, second turn contains tools | Second turn completes | Full reconciliation of tool/reasoning/generation | pruned | Belongs to later step type coverage, not the minimal boundary of this A |
| R03 | Two different sessions each send one turn | Both turns complete | Each session counts independently | pruned | Does not go through the history accumulation condition |
| R04 | Send after phone replayable restores history | Second turn completes | The recovery chain still counts by message | ignored | High-risk cross-client semantics planned separately |
| R05 | stop/error while running | completion closes | Reconcile the interrupted step with completion | ignored | fault/terminal lifecycle planned separately |

## Accepted Case

### R01: In the same session the second turn agent steps are isolated by message

Setup:

1. Use `prepareConversationE2E()` to start the isolated desktop app.
2. Two prompts with stable `E2E_AGENT_STEP_MESSAGE_SCOPE_*` markers each match the case-local fixture.
3. The fixture returns only one plain-text content block per turn, so each turn deterministically produces one `generation` step.

Action:

1. Send the first turn and wait for `idle`.
2. Send the second turn and wait for `idle`.
3. Before sending, mock Electron `net.fetch` and return a success response; after completion parse the request body of the telemetry endpoint from the mock call history.

Assertions:

1. The first and second turn completions have the same `talkId` and different `messageId`.
2. The second turn has exactly one `agent_step` of the same `talkId + messageId`, with type `generation`, `loop_index=1`.
3. The second turn `message_completion.agent_step_cnt` must be `"1"`.
4. Under the current defect item 3 gets `"2"`, and the test fails with an explicit count mismatch.

Evidence layers:

- UI/session: both turns return to `idle`, and the second turn reuses the first turn session.
- Provider: both stable markers hit the case-local replay.
- Telemetry/transport: reconcile per-step and completion in the final HTTP body by `talk_id + message_id`.

## E2E Handoff Notes

- Spec：`packages/desktop/test/e2e/conversation-session/presentation/conversation-session-agent-step-message-scope.test.ts`
- Provider fixture：`packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-agent-step-message-scope.json`
- Timing：`fast-text`
- Request classification: both marker requests are `main`
- Synthetic: yes; the stable plain-text response fixes the step count per turn, and the manifest must record `syntheticReason`
- File-system fixture: none
- Promotion: promoted to a formal case based on manual review; status after the fix is `covered`
- Verification：GREEN artifact `desktop-e2e-20260703-090147-683`
- Docker: the formal case has passed local isolated replay; Docker preset admission still follows the independent admission flow
- Review risk: telemetry reporting is asynchronous, so the test must poll the mock calls and must not rely on a fixed sleep; the mock only replaces Electron `net.fetch`, and provider replay is handled by the agent's independent HTTP chain
