# Tool Calling Loop implementation plan

> For model anomaly fallbacks and the tool call counting strategy see [`model-anomaly-fallbacks.md`](./model-anomaly-fallbacks.md). Spark targets long-running tasks; the tool call count has no hard stop condition; a context/token limit triggers auto compact and a provider context overflow triggers reactive compact.

## Core loop

> For the steering semantics of continued input while running see [`turn-steering.md`](./turn-steering.md). Pending input may only drain at the next model request boundary after tool results have been injected; it cannot be inserted between assistant tool calls and their corresponding tool results.

```
┌─────────────────────────────────────────────────────────────────┐
│                        Tool Calling Loop                          │
│                                                                  │
│   ┌──────────────┐                                               │
│   │  User Input  │                                               │
│   └──────┬───────┘                                               │
│          │                                                        │
│          ▼                                                        │
│   ┌──────────────┐     ┌──────────────┐                          │
│   │  Call Model  │────▶│ Has Tool     │                          │
│   │  (messages)  │     │   Calls?     │                          │
│   └──────────────┘     └──────┬───────┘                          │
│          ▲                     │                                 │
│          │                     No                                  │
│          │                     │                                   │
│          │                     ▼                                   │
│          │              ┌──────────────┐                          │
│          │              │   Return     │                          │
│          │              │   Response   │                          │
│          │              └──────────────┘                          │
│          │                                                        │
│          │                     Yes                                │
│          │                     ▼                                  │
│          │            ┌──────────────┐                           │
│          │            │   Schedule   │                            │
│          │            └──────┬───────┘                            │
│          │                  │                                     │
│          │                  ▼                                     │
│          │          ┌──────────────┐                            │
│          │          │   Execute    │                             │
│          │          │   Tools      │                             │
│          │          └──────┬───────┘                             │
│          │                 │                                     │
│          │                 ▼                                     │
│          │          ┌──────────────┐                             │
│          │          │ Inject Tool  │                            │
│          │          │  Results     │                             │
│          │          │  (messages)  │                             │
│          │          └──────┬───────┘                             │
│          │                 │                                     │
│          │                 ▼                                     │
│          │          ┌──────────────┐     ┌──────────────┐        │
│          │          │ Call Model   │────▶│ Has Tool     │        │
│          │          │ (continue)   │     │   Calls?     │        │
│          │          └──────────────┘     └──────────────┘        │
└─────────────────────────────────────────────────────────────────┘
```

---

## 1. Key component responsibilities

| Stage | Component | Responsibility |
|------|------|------|
| Call Model | `AgentRuntime` | Maintain messages, call the model adapter |
| ~~Permission Check~~ | ~~skipped for now, implemented later~~ | |
| Schedule | `ToolScheduler` | Topological sort, determine parallel groups |
| Execute | `ToolExecutor` | Execute tools, return results |
| Inject Results | `MessageHistory` | Append tool results to messages |
| Drain Pending Input | `AgentRuntime` | Append user input from the active turn queue as user messages |
| Continue | Loop | Exit when there are no tool calls |

The executor may stop later batches because of permission denial, cancellation or high-risk failure, but the provider-visible history must still inject one tool result for every tool call the assistant returned this round. If a later batch was not actually executed, the executor returns a synthesized skipped/error result, avoiding a dangling tool call in the next model request.

---

## 2. Implementation files

### 2.1 MessageHistory (new)

**File**: `packages/core/src/agent/message-history.ts`

```typescript
export interface MessageHistory {
  messages: ModelMessage[];

  // Initialize (optional: load historical messages)
  init(systemPrompt?: string): void;

  // Append a user message
  addUser(content: string): void;

  // Append necessary runtime context; must not be used for tool call count hard stops
  addSystem(content: string): void;

  // Append an assistant message (may contain tool_calls)
  addAssistant(content: string, toolCalls?: ToolCall[]): void;

  // Append a tool result
  addToolResult(toolCallId: string, toolName: string, content: string, success: boolean): void;

  // Convert to model format
  toModelMessages(): ModelInputMessage[];

  // Get the current message count
  getMessageCount(): number;

  // Get cacheable messages (for cache optimization)
  getCacheableMessages(): ModelMessage[];
}

export class MessageHistoryImpl implements MessageHistory {
  private messages: ModelMessage[] = [];

  addAssistant(content: string, toolCalls?: ToolCall[]): void {
    this.messages.push({
      role: 'assistant',
      content,
      toolCalls: toolCalls?.map(tc => ({
        id: tc.id,
        name: tc.name,
        input: tc.input,
      })),
    });
  }

  addToolResult(toolCallId: string, toolName: string, content: string, success: boolean): void {
    this.messages.push({
      role: 'tool',
      content: success ? content : JSON.stringify({ error: content }),
      toolCallId,
      toolName,
    });
  }
}
```

### 2.2 Runtime.executeTurn (core loop)

**File**: `packages/core/src/runtime.ts`

```typescript
async executeTurn(input: string, attachments?: TurnAttachment[]): Promise<TurnResult> {
  const turnId = createTurnId();
  const traceId = createTraceId();
  const events: SessionEvent[] = [];
  let turnMachine = TurnMachineImpl.create(this.sessionId, this.turnNumber, input, traceId);
  turnMachine = new TurnMachineImpl(turnMachine.start());

  // Reuse session-level message history; multiple turns within the same runtime accumulate user/assistant/tool messages
  const history = this.messageHistory;

  // Record turn_started
  const turnStartedEvent = this.createEvent('turn_started', { turnNumber: this.turnNumber, input }, { turnId, traceId });
  events.push(turnStartedEvent);
  await this.eventStore.append(turnStartedEvent);

  try {
    // Step 1: Add this turn's user input to the session message history
    history.addUser(input);

    // Step 2: Tool Calling loop
    // toolCallCount is telemetry only. Long-running tasks are bounded by
    // cancellation, permissions, tool contracts, provider retry limits, and
    // context/token compaction rather than by a global tool-call count.
    let toolCallCount = 0;

    while (true) {
      // ===== Call the model =====
      const tools = this.getTools();  // cached tool list

      let modelResponse: string;
      let toolCalls: ToolCall[] = [];

      turnMachine = new TurnMachineImpl(
        turnMachine.startModelRequest('claude', history.toModelMessages())
      );

      if (this.modelAdapter) {
        const result = await this.modelAdapter.generateText({
          model: this.defaultModelRef,
          messages: history.toModelMessages(),
          tools,
          abortSignal,
        });
        modelResponse = result.text;
        toolCalls = this.extractToolCalls(result);

        // Record usage (for cache analysis)
        this.recordUsage(result.usage);
      }

      // ===== Loop exit condition: no tool calls =====
      if (toolCalls.length === 0) {
        history.addAssistant(modelResponse);
        turnMachine = new TurnMachineImpl(turnMachine.complete(modelResponse));

        const completeEvent = this.createEvent('turn_complete', {
          response: modelResponse,
          tokenCount: 0,
          toolCallCount,
          duration: Date.now() - turnMachine.state.startedAt.getTime(),
          resultType: 'success',
        }, { turnId, traceId });

        events.push(completeEvent);
        await this.eventStore.append(completeEvent);

        this.turnNumber++;
        const projection = await this.rebuildProjection();

        return {
          response: modelResponse,
          turnId,
          events,
          projection,
        };
      }

      // ===== Record tool call count =====
      toolCallCount += toolCalls.length;
      await this.recordToolCallTelemetry({ toolCallCount });

      // ===== Record the assistant message (with tool_calls) =====
      history.addAssistant(modelResponse, toolCalls);

      // ===== ~~Permission check~~ skipped for now =====

      // ===== Schedule tools =====
      const schedule = await this.scheduleTools(toolCalls);
      turnMachine = new TurnMachineImpl(
        turnMachine.scheduleTools(toolCalls, this.toScheduleState(schedule))
      );
      for (const item of schedule.items) {
        await this.emitToolCallScheduled(item, schedule);
      }

      // ===== Execute tools per schedule =====
      turnMachine = new TurnMachineImpl(turnMachine.startToolExecution());
      const results = await this.executeTools(toolCalls, schedule, { abortSignal });
      for (const result of results) {
        turnMachine = new TurnMachineImpl(
          turnMachine.completeTool(result.toolCallId, {
            success: result.success,
            content: stringifyToolOutput(result),
          })
        );
      }
      turnMachine = new TurnMachineImpl(turnMachine.aggregateResults());

      // ===== Inject tool results into messages =====
      for (const result of results) {
        history.addToolResult(
          result.toolCallId,
          result.toolName,
          typeof result.output === 'string' ? result.output : JSON.stringify(result.output),
          result.success
        );
      }

      // ===== Continue the loop =====
    }
  } catch (error) {
    // Error handling...
    throw error;
  }
}
```

### 2.3 extractToolCalls adaptation

**File**: `packages/adapters/src/model/transform.ts`

```typescript
import type { ToolCall } from '@spark/core';

export function extractToolCalls(result: GenerateTextResult): ToolCall[] {
  const calls: ToolCall[] = [];

  for (const response of result.responses ?? []) {
    if (response.role === 'assistant' && response.toolCalls) {
      for (const tc of response.toolCalls) {
        calls.push({
          id: tc.id,
          name: tc.name,
          input: tc.input,
        });
      }
    }
  }

  return calls;
}
```

### 2.4 Tool cache

**File**: `packages/core/src/runtime.ts`

```typescript
export class AgentRuntime {
  private cachedTools: ModelToolContract[] | null = null;

  private getTools(): ModelToolContract[] {
    if (this.cachedTools === null) {
      this.cachedTools = this.registry.toContracts();
    }
    return this.cachedTools;
  }

  getToolRegistry(): ToolRegistry {
    return this.registry;
  }

  // Invalidate when tool registration changes
  registerTool(entry: ToolEntry): void {
    this.registry.register(entry);
    this.cachedTools = null;
  }
}
```

---

## 3. Permission check integration

```typescript
private async checkPermissions(toolCalls: ToolCall[]): Promise<Map<ToolCallId, PermissionDecisionResult>> {
  const results = new Map<ToolCallId, PermissionDecisionResult>();

  for (const tc of toolCalls) {
    const entry = this.registry.get(tc.name);
    if (!entry) {
      results.set(tc.id, { allowed: false, reason: 'Tool not found' });
      continue;
    }

    const context: PermissionContext = {
      toolName: tc.name,
      input: tc.input,
      riskLevel: entry.metadata.riskLevel,
      mode: this.config.mode ?? 'auto',
    };

    const decision = this.permissionService.checkPermission(context, {
      riskLevel: entry.metadata.riskLevel,
    });

    if (decision.allowed) {
      results.set(tc.id, decision);
    } else {
      // Record the permission request event
      await this.emitPermissionRequest(tc.id, tc.name, entry.metadata.riskLevel);
      results.set(tc.id, decision);
    }
  }

  return results;
}
```

---

## 4. Scheduling and execution

The schedule result is the runtime's execution contract, not a log or hint. The runtime must hand `ToolSchedule.parallelGroups`
to the executor's `executeSchedule()` for consumption; it must not fall back to `executeBatch()` after getting the schedule and run all tool calls
in parallel at once. Only then do read-only-parallel, side-effect-serial, dependency ordering, permission blocking and failure short-circuit get observed on the same state-machine path.

```typescript
private async scheduleTools(toolCalls: ToolCall[]): Promise<ToolSchedule> {
  const dependencies: ToolDependency[] = toolCalls.map((tc) => ({
    toolCallId: tc.id,
    toolName: tc.name,
    dependsOn: [],
    ...this.registry.getMetadata(tc.name),
  }));

  return this.toolScheduler.schedule(dependencies, READ_ONLY_TOOLS);
}

private toScheduleState(schedule: ToolSchedule): ToolScheduleState {
  return {
    items: schedule.items.map(item => ({
      toolCallId: item.toolCallId,
      dependencies: item.dependencies,
      canRunParallel: item.canRunParallel,
    })),
    parallelGroups: schedule.parallelGroups,
    executionOrder: schedule.executionOrder,
  };
}
```

The execution phase must satisfy the following event and cancellation contracts:

1. Every scheduled tool call writes `tool_call_scheduled` before execution, with a payload containing at least `toolCallId`, `toolName`, `input`, `dependencies`, `parallelGroupIndex`, `canRunParallel` and a full schedule summary.
2. When each parallel group starts, only that group's persisted tool parts are marked running; when the group completes, `tool_batch_complete` is written.
3. `TurnMachine` phases genuinely drive the loop: `ProcessingInput -> AwaitingModelResponse -> Streaming -> SchedulingTools -> ExecutingTools -> AggregatingResults -> AwaitingModelResponse/Completing`.
4. `executeTurn(..., { abortSignal })` must pass the same signal to the model adapter, tool executor and every `ToolExecutionContext`; cancellation at any layer is attributed upward to the same `traceId`.
5. Interrupt marker: after a turn is stopped (`TurnCancelled`) or aborted by an external host failure (e.g. projection overflow, the turn recorded as TurnError), append a plain user text after the already-committed assistant / tool results, which the model sees on the next request.
   - Stopped while a tool batch was settling (including a checkpoint cancelled during settlement): `[Request interrupted by user for tool use]`; otherwise (model request, waiting for the first token, mid streaming output): `[Request interrupted by user]`.
   - send-now preemption (`preserveQueueAutoDrainOnCancel`) exists to deliver the next input and gets no marker; cancellation before the turn loop starts (e.g. a queued prompt cancelled) gets none either.
   - The marker is a message entry with runtime source `interrupt_marker`: it does not bubble, does not become system under MCS; attachment bubbling skips over it; it joins neighboring user inputs' newline rules (only on the Anthropic protocol: append `\n` to the previous user text, and the marker itself appends `\n` when user input follows).
   - Like other dynamic announcements it persists as a hidden reminder: a model-only synthetic user message, with no top-level `source` written (the App validates this field against a closed list, and a new value would make old versions reject the whole session); the type is recorded in `runtimeMessage.source = "interrupt_marker"`; cold recovery restores the same entry, and old versions that do not know this type do not error. Write failures only log a warn and do not replace the cancel result.
   - Cold-recovered turn results are settled by the marker: when the turn has a marker it closes as cancelled (an existing persisted error is still shown). Scenario: the final text was fully output before the stop, so the assistant record is `finish=stop` with no error; live shows cancelled, and cold recovery must also be cancelled.
   - Text of tool cancel results: in a batch stopped or aborted by host failure, cancelled tools (`ToolCancelled`: not started, running, waiting permission) all give the model the tool_result `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.` with `is_error: true`. Only `modelContent` is swapped (cold recovery replays from part metadata); `error.message` is unchanged, and tool cards still show each tool's own cancel reason. Results completed before the stop and other errors such as timeouts are unchanged. Cancel results from send-now preemption are not swapped.
   - On send-now preemption, a foreground Agent waiting in the foreground (child running) moves to background; the result is a successful `async_launched`, and the child is delivered back via task-notification when done; startup phase, wrap-up phase (child already done, failed or idle-timed-out), background-forbidden executions and finished tasks are cancelled as before. Other tools are cancelled as before. See [turn-steering foreground subagent to background](turn-steering.md#foreground-subagent-to-background2026-10-29).

---

## 5. Cache awareness

### 5.1 Message history and cache

```typescript
export interface MessageHistory {
  // Get the current cache prefix size (for judging cache hit)
  getCachedMessageCount(): number;

  // Mark the number of cached messages
  setCachedMessageCount(count: number): void;
}

export class MessageHistoryImpl implements MessageHistory {
  private cachedMessageCount = 0;

  setCachedMessageCount(count: number): void {
    this.cachedMessageCount = count;
  }
}
```

### 5.2 Cache hit detection

```typescript
private recordUsage(usage: ModelUsage): void {
  if (usage.cacheReadTokens && usage.cacheReadTokens > 0) {
    // The provider reported a cache hit
    // Cache statistics can be updated
    this.lastCacheHit = true;
    this.lastCacheTokens = usage.cacheReadTokens;
  }
}
```

---

## 6. Full loop timing

```
Turn Start
    │
    ▼
┌────────────────────────────────────────┐
│ Add User Message to History           │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ LOOP: Call Model                       │
│   - messages = history.toModelMessages│
│   - tools = registry.toContracts()     │
│   - result = model.generate()         │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Check Tool Calls                       │
│   - If empty: BREAK, return response  │
│   - If has calls: CONTINUE            │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Add Assistant Message (with calls)     │
│   history.addAssistant(text, calls)    │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Permission Check                       │
│   - permissionService.check()         │
│   - emit permission_requested event  │
│   - filter denied tool calls          │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Schedule Tools                         │
│   - scheduler.schedule()              │
│   - emit tool_call_scheduled event    │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Execute Tools (sequential)             │
│   - executor.executeSchedule()        │
│   - emit tool_call_started/complete    │
└────────────────────────────────────────┘
    │
    ▼
┌────────────────────────────────────────┐
│ Inject Tool Results                    │
│   - history.addToolResult()           │
│   - one message per tool result       │
└────────────────────────────────────────┘
    │
    ▼
         LOOP BACK TO Call Model
```

---

## 7. Task list

| # | Task | File | Dependencies |
|---|------|------|------|
| 1 | MessageHistory class | `agent/message-history.ts` | none |
| 2 | extractToolCalls | `adapters/model/transform.ts` | none |
| 3 | Runtime Tool Loop | `runtime.ts` | 1, 2 |
| 4 | Tool cache | `runtime.ts` | 3 |
| 5 | Permission check integration | `runtime.ts` | 3 |
| 6 | Cache-aware statistics | `agent/cache-aware.ts` | 1 |
| 7 | Unit tests | `runtime.test.ts` | 1-5 |

---

## 8. Verification cases

```
Case 1: No tool calls
  Input: "Hello"
  Model: "Hi!"
  Output: "Hi!"

Case 2: Single tool call
  Input: "Read package.json"
  Model: (calls Read tool)
  Execute: Read package.json
  Result: "{ name: "test" }"
  Model: "The package.json contains..."
  Output: "The package.json contains..."

Case 3: Multiple tool calls
  Input: "Read all config files"
  Model: (calls Read x3)
  Execute: Read file1, file2, file3
  Result: content1, content2, content3
  Model: "Here are the configs..."
  Output: "Here are the configs..."

Case 4: Long-running tool calls
  Input: (triggers many tool calls)
  Count > 100
  Event: telemetry/log records toolCallCount
  No hard stop; tools remain available
  Context/token limit may compact before the next model request

Case 5: Tool execution failure
  Input: "Do something"
  Model: (calls Tool X)
  Execute: FAIL
  Result: { error: "..." }
  Model: "The operation failed because..."
  Output: "The operation failed..."
```
