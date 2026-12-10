# Agent Loop design

## Document scope

This document defines the core agent loop design of Spark CLI as a submodule design of `architecture.md`. The agent loop is the core engine of the whole system; other modules (tool, provider, permission, etc.) are components serving it.

---

## 1. Design foundations

### 1.1 Core loop

**Core loop**: `Gather → Act → Verify`

```
User input → model evaluation → tool calls or final response → tool execution → result feedback → repeat
```

**Permission modes**:
- `default` - uncovered tools trigger approval
- `acceptEdits` - auto-approve file edits
- `plan` - only produce a plan, do not execute
- `dontAsk` - no prompting, rules only
- `yolo` - skip the permission prompt, execute directly
- `auto` - reserved, not implemented yet

**Hook system**:
- `PreToolUse` / `PostToolUse` / `PostToolUseFailure`
- `UserPromptSubmit`, `Stop`, `SubagentStart/Stop`
- `PreCompact`, `PermissionRequest`, `SessionStart/End`

---

### 1.2 Design patterns

| Pattern | Description |
|------|------|
| **Event-driven loop** | State changes are recorded as events and the loop is advanced by events |
| **Session/Turn hierarchy** | A session contains multiple turns; each turn is a complete request-response |
| **Tool contract declaration** | Tools must declare schema, permissions, side effects, timeouts, etc. |
| **Independent permission** | Permission checks are separated from execution and not mixed into business logic |
| **Event sourcing** | append-only event store, supporting recovery and replay |
| **Port/adapter separation** | core does not depend on concrete implementations |

---

## 2. Spark agent loop design

### 2.1 Core loop

Spark adopts an **Event-first Agent Loop**:

```
┌─────────────────────────────────────────────────────────────────┐
│                      Agent Loop                                   │
│                                                                   │
│  ┌─────────┐    ┌──────────────┐    ┌───────────────────────┐  │
│  │  Turn   │───>│ Event        │───>│ State Transition      │  │
│  │  Input  │    │ Creation     │    │ (Reducer)             │  │
│  └─────────┘    └──────────────┘    └───────────────────────┘  │
│                                              │                   │
│                                              ▼                   │
│  ┌─────────────────────────────────────────────────────────────┐│
│  │                     Projection                              ││
│  │  ConversationView | ToolCallView | PendingPermissionView  ││
│  └─────────────────────────────────────────────────────────────┘│
│                                              │                   │
│                                              ▼                   │
│  ┌──────────────┐    ┌──────────────┐    ┌──────────────┐    │
│  │   Provider   │    │    Tool      │    │  Permission  │    │
│  │   (LLM Call) │    │   Runtime    │    │    Service   │    │
│  └──────────────┘    └──────────────┘    └──────────────┘    │
│                                              │                   │
│                                              ▼                   │
│                                     ┌──────────────┐             │
│                                     │ Event Emit   │             │
│                                     └──────────────┘             │
└─────────────────────────────────────────────────────────────────┘
```

### 2.2 Turn lifecycle

A turn contains the following phases:

```
Turn Input
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│ Phase 1: Input Processing                                    │
│ - Parse user input                                               │
│ - Apply permission mode                                       │
│ - Inject context (memory, system prompt)                       │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│ Phase 2: Model Request                                       │
│ - Build prompt (system + context + history + input)            │
│ - Call ProviderAdapter                                        │
│ - Handle streaming events                                        │
│ - Record model_request events                                    │
└─────────────────────────────────────────────────────────────┘
    │
    ├──▶ If there are tool calls
    │       │
    │       ▼
    │   ┌─────────────────────────────────────────────────────┐│
    │   │ Phase 3a: Tool Scheduling                           ││
    │   │ - Sort by dependency (read-only parallel, write serial)       ││
    │   │ - Permission pre-check                                        ││
    │   │ - Register pending permission                           ││
    │   └─────────────────────────────────────────────────────┘│
    │       │
    │       ▼
    │   ┌─────────────────────────────────────────────────────┐│
    │   │ Phase 3b: Tool Execution                            ││
    │   │ - Execute tools                                          ││
    │   │ - Capture result or error                                    ││
    │   │ - Emit tool_result event                             ││
    │   └─────────────────────────────────────────────────────┘│
    │       │
    │       ▼
    │   ┌─────────────────────────────────────────────────────┐│
    │   │ Phase 3c: Result Aggregation                        ││
    │   │ - Aggregate all tool results                                   ││
    │   │ - Prepare the next model request                          ││
    │   └─────────────────────────────────────────────────────┘│
    │       │
    │       └──▶ Back to Phase 2 (keep calling the model)
    │
    └──▶ If it is the final response
            │
            ▼
        ┌─────────────────────────────────────────────────────┐
        │ Phase 4: Turn Completion                             │
        │ - Emit turn_complete event                           │
        │ - Update projection                                   │
        │ - Check whether compact is needed                               │
        └─────────────────────────────────────────────────────┘
```

### 2.3 State model

#### 2.3.1 SessionState

```typescript
interface SessionState {
  id: SessionId;
  createdAt: Date;
  updatedAt: Date;
  mode: CollaborationMode;
  status: SessionStatus;

  // Event-related
  eventLog: SessionEvent[];
  turnCount: number;
  totalTokenCount: number;

  // Context management
  contextWindow: number;
  contextUsed: number;
  compactBoundaries: CompactBoundary[];

  // Concurrency
  pendingPermissions: PendingPermission[];
  activeToolCalls: ToolCall[];
}
```

#### 2.3.2 TurnState

```typescript
interface TurnState {
  id: TurnId;
  sessionId: SessionId;
  turnNumber: number;

  // Phase
  phase: TurnPhase;

  // Model-related
  modelRequest?: ModelRequest;
  modelResponse?: ModelResponse;
  streamingParts: StreamingPart[];

  // Tool-related
  toolCalls: ToolCall[];
  toolResults: ToolResult[];
  toolSchedule: ToolSchedule;

  // Permission-related
  pendingPermissions: PermissionRequest[];
  resolvedPermissions: PermissionResult[];

  // Result
  finalResponse?: string;
  error?: TurnError;
  resultType: TurnResultType;
}
```

#### 2.3.3 TurnPhase enum

```typescript
enum TurnPhase {
  Idle = 'idle',                    // waiting for input
  ProcessingInput = 'processing_input',
  AwaitingModelResponse = 'awaiting_model_response',
  Streaming = 'streaming',
  SchedulingTools = 'scheduling_tools',
  ExecutingTools = 'executing_tools',
  AggregatingResults = 'aggregating_results',
  AwaitingPermission = 'awaiting_permission',
  Completing = 'completing',
  Error = 'error',
}
```

---

## 3. Event design

### 3.1 Event classification

| Category | Event | Description |
|------|-------|------|
| **Session** | `session_created`, `session_resumed`, `session_forked`, `session_compacted` | Session lifecycle |
| **Turn** | `turn_started`, `turn_input_received`, `turn_complete`, `turn_error` | Turn lifecycle |
| **Message** | `user_message`, `assistant_message`, `system_message` | Messages |
| **Model** | `model_request`, `model_streaming`, `model_complete`, `model_error` | Model calls |
| **Tool** | `tool_call_scheduled`, `tool_call_started`, `tool_call_result`, `tool_call_error`, `tool_batch_complete` | Tool execution |
| **Permission** | `permission_requested`, `permission_resolved`, `permission_denied` | Permissions |
| **State** | `compact_boundary`, `rewind_triggered`, `checkpoint_created` | State management |
| **Subagent** | `subagent_spawned`, `subagent_message`, `subagent_stopped` | Sub-agents |
| **System** | `interrupt`, `cancel`, `resume`, `error` | System events |

### 3.2 Event structure

```typescript
// Base Event
interface SessionEvent {
  id: EventId;
  sessionId: SessionId;
  turnId?: TurnId;
  type: SessionEventType;
  timestamp: Date;
  traceId: TraceId;
  sequenceNumber: number;
  payload: EventPayload;
  metadata?: EventMetadata;
}

// Tool Call Event example
interface ToolCallScheduledEvent extends SessionEvent {
  type: 'tool_call_scheduled';
  payload: {
    toolCallId: ToolCallId;
    toolName: string;
    input: unknown;
    dependencies: ToolCallId[];
    parallelGroupIndex: number;
    canRunParallel: boolean;
    schedule: {
      parallelGroups: ToolCallId[][];
      executionOrder: ToolCallId[];
    };
  };
}

interface ToolCallResultEvent extends SessionEvent {
  type: 'tool_call_result';
  payload: {
    toolCallId: ToolCallId;
    result: ToolResult;
    duration: number;
    outputSize: number;
  };
}
```

### 3.3 Event constraints

1. **Immutability**: once created, an event cannot be modified
2. **Replayable**: the event store supports replay from any point
3. **Ordered**: sequenceNumber guarantees ordering
4. **Propagatable**: contains traceId to support distributed tracing
5. **Versioned**: the event schema supports evolution

---

## 4. Projection design

### 4.1 Projection types

| Projection | Purpose | Update timing |
|------------|------|----------|
| `SessionProjection` | Overall session state | Any session event |
| `ConversationView` | Conversation history (for prompt building) | message events |
| `ToolCallView` | Tool call state | tool events |
| `PendingPermissionView` | Permissions awaiting approval | permission events |
| `ContextBudgetView` | Token budget | model events |

### 4.2 Projection updates

```typescript
// EventReducer
function reduce(state: SessionProjection, event: SessionEvent): SessionProjection {
  switch (event.type) {
    case 'turn_started':
      return { ...state, currentTurn: createTurnProjection(event.payload) };

    case 'tool_call_result':
      return updateToolCallView(state, event.payload);

    case 'permission_resolved':
      return updatePendingPermissionView(state, event.payload);

    case 'compact_boundary':
      return applyCompactBoundary(state, event.payload);

    default:
      return state;
  }
}
```

### 4.3 Prompt building

```typescript
// ConversationView is used to build the model prompt
interface ConversationView {
  messages: Message[];
  systemPrompt: string;
  compactBoundaries: CompactBoundary[];
  contextBudget: ContextBudget;

  // Build method
  toModelMessages(): ModelMessage[];
  estimateTokenCount(): number;
  shouldCompact(): boolean;
}
```

---

## 5. Tool scheduling

### 5.1 Scheduling strategy

```typescript
interface ToolSchedule {
  items: ToolScheduleItem[];
  parallelGroups: ToolCallId[][];  // groups that can run in parallel
  executionOrder: ToolCallId[];   // final execution order
}

interface ToolScheduleItem {
  toolCallId: ToolCallId;
  toolName: string;
  dependencies: ToolCallId[];
  canRunParallel: boolean;
  readOnly?: boolean;
  destructive?: boolean;
  sideEffectScope?: ToolSideEffectScope;
  estimatedDuration?: number;
}
```

### 5.2 Scheduling rules

1. **Read-only / concurrentSafe tools can run in parallel**: `Read`, `Glob`, `Grep`, `WebSearch`, and tools whose metadata explicitly declares `concurrentSafe: true`; only the provider-native `web_search` side request inside the `WebSearch` handler does not enter local tool scheduling
2. **Write / destructive / non-concurrentSafe tools must run serially**: e.g. `Write`, `Edit`, `Bash`
3. **Dependencies must execute first**: if Tool B depends on Tool A's result, B must run after A
4. **Pending permission blocks**: if there is an unapproved permission request, block the related tools
5. **The schedule must be consumed**: the runtime must call `executor.executeSchedule(toolCalls, schedule, { signal })`; it must not ignore the schedule and use a full `executeBatch`

### 5.3 Scheduling algorithm

```typescript
function scheduleTools(toolCalls: ToolCall[]): ToolSchedule {
  // 1. Topological sort
  const sorted = topologicalSort(toolCalls, getDependencies);

  // 2. Grouping: within the same dependency layer, only read-only/concurrentSafe tools go into parallel groups;
  //    tools with side effects or without declared concurrency safety form their own groups.
  const groups = groupByParallelSafety(sorted);

  // 3. Verify there are no circular dependencies
  validateNoCycles(groups);

  return {
    items: sorted,
    parallelGroups: groups,
    executionOrder: flatten(groups),
  };
}
```

---

## 6. Permission integration

### 6.1 Permission flow

```
Tool Call request
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│ PermissionService.check(toolCall)                           │
│                                                               │
│ 1. Check permission mode (plan/build/yolo/auto)              │
│ 2. Check allowed_tools / disallowed_tools                   │
│ 3. Check risk level                                         │
│ 4. If asking is needed, emit permission_requested event              │
│ 5. Wait for user response or automatic decision                                    │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│ Decision result                                                     │
│                                                               │
│ - allow: continue execution                                           │
│ - deny: emit tool_call_error, return the rejection info                   │
│ - escalate: trigger higher-level approval                                │
└─────────────────────────────────────────────────────────────┘
```

### 6.2 Permission Mode

```typescript
enum CollaborationMode {
  Plan = 'plan',      // read-only, produces a plan
  Build = 'build',    // normal execution
  Yolo = 'yolo',      // skip the permission prompt
  Auto = 'auto',      // reserved, not implemented yet
}
```

### 6.3 Permission Event

```typescript
interface PermissionRequestedEvent extends SessionEvent {
  type: 'permission_requested';
  payload: {
    toolCallId: ToolCallId;
    toolName: string;
    riskLevel: RiskLevel;
    reason: string;
    input: unknown;
  };
}

interface PermissionResolvedEvent extends SessionEvent {
  type: 'permission_resolved';
  payload: {
    toolCallId: ToolCallId;
    decision: PermissionDecision;
    reason?: string;
    userModifiedInput?: unknown;
  };
}
```

---

## 7. Context management

### 7.1 Context Budget

```typescript
interface ContextBudget {
  maxTokens: number;
  usedTokens: number;
  reservedTokens: number;  // fixed overhead such as system prompt and tool definitions

  // Budget per section
  systemPromptBudget: number;
  conversationBudget: number;
  toolResultBudget: number;
  memoryBudget: number;
}
```

### 7.2 Compact trigger conditions

```typescript
interface CompactTrigger {
  condition: 'token_threshold' | 'turn_count' | 'manual';
  threshold: number;  // e.g. 0.85 (85%)
  priority: CompactPriority;
}
```

### 7.3 Compact flow

```
Trigger conditions met
    │
    ▼
emit PreCompact Event
    │
    ▼
┌─────────────────────────────────────────────────────────────┐
│ Build Compact Boundary                                       │
│                                                               │
│ - Identify messages to keep                                         │
│ - Generate the summary                                                   │
│ - Mark the compact range                                          │
└─────────────────────────────────────────────────────────────┘
    │
    ▼
Emit CompactBoundary Event (immutable)
    │
    ▼
Rebuild ConversationView
    │
    ▼
emit SessionCompacted Event
```

---

## 8. Error handling

### 8.1 Error types

```typescript
enum TurnErrorType {
  ModelError = 'model_error',
  ToolError = 'tool_error',
  PermissionDenied = 'permission_denied',
  ContextExceeded = 'context_exceeded',
  Timeout = 'timeout',
  Canceled = 'canceled',
  Unknown = 'unknown',
}

interface TurnError {
  type: TurnErrorType;
  message: string;
  cause?: Error;
  recoverable: boolean;
  retryable: boolean;
}
```

### 8.2 Error handling strategies

| Error type | Strategy |
|------------|------|
| `ModelError` | Retry N times with exponential backoff |
| `ToolError` | Check whether retryable; may skip or degrade |
| `PermissionDenied` | Return the rejection info to the user |
| `ContextExceeded` | Trigger compact or end the session |
| `Timeout` | Cancel the operation, attempt recovery |
| `Canceled` | Clean up state, exit the turn gracefully |

---

## 9. Candidate naming

| Concept | Candidate names | Status |
|------|----------|------|
| Agent Runtime | `AgentRuntime`, `AgentEngine`, `TurnCoordinator` | L1 |
| Turn State | `TurnState`, `TurnContext`, `TurnRecord` | L1 |
| Event Reducer | `EventReducer`, `StateReducer`, `ProjectionUpdater` | L1 |
| Conversation View | `ConversationView`, `PromptBuilder`, `MessageHistory` | L1 |
| Tool Scheduler | `ToolScheduler`, `ToolCoordinator`, `ExecutionPlanner` | L1 |
| Permission Service | `PermissionService`, `ApprovalService`, `AccessController` | L1 |

---

## 10. Relationship to other modules

```
Agent Loop (this document)
    │
    ├──▶ ToolSystem
    │       ├── ToolRegistry
    │       ├── ToolRuntime
    │       └── ToolContract (see ToolContract RFC)
    │
    ├──▶ Provider
    │       ├── ProviderAdapter
    │       └── ProviderCapabilities (see ProviderCapability RFC)
    │
    ├──▶ PermissionService
    │       └── Permission/Mode/Risk Policy
    │
    ├──▶ Storage (EventStore)
    │       └── SessionEventStore, ProjectionStorage
    │
    ├──▶ MemoryPipeline
    │       └── Cross-session knowledge extraction
    │
    └──▶ SubagentRuntime
            └── Mailbox, InterAgentMessage
```

---

## 11. To be refined

- [ ] Concrete algorithm implementation of the Tool Scheduler
- [ ] Concrete classification of Permission Risk Level
- [ ] Concrete allocation strategy for the Context Budget
- [ ] Concrete schema of the Compact Boundary
- [ ] Concrete retry strategy for Error Recovery
- [ ] Integration points between the Hook System and the Loop

---

## 12. References

- [Model Context Protocol](https://modelcontextprotocol.io)
