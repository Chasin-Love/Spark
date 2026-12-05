# Background Subagent first-version implementation plan (historical)

> **Document status (2026-07-10)**: this document keeps the implementation boundary and evolution background of the first background subagent version,
> and is no longer the current complete behavior contract. The current implementation takes [Subagent Tool](./07-subagent.md) as the overview; the two-way message contract between main and child
> follows
> [Subagent RespondToCoordinator](../../../../../../docs/subagent-respond-to-coordinator.md).
> Statements in this document such as "the first version does not support `SendMessage`" describe only the original stage and must not override capabilities that landed later.

## Goal

On top of the existing synchronous one-shot `Agent(Explore)`, add the first background subagent version:

- The model can start a background `Explore` through `Agent({ run_in_background: true, ... })`.
- The `Agent` tool returns a background task reference immediately, without blocking the parent turn.
- The child agent keeps running in the same process, and its status, progress and final result are written to the session event store.
- After completion, failure or cancellation, it re-enters the parent session as a model-visible task notification.
- The first version does only background, with no user-visible `SendMessage`/resume; but the task/transcript contract must leave room for
  later resume. The current implementation has already added `SendMessage` and the child's
  `RespondToCoordinator` reply channel on top of this contract.

Non-goals:

- Do not introduce worktree, fork, remote, teammate/team, MCP, hooks or agent skills.
- Do not open write-capable child tools; a background `Explore` still allows only `Read`, `Glob` and `Grep`.
- Do not let a background child agent ask the user directly, and do not let it call `Agent` recursively.

## Design points

Background lifecycle and notification:

- `run_in_background` or the agent definition `background: true` takes the async path.
- The async path registers the background task first, then consumes the child message stream fire-and-forget.
- The tool result returns `async_launched`, containing `agentId`, `description`, `prompt` and `outputFile`.
- The background lifecycle keeps maintaining progress; at a terminal state it updates the task state first, then does the slower closing cleanup.
- After completion it is injected into the parent session through `<task-notification>`, instead of stuffing the result synchronously back into the original tool call.
- Turning a foreground agent into a background one (close the current iterator first, then rerun in the background with the same task id), worktree, handoff review and the first version of `SendMessage` are not implemented yet.
- Resume depends on persisted child history + metadata, not an in-memory task map.

Independent child session:

- Every subagent creates an independent child session; a task id can resume the same child session and keep executing.
- The child agent's permissions derive from the parent ruleset, and the disallowed recursion and write tools are explicitly disabled.
- The running/completed/error state of a tool part lands in the session message parts.
- It adopts the model that "a subagent is an independent session", but does not adopt synchronous blocking.

Control plane:

- A shared control plane is responsible for spawn, send input, resume, wait and close.
- Every subagent inherits the parent turn's runtime config, cwd, approval, sandbox and environment selection.
- spawn returns an id immediately; wait waits for the terminal state through a status subscription.
- The registry maintains the agent tree, names, the spawn limit and the last task message.
- In the first version Spark adds a background task API beside `SubagentPort.run()`, instead of letting the tool executor poll an internal Promise itself.

## First-version contract

### Agent input

Add to `AgentInputSchema`:

```ts
run_in_background?: boolean
```

Rules:

- Only `true` triggers background; omitted or `false` keeps synchronous one-shot.
- The first version allows only `subagent_type: "Explore"`.
- A background tool call still requires `description` and `prompt`.
- A background task is not bound to the parent `AbortSignal`; cancelling the parent turn should not kill a child that is already background. An explicit stop/kill API will be added later.

### Agent output

`AgentOutput` is extended to a union:

```ts
type AgentOutput = AgentCompletedOutput | AgentBackgroundedOutput;

interface AgentBackgroundedOutput {
  status: "backgrounded";
  agentId: string;
  agentType: "Explore";
  description: string;
  prompt: string;
  childSessionId: SessionId;
  backgroundTaskId: string;
}
```

Model-visible text:

- Launch success: `Agent <agentId> is running in the background. You will receive a task notification when it completes.`
- No internal event content beyond the full prompt is exposed.

### SubagentPort

Do not stuff background into the existing Promise semantics of `run()`. Extend to an explicit control plane:

```ts
interface SubagentPort {
  run(request: SubagentRunRequest, options?: SubagentRunOptions): Promise<AgentOutput>;
  start?(
    request: SubagentStartRequest,
    options?: SubagentStartOptions,
  ): Promise<AgentBackgroundedOutput>;
  getTask?(agentId: string): Promise<SubagentTaskSnapshot | undefined>;
}
```

In the first version the runtime implements `start()` and an in-memory `getTask()`; `ToolExecutor` projects the `Agent` background task into generic `background_task_*` events through `getTask()`, and the CLI/TUI panel and the later `wait`/`resume` keep reusing this interface.

### Events

Reuse and extend the existing session events, instead of adding a parallel state store:

- `subagent_spawned`: add `background: true`, `childSessionId`, `allowedTools`, `status: "running"`.
- `SessionEventType.SubagentMessage` (event type `subagent_message`): optional; the first version records only a
  progress summary and does not pour the child's full transcript back into the parent session. It is a lifecycle/progress event,
  not the synthetic user message source used by the later `RespondToCoordinator`.
- `subagent_stopped`: records `status: "completed" | "failed" | "cancelled"`, duration, tool count, token usage and error.
- `background_task_started/updated/completed`: can keep serving as generic task events for the UI projection, with payload `toolName: "Agent"`, `description` and `taskId: agentId`.
- `user_message` or a dedicated notification event: after background completion, a task notification visible to the parent model must be generated and injected before the next model request.
- The later `RespondToCoordinator` reply does not reuse the progress event above. It is delivered through a runtime command with `mode: "subagent-message"`,
  and is written as a user-like synthetic message into the parent model history and the parent
  session store; the source is likewise `subagent_message`, but the visibility is `model-only`, and the XML-escaped
  `summary` and `message` are saved in full.

Principles:

- The child runtime's tool/model/turn events are written to the child session.
- The parent session's subagent lifecycle projection stores only spawn/progress/stop/notification summaries and does not copy the
  child transcript in bulk.
- `RespondToCoordinator` is an explicit later exception: after the response command is drained by the parent, the parent session
  saves the complete coordinator response carrier, for current delivery, hydrate/resume and the continuity of later parent model context.
  It does not enter the top-level user message list, the session title or the result of `ReadSession`, but exports,
  diagnostics and storage budgets that read the raw session store must treat it as possibly containing full content; compact may also absorb its meaning into a summary.
- All events inherit the same `traceId`, and record the parent `sessionId`, `turnId`, `toolCallId`, the child `sessionId` and `agentId`.

## Implementation phases

### M0: Spec and test skeleton

- Update `docs/design/v2/tool/07-subagent.md` and this plan.
- Update `packages/contracts/src/tools/agent.ts`: add the background union to the input/output schema.
- Update `packages/contracts/src/interfaces/subagent.port.ts`: add `start` and the task snapshot type.
- Add contract tests proving that the JSON schema, registry projection and output schema cover background.

### M1: Background task control plane

- Add `SubagentTaskService` or implement `startExploreSubagentTask()` under `core/src/subagent`.
- start flow:
  1. Create a stable `agentId` and `childSessionId`.
  2. Write the parent `subagent_spawned`, and have the tool executor write `background_task_started` through `getTask()`.
  3. Run the child `AgentRuntime` fire-and-forget.
  4. Maintain minimal progress while running: tool call count, last tool, token usage.
  5. At the terminal state write `subagent_stopped`, and have the tool executor poll and write `background_task_completed`.
  6. Enqueue the parent session task notification.
- The background task's `AbortController` is independent of the parent turn; on process shutdown it is cancelled on a best-effort basis.

### M2: Agent tool integration

- `agentHandler` detects `run_in_background === true`.
- If `context.subagentPort.start` does not exist, return a structured configuration error.
- The `outputSchema` of the `Agent` entry allows a completed/backgrounded union.
- The background path returns `status: "backgrounded"` immediately and does not wait for the child runtime.
- The executor's result serialization should not wait for an artifact for `backgrounded`.

### M3: Notification injection

- Add a session pending notification queue to `AgentRuntime`, or reuse the existing turn steering/notification mechanism.
- After background completion, generate a structured parent message, for example:

```xml
<task-notification>
  <task-id>agent_xxx</task-id>
  <tool-use-id>tool_xxx</tool-use-id>
  <status>completed</status>
  <summary>Agent "..." completed</summary>
  <result>...</result>
</task-notification>
```

- Drain notifications before the next parent model request; they must not be inserted between an assistant tool call and its tool result.
- Failure/cancellation must also notify, and a failure result contains an actionable error summary.

### M4: Persistence and resume preparation

The first version does not open resume to model calls, but these states must be persisted:

- Child session events can already be replayed through the child `sessionId`.
- The parent event records `agentId -> childSessionId`.
- The task snapshot records `agentType`, `description`, `prompt`, `status`, `createdAt`, `completedAt`, `resultSummary` and `error`.
- After a process restart, a running background task is marked `lost` or `interrupted` and must not pretend to keep running.

Later, resume will be implemented:

- `resumeAgent(agentId)` finds the child session from the parent event.
- Filter unpaired tool calls.
- Append a new user prompt and rerun the child runtime.

### M5: UI / CLI projection

- The TUI does not read the task service directly; it consumes only the session projection.
- The projection aggregates `background_task_*` and `subagent_*` into a task list.
- CLI headless mode outputs only `Agent ... running in background`, and the final notification is handled by a later turn.

## Test plan

Minimum tests:

- `Agent` contract exposes `run_in_background` and background output union.
- background Agent call returns immediately without waiting for child runtime.
- parent cancel after background start does not cancel child task.
- child completion emits `subagent_stopped` and `background_task_completed`.
- child failure emits failed status and a notification.
- child runtime only receives `Read`、`Glob`、`Grep`; no `Agent`、`Bash`、`Write`、`Edit`、`AskUserQuestion`。
- notification is injected before the next model request and not between assistant tool call/result pairs.
- trace propagation includes parent and child ids.
- resume/restart with running task marks it `lost` or `interrupted`.

## Risks and tradeoffs

- A fire-and-forget task inside a Node process cannot keep running after the process exits; the first version must honestly mark `lost`.
- Actively "waking" the parent turn after a background task completes would change the current runtime loop; the first version only enqueues a notification, drained by the next turn.
- Not doing `SendMessage` in the first version limits the interactivity of background agents, but significantly lowers the consistency risk; this tradeoff has been
  replaced by the later `SendMessage` / `RespondToCoordinator` contract.
- Still do not inject the child's full transcript into the parent session, to avoid context explosion. The parent session receives the lifecycle/completion summary,
  and the complete single reply that the child sends with explicit addressing through `RespondToCoordinator`; the latter is not a transcript mirror.
