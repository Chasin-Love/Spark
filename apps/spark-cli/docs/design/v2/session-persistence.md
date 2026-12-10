# Session Persistence

## Workflow activity history query index

The full activity count is queried by the current parent session, and must not scan the run/actor of other sessions. Add `0026_dwf_run_parent_session_index`, which only adds the `dwf_run(parent_session_id)` index, and does not modify the checksum or data rows of existing migrations; the baseline is generated from the actual migrations. The run query starts from the parent session index, and the actor query first locates the runs of the parent session, then uses the existing `dwf_actor_run_idx`. Both a new database and an upgrade of an already published structure verify the query plan, the result isolation after unrelated history grows, that data is unchanged before and after the upgrade, and idempotency on repeated opens. The existing migration transaction, lock and backup mechanisms are reused; an old version can ignore this additional index, and the cost of the first index build only occurs at upgrade time.

## Provider format upgrade and rollback readability (Todo109)

`staging_backup@790884b1ce` is the old-format reference. When the Agent opens the database it is converted once through
`0020_provider_model_selection`; for the transaction and rollback boundary see
[SQLite migrations](./local-setting-migrations.md). The old JSON members are kept as a rollback snapshot,
and are no longer parsed by the current Reader as a runtime selection. A missing new config member does not hinder reading the session body and task content,
and does not trigger a default model execution either; config recovery is left to the user to re-select. Historical sources keep the Provider identity of that time,
and only the current Session selection uses the established migration table. Saving existing messages, Parts and fork/copy must all keep
the old snapshot, but must not restore it as the current config.

After a rollback, or an upgrade after a rollback, the model selection is allowed to be invalid and need re-selecting; a session/task must not fail to open because the selection field is missing or
its format is illegal, lose the body, or produce an exception report on browsing/reading.
The storage Reader does structural validation of the new selection for User, Timeline and Subtask, and an illegal value is projected as missing,
with no error, no deletion of the whole content, no reading back of old fields, and no validation of the current Provider availability.
The display label of the Timeline is kept separately, and is not mixed into the strict Selection contract.
An already committed migration is not modified or re-run; this read protection also covers records with missing fields produced during a rollback.
The explicit old-session import script is also a write entry: User must supply the minimal `model` object that the old Reader needs;
it is not a second copy of the current selection, and the current Reader still ignores it. Fields that need no compatible writing, such as Assistant, do not widen the dual write.

## Old versions reading new data (downgrade rules)

A user may roll back the version, or run an old-version App on the same `~/.spark`. When an old version reads a session written by a new version, it must not fail to open the session,
lose the body or report an error; the displayed content and the context order may degrade, and the degradation must be written into the corresponding spec. By how the old version parses, there are three kinds:

| How the old version parses | Rule | Example |
| ------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Parse failure rejects the whole session or the whole protocol message | Add no field, add no enum value | the top-level `info.source` of a user message (the App validates it against a closed list in the strict user info schema); the `compactBoundary` payload |
| Ignores unknown members | New data goes here | `info.metadata`, `part.metadata` (for example: the type of a hidden reminder is written in `metadata.runtimeMessage.source`); `CompactionPart.metadata` |
| `safeParse`, displays as is on failure | A field may be added; state the old version's degradation in the spec | `BashOutputSchema` is strict: after `timedOutAfterMs` is added, the old version fails to parse and the tool card falls back to JSON text display |

The new Reader must also accept missing or illegal new data and dangling ids without throwing (an old-version fork copies metadata as is).

## Conclusion

This version stays lean, and adds no extra operation journal, checkpoint table, tool call table or event store table.

The core persistence has only three layers:

- `session`: session meta information and a small amount of session-level state.
- `message`: one user or assistant message, with the main information in the `data` JSON.
- `part`: a content block of a message; text, reasoning, file, tool, patch and compact are all parts.

Auxiliary tables:

- `todo`: the todo list inside a session.
- `session_entry`: the v2 UI / event projection, used for a lighter timeline display, and not the sole source for restoring context in the first version.
- `permission`: project-level permission rules.
- `input_history`: project-level user input history, used by interactive clients to recall recently sent inputs.

Running state is not written to the database. `SessionRunState` is an in-process map, responsible for busy, cancel and the shell runner; after a restart, whether the last run ended halfway is judged from the already written `message` / `part`.

## Storage

The first version uses SQLite. The TypeScript layer validates the `data` JSON with a runtime schema, and the database expands only the necessary index fields.

The default physical path is controlled by `storage.sessionDbPath`, with the default `~/.spark/cli/db/db.sqlite`. User config and `SPARK_SESSION_DB_PATH` can override this path; for compatibility with early development entries, `SPARK_SESSION_DB` is also resolved as a synonymous environment variable. bootstrap is responsible for resolving `~` and relative paths, and the business layer must not depend on the SQLite file name or directory structure.

Do not split all fields into columns. The key points are:

- Fields that can be indexed, listed and joined become columns.
- The business shape goes in JSON.
- message and part are separate, to avoid rewriting the whole message each time a tool/text part is updated.

## Common fields

All tables with `Timestamps` have:

| Field | Type | Purpose |
| --- | --- | --- |
| `time_created` | integer | Creation time, millisecond timestamp. |
| `time_updated` | integer | Update time, millisecond timestamp. |

## Table: `session`

One row represents one session.

| Field | Type | Purpose |
| --- | --- | --- |
| `id` | text primary key | Session ID。 |
| `project_id` | text not null | The project it belongs to; deleting the project cascades to delete the session. |
| `workspace_id` | text nullable | The workspace it belongs to; empty when there is no workspace. |
| `parent_id` | text nullable | The parent session of a fork / child session. |
| `slug` | text not null | A short identifier used in URLs, file names or the UI. |
| `directory` | text not null | The working directory when the session was created. |
| `path` | text nullable | The project-relative path or the UI display path. |
| `title` | text not null | The session title. |
| `title_source` | text not null default `first_input` | Title source: `default`, `first_input`, `generated`, `custom`. An AI generated title can only CAS-overwrite a `default` / `first_input` source, and at most once per session. |
| `title_message_id` | text null | The user message on which the generated or set title is based. |
| `time_title_updated` | integer null | The most recent title update time. |
| `version` | text not null | The Spark CLI version when the session was created; the source is consistent with the `__CLI_VERSION__` injected from the root `package.json`. |
| `share_url` | text nullable | The URL after sharing. |
| `summary_additions` | integer nullable | The added line count of the current revert / diff summary. |
| `summary_deletions` | integer nullable | The deleted line count of the current revert / diff summary. |
| `summary_files` | integer nullable | The file count of the current revert / diff summary. |
| `summary_diffs` | json nullable | The file diff summary, with a shape aligned to the snapshot file diff. |
| `revert` | json nullable | The current rewind / revert state. |
| `permission` | json nullable | The session-level permission rule override. |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |
| `time_compacting` | integer nullable | The time compacting is in progress; used to avoid repeated compact. |
| `time_archived` | integer nullable | Archive time; empty means not archived. |

A write of `message` or `part` refreshes the `time_updated` of the session it belongs to. `--continue` and the TUI `/resume` by default choose the most recently active root session in the same directory, and not only sort by creation time.

Indexes:

- `session_project_idx(project_id)`
- `session_workspace_idx(workspace_id)`
- `session_parent_idx(parent_id)`

The JSON shape of `revert`:

```ts
type SessionRevert = {
  messageID: MessageID;
  partID?: PartID;
  snapshot?: string;
  diff?: string;
};
```

Field meanings:

- `messageID`: up to which message to keep after rewind.
- `partID`: if only some part in the middle of the assistant is rolled back, deletion starts from this part.
- `snapshot`: the file system snapshot ID from before the rewind, used for unrevert.
- `diff`: the diff text from the snapshot to the current workspace.

## Table: `message`

One row represents one user or assistant message. A message does not store text content directly; the text and tool calls are all in the `part` table.

| Field | Type | Purpose |
| --- | --- | --- |
| `id` | text primary key | Message ID。 |
| `session_id` | text not null | The session it belongs to. |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |
| `data` | json not null | The business fields of `MessageInfo` after removing `id` and `sessionID`. |

Indexes:

- `message_session_time_created_id_idx(session_id, time_created, id)`

This index is used for stable recovery:

```sql
select * from message
where session_id = ?
order by time_created, id;
```

### `MessageInfo.User`

`id` and `sessionID` are on the columns, and are not repeated inside `data`.

| Field | Purpose |
| --- | --- |
| `role: "user"` | Message role. |
| `time.created` | User message creation time. |
| `format?` | Output format requirement, such as text or json schema. |
| `summary?` | Whether this user message is a summary prompt; can carry title, body, diffs. |
| `agent` | The agent name used. |
| `model.providerID` | provider ID。 |
| `model.modelID` | model ID。 |
| `model.variant?` | The model variant. |
| `system?` | Extra system text for this request. Hidden reminders do not write it, for the same reason as `tools?`. |
| `tools?` | The tool switches available for this request, `toolName -> enabled`. Written only on user input records (real input, guide, queued input, workflow start); hidden reminders, synthetic notifications and compact summaries do not write it, to avoid every record saving the whole tool name list again. |

### `MessageInfo.Assistant`

`id` and `sessionID` are on the columns, and are not repeated inside `data`.

| Field | Purpose |
| --- | --- |
| `role: "assistant"` | Message role. |
| `time.created` | Assistant message creation time. |
| `time.completed?` | Assistant completion time; can be empty while generating or when interrupted. |
| `error?` | Assistant failure reason, such as abort, context overflow, provider error. |
| `parentID` | The user message this assistant reply corresponds to. |
| `modelID` | The model ID actually used. |
| `providerID` | The provider ID actually used. |
| `mode` | A compatibility field, already deprecated. |
| `agent` | The agent actually used. |
| `path.cwd` | The runtime cwd. |
| `path.root` | project root。 |
| `summary?` | Whether it is a summary assistant generated by compact. |
| `cost` | The cost of this call. |
| `tokens.total?` | Total tokens, optional. |
| `tokens.input` | Input tokens. |
| `tokens.output` | Output tokens. |
| `tokens.reasoning` | reasoning token。 |
| `tokens.cache.read` | cache read token。 |
| `tokens.cache.write` | cache write token。 |
| `structured?` | The structured output result. |
| `variant?` | The model variant. |
| `finish?` | provider finish reason。 |

## Table: `part`

One row represents one content block of a message. The text stream, reasoning, tool state updates, files, patches and compact are all written as parts.

| Field | Type | Purpose |
| --- | --- | --- |
| `id` | text primary key | Part ID。 |
| `message_id` | text not null | The message it belongs to. |
| `session_id` | text not null | The session it belongs to, stored redundantly to make it easy to query parts by session. |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |
| `data` | json not null | The business fields of `Part` after removing `id`, `sessionID`, `messageID`. |

Indexes:

- `part_message_id_id_idx(message_id, id)`
- `part_session_idx(session_id)`

Restoring a message:

```sql
select * from part
where message_id = ?
order by sequence is null, sequence, time_created, id;
```

`sequence` is the order of the first write, and not the model output order. When the reasoning / text / tool parts of an assistant message all carry
`blockIndex`, the repository sorts these parts stably by `blockIndex` after decoding, and the other parts keep their position; otherwise it keeps
`sequence` order. See [Assistant content block order](./model/assistant-block-order.md).

### Part types

| `type` | Key fields | Purpose |
| --- | --- | --- |
| `text` | `text`, `synthetic?`, `ignored?`, `time?`, `metadata?`, `blockIndex?` | User text or assistant text. Each assistant text block is one part. |
| `reasoning` | `text`, `metadata?`, `time`, `blockIndex?` | The reasoning stream. |
| `file` | `mime`, `filename?`, `url`, `source?` | User-uploaded files, images, and tool attachment references. |
| `agent` | `name`, `source?` | The agent selected in the user prompt. |
| `tool` | `callID`, `tool`, `state`, `metadata?`, `blockIndex?`, `declarationIndex?` | The tool call and its state. `declarationIndex` appears only in old data. |
| `step-start` | `snapshot?` | The start of an assistant step; can record a snapshot. |
| `step-finish` | `reason`, `snapshot?`, `cost`, `tokens` | The end of an assistant step. |
| `snapshot` | `snapshot` | The file system snapshot ID. |
| `patch` | `hash`, `files` | Workspace patch information, used for revert. |
| `compaction` | `auto`, `overflow?`, `tail_start_id?` | The compact marker. |
| `retry` | `attempt`, `error`, `time.created` | The provider retry record. |
| `subtask` | `prompt`, `description`, `agent`, `model?`, `command?` | The subagent / subtask description. |

### Tool state

The `state` of a `tool` part is a discriminated union.

| `state.status` | Fields | Purpose |
| --- | --- | --- |
| `pending` | `input`, `raw` | The model has just emitted the tool call, and it has not yet been parsed or executed. |
| `running` | `input`, `title?`, `metadata?`, `time.start` | The tool has started executing. |
| `completed` | `input`, `output`, `title`, `metadata`, `time.start`, `time.end`, `time.compacted?`, `attachments?` | The tool executed successfully. |
| `error` | `input`, `error`, `metadata?`, `time.start`, `time.end` | The tool execution failed or was cancelled. |

Note: shell/tool output is not appended to the database line by line while running, but updated when the part state changes. For very long bash output, the first version stores it as the `completed.output` string; at compact time it can be truncated into the context, and `time.compacted` marks that it has been compressed.

#### Completed tool metadata

`completed.output` is the model-visible result, and may be just a short confirmation text; the UI/Spark app-server/debug cannot parse structured
information back out of it. The `state.metadata` of a successful tool part uses versioned JSON:

```ts
type CompletedToolPartMetadata = {
  schemaVersion: 1;
  display?: ToolResultDisplayPayload;
  /** True when the tool returned normally, but the tool_result the model received carries is_error (see tool/00-tool-change-chain.md for the judgment). */
  providerIsError?: boolean;
  modelContentLayout?: Array<
    | { type: "text"; text: string }
    | { type: "attachment"; attachmentIndex: number }
  >;
  serialization?: {
    truncated: boolean;
    originalBytes: number;
    returnedBytes: number;
    budgetStrategy: "inline" | "truncate" | "artifact";
    artifactPath?: string;
  };
};
```

The first version of `display` defines only `file_diff`, aligned with live `tool_call_result.payload.result.display`:

```ts
type ToolResultDisplayPayload = {
  kind: "file_diff";
  filePath: string;
  additions: number;
  deletions: number;
  structuredPatch: DiffHunk[];
  truncated?: boolean;
};
```

`display` is a bounded UI projection, not the complete tool output. The complete file content of `Edit` / `Write`,
raw output or very long results continue to be managed by the tool output schema, the result budget and artifact/storage;
SQLite stores only the recoverable display projection and the artifact reference.

Compatibility policy:

- No SQL migration is needed: `part.data` was JSON to begin with, and the new fields only change the business contract.
- If the completed tool part of an old session has no `metadata.schemaVersion` or `metadata.display`,
  resume / app-server load / TUI initial transcript must keep showing the legacy `output`, and must not error.
- When a tool returns normally but the output is an error result (Bash non-zero exit, timeout, cancellation, MCP `isError: true`), the part is still
  `completed`, and at settlement `metadata.providerIsError: true` is written; cold resume restores the `is_error` of the tool_result from it,
  byte-identical to the live request. An old part without this field is replayed as a successful result (not inferred from the output text). When an old version reads this field it ignores it,
  and the behavior is the same as before the change.
- provider history cold resume uses `attachments` to rebuild the structured tool result only when `metadata.modelContentLayout` is complete and valid;
  when an old part lacks the layout, the layout is illegal or a reference is out of bounds, it must keep replaying the legacy
  `output`. The mere presence of `attachments` does not mean it belongs to the new provider-visible media layout.
- Old Edit/Write data cannot reliably restore the complete diff of the time, especially when it involves `replace_all`, user modification in the permission panel,
  a stale file or context lines; the first version does not forge a historical diff from `old_string/new_string`.

## Table: `todo`

The todo list inside a session.

In the first version it is exposed to `TodoRead` and `TodoWrite` through `SessionStorePort.readTodos()` / `SessionStorePort.updateTodos()`. The tool handler depends only on the port, and does not access SQLite directly; the SQLite adapter uses a transaction to first delete the old todos of the current session, then write the complete new list by `position`, guaranteeing the "complete plan replacement" semantics and a stable read order.

| Field | Type | Purpose |
| --- | --- | --- |
| `session_id` | text not null | The session it belongs to. |
| `content` | text not null | The todo content. |
| `status` | text not null | Status. |
| `priority` | text not null | Priority. |
| `position` | integer not null | Sort position. |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |

Primary key:

- `(session_id, position)`

Indexes:

- `todo_session_idx(session_id)`

## Table: `session_entry`

This table is used to project session events into lighter timeline entries.

The first version can create the table but must not bind context recovery to it. Context recovery still goes by `message + part`.

| Field | Type | Purpose |
| --- | --- | --- |
| `id` | text primary key | Entry ID。 |
| `session_id` | text not null | The session it belongs to. |
| `type` | text not null | `user`、`synthetic`、`assistant`、`compaction`。 |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |
| `data` | json not null | The fields of `SessionEntry.Entry` after removing `id` and `type`. |

Indexes:

- `session_entry_session_idx(session_id)`
- `session_entry_session_type_idx(session_id, type)`
- `session_entry_time_created_idx(time_created)`

Entry shape：

| `type` | Purpose |
| --- | --- |
| `user` | User input, containing text, files, agents. |
| `synthetic` | System-synthesized input. |
| `assistant` | The assistant timeline, containing text, reasoning, tool, retry, cost, tokens, error. |
| `compaction` | The compact event display. |

## Table: `input_history`

One row represents one user input already accepted by the server. It is not the provider-visible message history and does not take part in model context recovery; the TUI, the Spark app-server or a future GUI can recall it only through server capabilities, and must not read the database directly.

The total table keeps at most the most recent 100 entries, computed by `time_created desc, id desc`, and does not keep 100 per project separately.

| Field | Type | Purpose |
| --- | --- | --- |
| `id` | text primary key | Input history entry ID。 |
| `project_id` | text not null | The project it belongs to; recall filters by it by default. |
| `session_id` | text nullable | The session that produced this input, used only for debugging/auditing. |
| `text` | text not null | The raw user input; one that is empty after trim is not written. |
| `kind` | text not null | `prompt`, `steered_input` or `slash_command`. |
| `time_created` | integer | Creation time. |

Indexes:

- `input_history_project_time_idx(project_id, time_created desc, id desc)`
- `input_history_time_idx(time_created desc, id desc)`

Write semantics:

- Consecutive duplicate inputs are deduplicated by project; if the latest `text` of that project is the same, no record is added.
- After writing, within the same transaction the old records after the global 101st are deleted.
- A write failure must not block the prompt submission; the caller records a structured log and continues.

## Table: `permission`

Project-level permission rules. The first version does only the project scope, and does no session/global persistence. The `Allow once` of the approval UI is not written to this table; `Always allow in this project` is written to this table.

| Field | Type | Purpose |
| --- | --- | --- |
| `project_id` | text primary key | Project ID。 |
| `time_created` | integer | Creation time. |
| `time_updated` | integer | Update time. |
| `data` | json not null | The Permission ruleset, shaped like `{ "version": 1, "allow": [{ "toolName": "Bash", "ruleContent": "npm run:*" }], "deny": [], "ask": [] }`. |

## Write policy

Behavior boundaries:

1. When creating a session, write `session`.
2. When the user submits a prompt, write one `message(role=user)` and several `part(text/file/agent)`.
3. When the assistant starts, write one `message(role=assistant)`, then write a `step-start` part.
4. Each reasoning block and each text block of the assistant reply is written as one `part`, with `blockIndex` (model output order);
   do not create a new row per token. An ordinary reply is written after the stream ends; a server-side tool round is written during the stream. See
   [Assistant content block order](./model/assistant-block-order.md).
5. A tool call only updates the state of the same `tool` part: `pending -> running -> completed/error`, and every write carries the same `blockIndex`.
6. When the assistant completes, update the `time.completed`, cost, tokens and finish of the assistant message, and write a `step-finish` part.
7. compact, retry, patch and snapshot are all parts, and no dedicated table is added.

Performance constraints:

- Streaming text updates must be debounced, for example 250-500ms or written once a fixed character threshold is reached.
- Tool output does not continuously write the complete stdout while running; `completed.output` is written once on completion.
- The writes of the same stage of message and part are put in a transaction.
- The transaction body (`begin immediate` to `commit` / `rollback`) calls only synchronous writes and must not `await`: all sessions of a process share one connection, and after `await` yields execution, other writes would mix into this transaction (silently lost with the rollback) or hit a nested transaction error. The repository layer provides a `*Sync` version for this, and the original async functions are unchanged.
- Force a flush of the current message / part before stop, crash and process exit.

## Recovery policy

When recovering a session:

1. Read `session`.
2. Read `message` by `(time_created, id)`.
3. Read the `part` of each message by `(message_id, sequence)`; ordered assistant messages are then sorted by `blockIndex`.
4. Assemble back `MessageWithParts`.
5. The context builder then decides which parts enter the model context, for example ignoring `ignored`, handling the compact summary, and trimming tool output.

Do not restore the model context from `session_entry`. It can be used for the UI timeline or a lightweight API.

For interactive clients there are additional constraints:

- After `resume`, the historical `user / agent` transcript on the TUI, Spark app-server or a future GUI interface must also be rebuilt from the same `message + part`, and not just show a "session resumed" hint.
- The recovery source of the UI transcript is still `message + part`, and `session_entry` can only be a lightweight timeline / index cache, and must not become the sole source of truth.

### Resume v1 contract

The first version of resume promises to restore the model-visible context, keep writing into the same session, and provide the interactive client with the data needed to rebuild the historical transcript; it still does not restore the in-process runner, shell, pending permission or unfinished external I/O.

Entry forms:

- `forge --resume <sessionId>`: resume the specified session. `sessionId` is `session.id`, usually shaped like `sess_...`, from the CLI `--json` output or the session list response; do not pass `traceId`, `turnId`, `messageId`, `partId` or `toolCallId` to `--resume`.
- `forge --continue` / `forge -c`: resume the most recent unarchived root session of the current directory.
- `--resume` and `--continue` are mutually exclusive.
- If the specified session does not exist, is archived, or its message/part data is corrupted, the CLI returns a structured session error, and does not silently create a new session.

Resume flow:

1. Read the `session` meta information, and switch the runtime's `workingDirectory` to `session.directory`.
2. Initialize the system/context sections of the current version. Dynamic context such as AGENTS.md, tool declarations and environment information is not copied from the old transcript, but re-resolved at resume time.
3. Read `message + part`, and get the active chain by the compact rules.
4. Convert the active chain into the provider-visible `MessageHistory`.
5. Mark `sessionPersisted = true`, and later turns keep writing into the original session.
6. Append a `session_resumed` event and a structured log, recording the restored message count, part count, interrupted tool count and the resume directory.

Provider-visible recovery rules:

- A `user` message only concatenates the `text` parts that are not `ignored`; for `file` parts the first version keeps only a readable placeholder, and multimodal recovery is connected later.
- `assistant` message: an ordered message restores the unmerged reasoning / text blocks and tool calls by `blockIndex`; an old message concatenates
  the `text` parts, and turns `tool` parts back into assistant tool calls. The browser end-of-turn screenshot tool part does not enter the model context.
- A `completed` tool part is turned into a tool result; when there is `state.attachments`, provider-neutral media blocks are rebuilt in order from the artifact,
  and when there is no attachment `state.output` is still used. When `metadata.providerIsError` is true
  it carries `is_error`, otherwise it does not.
- An `error` tool part is turned into a failed tool result.
- A `pending` / `running` tool part is always turned into a failed tool result, with the content `[Tool execution was interrupted before resume]`. This avoids the provider receiving a dangling tool call.
- An unfinished assistant message with no valid text, reasoning or tool part does not enter the model context.
- Each restored entry carries a `time` (not entering the provider request): the assistant message and its tool result take
  `time.completed`, and when missing take `time.created`; the others take `time.created`. The silent reminder is timed by it, with rules in
  [Meta User Context](loop/meta-user-context.md)「Silent-turn reminder」。

Compact recovery:

- If a `compaction` part exists, the active chain starts from the last `compaction` message.
- If `compaction.tail_start_id` exists, a later implementation can restore summary + tail; the first version first truncates by the last compaction boundary, ensuring that restarting after compact does not stuff the old history back into the context.
- If the compaction metadata is corrupted, conservatively load the parsable messages and write a structured warning, and a later turn can compact again.

`--continue` filters by the current directory:

- The first version uses the unarchived root session with `session.directory = cwd`.
- When worktree / project-relative `path` is supported later, it can be extended to match by `path` prefix.

## Edge Cases

### The user stops model generation

The running state is not stored in the database; the in-process `SessionRunState` is responsible for cancel.

Persistence result:

- The text/reasoning parts already generated keep the content of the last flush.
- The assistant message can have no `time.completed`.
- If the interruption is handled explicitly, the assistant message writes `error`, such as aborted.
- A running tool part is updated to `error` when it can be cancelled; when it cannot be cancelled or the process crashes, a `running` with no process runner seen at resume is shown as interrupted/stale.

No `run` table is needed.

### Context too long, compact needed

compact is also message/part, not a separate table.

Flow:

1. Set `session.time_compacting`, to avoid repeated compact.
2. Insert a user message containing a `compaction` part.
3. Generate an assistant summary message, `summary: true`.
4. `compaction.tail_start_id` points to the tail message still kept after compact.
5. If old tool output no longer needs to enter the context, mark it on the `time.compacted` of the tool state.
6. Clear `session.time_compacting`.

When restoring context, the context builder uses the summary message plus the tail messages, and does not re-read the full history.

### Multimedia resources

Multimedia is not stuffed into the message text.

- Files uploaded by the user or produced by tools use the `file` part.
- `file.url` points to a resource in storage/artifact.
- `mime` decides whether the model handles it as an image, text, audio and so on.
- `source` records the origin, such as workspace file, symbol, MCP resource.
- When a tool result carries attachments they go in `ToolStateCompleted.attachments`, whose type is also `FilePart[]`.

The database stores references and metadata, and the binary content goes through storage/artifact.

`FilePart + artifact` is the cross-provider source of truth. base64 belongs only to the current provider request projection, and must not be the sole persisted content of
a message/tool part. Switching models or providers within a session, and cold resume after exit, must both regenerate the wire form needed by the current provider from the
artifact; therefore
a media artifact write failure must not be silently turned into an unrecoverable completed tool part.

### Bash very long output

When a tool completes, `completed.output` is a string.

The first version must not add a `tool_output` table. Handling rules:

- While running, keep only the in-memory buffer and the UI preview, with no frequent database writes.
- On completion write the `tool` part once.
- When entering the model context it can be truncated by the tool output budget.
- After compact, mark `time.compacted`, meaning the old output has been absorbed by the summary.

If SQLite size later becomes a real bottleneck, extend `output` into an artifact reference; this is not the first version.

### User rewind / revert

Use a session-level `revert` field, and do not build a table for every checkpoint.

revert flow:

1. `assertNotBusy(sessionID)`; rewind is not allowed when busy.
2. Find the target `messageID` / `partID`.
3. Record the current snapshot, and write it to `session.revert.snapshot`.
4. Collect the `patch` parts after the target, and roll back the file system.
5. Compute the diff summary, and write `summary_additions`, `summary_deletions`, `summary_files`, `summary_diffs`.
6. If the user confirms cleanup, delete the messages after the target; if there is a `partID`, delete the parts from that part onward within the same message.
7. Clear `session.revert`.

On unrevert:

1. If there is a `session.revert.snapshot`, restore the snapshot.
2. Clear `session.revert` and the summary.

### Fork session

fork does not need to copy complex state.

- The `parent_id` of the new session points to the original session.
- The title is computed only from the parent title: with no trailing `(number)` append `(2)`; if there is one, add one to that number, for example `Task -> Task(2) -> Task(3)`. Only a decimal number in trailing ASCII parentheses is recognized, and existing same-name sessions are not queried; repeated forks of the same parent task may have the same name. The title source is still `generated`, side chat titles are unchanged, and historical titles are not migrated.
- `directory`, `path`, `permission` can be initialized from the parent session.
- Whether message/part are copied depends on the product behavior: if the history needs to be edited independently after the fork, copy it into the new session; if it only references the parent history, the context builder reads the parent chain.

The first version recommends copying message/part, which is simple, offline-capable and easy to understand.

#### Separating session cwd from workspace (managed worktree)

Product spec: `docs/git/worktree.md` §1.1, §6.6, §9.3. A managed worktree is only the cwd of the session: the workspace key, the CLI process and the sessions-index all belong to the project.

| Item | Rule |
| --- | --- |
| Create | V4 `createSession` can carry `cwd`. The workspace ref of the session = `{ workspaceKey: obtained from workspaceId (the project), workspacePath: cwd }`; a remote workspace carrying `cwd` returns `guard.worktreeCwdLocalOnly` |
| Persistence | `session.directory` / `path` = cwd; `workspace_id` still stores only the remote identity (empty for local). No column is added to the session table |
| Ownership | The `workspace.workspaceKey` of the live record is the project key, and enters the sessions-index of the project. A directory scan on a cold list cannot see these sessions; on Host subscribe the `worktreeSessionIds` provides the ids exactly, and the CLI only reads, and returns the session only after confirming it belongs to that workspace; `sessionsIndex/reconcile` uses the same judgment. The ownership judgment (`isLocalSessionDirectoryInWorkspace`, with the file system part in `classifyLocalSessionDirectory`): the cwd and the workspace are the same real directory (realpath); or the cwd is mapped back to that real directory by the managed worktree resolver; or the cwd is a deleted managed worktree, in which case only the `projectID` persisted at creation (§6.6.3) is authoritative, and CLI facts such as delete and rename are written back as usual. projectID is a lossy slug, and is not a general ownership proof. Cold resume / activation validation and the cold list share this one function (the execution path requested at activation must also pass) |
| Cold resume | When the Host carries a local workspace: if the path and the storage directory are the same directory the requested path is kept; if different, the execution path takes the storage directory (the cwd is unchanged after creation), and the key still takes the request. V4 queries and command envelopes that cold-resume outside of subscribe also carry the `workspace` injected by the Host (product spec §9.3), and the gateway passes it to cold resume as is |
| Reverse request | Requests sent to the Host such as official MCP authorization headers use the session's `workspaceKey`, and are not recomputed from the MCP's working directory; the MCP connection pool (including workspace-level shared connections) is still grouped by cwd, because the working directory of a stdio process is the cwd |
| Project identity | The permission `project_id` and the project memory directory are derived from the path of the cwd mapped back to the source repo (`AgentRuntimeConfig.projectDirectory`), with the same resolver as Hook Trust; on mapping failure by cwd |
| External key | External fields such as Hook Trust admission and review requests use the key of the workspace the session belongs to (`SparkAppOptions.workspaceKey`) |
| Capability | `runtime/capabilities` returns `worktreeCwd: true`; an old CLI silently drops these fields, and the Host must confirm first |

"Worktree created": `createSession.worktreeCreation = { path, sha, ref, output }` is first recorded in the runtime, and after the first round's `ensureSessionPersisted` and before `TurnStarted` it is written as a timeline part (`timelineType: "worktree_creation"`, `display: "worklog"`, `providerVisibility: hidden`, not entering the model context), and a `WorktreeCreated` event is emitted. The projection puts a `timelineMarker { type: "worktreeCreated" }` at the top of the round (`lightBoundary`) at the first `TurnStarted`; cold resume synthesizes the same event from the timeline part.

#### fork to a managed worktree (`forkAssistant.targetCwd`)

V4 `forkAssistant` can carry `targetCwd: { cwd, childSessionId, worktreeCreation }`. Without it the behavior is unchanged. With it:

| Item | Rule |
| --- | --- |
| child ID | Uses the `childSessionId` pre-allocated by the Host |
| `directory` / `path` | `cwd` |
| `workspaceID` | Inherited from the parent session (empty for local), and the child still belongs to the workspace of the parent session |
| `projectID` | Derived from the path of the cwd mapped back to the source repo (same as above) |
| `permission` | The session-level `allow` rules are removed (they are bound to the parent cwd); `deny`, `ask`, `mode`, `scope`, `version` are kept as is |
| Conversation | Only the conversation before the stable boundary is copied, with no rollback and no restore of any checkpoint; a `worktree_creation` part is appended to the host message where the fork separator marker is |
| Run ownership | Same workspace and process: the child registers in the current CLI process as usual, and the record's execution path takes the child's persisted cwd |
| Remote | When the parent session is in a remote workspace it returns `guard.worktreeCwdLocalOnly`, and writes no data |
| Idempotency | Keeps the command fact of `(parent session, sourceCommandId)` |

### Permanent deletion (project data deletion)

An ordinary delete writes only `time_deleted`. When in Settings -> Projects the user checks "Also delete Spark data", the Host hands over the session IDs and directories via `v4/storage/sessionData/purge` (product spec: `docs/superpowers/specs/2026-10-24-project-management.md` "Permanently delete data"):

- Descendants expand only along attached sessions: `parent_id` with `task_type ∈ {selection_side_chat, workflow_child, subagent_child, nested_workflow_child}`, plus `session_task_link` child sessions. The `parent_id` of a fork also points to the source session, but it is an independent task and does not expand.
- A session loaded in this process and busy (in-flight turn, pending interaction, queued command, residency blocking work) is kept as a whole tree; an idle one is released in the same order as the `deleteSession` execution surface, but only the running state is released and `session.removed` is not published: when a file or row deletion fails the session is still a live fact, and the Host must not treat it as deleted first.
- When an attachment is still referenced by an undeleted session that is not being deleted this time, the whole tree is kept (`kept.reason = "referenced"`). fork, rollback and workflow transcripts copy parts by value, and `forge-artifact://<source session>/<id>` still points to the `artifacts/<sid>` of the source session; references are judged by the URI in the part content (not depending on the fork lineage, covering any copy path), and references from soft-deleted sessions do not count. After one tree is kept, the trees it references also become referrers that are "not deleted this time", iterating to a fixed point.
- First delete `cli/{artifacts,exec,agents,sessions}/<sid>` and `cli/{debug,rollout}/model-io-<sid>.jsonl`, and after success delete rows in one transaction: `input_history`, `dwf_run`, `workflow_run` have no cascading foreign key and are deleted explicitly; the rest cascade through foreign keys. If a file fails, no rows are deleted.
- The directory's memory is deleted whole, `memories/projects/<slug>-<hash>` (the same resolution function as the runtime).
- Only after both files and rows are deleted successfully is it removed from all sessions-index projections, to prevent the next snapshot from bringing the session back.
- The database `auto_vacuum = none`, deleting rows does not shrink the file; the returned byte count counts only deleted files.

### Crash recovery

On recovery it does not try to restore the in-process runner.

- An assistant message with no `time.completed`: marked as interrupted.
- A tool part that is `running`: marked as stale/interrupted, and when necessary the user is allowed to retry.
- A session with `time_compacting`: clear it and re-judge whether compact is needed.
- A session with `revert`: show a state that can be cleaned up / unreverted.

## Spark first version interface

The persistence module exposes only these capabilities:

```ts
interface SessionStore {
  createSession(input: CreateSessionInput): Promise<SessionInfo>;
  updateSession(input: UpdateSessionInput): Promise<SessionInfo>;
  getSession(sessionID: SessionID): Promise<SessionInfo>;
  listSessions(input: ListSessionsInput): Promise<SessionInfo[]>;

  saveMessage(input: MessageInfo): Promise<void>;
  removeMessage(input: { sessionID: SessionID; messageID: MessageID }): Promise<void>;

  savePart(input: MessagePart): Promise<void>;
  removePart(input: { sessionID: SessionID; messageID: MessageID; partID: PartID }): Promise<void>;

  messages(input: { sessionID: SessionID }): Promise<MessageWithParts[]>;

  setRevert(input: {
    sessionID: SessionID;
    revert: SessionRevert;
    summary?: { additions: number; deletions: number; files: number; diffs?: FileDiff[] };
  }): Promise<void>;
  clearRevert(sessionID: SessionID): Promise<void>;
}
```

The business layer depends only on this interface, and does not touch SQLite, fs or a specific ORM directly.

## Runtime integration contract

The prompt loop of `core` expresses persistence intent only through the `SessionStore` port, and does not depend on SQLite, file paths, table structure or adapter internals.

- Each runtime instance calls `createSession` once when it first executes a turn. The `directory`/`path` of the session come from the `workingDirectory` of the runtime config, and fall back to the current process directory only when it is not configured.
- After the local TUI is explicitly enabled, the runtime can initiate a session title sidecar request after the first real user turn completes. Headless `--prompt`, `--target` and the Spark app-server do not enable it by default, to avoid extra background model calls in script and protocol scenarios. Title generation uses `ModelRole.Lite`; when `model.lite` is not configured it resolves to the current default/main model. Writing back `session.title` must carry `expectedTitleSources`, to avoid a late generated title overwriting a user custom title. For the full contract see [`session-title-generation.md`](./session-title-generation.md).
- Each user input first saves a `user` message, then saves the text part; attachments are saved as file parts. The message and part use the same `traceId`, making it easy to link them with the event log and logs.
- Each model request creates an `assistant` message, first saves the unfinished state, then saves text/tool/step parts according to the response, and finally writes back `time.completed`, `finish` and the token statistics with the same message id.
- A tool call part writes the `pending`, `running`, `completed` or `error` state in turn with the same part id. This way the adapter can express the final state with upsert semantics, and the intermediate states can also be seen from the logs.
- A tool completed part must persist bounded display metadata from the same source as the live result event.
  For example the file diff of `Edit` / `Write` comes from `tool_call_result.result.display` in the live TUI,
  and from `part.state.metadata.display` in resume; the two must not be generated on diverging paths.
- When `sessionStore` is not configured, the runtime must keep working on the event store alone; when `sessionStore` is configured, persistence errors bubble up by default, so that the CLI entry formats the failure uniformly, and the core layer does not swallow half-persisted problems.
- After each successful `createSession`, `saveMessage`, `savePart`, write a structured debug log containing at least `traceId`, `sessionId`, `turnId`, the message/part id and the event name.

## Implementation order

1. In `docs` v2 first fix the `SessionInfo`, `MessageInfo`, `Part`, `SessionStore` schemas.
2. Implement the SQLite adapter and migrations.
3. Connect the prompt loop: user message, assistant message, part update.
4. Connect resume: restore the context from `message + part`.
5. Connect stop: flush the current part, and clean the in-memory runner.
6. Connect compact: `compaction` part + summary assistant.
7. Connect revert: `session.revert` + snapshot + patch cleanup.

This is the main line of persistence: a few tables, message/part JSON carries the business structure, the running state stays in memory, and compact/revert are both expressed through existing message/part/session fields.

### High-speed card ownership metadata

`metadata.highspeed.ownerKey` is an optional stable anonymous account ownership, saved with the original object and cold-resumed, and no credential is added. Only after the CLI declares `highspeedCardOwner` does the Host send this field; an old endpoint still receives the original schemaVersion=1 metadata. A metrics update only merges fields and does not lose ownerKey; an old record with unknown ownership stays unknown.

## Permanent deletion of archived sessions

Archive management uses the separate V4 `storage/sessionData/deletionPreview` and `deletionExecute`, and does not change the old soft delete and project data cleanup semantics. For the product scope see the [archive spec](../../../../../docs/superpowers/specs/2026-09-11-archive-management.md).

- The CLI is the sole writer of the body and files; the Host only validates the archive state and clears its own index. The preview revision pins the owned tree, references and file list, and re-checks before execution.
- The batch preview `storage/sessionData/deletionPreviewBatch` takes `{ items }` as input, and the result returns `{ preview }` or `{ error: { code } }` in order. For one batch of roots, the storage layer `inspectSessionDeletions` does only one fork scan, one runtime presence read and at most one round of reference SQL per call; the preview calls at most two rounds (the first round checks as having no artifacts to get the owned tree, and roots with artifacts get one more round of references), and hits are attributed to their respective roots by referenced session; the result is consistent with calling one by one. A root whose owned tree has no artifact files and whose deletion credential has no retained attachments skips the reference scan; the preview, execution and the re-check under the write lock use the same judgment. When the whole batch storage call throws, roots are re-checked one by one, and only the roots that still fail are recorded as single-item errors.
- `session_runtime_presence` registers the runtimes held by processes; when held by another live process the deletion is refused, and a timeout is not used to decide that a process has exited. This process checks requests, initialization, running tasks, queued input and interactions.
- `session_purge` stores only the target ID, operation ID, directory identity, retained attachment IDs and completion state. SQLite transaction admission and write triggers prevent new runtimes, body writes, derived sessions and references. It does not store messages or titles.
- `0025_session_permanent_deletion` keeps the published SQL and checksum. A database already recorded keeps verifying and then skips; when not recorded but part or all of the same-version structure already exists, `apply` only fills in the missing tables, indexes and triggers, keeps the existing data and deletion credentials, and then the original migration transaction records it. This guard does not rewrite existing objects of the same name, and does not repair incompatible table structures.
- The order is admission -> release idle runtime -> delete private files -> delete owned tree data rows -> mark complete -> remove Host index. If any step fails the credential is kept, and the user retries to continue cleanup; a partially deleted session cannot be restored as an ordinary session. After completion the same ID cannot be rebuilt.
- Independent forks are kept; attachment files still referenced by a retained session are left, and the original conversation body continues to be deleted. Published shares, working directories, exports, backups and system logs are not linked. No forensic-grade disk wipe is promised.
