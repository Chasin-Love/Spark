# Subagent RespondToCoordinator

## Goal

After a regular subagent receives a coordinator message sent by main via `SendMessage`, it can use
`RespondToCoordinator` to deliver the reply to the parent runtime while continuing its original task.

## Product Contract

- `SendMessage` stays main-only.
- `RespondToCoordinator` stays child-only; the provider input has only `summary` and `message`.
- The child session, agent identity and parent route are bound by the runtime closure; the model cannot choose or override the target.
- The tool registers only when `taskType === "subagent_child"`, the coordinator port is configured and it is not
  disabled by the global `toolDisallowlist`; usage guidance appears only with the actual tool description.
- Success only means the response command has synchronously entered the parent runtime command queue; it does not mean the parent model
  has read, accepted or replied.
- While the parent is active, the first model step does not read runtime commands; only when the current turn enters a subsequent model step
  does the active loop read one command snapshot of `priority <= next` before compact and request prepare,
  merging the snapshot's `task-notification` / `subagent-message` with the current tool result.
- The active loop does not re-scan the queue before compact, MCP initialization or the provider request, and does not keep consuming commands
  newly enqueued while the snapshot is being processed. Replies that miss this snapshot are left to later model steps; if the current turn ends, the
  outer runtime command queue starts a model-only turn serially.
- Ordinary `prompt` and target continuations are not consumed by the active-loop snapshot and stay in the outer queue.
- The parent provider-visible carrier is the user-like `<subagent-message>`, with persistence source
  `subagent_message` and visibility `model-only`.
- The synthetic carrier is not shown as a top-level user message, does not participate in the session title, and does not enter
  `ReadSession` read results. The child tool lifecycle mirror remains available to compatibility consumers and diagnostics, but the parent V4
  ProductProjection does not materialize an ordinary child tool mirror into a `ToolCallRow`; the dedicated
  `RespondToCoordinator` card is shown only in the child session conversation, and the parent conversation keeps showing only the
  Agent/Task summary.
- The child final assistant text still represents the task's final result; `RespondToCoordinator` does not end the task.

## Persistence And Visibility

- Only when the response command is drained by the parent runtime is the full `<subagent-message>` carrier written to the parent
  model history and session store, containing the schema-validated, XML-escaped but not additionally semantically truncated
  `summary` and `message`. This way active/idle delivery, session hydrate and parent resume use the same model
  context; enqueue success itself still does not mean persistence.
- The synthetic user message source `subagent_message` here and the
  `SessionEventType.SubagentMessage` lifecycle/progress event are two separate structures. The latter is only for progress summaries; the former is
  the complete model input of the coordinator response, and must not be truncated into a summary based on historical progress-event constraints.
- `model-only` is a display and context-projection boundary, not a "not persisted" marker. The user-visible message projection, session
  title and `ReadSession` must filter this carrier; exports, diagnostics,
  privacy reviews and storage budgets that read the raw parent session store must treat it as possibly containing the full reply.
- Before compact, this carrier may enter the parent provider history; after compact, the model-only original message is not required to be
  kept verbatim in the compact tail, but its semantics may enter the compact summary. UI hiding must not be interpreted as the data having been deleted.
- The child's ordinary tool/model/turn transcript still lives only in the child session; this channel persists only the single reply the child explicitly
  sends via `RespondToCoordinator`, and does not copy the child's full transcript.

## Scheduling

`RespondToCoordinator` uses `concurrentSafe: true`. It can enter the same parallel group as `Read`, `Glob`, `Grep` and other
concurrent-safe tools; `Bash`, `Write`, `Edit` keep following the existing scheduler
safety rules. The model should emit the reply call first and continue emitting the next work tool call in the same assistant step.

The tool batch the child is currently executing is not interrupted by coordinator input; steer drain appends the
`Message from coordinator:` input after the batch ends and before the next child provider request. If the coordinator
input arrives while the child's current model step closes normally as text-only, that assistant is persisted first, then the coordinator input is appended with the
`user` role and the next provider request continues along the same active turn; only
terminal states that cannot continue the current turn, such as stop/cancel/interrupted, or an existing FIFO barrier preventing safe inline,
fall back to the ordinary future queue.

## Permission

- The tool keeps `readOnly: false`, `destructive: false`, `sideEffectScope: "session"`.
- Plan mode allows this non-destructive, approval-free session-local tool through the explicit `allowedInPlanMode` capability.
  control action。
- Global disallow, project deny and project ask keep taking effect before the Plan-mode capability.
- A session mutation must not be disguised as read-only.

## Result Semantics

- The success result uses queued wording, and reminds the child to continue the current task unless the coordinator explicitly changes or ends the goal.
- A synchronous enqueue failure returns a failed result; the failure wording likewise reminds the child to continue the current task.
- The tool does not register when the coordinator port is missing; a forced call returns a configuration error.
- Both the response command and the Agent completion notification that follows use `priority: "next"`.
  The two can appear in the same provider request or adjacent requests, but the response's first provider-visible
  position must be earlier than the completion notification.

## Failure Semantics

- Command enqueue is the only synchronous acknowledgement boundary.
- The child-dedicated card's summary body shows only the input `summary` and the failure state; it does not copy `message`, `responseId`,
  `error` or the raw result; the error reason of a real tool execution failure is shown only through the `ToolLayout` generic failure-state
  tooltip on hover/copy; a business `status: "failed"` does not fabricate error details or an expandable area.
- If parent persistence, the provider request or the process fails after enqueue, the completed child
  tool result is not retroactively modified.
- The active-loop snapshot is a best-effort turn boundary, not a delivery barrier for the provider request; a snapshot
  later-arriving `subagent-message` is not guaranteed to enter the current request and may be consumed by a later active request or the outer queue.
- P0 provides no durable retry, inbox/outbox, read receipt or process restart recovery.
- While a single long-running tool has not returned, the child model has no control and cannot invoke the reply tool immediately.

## Out Of Scope

- Full Agent Teams, teammate mailbox, team roster or sibling routing.
- Full child-side `SendMessage`.
- `replyTo`, message read receipts or a durable mailbox.
- Interrupting a single tool in execution.
- Changing the scheduler to force unsafe tools to run in parallel with the reply tool.
- Restoring or adding ordinary child tool rows inside the parent Agent card.
- Adding app-to-agent RPC, or changing desktop/mobile runtime ownership, workspace identity, remote
  session routing and the client command queue.

## Verification

- contracts: strict input/output schema, 20,000-character cap and routing field rejection.
- core：child-only tool surface、Plan-mode permission、active/idle/terminal-race command intake、
  max model concurrency 1, FIFO ordering, enqueue failure continuation and hydrate parity.
- shared: protocol source, model-only visibility, source-only fallback and title filtering.
- session context: `subagent_message` does not enter local relevant snippets.
- E2E `BG25`: `SendMessage -> RespondToCoordinator + continued work -> parent model-only wake ->
child completion`, while verifying child conversation observability, the parent session not materializing ordinary child tool rows
  and no top-level synthetic user bubble.
- E2E `O19`: under a real schema validation error, it is covered that the child card body shows only the input `summary`
  and "reply failed", shows no provider wrapper or raw error body, and the card is not expandable. The WDIO assertion that after hovering the failure state the
  generic tooltip shows the corresponding `context.errorText` has not been backfilled yet; the current coverage state stays
  `partial`.
