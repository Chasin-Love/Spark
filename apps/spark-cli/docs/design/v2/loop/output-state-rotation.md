# Output State Rotation Architecture

## Document scope

This document organizes Spark's state transitions during one output process, focusing on two questions:

1. Why the output the user sees switches between thinking, streaming, tool running, permission and done.
2. Which states tool scheduling actually has, which are scheduling plans, which are execution states, and which are only UI projections.

This document supplements the v2 loop spec. It adds no runtime code; it first unifies the current implementation and the next-step contract into one architecture diagram.

## Conclusion

The output process is not a single-layer state machine but five layers of state advancing in parallel:

| Layer | Main states | Source of truth | Consumers |
| --- | --- | --- | --- |
| Session projection | `idle`, `running`, `waiting`, `paused`, `completed`, `error` | `EventReducer` rebuilt from `SessionEvent` | TUI, Spark app-server, debug panel, session list |
| Turn phase | `processing_input`, `awaiting_model_response`, `streaming`, `scheduling_tools`, `executing_tools`, `awaiting_permission`, `aggregating_results`, `completing`, `error` | `TurnMachine` in-memory state | runtime control flow, error attribution |
| Model stream part | `start`, `text_delta`, `reasoning_delta`, `tool_input_delta`, `tool_call`, `finish`, `error` | `model_streaming` events | TUI live assistant text, debug timeline |
| Tool call | `scheduled`, `waiting_permission`, `running`, `completed`, `failed`, `permission_denied` | `ToolExecutor` events and `TurnMachine` | tool progress, message history, artifact |
| Background task | `running`, `completed`, `failed`, `timed_out`, `cancelled`, `spawn_error`, `lost` | `background_task_*` events | TUI long-running task view, debug |

The design should avoid flattening these states into one enum. The recommended approach: `SessionEvent` as the fact, `TurnMachine` governs transition legality, and the UI only projects.

## Overall architecture diagram

```mermaid
flowchart TB
  User["User input"] --> Runtime["AgentRuntime.executeTurn"]
  Runtime --> TurnMachine["TurnMachine\nturn phase"]
  Runtime --> History["MessageHistory\nprovider-visible messages"]
  Runtime --> EventStore["SessionEventStore\nappend-only facts"]

  History --> ModelStep["Model step\nrequest + stream + complete"]
  ModelStep --> ModelAdapter["ModelAdapter\nAI SDK boundary"]
  ModelAdapter --> StreamEvents["model_streaming events\ntext/reasoning/tool input/tool call"]
  ModelAdapter --> ModelComplete["model_complete"]

  StreamEvents --> EventStore
  ModelComplete --> EventStore
  EventStore --> Reducer["EventReducer"]
  Reducer --> Projection["SessionProjection\nsession status + active tools + permissions"]
  EventStore --> LiveSink["Live sinks\nTUI / Spark app-server / debug"]

  ModelComplete --> Decision{"Tool calls?"}
  Decision -- "no" --> Complete["turn_complete"]
  Complete --> EventStore

  Decision -- "yes" --> PersistPending["Persist assistant tool parts\nstate: pending"]
  PersistPending --> Scheduler["ToolScheduler\nmetadata + dependencies"]
  Scheduler --> Schedule["ToolSchedule\nparallel groups + execution order"]
  Schedule --> Executor["ToolExecutor.executeSchedule"]

  Executor --> Permission["PermissionService + Broker"]
  Permission -- "allow / modify" --> Handler["Tool handler"]
  Permission -- "deny / timeout / cancel" --> ToolError["tool_call_error or denied result"]
  Handler --> Adapters["I/O adapters\nfs / exec / http / skill / subagent"]
  Adapters --> Artifact["Artifact / storage\nlarge output"]
  Artifact --> ToolResult["tool_call_result"]
  Handler --> ToolResult
  ToolError --> EventStore
  ToolResult --> EventStore

  ToolResult --> Inject["Inject tool results\nrole: tool"]
  Inject --> History
  Inject --> Aggregate["aggregating_results"]
  Aggregate --> ModelStep
```

## Turn Phase state machine

`TurnPhase` is the runtime's control-flow state and should not be directly equated with UI copy.

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> processing_input: start()
  processing_input --> awaiting_model_response: startModelRequest()
  processing_input --> completing: command handled without model

  awaiting_model_response --> streaming: model response starts or completes
  awaiting_model_response --> completing: model returns final response
  awaiting_model_response --> error: model error

  streaming --> scheduling_tools: completed tool calls exist
  streaming --> aggregating_results: partial tool stream needs aggregation
  streaming --> completing: final text and no tools
  streaming --> error: stream error

  scheduling_tools --> executing_tools: no pending approval
  scheduling_tools --> awaiting_permission: approval needed
  scheduling_tools --> error: invalid schedule

  executing_tools --> aggregating_results: all current tools settled
  executing_tools --> awaiting_permission: late approval needed
  executing_tools --> error: executor failure

  awaiting_permission --> executing_tools: allow or modify
  awaiting_permission --> error: deny, timeout, cancel, broker failure

  aggregating_results --> awaiting_model_response: inject results and continue
  aggregating_results --> scheduling_tools: follow-up tool calls already known
  aggregating_results --> completing: unrecoverable tool result or final aggregation
  aggregating_results --> error: aggregation failure

  completing --> idle: next turn
  error --> idle: next turn after surfaced error
```

## Tool scheduling is not Tool state

What `ToolScheduler` produces is an execution plan, not a tool lifecycle. The plan consists of three parts:

| Field | Meaning |
| --- | --- |
| `items` | The scheduling entry for each tool call, including dependencies, parallelizability, read-only/destructive/side-effect info |
| `parallelGroups` | A list of tool call ids executed in batches; concurrent within a group, serial between groups |
| `executionOrder` | The model-interpretable order after `parallelGroups.flat()` |

The `dependsOn` the current runtime passes to the scheduler is still an empty array; the dependency capability already exists in the scheduler but is not yet exposed as a model-declarable dependency protocol. Actual grouping is mainly decided by the tool contract:

- `readOnly && sideEffectScope === "none"` can usually run in parallel.
- `concurrentSafe: true` can run in parallel.
- `concurrentSafe: false`, `destructive: true`, or workspace/system/git/network side effects usually run serially.
- `maxConcurrency` splits overly large parallel groups into multiple batches.

```mermaid
flowchart LR
  Calls["Model tool calls"] --> Registry["ToolRegistry metadata\nreadOnly / destructive / concurrentSafe / sideEffectScope"]
  Registry --> Dependencies["ToolDependency[]\ndependsOn + safety metadata"]
  Dependencies --> Topo["Topological sort\ncycle detection"]
  Topo --> Grouping["Group by dependency level\nand parallel safety"]
  Grouping --> Limit["Apply maxConcurrency"]
  Limit --> Plan["ToolSchedule\nitems + parallelGroups + executionOrder"]

  Plan --> Batch0["batch 0\nparallel"]
  Plan --> Batch1["batch 1\nexclusive or parallel"]
  Plan --> BatchN["batch n"]

  Batch0 --> Complete0["tool_batch_complete"]
  Complete0 --> Batch1
  Batch1 --> Complete1["tool_batch_complete"]
  Complete1 --> BatchN
```

## Tool Call lifecycle

The ideal lifecycle of a single tool call is as follows:

```mermaid
stateDiagram-v2
  [*] --> scheduled: tool_call_scheduled
  scheduled --> waiting_permission: permission_requested
  scheduled --> running: tool_call_started
  waiting_permission --> running: permission_resolved allow / modify
  waiting_permission --> permission_denied: permission_resolved deny / permission_denied
  running --> completed: tool_call_result success
  running --> failed: tool_call_result failure / tool_call_error
  completed --> [*]
  failed --> [*]
  permission_denied --> [*]
```

Note: the same thing currently has several sets of names in the code.

| Semantics | TurnMachine | Session projection | persisted message part | SessionEvent |
| --- | --- | --- | --- | --- |
| queued | `scheduled` | `pending` | `pending` | `tool_call_scheduled` |
| waiting approval | `waiting_permission` | `pendingPermissions[]` | can still show as `pending` | `permission_requested` |
| running | `running` | `running` | `running` | `tool_call_started` |
| success | `completed` | usually removed by batch after `completed` | `completed` | `tool_call_result` |
| execution failure | `failed` | usually removed by batch after `failed` | `error` | `tool_call_error` or a failure result |
| permission denied | `permission_denied` | `denied` | `error` or a rejection result | `permission_denied` / `permission_resolved` |

This table is the translation layer that UI and debug views should use. Do not require all low-level enums to share names immediately, but new events and new UI copy should follow the user-visible word set "pending / waiting permission / running / completed / failed / denied" as much as possible.

## Output process event sequence

Below is a typical sequence of "the model outputs a tool call, and after the tool executes the model continues outputting the final answer":

| Order | Event | Turn phase | User-visible state |
| --- | --- | --- | --- |
| 1 | `turn_started` | `processing_input` | Input received, processing started |
| 2 | `model_request` | `awaiting_model_response` | Calling model |
| 3 | `model_streaming(start/text_delta/reasoning_delta)` | `streaming` | Assistant is outputting |
| 4 | `model_streaming(tool_input_delta/tool_call)` | `streaming` | Model is generating a tool call |
| 5 | `model_complete` | `streaming` | This model step completed |
| 6 | `tool_call_scheduled` | `scheduling_tools` | Tool pending |
| 7 | `permission_requested` optional | `awaiting_permission` | Waiting for user approval |
| 8 | `permission_resolved` optional | `executing_tools` | User approved or modified |
| 9 | `tool_call_started` | `executing_tools` | Tool running |
| 10 | `tool_call_result` / `tool_call_error` | `executing_tools` | Tool completed / failed |
| 11 | `tool_batch_complete` | `aggregating_results` | Current batch finished |
| 12 | tool result injected into `MessageHistory` | `aggregating_results` | Preparing the next model request |
| 13 | back to `model_request` | `awaiting_model_response` | Calling model |
| 14 | `model_streaming(text_delta)` | `streaming` | Assistant continues outputting the final answer |
| 15 | `model_complete` | `streaming` | Model finished |
| 16 | `turn_complete` | `completing` | This turn finished |

## State boundary recommendations

### Session status

`SessionStatus` only expresses coarse session state and carries no details:

| State | Recommended semantics |
| --- | --- |
| `idle` | No turn or background interaction is executing |
| `running` | At least one turn is advancing |
| `waiting` | The turn is waiting on the user or an external system, consuming no model/tool execution |
| `paused` | Actively paused by the user, resumable |
| `completed` | Completion state before the session is explicitly ended or archived |
| `error` | The most recent turn ended with an error |

The current reducer has landed the main-line semantics of `idle`, `running` and `error`. `tool_batch_complete` only means the current parallel tool group finished; it removes the corresponding `activeToolCalls` from the projection, but does not switch the session from `running` back to `idle`; only `turn_complete` ends the turn and returns to `idle`. `waiting`, `paused` and `completed` remain reserved states, activated later when interactive permission, pause/resume and archive are wired in.

### Turn phase

`TurnPhase` should only be advanced by the runtime control flow. The UI may read it for debug display, but ordinary user state copy should come from event projections, not by directly showing enum names.

### Tool status

Tool state should be maintained independently per `toolCallId`. Batch completion does not mean turn completion; it only means the current parallel group has settled. A turn may go through multiple rounds:

```
model -> tools batch A -> tools batch B -> model -> tools batch C -> model -> final
```

### Model stream part

`ModelStreamingKind` is an output fragment type, not a turn state. `text_delta` and `reasoning_delta` can appear at high frequency and the TUI needs frame-rate merging; `tool_call` enters the scheduler only when the complete tool call is already executable.

### Background task

Background tasks are derived from tool results and may keep changing after the turn completes. They must belong to the same `traceId`, `sessionId`, `turnId` and `toolCallId`, but must not block the current turn completion.

## Known semantic gaps

1. `TurnMachine` has `requestPermission()` and `resolvePermission()`, but the current main permission flow is driven by `ToolExecutor` events. To make turn phase strictly reflect `awaiting_permission` later, the runtime needs to advance the machine in sync inside the executor permission callback or event callback.
2. Tool state names are not fully consistent across `TurnMachine`, projection, persisted part and events. New features should define the translation table first, avoiding UI hardcoding against some internal enum.
3. The scheduler supports dependencies and cycle detection, but the runtime currently gets no real `dependsOn` from the model or tool contract. Complex tool orchestration needs a contract for "model-declarable dependencies" or "runtime-derived dependencies".
4. The current production streaming v1 is "execute tools after the model step completes". Streaming execution that starts tools while tool input is still being generated is a later optimization and must not be mixed into the current state diagram.

## Test coverage recommendations

When implementing or changing state transitions later, add at least the following tests:

- `TurnMachine`: cover `awaiting_permission -> executing_tools` and the denial path.
- `EventReducer`: already covers that the session stays `running` after `tool_batch_complete`, until `turn_complete`.
- `AgentRuntime`: stable event order for streaming tool calls, permission ask, tool result injection and the next model request.
- `ToolScheduler`: read-only parallel, write serial, `maxConcurrency` splitting, dependency ordering, cycle detection.
- TUI projection: translate low-level states into pending, waiting permission, running, completed, failed, denied, and never misjudge batch completion as turn completion.

## Code sources

- `packages/core/src/agent/turn-state.ts`
- `packages/core/src/agent/turn-machine.ts`
- `packages/core/src/runtime.ts`
- `packages/core/src/tool/scheduler.ts`
- `packages/core/src/tool/executor.ts`
- `packages/contracts/src/events/session.events.ts`
- `packages/contracts/src/events/event-reducer.ts`
- `packages/contracts/src/interfaces/session.port.ts`
