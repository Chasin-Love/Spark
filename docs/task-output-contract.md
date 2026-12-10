# TaskOutput tool contract

## Scope

- This spec covers only the provider-visible `TaskOutput`, compatibility aliases, run-state reading, output projection and completion-notification dedup.
- It does not add `TaskCreate`, `TaskList`, `TaskGet`, `TaskUpdate`, a `remote_agent` runtime or ToolSearch/deferred-loading infrastructure.

## Provider-visible contract

The provider receives exactly one canonical tool:

```text
TaskOutput
```

The following names are local invocation aliases only; they do not additionally enter provider tools:

```text
AgentOutputTool
BashOutputTool
AgentOutput
BashOutput
```

The provider-visible description must equal, verbatim:

```text
DEPRECATED: Background tasks return their output file path in the tool result, and you receive a <task-notification> with the same path when the task completes.
- For bash tasks: prefer using the Read tool on that output file path — it contains stdout/stderr.
- For local_agent tasks: use the Agent tool result directly. Do NOT Read the .output file — it is a symlink to the full subagent conversation transcript (JSONL) and will overflow your context window.
- For remote_agent tasks: prefer using the Read tool on the output file path — it contains the streamed remote session output (same as bash).

- Retrieves output from a running or completed task (background shell, agent, or remote session)
- Takes a task_id parameter identifying the task
- Returns the task output along with status information
- Use block=true (default) to wait for task completion
- Use block=false for non-blocking check of current status
- Task IDs can be found using the /tasks command
- Works with all task types: background shells, async agents, and remote sessions
```

The input schema is a strict object:

| Field     | Provider schema                                                       | Runtime                             |
| --------- | --------------------------------------------------------------------- | ----------------------------------- |
| `task_id` | required string, `The task ID to get output from`                              | empty string errors `Task ID is required`    |
| `block`   | required boolean, default `true`, `Whether to wait for completion`              | default still filled when omitted; also tolerates the strings `"true"` / `"false"` |
| `timeout` | required number, default `30000`, min `0`, max `600000`, `Max wait time in ms` | default still filled when omitted; unit is ms          |

The provider `input_schema.required` is fixed at
`["task_id", "block", "timeout"]`. `block` and `timeout` also keep their runtime defaults;
required constrains the model-generated wire input, while defaults keep compatibility with local aliases, historical calls and manual calls.

The tool is read-only, concurrency-safe and needs no approval. It does not declare deferred-loading (`shouldDefer`); Spark currently does not implement the ToolSearch discovery mechanism.

Provider-facing input errors come in two layers:

- Missing `task_id` field or wrong field type: the generic initial schema validation applies, returning
  `<tool_use_error>InputValidationError: ...</tool_use_error>` with `is_error:true`.
- `task_id` is an empty string: return
  `<tool_use_error>Task ID is required</tool_use_error>` with `is_error:true`.
- `task_id` is non-empty but does not exist in the registry: return
  `<tool_use_error>No task found with ID: <task_id></tool_use_error>` with
  `is_error:true`。

The latter two are returned by `TaskOutput`'s `validateInput` after the initial schema validation and before
`PreToolUse`, as `{ result:false, errorCode:1|2, message }`. On failure, neither
`PreToolUse`, permission checks, the handler nor `PostToolUseFailure` run. The executor does not recognize specific tool
names; it only uniformly assembles the failure result and ends the tool event. The provider-facing `modelContent` uses
`<tool_use_error>`, while UI, logs and structured errors keep the original message without the tag.

The handler re-checks the registry before the actual read, covering races where the task is deleted after validation or a hook modified the input;
this defensive check does not change the normal task read and wait path.

## State and notification

`RuntimeTaskRegistry` is the only source of task existence and state:

```text
running / pending + block=false -> not_ready + 当前 task
running / pending + block=true  -> 每 100ms 轮询
                                   terminal -> success + 当前 task
                                   timeout  -> timeout + 最新 task
                                   removed  -> timeout + task:null
terminal                         -> success + 当前 task
```

- Task not found on first lookup: `No task found with ID: <task_id>`.
- `block=true` emits one standard `ToolCallProgress` before waiting. Spark reuses the existing progress
  schema and adds no TaskOutput-specific Protocol field; this internal projection does not affect
  provider-visible result。
- `timeout=0` does not sleep and returns the current snapshot directly.
- abort throws AbortError.
- `notified:true` is written atomically only after the terminal output projection succeeds; a projection failure or abort must not consume the notification claim.
- The completion notification also checks and writes `notified` before enqueueing, so the race between TaskOutput and completion produces at most one `<task-notification>`.

## Output sources

- `local_bash`: semantically prefer the active shell task output's stdout and stderr, joined with a single `\n`; when unavailable, read the task output file; `exitCode` comes from the execution result.
  - A new Bash task's stdout/stderr are written directly to the same canonical output file;
    flags, soft caps and lifecycle are in `docs/bash-background-parity.md`. While running, TaskOutput still reads
    at most 30000 bytes from offset 0, adds no front-omission hint, and adds no environment-variable override; when the file is unavailable,
    it falls back to the execution result's inline text / progress tail. When no terminal or active snapshot is available, the generic
    task output file read applies, reading at most the last 8 MiB.
  - A root shell exit settles immediately, without waiting for descendants to close output handles. A registry terminal state does not promise file stability,
    and descendants may keep writing; a later query may read late-arriving content, but it does not reactivate the task or resend the completion notification.
    Once the head exceeds budget, repeated queries while running may keep returning the same content; the latest progress comes from Bash's bounded tail read.
  - framework error and timeout/cancel text may still exist in the structured stderr. TaskOutput appends them after the canonical command output; since the canonical file does not contain this text, the file must not be described as the complete merged output then.
  - Historical split-path snapshots may still be read as stdout then stderr, but when two different files jointly form the result, no merged artifact is added and neither single-stream path may be disguised as `Full output`. Oversized text is left to TaskOutput's own 100000-character persistence boundary.
- `local_agent`: in terminal state, prefer the Agent result content blocks joined with a single `\n`; otherwise read the task output file. A missing output file does not affect task existence or state.
- Other registered Spark task types: read the generic output file recorded by the registry.
- Return an empty string when the output file read fails or does not exist.
- Generic and terminal output files read at most the last 8 MiB; when the front is omitted, add
  `[NKB of earlier output omitted]\n`. A running Bash uses the separate file-head read rule above.

`TASK_MAX_OUTPUT_LENGTH` defaults to `32000` characters, max `160000` characters; it is parsed with decimal `parseInt`, so a string with a valid numeric prefix takes effect as that number; empty, unparseable or non-positive values use the default. Over-limit output must become:

```text
[Truncated. Full output: <task-output-path>]

<保留的尾部>
```

When the effective limit is not smaller than the prefix length, the prefix plus tail character count equals the effective limit. When the effective limit is smaller than the prefix length, the original negative `slice` boundary behavior is kept, uncorrected.

## Provider-visible result

A normal result is plain text. Blocks are separated by two newlines, with no XML escaping:

```text
<retrieval_status>success|not_ready|timeout</retrieval_status>

<task_id>...</task_id>

<task_type>...</task_type>

<status>...</status>

<exit_code>...</exit_code>

<output>
...
</output>

<error>...</error>
```

- When `task` is `null`, only `retrieval_status` is output.
- `exit_code` is output only when the value is not `null` / `undefined`.
- When `output.trim()` is empty, the whole output tag is omitted; the body uses `trimEnd()`.
- `error` is output only when truthy.
- `description`, `prompt`, `result`, `output_file`, `truncated` and any JSON wrapper are forbidden.

When the mapped full text exceeds 100000 characters, the full text is saved as `text/plain` (the local artifact uses `.txt`) and a `<persisted-output>` envelope is returned to the provider; on persistence failure the original text is kept. Spark's generic `resultBudget` must not rewrite TaskOutput text again.

## UI display projection

The UI-specific card uses independent completed tool metadata and does not parse or rewrite the provider-visible text above:

- `task_id` is read directly from the tool input.
- Core generates the `task_output` display from the handler result, keeping only `retrievalStatus`, an optional
  `taskStatus` of at most 64 characters, an optional `output` of at most 2000 characters, and an optional `truncated`.
- output is `trimEnd()`-ed, then the first 2000 characters are kept; blank output does not enter the display, and partial
  output already read while running may be shown.
- The display contains no task type, description, error, prompt, result, output path or provider XML; these fields also do not enter the card's summary body or expanded content. The error reason of a real tool execution failure enters the `ToolLayout` generic failure-state tooltip only via `context.errorText` formed from `ToolCallRow.error`, allowing the user to hover/copy, and is not written back to the `task_output` display.
- The display enters the shared UI through the existing completed metadata and V4 `ToolCallRow.display`; when an old record lacks a display,
  only the task id and generic tool lifecycle are shown, with no XML/JSON fallback or persistence migration added.

This projection is only for the rendering components shared by desktop, normal Web and mobile remote control; it does not change the TaskOutput handler, state machine,
provider adapters or the delivery semantics of desktop continuous / web remote replayable.

## Acceptance

- provider tool name, description and input schema exactly equal the goldens above.
- Both provider adapter paths pass the TaskOutput result text through as-is.
- A running Agent returns `not_ready` and `running` even without an output file yet.
- Both race orders of TaskOutput reading the terminal state vs the completion notification produce exactly one notification.
- Default, max, illegal, numeric-prefix and smaller-than-truncation-prefix `TASK_MAX_OUTPUT_LENGTH` values, the 8 MiB file tail read, and the 100000-character text persistence all have focused tests.
- Bash focused tests must cover the canonical output file, the fixed 30000-byte file-head read while running,
  the projection of a still-running task after timeout, the inline/tail fallback, framework stderr, historical split-path compatibility, and
  the real `Full output` path corresponding to the canonical file.
