# Conversation Turn View Model

## Background

The chat area can no longer press real messages, user commands, runtime-only inputs and timeline lifecycle all into the same
`ChatMessage[]` fact stream. The UI needs to normalize by turn transaction first, then generate render rows.

## Domain Model

A `Conversation` consists of multiple `Turn`s. A turn is one conversation transaction accepted by the main session and entered into the CLI/runtime,
not a single user message or assistant message, and not the Nth
group of messages in a UI array.

The authoritative identity of a turn is the `turnId` produced by the CLI/runtime. The display `turnOrdinal` / the historical compatibility field
`turnIndex` can only express "which round" and cannot be a mutation target, timeline anchor or recovery fact source in the new protocol.
Capabilities needing a stable identity, such as fork, edit, rewind, file summary and timeline placement, should prefer
`messageId`, `turnId`, `anchorTurnId` or `anchorMessageId`.

```ts
interface ConversationView {
  turns: TurnView[];
  rows: ConversationRenderRow[];
  lineageEvents: ConversationLineageEvent[];
}

interface TurnView {
  turnId: string;
  ordinal: number; // display only
  origin:
    | "user_prompt"
    | "queue_drain"
    | "turn_steer"
    | "goal_continuation"
    | "background_result"
    | "manual_compact";
  status: "running" | "settling" | "completed" | "interrupted" | "failed";
  visibleInputs: ConversationInput[];
  // Within one product turn, the original input and each accepted steer drain each start a visual work segment
  // (multiple steers drained in the same batch share one segment). The boundary is decided by the CLI, and the UI splits by triggerEntityId (the stable entity ID of a guided user).
  // This is not a turn boundary; command target and fork/retry still anchor the final body of the product turn.
  workSegments: TurnWorkSegmentView[];
  modelOnlyInputs: RuntimeInput[];
  workLog: WorkLogItem[];
  assistantOutput?: AssistantOutput;
  postTurnEvents: PostTurnEvent[];
  actionTargets: TurnActionTargets;
}

interface TurnWorkSegmentView {
  segmentId: string;
  triggerEntityId?: string;
  startedAt: number;
  endedAt?: number;
  activeMs?: number;
}
```

`status=settling` means the main assistant output has completed, but this turn's completion-blocking post work has not
converged, such as the goal verifier, goal continuation precondition or other foreground active work. The UI should no longer show the
assistant as outputting, but the session may still have `sessionEnded=false`, and whether the stop button is available is still
decided by the session control projection.

```text
turn t1
|-- visibleInputs[]
|-- assistantOutput completed
`-- postTurnEvents[]
    `-- goal verify running

session control:
  sessionEnded = false
  canStop = true
  stopTargetKind = goalVerifier
```

## Row Projection

When rendering a conversation, the UI should consume `rows[]` instead of directly grouping a flat `ChatMessage[]` by role + array position.
`rows[]` is the product render row index: it can reference a transcript message, timeline event, workLog item or lineage event,
but it is not itself a provider message.

```ts
type ConversationRowPlacement =
  | "inside_turn_input"
  | "inside_turn_assistant"
  | "inside_turn_worklog"
  | "after_turn"
  | "session_lineage";

interface ConversationRenderRow {
  rowId: string;
  turnId?: string;
  placement: ConversationRowPlacement;
  kind:
    | "input"
    | "assistant_output"
    | "tool"
    | "compact"
    | "goal_verification"
    | "fork"
    | "model_change"
    | "background_result";
  messageIds?: string[];
  timelineEventId?: string;
  workItemId?: string;
  anchorMessageId?: string;
  order: number;
}
```

Example:

```text
ConversationView
|-- turns
|   |-- t1 origin=user_prompt
|   `-- t2 origin=background_result
|
`-- rows
    |-- row:t1:input:user-msg-1             inside_turn_input
    |-- row:t1:assistant:assistant-msg-2    inside_turn_assistant
    |-- row:t1:compact:compact-op-1         inside_turn_worklog
    |-- row:t1:goal:target-a:1              after_turn
    |-- row:t2:input:bg-result-1            inside_turn_input
    `-- row:t2:assistant:assistant-msg-9    inside_turn_assistant
```

New data does not allow the UI to decide row attribution by "the latest assistant", "the latest user" or "`Math.floor(index / 2)`". When old data lacks an
anchor, the compatibility layer may generate fallback rows, but a fallback must be marked as compatibility recovery and cannot be a fact of the new protocol.

## User Input Rules

Every command a user explicitly submits is a conversation event. A command's state side effect cannot replace the user input itself.

- First `/goal <objective>`: land a visible user query and set the goal.
- Replace `/goal <objective>`: likewise land a visible user query and update the goal.
- Queued `/goal <objective>`: kept as a queue item; when actually consumed, land a visible user query and update the goal.
- goal continuation reminder: belongs to the runtime `modelOnlyInputs` and must not render as a user bubble.
- turn steering accepted: belongs to the current turn's `visibleInputs` and shows as a user supplement of the current turn.
- Each turn steering accepted also starts a new visual work segment; the previous segment converges at the injection boundary, but both segments still share the same `turnId` / `productTurnId`. Multiple guides drained in the same batch share the segment started by the first one, producing no empty segment without work content; when there is a model step between two guides, the later guide starts a new segment even if that step has no visible rows.
- turn steering rejected or fallback queue: belongs to a future turn's pending input and is not written into the current turn early.
- A background result returning to the main session: belongs to a new `origin=background_result` turn; on the provider side it may appear as
  `role=user`, but the product layer must keep `humanAuthored=false` and the background source, and does not open ordinary user edit semantics.

## Timeline Classification

timeline is not a parent node of business data, and must not masquerade as an ordinary assistant message. It is the positioning information of a render row and
a product lifecycle event. Each timeline row must declare a stable identity, fold policy, placement and anchor.

```ts
type TimelineFoldPolicy = "worklog" | "never";

interface TimelineRenderRow {
  key: string;
  timelineEventId: string;
  placement: "inside_turn_worklog" | "after_turn" | "session_lineage";
  foldPolicy: TimelineFoldPolicy;
  anchor:
    | { type: "inside_turn"; turnId: string }
    | { type: "after_turn"; turnId: string; assistantMessageId?: string }
    | { type: "after_message"; messageId: string }
    | { type: "session_start" };
}
```

| Timeline | placement | foldPolicy | Note |
| --- | --- | --- | --- |
| context compact | `inside_turn_worklog` | `worklog` or visible while running | assistant worklog, does not split a turn |
| goal verification | `after_turn` | `never` | post-turn referee event of the verified turn |
| session fork | `session_lineage` | `never` | conversation lineage event, not part of the assistant worklog |
| model change | `session_lineage` or `after_turn` | `never` | depends on whether it anchors a turn; new data must have explicit placement |

### Compact

Context compaction is an intermediate process of the assistant turn and belongs to `workLog`:

- An auto compact completed can be folded by "worked xxx".
- A running / retrying compact must stay visible, so the user can see the current state.
- The stable identity of a compact row prefers `operationId`; local optimistic and agent lifecycle use
  `inputId` / `operationId` merged.

### Goal Verify

goal verify is a referee event after the assistant output and belongs to `postTurnEvents`:

- It must appear after the verified assistant output.
- It must not enter the "worked xxx" fold.
- The UI row key must be `goal:${targetId}:iteration:${goalIteration}`.
- `verificationId` is the verifier attempt id, usable only for the attempts detail, not as a row key.
- started / completed / failed / cancelled of the same `targetId + goalIteration` must update the same row.
- When the verifier explicitly returns `passed: false`, show it as not passed; a verifier JSON parse failure is a referee-chain fault,
  defaulting fail-open to `passed: true`, but the reason must keep the format error reason for troubleshooting.

### Fork

fork is a conversation lineage event and is not part of the assistant worklog:

- It must not be folded by "worked xxx".
- With a `targetMessageId` it can jump back to the parent session source message.
- Old data with only a `parentSessionId` can only restore a non-jumpable fallback row.

## History Recovery

New data should provide a strong anchor:

- message: `turnId`, or explicitly attributable to a `turnId` by the projection
- timeline: `timelineEventId`, `anchorTurnId`, optional `anchorMessageId`
- goal verify: `anchorTurnId`, optional `anchorAssistantMessageId`
- fork: `targetMessageId`, optional current-session `anchorTurnId`

When old data has no anchor, the UI may use time and the latest assistant as a fallback, but the fallback is only for compatibility with old history,
not a fact source for new data.

## Strong Invariants

- `turnId` is the CLI/runtime authoritative identity; `turnIndex` / `ordinal` are display-only.
- A history target in the new protocol prefers `messageId` or `turnId`; fall back to `turnIndex` only for old-data compatibility.
- timeline placement must come from the projection; the UI is forbidden to infer timeline position from an array index or the latest message.
- A row can have only one explicit placement; started/completed/failed/cancelled updates of the same timeline identity must land on the same row.
- background work does not block the current turn completion; a background result returning to main starts a new foreground turn.

## Multi-Device Boundary

This model does not change task realtime ownership:

- Desktop still uses `desktop-continuous` direct realtime.
- Phone Web remote still uses `web-remote-replayable` snapshot / gap recovery.
- The relay and main process do not own session, stream, queue, snapshot or timeline business state.
