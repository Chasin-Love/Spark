# TodoRead / TodoWrite Tool Design

## Goals

The Todo tools turn a long-task plan into first-class session-level state, rather than relying only on a markdown list in the assistant text. They serve three production goals:

- Long tasks can continue: the current task list can still be read after resume.
- Progress is observable: the TUI, the Spark app-server, logs and later session projections can render the plan from the same state source.
- The model can be constrained: at most one `in_progress` at a time, so that parallel narration does not drift apart from real execution.

## Tool split

### TodoRead

Reads the todo list of the current session.

Input:

```ts
{}
```

Output:

```ts
{
  todos: TodoItem[];
}
```

Permissions and side effects:

- `readOnly: true`
- `sideEffectScope: "none"`
- `riskLevel: "low"`
- No approval needed.

### TodoWrite

Replaces the todo state of the current session with the complete list. The model should submit the complete list every time, rather than an incremental patch.

Input:

```ts
{
  todos: TodoItem[];
}
```

Output:

```ts
{
  oldTodos: TodoItem[];
  todos: TodoItem[];
  summary: {
    total: number;
    pending: number;
    inProgress: number;
    completed: number;
  };
}
```

Permissions and side effects:

- `readOnly: true`: it does not touch the workspace, git, network or system, and only updates session state.
- `sideEffectScope: "session"`
- `riskLevel: "low"`
- No approval needed.
- Not concurrency-safe: within the same session a later write overwrites an earlier write.

## TodoItem schema

```ts
type TodoItem = {
  content: string;
  status: "pending" | "in_progress" | "completed";
  priority: "high" | "medium" | "low";
};
```

Field trade-offs:

- `content` + `status` are the minimum fields of a plan item.
- `priority` is consistent with the session `todo` table of Spark v2 `session-persistence.md`.
- The in-progress display text field (`activeForm`) is not introduced for now, to avoid the first-version storage schema and model schema diverging; when the UI later needs in-progress display text it will be added as an L2 extension field.

## Validation rules

- `content` must be a non-empty string.
- `status` must be `pending`, `in_progress` or `completed`.
- `priority` must be `high`, `medium` or `low`.
- At most one `in_progress` in the same list.
- An empty list is valid, and means clearing the session todo state.

## Storage contract

Todo state lives in `SessionStorePort`, implemented by the storage adapter, and the tool handler does not access the database or file system directly.

Candidate port:

```ts
readTodos({ sessionID }): Promise<TodoItem[]>
updateTodos({ sessionID, todos }): Promise<void>
```

The SQLite adapter keeps using the `todo` table already defined in `session-persistence.md`. `TodoWrite` uses a transaction to first delete the old todos of that session and then write the new todos by list position, so the read order is stable.

## Failure paths

- `SessionStorePort` not configured: `configuration_error`.
- Storage write failure: bubbles up as a storage/configuration related error, and the executor records a tool error event.
- Schema validation failure: the executor returns a structured tool error and does not update session state.

## L2 landing scope

### Implementation check (2026-05-08)

This round's check confirms that the Todo toolchain has moved from the minimal contract to a complete projection loop, and later work should not implement these capabilities again as pure plan items:

- contracts has landed the Zod runtime schema, the JSON Schema derived by a unified helper, `todoItemsFromToolResultContent()` and `formatTodoStateForModel()` in `packages/contracts/src/tools/todo.ts`.
- core has landed the `TodoRead` / `TodoWrite` tool entries, the session store port calls, duplicate `in_progress` validation and the public tool contract declaration in `packages/core/src/tool/handlers/todo.ts`.
- The storage adapter has landed the SQLite todo replacement write and stable-order read in `packages/adapters/src/storage/session-store.ts`.
- The TUI projects the todo panel from the `ToolCallResult` runtime event per `docs/design/v2/tui-todo-display.md`; the TUI does not read the session store directly.
- The Spark app-server, in the bootstrap layer, projects successful `TodoRead` / `TodoWrite` results into a structured `sessionUpdate: "plan"`, and replays the persisted todo plan before `resumeSession` and an ordinary `prompt`.
- Resume now reads todos from `SessionStorePort.readTodos()`, injects an unpersisted `<system-reminder>`, and carries `resumedTodoCount` in the `SessionResumed` payload.
- Manual, auto and reactive compact share `compactActiveConversation()`, which reads the current todos before persisting the summary and appends a non-empty todo state to the summary body.

Corresponding test coverage: `packages/core/tests/todo-tool.test.ts`, `packages/adapters/tests/session-store.test.ts`, `packages/core/tests/runtime-tool-loop.test.ts`, `packages/core/tests/runtime-compact.test.ts`, `packages/tui/tests/tui.unit.test.ts`, `packages/bootstrap/tests/forge-protocol.test.ts` and `packages/core/tests/tool-contracts.test.ts`.

Implemented in the first version:

- contracts: runtime schema, JSON schema, output type, session store todo port.
- core: `TodoRead` / `TodoWrite` tool entries, schema validation, session store calls.
- adapters: SQLite todo read/write。
- tests: storage persistence, the tool handler success path, the duplicate `in_progress` failure path, tool contract projection.

TUI projection:

- `docs/design/v2/tui-todo-display.md` defines how the TUI projects the current todo from the `tool_call_result` events of `TodoRead` / `TodoWrite`.
- The TUI does not read the session store directly; it only consumes the already serialized `{ todos }` output in runtime events.
- The first version puts the todo panel below the ordinary input, and keeps its height bounded.

Spark app-server projection:

- The `plan` update of the Spark protocol client accepts only structured `entries`, and must not rely on the generic `tool_call_update.rawOutput` to parse the JSON string of `TodoRead` / `TodoWrite` by itself.
- The bootstrap layer records `toolCallId -> toolName`, parses the serialized output after a successful `TodoRead` / `TodoWrite` tool result, and additionally sends a complete `sessionUpdate: "plan"`:

```ts
{
  sessionUpdate: "plan";
  entries: Array<{
    content: string;
    priority: "high" | "medium" | "low";
    status: "pending" | "in_progress" | "completed";
  }>;
}
```

- `tool_call_update` is still sent as normal, so that logs and the generic tool UI stay complete; `plan` is a dedicated projection for the Spark app-server todo/plan UI.
- If the tool result is truncated, the JSON is invalid or the schema does not match, `plan` is not sent, to avoid projecting an incomplete state as the authoritative plan.
- After `loadSession` / `resumeSession` successfully restores a session, if the session store already has todos, a persisted `plan` is also sent once, so that the Spark protocol client restores the plan panel without a new tool call.
- A persisted `plan` is also re-sent before an ordinary `prompt` starts. The Spark protocol client clears the previous round's plan UI first when the user keeps asking, so the agent must actively replay the current session todo, to avoid the panel disappearing when the second message does not trigger TodoRead/TodoWrite.

Model context recovery:

- `resumeFromStore` reads the current todo from `SessionStorePort.readTodos`, and injects an unpersisted `<system-reminder>` user message.
- The injected content uses `Current session todo state (authoritative):` as a machine-recognizable title, includes `[status][priority] content` item by item, and reminds the model to treat it as the authoritative short-term plan unless a later `TodoRead` / `TodoWrite` updates it.
- The `SessionResumed` event carries `resumedTodoCount`, for logs and UI observation.
- When the todo read fails, `todo.context.read.failed` is recorded, and the resume itself continues.

Compact：

- Manual, automatic and reactive compact read the current todo before persisting the summary.
- A non-empty todo is appended to the compact summary body, so that the plan state is not lost when resuming again or continuing the conversation after compression.
- When there is no session store, the todo is empty or the read fails, the original summary is kept unchanged.
