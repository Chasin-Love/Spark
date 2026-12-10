# Rewind and Compact coordination design v2

## Document positioning

This doc defines the shared state model of rewind, checkpoint and compact in Spark v2. It is not a UI design draft, nor the implementation detail of the file-restore adapter; it first fixes three things:

- Which conversation rewinds are legal after compact.
- How file checkpoints from before compact remain usable.
- How message attachments and large-file artifacts are kept or degraded across compact, rewind and fork.
- Which recoverable, auditable contracts rewind / checkpoint need to enter.

Compact governs the model-visible context; rewind governs the recovery of session and workspace state. The two share the session event log and message/checkpoint anchors, but must not directly tamper with each other's history.

For the phased implementation plan of conversation rewind see [`rewind/plan.md`](./rewind/plan.md). That plan lands the contracts of this doc into the implementation order of the runtime, session store, TUI and Spark app-server, and records the semantic boundaries to keep.

## Auto Compact trigger basis

The trigger of auto compact must prefer the real input token usage returned by the provider, not a local character estimate. After each model request completes, the runtime records the `usage.inputTokens` of that request, the provider-visible message count at request time, the model reference and trace information; when the next auto compact judgment is entered:

1. If a usable real `usage.inputTokens` exists, use it as the baseline token count.
2. If assistant, tool or user messages were appended after the last request, only the new messages are estimated locally and added to the real baseline.
3. Only when there is no real provider usage does it fall back to a full local estimate of the current active chain.

The reason is that OpenAI-compatible providers may differ by orders of magnitude from the local estimate in tokenizer, tool schema, reasoning or server-side wrapping; the real server-side usage is the highest-priority source of truth for the compact decision.

The local estimate is a conservative watermark judgment when provider usage is unavailable. It must count both the ordinary body text and the text of the
`reasoning` block; it must not reuse a helper that projects only visible body text and then count reasoning as 0.
The `reasoningTokens` returned by the provider are already included in `outputTokens`, and must not be
added again when reusing the usage anchor. This estimate still uses character counts to approximate tokens, does not promise to match a specific provider tokenizer exactly, and does not modify
canonical history or provider-specific reasoning replay rules.

If the provider indicates context overflow through a finish reason, for example `model_context_window_exceeded` in GLM SSE, the runtime must normalize it to `ModelContextExceeded`, trigger reactive compact or throw up a structured error, and must not treat empty content as an ordinary `end_turn`.

## Core principles

### 1. The event log is the source of truth

All compact, checkpoint and rewind append events or parts and do not delete old history. The UI can hide the scrollback before compact, and the provider active chain can start after the compact boundary, but audit and advanced recovery should still be able to find the old state from the event log or transcript.

### 2. The active chain is the model-visible projection

After a full compact, the active chain by default contains only:

```text
compact boundary
compact summary
preserved messages
attachments
hook results
messages after compact
```

So a conversation rewind by default can only select messages inside the active chain. Selecting a message before the compact boundary cannot pretend to be an ordinary rewind.

### 3. Workspace checkpoints are independent of conversation visibility

File modification checkpoints should not be deleted because of compact. Even if a checkpoint's anchor message is already covered by compact, a file-only rewind can still be executed. After execution a new `rewind_triggered` event must be appended, and the next round of model context must say which checkpoint the workspace was restored to.

### 4. A conversation rewind across the compact boundary uses an append-only branch cut

When the user goes back to a conversation point before compact, the current session does not physically delete old messages/parts, and does not automatically
create a child. The session persists `keptMessageIDs + branchCutAfterMessageID + branchGeneration`, and the active
branch consists of the kept prefix and new messages after the cut; only then is the last compact
boundary selected inside the active branch to build the provider history. The cut-off compact summary/boundary, microcompact, context usage
and read-file derived state must be rebuilt, and no model-visible reminder describing the old prompt may be appended.

### 5. Attachment artifacts are independent of workspace checkpoints

Images, PDFs, binaries and large-text previews in user messages are session input artifacts, and not workspace mutation checkpoints. When a file-only rewind restores workspace files, it should not reinterpret attachments already committed; when a conversation rewind cleans up messages/parts, it should not immediately delete attachment artifacts either. Attachment artifacts are GC'd late through reference counting or an unreferenced scan.

## Rewind scope

`RewindScope`：

- `conversation`: restores only the model-visible message chain, and does not change files.
- `workspace`: restores only the file/workspace snapshot, and does not change the conversation active chain.
- `both`: restores both conversation and workspace.

`RewindStrategy`：

- `active_chain`: the target can still be rebuilt from the append-only transcript and the current session can apply it directly; crossing the compact boundary is allowed.
- `file_only`: the target checkpoint is restorable, but the conversation target is already covered by compact.
- `fork_required`: kept only for explicit fork/workspace fork results; conversation edit/retry no longer hits this policy because of compact.
- `unavailable`: the target does not exist, or there is no usable checkpoint.

## The intersection of Compact and Rewind

### Full compact

A full compact writes `CompactBoundary.lastSummarizedMessageId`, meaning the last message before the boundary that was covered by the summary. After that:

- The active chain starts from the compact boundary.
- Conversation checkpoints from before compact by default do not appear in the ordinary message selector.
- File checkpoints from before compact can appear in the advanced checkpoint list, but must be marked `covered_by_compact`.

### Partial compact

A partial compact must record `preservedSegment`:

- `headMessageId`
- `anchorMessageId`
- `tailMessageId`

If the target is in the preserved segment, a conversation rewind can be handled per the active chain. If the target is covered by the summary, it is handled by the full compact rules.

A partial compact cannot split a tool_use/tool_result pair, and cannot split the thinking/tool blocks of the same assistant message id. The old compact boundary and old compact summary must be removed from the segment kept in the `up_to` direction, to avoid a backward scan hitting the old boundary.

### Persistence and cold resume of the recently kept segment

The recent groups already selected by auto/reactive compact do not enter the summary, and must keep the same persisted content in live and in cold resume. The existing assistant-started round is the selection unit: the persistence side takes the most recent groups by the same group count, and then records the original `headMessageId / tailMessageId`; the message count obtained in the runtime by source filtering must not be used to slice another candidate list in the database. `keptMessageCount` is computed from the actually selected persisted records, serves only as a statistic, and must not in turn decide the range.

The user, coordinator, subagent replies, background task notifications and persisted Runtime Attachments inside a group all keep the original text, identity and presentation marks. `synthetic`, `model-only` and `source` express input identity or UI visibility, and are not a basis for dropping provider context. Tool results are restored together with the tool parts of the assistant they belong to. Compaction control records, timeline records with `providerVisibility=hidden` and failure records with no model content continue to be excluded; request-local hints add no persisted copy, and are still generated by their own lifecycles.

```text
runtime most recent N assistant groups ──> kept as is in live
                  |
the active session likewise takes the most recent N groups ──> save the range ID ──> cold resume the whole range
                                                    |
                                     unified MCS / non-MCS projection
```

Reuse the existing range schema, and do not migrate the old database. Old ranges also restore the synthetic/attachment already in them; messages that were wrongly excluded from the range at the time cannot be inferred from the historical range, and the boundary is not extended retroactively. The kept segment takes part only in the provider history, and does not change the latest message anchor of the timeline after compact. Desktop continuous and phone replayable continue to consume the same CLI authoritative history, and do not change their respective transport and recovery boundaries.

The regression must go through actual compact boundary persistence and cold hydration, and verify under the MCS switch the original text, the complete reminder, the role, the tool batch and the counts; a test that only copies runtime entries cannot prove cold resume is correct.

### Context layout after Compact

The order of the compaction result (boundary -> pre-request announcements -> summary -> kept segment -> compaction attachments):

```text
[context prefix (system)]
[pre-request announcements] context_prefix -> session_context -> date   only when the kept segment is non-empty; sources the kept segment already has are not repeated (the same for date: when the kept segment has a date announcement, it is not put even if expired, and a later request announces the change once at the end). context_prefix recognizes only the complete block: when the kept segment has only increments a complete block is also put; when the kept segment has a complete block it is not put, and the content change is appended as an increment by the next request (reason `compaction`)
[summary]
[kept segment]
[compaction attachments] file recovery (body on the user side, see below) -> task_status (background task status) -> plan_file_reference -> runtime_mode (the complete reminder under plan mode, not sent when the kept segment already has a complete reminder)
                  → tool_search_announcement → agent_listing_delta → skills_listing → environment → model
                  → output_style_instructions → language
```

- The body of file recovery (call description and result) is a user-side `<system-reminder>` under both MCS switch states, merged as an ordinary user message: it is not merged into the preceding tool result (the kept segment of auto/reactive may end with a tool result, and the body is a separate text block after the tool_result in the same user message); when immediately preceded by user text, that text ends with a newline (when two bodies are adjacent, the call description ends with a newline). The body, like the other compaction attachments (including the reference hint for an over-large file and plan_file_reference), takes part in bubbling, passes over the user input, and attachments keep their generation order; so under MCS the body is before the user input and the other attachments are at the end of the user run. When MCS is supported the other attachments are system, and one system message is composed at the end of the user run in the order of the table above; when MCS is not supported they are all user-side reminders, in the same order.
- File recovery (body source `resume_referenced_session_context`, reference hint source `compact_file_reference`) re-reads the current files on disk after the summary returns, and does not use the cached view in the read state:
  - Candidates: the records left by `Read`, `Write`, `Edit` in the read state before compact. Records from Bash backfill, Recall injection, the initial `MEMORY.md` record and workflow drafts are not chosen; plan files, instruction files already loaded into the context prefix, and files under `.codex/memories/`, `docs/superpowers/plans/`, `.git/` are not chosen; files that were Read in the kept segment are not chosen (paths are compared after being resolved against the current working directory; a Read that returned `file_unchanged` does not count, since it only points to an old result already summarized).
  - Selection: take 5 from newest to oldest by time, then read; a file that fails to read or is skipped still takes a slot. Records written by this process (including records rebuilt by rewind) are sorted by the file's `mtimeMs`, and records restored by cold resume (`restoredFromSession`) are sorted by read time; when `mtimeMs` is missing the read time is used.
  - Reading: the whole file, with no `offset` / `limit`. It does not go through the tool call flow: no hook, tool event or permission popup; only files hitting a read-permission deny rule are skipped, and ask rules read as usual; the judgment shares the same mode and rule judgment with the Read tool call, and the rules are loaded only once. Rules match by the original string, so the recorded normalized path and the original spelling of the tool input (`requestedPath` of the read state: live is recorded by the tool, cold resume takes it from the tool part's input) are each judged once, and a hit on deny by either skips it: a file whose Read with the same spelling was denied is not filled back. The record written back after filling back keeps the original spelling. The plan file and the filled-back files are read in parallel. Only text files are filled back: images, video, PDF and files that fail the Read precheck (binary, device files) are skipped. The read is passed a cancellation signal and checked once more after reading; on cancellation the whole compact is cancelled and produces no attachment.
  - Content: two bodies per file, each wrapped in a `<system-reminder>`: `Called the Read tool with the following input: {"file_path":...}`; `Result of calling the Read tool:`, followed after a newline by the original Read tool result. When the estimate exceeds 5k tokens, or exceeds the Read file size limit, only one reference hint is put ("Note: ... was read before the last conversation was summarized, but the contents are too large to include. Use Read tool if you need to access it."). Accumulating in order, files whose total exceeds 50k tokens are dropped without a hint (with a single file at most 5k and at most 5 files this does not actually trigger).
  - Read state: the live table after compact contains only the filled-back files; for the recording rules and the behavior after restart see "After Compaction" in [Read File State Resume](tool/17-read-file-state-resume.md).
  - The filled-back content is persisted together with the compaction attachments, and cold resume reads the same bytes and no longer re-reads the disk; existing compactions are not rewritten.
  - Old archives: the body written by old versions is one message (the call description and result joined by `\n`), and the reference hint also uses `resume_referenced_session_context`. After the delivery of the source is changed to the user side, both kinds of old entries are on the user side after cold resume and projected by the body merge rule; the first request of such a session after the upgrade misses the cache once. When an old version reads `compact_file_reference` it handles it as an unknown source and replays it as ordinary user text, with no error.
- Background task status (`task_status`): after the summary returns, read this runtime's task registry once, and never read it again afterward. Only tasks of the current branch (`branchGeneration`) are taken, agents first and then Bash, each in registration order, one entry per task:
  - agent (`local_agent`, with no distinction between foreground and background): those running; and those ended with `completedAt` less than 30 seconds before this read.
    - Running: `Background agent "<desc>" (<id>) is still running. Do NOT spawn a duplicate. You will be notified when it completes. Send it a message with SendMessage if you need a progress report before then.`
    - Stopped (`killed` / `cancelled` / `stopped`): `Task "<desc>" (<id>) was stopped.`
    - Other ended states: `Task <id> (type: local_agent) (status: <status>) (description: <desc>)`; with an error it is followed by ` Delta: <error>`; finally followed by ` Send it a message with SendMessage to retrieve its result.`
    - When there is no SendMessage tool, the sentence containing SendMessage is removed. The text carries no output file path, consistent with the "Do NOT Read or tail this file" of the launch receipt. The `&`, `<`, `>`, control characters and U+2028, U+2029 in `<desc>`, `<id>`, `<status>`, `<error>` are written as HTML entities.
  - Bash (`local_bash`): only those running and moved to the background are taken. `Background shell <id> ("<desc>") is still running (command, shown on one line: \`<command>\`). Do not start it again; to restart it, stop it with TaskStop first. You can read its output at <path>.` The command is stored with the task at registration. The description and command are first squeezed into one line: remove invisible characters (unpaired surrogate code points, format characters, private-use characters, unassigned code points and Default_Ignorable characters) and control characters (`\t\n\v\f\r` are treated as whitespace), replace consecutive whitespace with one space, and strip leading and trailing whitespace. Then they are truncated to 200 and 500 UTF-16 code units respectively (without splitting a surrogate pair), and the truncated part is written as `... [+N chars]`. When there is no command the parenthesized part is removed; when there is no output file, or no Read / Bash tool, the last sentence is removed. The `&`, `<`, `>` in `<id>`, the `<`, `>` in `<path>`, and the control characters and U+2028, U+2029 in both are written as HTML entities; the description and command are not HTML-escaped, and the nested `system-reminder` tags and other reminders in them are neutralized by the wrapper layer like any other reminder.
  - Workflow runs are not filled back. A child runtime has only its own registry, and reports only its own background Bash.
  - Delivery is the same as the other compaction attachments: in system when MCS is supported, and a user-side `<system-reminder>` when not. It is persisted with the compaction attachments, and cold resume replays the archived original text and no longer reads the registry.
  - A task that ends after the read has its terminal notification delivered by the original queue, ranked after compaction. An ended agent whose notification is still in the queue at compression time gets both one fill-back and one notification. An agent ended more than 30 seconds ago is not filled back, and the model has to find it again through the agentId in the summary.

- Input attachments run before compaction and belong to the kept segment or are summarized; the same request no longer collects input attachments after compaction, and runs only the pre-request announcements deduplicated by history. When the kept segment is empty (manual compact), the pre-request announcements are appended at the end by the next request.
- `total_tokens_reminder` (see `loop/meta-user-context.md`, off by default, decided by a CLI argument or App setting when the runtime is created; when off, no reminder is produced before or after compaction, and the rules below take effect only when on): compaction does not restate it. The one collected before auto/reactive compaction is in the kept segment, and the summary request and the first request after compaction produce no new reminder. After auto and reactive succeed, the runtime adds the context amount of the most recent assistant with usage before compact to the rolled of the counter; manual compact does not add, and the next real user message restarts counting.
- Summary text: after the continuation prompt ("Continue the conversation...Pick up the last task as if the break never happened."), when the kept segment is non-empty `\n\n` and the footnote "The messages after this summary are the most recent messages from before compaction, kept verbatim. The summary was written without seeing them, so something it says has not happened yet may already have happened in them." are appended. The judgment is the same as the pre-request announcements (kept segment non-empty); manual compact carries no footnote. The footnote is persisted with the summary text, cold resume reads the same bytes; existing summaries are not rewritten.
- The summary is an ordinary user message and takes part in the newline rule of adjacent users as user input: the user text immediately before the summary (for example the pre-request announcements when the kept segment is non-empty) ends with `\n`. The basis for the judgment is `compactBoundary`, not the `legacy_synthetic` source (old background notifications also use this source).
- The compression prompt includes the user-message attribution note at the end of section 6 ("Only messages that actually came from the user (user-role turns) count as user messages...") and the newline after `</example>`.
- runtime_mode is restated by compaction: under plan mode one complete plan reminder is sent. It is not sent when the kept segment already has a complete reminder in the current plan segment (after the most recent exit from plan mode): auto/reactive compaction and input attachment collection are in the same loop, the kept segment may already carry the complete reminder collected this time, and sending one more would give two complete reminders and also count the complete/brief cycle once more. When the kept segment has only a brief reminder the complete explanation has been summarized, and the complete reminder is sent as usual.
- environment and model are restated by compaction: when the kept segment already has a complete environment block, environment is not restated, otherwise a complete block is sent with the snapshot of the most recent announcement in the pre-compact history; when the kept segment already has a model announcement, model is not restated, otherwise the most recent model announcement before compact is restated. When the pre-compact history has no corresponding announcement it is not restated, and the input attachment collection of the next request appends it (the complete environment block, the current model).
- output_style_instructions is restated after model: when the kept segment already has this source (including a reset) it is not restated; otherwise the most recent announcement before compact is restated, and when the most recent one is a reset it is not restated. It is not gated by the env_info of environment/model.
- language is restated after output_style_instructions: when the kept segment already has this source it is not restated; otherwise the most recent language announcement before compact is restated, and when the most recent one is a clear announcement it is not restated (see [Agent reply language](../../../../../docs/i18n/agent-reply-language.md)). Compaction does not read the reply language from the Host; a language change is appended by the next input attachment collection. Like output style it is not gated by env_info.
- Persistence: the pre-request announcements, summary and compaction attachments are written in the same transaction in the order of the table above (`SessionStorePort.commitMessageBundle`), and the storage order is consistent with live; written only when the summary is produced successfully. When the store does not implement this method they are written one by one, and on failure the records already written are deleted on a best-effort basis.
- Declaration: the compaction part of the summary (the same part as `compactBoundary.preservedSegment`) records the message IDs of the pre-request announcements in `metadata.compactLeadingMessageIds`. Only announcements before the summary are recorded; compaction attachments may be kept together with the last group at the next compact, and must not be written into this list.
- Cold resume: the pre-request announcements declared by the last boundary are placed before the summary. When slicing the `preservedSegment` range, the pre-request announcements declared by all summaries are skipped: the kept segment may fall inside the kept segment of the previous compact, in which case the range crosses the previous announcements and summary in storage order; these announcements are in the first group after compression, are always summarized by the next compact, and do not appear in the live kept segment.
- fork: remap `compactLeadingMessageIds`; IDs that cannot be mapped are dropped and do not block the fork (old versions copy this field as is on fork).
- Old version compatibility: the strict `compactBoundary` schema is not changed. `CompactionPart.metadata` does not enter the App protocol, and an old version ignores it when reading the part as JSON. On old version cold resume, the announcements before the summary are not in the range of `slice(boundaryIndex)` and are missed; a crossed kept segment may bring back the previous announcements. These two cases only affect context content and do not cause read failure.
- git status and branch: the rules only look at history (see `loop/meta-user-context.md`). When the kept segment is non-empty and has no `session_context`, compaction re-reads by the current directory through `ContextSourcePort.resolveGitContext` (the branch is read directly, without the polling cache), and announces before the summary only if it is a repo; when the kept segment is empty the next request reads it. The Git read goes only into the announcement and does not change the runtime context snapshot, and when the compact DB write fails no Git fact is left. A runtime with no context port reuses the session start snapshot.
- skills_listing: in the compaction attachments right after agent_listing_delta. It uses the same collector as the input attachment collection, replaying the already-sent fingerprints with the kept segment as history: when the kept segment has no list the full list is filled in, and when partly kept only the missing lines are filled in; the first request after compact carries the skill list. Spark does not retrieve skills already invoked. An already restored list is not rewritten, with rules in the root `docs/skills-live-catalog.md`.
- Instruction files and `MEMORY.md`: after the summary returns, re-read in parallel with file recovery (async IO, passed a cancellation signal). Only the instruction content and Memory index held by the runtime are updated, and the working directory, environment and Git prefetch mark are not changed. On a read failure the original content is kept and a warn is logged; on cancellation the whole compact is cancelled. The re-read result is first used only to generate the context_prefix before the summary (see the table above); it is handed to the runtime only after the compact is successfully written to the DB, and at the same time the reason of the instruction increment is changed to `compaction` (never changed back afterward). When compact fails or is cancelled, neither the runtime's content nor its reason changes. When the kept segment is empty the next request announces the complete block. The read state of `MEMORY.md` is written by the re-read content after the compact read state is set up. A runtime with no context port (subagent) does not re-read.

### File rewind after compact

When executing a file-only rewind of a checkpoint from before compact, the runtime must:

1. Validate that the checkpoint snapshot is available.
2. Restore the workspace snapshot.
3. Append a `rewind_triggered` event, `strategy=file_only`.
4. Append a synthetic user/status message that can enter the model context, describing the restored checkpoint, the file count and the risk.
5. Not change the compact boundary of the active chain.

### Fork rewind

`/fork latest` and `/fork <checkpointId>` create a new child session, instead of deleting or rewriting history in the current session. The goal of the first-version fork is to provide the experience of "start a new line from here", while keeping the implementation recoverable:

1. The current session keeps the full history and the compact boundary.
2. The `parentID` of the child session points to the current session.
3. The child session copies the message/part of the parent session from the beginning to the message where the checkpoint is, and regenerates message/part ids, to avoid primary key conflicts across sessions.
4. The attachment `FilePart` metadata is copied with the message/part; an immutable attachment artifact can share the URI or increase the reference count.
5. If the parent session's attachment artifact is missing, the child session must degrade the corresponding part to a `[Missing attachment: ...]` fallback, and record a debug event.
6. The runtime restores the workspace files in the checkpoint artifact.
7. The child session appends a synthetic user/status message, describing the fork source, checkpoint, restored files, attachment degradation and compact risk.
8. The current session appends a `session_forked` event; the TUI can switch the active app to the child session.

If the checkpoint's anchor message is already covered by compact, fork is still allowed; this is exactly the default path of a conversation rewind from before compact. It is not pretending to go back to the old message in the original session, but explicitly opening a new session.

### Attachment artifact after rewind

The cleanup of a conversation rewind only changes the active chain or deletes the message/part references after the target point, and does not immediately delete attachment artifacts. This can support:

- The user forking back to the old branch after a mistaken rewind.
- The compact summary still being able to explain attachments that once existed.
- The artifact store later doing GC by reference scan or retention period.

A file-only rewind only restores the workspace checkpoint. Even if the restored workspace file path is the same as the original `file://` path of some attachment, a committed attachment still goes by the artifact of the snapshot at commit time, and must not re-read the current workspace file to overwrite the historical attachment.

If the target of a part-level rewind is inside the same user message, `FilePart.source.text` must be used to judge which attachment placeholders were deleted. After a placeholder is deleted, the corresponding `FilePart` no longer enters the model projection, to avoid an orphan attachment continuing to be sent to the provider.

## Contract

### CheckpointCreatedPayload

Fields:

- `checkpointId`
- `messageId`
- `scope`
- `snapshotRef`
- `diffRef?`
- `fileCount?`
- `compactBoundaryId?`
- `coveredByCompact?`

`coveredByCompact=true` means the message anchor of that checkpoint is no longer in the current active chain, but the snapshot may still be file-only restorable.

### RewindTriggeredPayload

Fields:

- `rewindId`
- `scope`
- `strategy`
- `targetMessageId?`
- `targetCheckpointId?`
- `compactBoundaryId?`
- `restoredSnapshotRef?`
- `createdMessageId?`
- `reason?`

An event with `strategy=fork_required` can serve as an intent record for the UI/SDK; the real fork is done by the session service appending `session_forked`.

### SessionForkedPayload

Fields:

- `originalSessionId`
- `forkedSessionId`
- `targetMessageId?`
- `targetCheckpointId?`
- `restoredSnapshotRef?`
- `restoredFileCount?`
- `strategy`
- `attachmentArtifactRefs?`
- `missingAttachmentRefs?`

### CompactBoundary attachment fields

The Compact boundary needs to record attachment summary fields, for debug, fork and rewind judgment:

- `attachmentMessageIds?`
- `strippedAttachmentCount?`
- `strippedAttachmentBytes?`
- `strippedAttachmentRefs?`
- `missingAttachmentRefs?`

These fields only describe attachments that were stripped or degraded at compact time, and do not mean the attachment is still in the active model context.

## First batch of implementation

- runtime schema：checkpoint payload、rewind payload。
- workspace checkpoint artifact schema: `workspace_file_before_change`, containing for each file the path, whether it existed originally, the content before modification and a structured diff.
- `evaluateRewindTarget()`: judges the strategy from the message list, target id, scope and checkpoint availability.
- The event payload types are connected to `SessionEventPayload`.
- The projection records `lastCheckpoint` and `lastRewind`.
- After a file mutation succeeds, write a checkpoint artifact and append `checkpoint_created`.
- `/rewind` shows the most recent checkpoint; `/rewind latest` or `/rewind <checkpointId>` executes a workspace file-only restore.
- `/fork latest` or `/fork <checkpointId>` creates a child session, copies the message chain and restores the workspace snapshot.
- restore is done only through the `ToolArtifactStorePort.readToolResultArtifact()` and `FileSystemPort.writeTextFile/removeFile()` adapters, and does not directly touch the underlying fs.
- The attachment artifact only does retention and reference first, and is not deleted immediately by rewind cleanup.
- Unit tests cover the active target after compact, file-only before compact, conversation fork-required before compact, missing target, fork attachment fallback, and rewind not deleting an artifact by mistake.

Not done:

- TUI message selector。
- partial compact runtime。

## Later milestones

1. `contracts: rewind checkpoint payloads`
   - schema, event payload, projection, pure functions.
2. `core: create checkpoints around file mutations`
   - Build a snapshot through the file-system adapter before and after writing a file, with the event carrying traceId.
3. `core: file-only rewind`
   - Restore the snapshot, and append a synthetic context message.
4. `tui: checkpoint selector`
   - For now it is shown through the `/rewind` command and live events; the active chain target selector is built later, and compact-covered checkpoints enter the advanced list.
5. `core: fork-required conversation rewind`
   - A conversation rewind from before compact creates a fork, instead of polluting the current active chain.
   - The first version is triggered explicitly through `/fork`; later the message selector can automatically turn a compact-covered conversation rewind into a fork proposal.

### SQLite batch fork for side chat

Side chat uses an independent copy. `commitForkFromSource` provides history metadata inside one SQLite write transaction,
core synchronously reuses the existing branch, stable boundary and identity rewriting, and the adapter moves the original body with a batch `INSERT SELECT`.
No complete body bundle is constructed in JS, and no shared history, schema migration or change in deletion semantics is introduced.
Source selection and copying use the same transaction view; the callback forbids async or external IO, and the command facts are committed together with the child.
For specific field retention, compatibility text and acceptance boundaries see the [side chat spec](../../../../../docs/ui/conversation-selection-side-chat.md#sqlite-batch-create).
