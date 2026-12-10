# Subagent Tool

The model-visible tool name is `Agent`, and the historical alias is `Task`. This design document calls it `Subagent`, but the implementation must keep `Agent` as the model-visible tool name, consistent with the agent configs, transcripts and SDK events of the compatible Claude Code plugin ecosystem.

## Positioning

`Agent` is not an ordinary function call but the entry of a small agent runtime. It picks one execution form from the input:

| Form                | Trigger                                                                                                      | Description                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| fresh subagent      | `subagent_type` is given, or `subagent_type` is omitted when fork is not enabled                             | Creates an independent agent conversation that gets only this `prompt` and the agent's own system prompt |
| fork subagent       | The fork gate is on and `subagent_type` is omitted                                                           | The child agent inherits the parent conversation history, system prompt and exact tool pool, for prompt cache sharing |
| background subagent | `run_in_background`, agent definition `background: true`, coordinator, assistant mode, fork gate or proactive forces it; when the Spark switch is on (default) the Agent tool always runs in the background | Returns a task reference immediately, and re-enters the main conversation through a notification on completion |
| worktree subagent   | `isolation: "worktree"` or the agent definition carries worktree isolation itself                            | Runs in a temporary git worktree, cleaned up automatically if there are no changes on completion, and the path and branch are kept if there are changes |
| remote agent        | `isolation: "remote"`                                                                                        | Runs in a remote environment; Spark does not support it currently               |
| teammate spawn      | `team_name` and `name` are both present                                                                      | This is an agent team/swarm, not an ordinary subagent, and should be handled as a separate tool or a separate mode |

Key boundary: an ordinary subagent is not an OS child process, but a new child execution context created inside the same process, which then runs a new query loop. External processes, tmux, in-process teammate and remote agent belong to the agent team or remote task branches and should not be mixed with the ordinary subagent into one concept.

## Input contract

Model-visible base input:

| Field               | Type      | Required | Description                                                                                |
| ------------------- | --------- | ---- | ------------------------------------------------------------------------------------------ |
| `description`       | `string`  | Yes  | A short description of 3 to 5 words, used for UI, task status and activity text            |
| `prompt`            | `string`  | Yes  | The task body for the child agent                                                          |
| `subagent_type`     | `string`  | No   | The agent type to use. When the fork gate is off, omitting it defaults to `general-purpose`; when on, omitting it triggers a fork |
| `run_in_background` | `boolean` | No   | Request background execution. The schema hides this field when background tasks are disabled or the fork gate is on. When the "Agent always runs in the background" switch is on (default), Spark does not expose this field; see "Current Spark implementation" |

The model-visible input of `Agent` has no invocation-level `model` override. Old transcripts may keep a historical
`model` field, but the current input schema ignores it; the child runtime consumes only the Agent profile model
parsed from Settings or the Markdown definition.

Extended input:

| Field       | Type                     | Applies to                      | Description                                                                                         |
| ----------- | ------------------------ | ------------------------------- | --------------------------------------------------------------------------------------------------- |
| `name`      | `string`                 | background subagent or teammate | Gives the spawned agent an addressable name. A background subagent can continue through `SendMessage({ to: name })` |
| `team_name` | `string`                 | agent team                      | Together with `name` it triggers a teammate spawn. When omitted, the current team context can be used |
| `mode`      | permission mode          | agent team                      | Mainly for a spawned teammate, for example `plan` mode. An ordinary subagent should not treat it as a child agent permission override |
| `isolation` | `"worktree" \| "remote"` | subagent                        | `worktree` creates a temporary git worktree. `remote` is not supported currently                    |
| `cwd`       | `string`                 | gated                           | Makes the child agent run in the given cwd. Requires an absolute path and is mutually exclusive with `isolation: "worktree"` |

Spark needs to make schema gating the result of capability negotiation, not scatter feature flags inside the tool. The absolute path of `cwd` and its mutual exclusion with worktree should also go into `validateInput`, and not live only in the prompt description.

## Output contract

The public output schema has two main kinds:

| `status`         | Fields                                                                | Description                                                           |
| ---------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `completed`      | `prompt` plus `agentToolResultSchema`                                 | Completed synchronously, returning the child agent's final text, usage, tool use count, duration and `agentId` |
| `async_launched` | `agentId`, `description`, `prompt`, `outputFile`, `canReadOutputFile` | Background launch succeeded, and the result comes back later through a task notification |

There are also two internal branches:

| `status`           | Description                                                  |
| ------------------ | ------------------------------------------------------------ |
| `teammate_spawned` | The team/swarm branch, returning teammate id, name, team, pane and so on |
| `remote_launched`  | The remote branch, returning the remote task id, session URL and output file |

`agentToolResultSchema`：

| Field               | Type                               | Description                                                    |
| ------------------- | ---------------------------------- | -------------------------------------------------------------- |
| `agentId`           | `string`                           | Child agent ID, also the association key of transcript/task/output |
| `agentType`         | `string?`                          | Agent type. Used so a one-shot built-in agent skips the continuation trailer |
| `content`           | `{ type: "text"; text: string }[]` | The child agent's final text blocks                            |
| `totalToolUseCount` | `number`                           | Total number of tool uses inside the child agent               |
| `totalDurationMs`   | `number`                           | Total time spent                                               |
| `totalTokens`       | `number`                           | Token count summed from the last assistant usage               |
| `usage`             | provider usage object              | input, output, cache, server tool use, service tier and so on  |

The model-visible serialization is not the raw JSON:

- On synchronous completion, `content` is handed directly to the parent agent, followed by the `agentId` and a `<usage>` trailer. The `agentId` line:
  `(use SendMessage with to: '<id>', summary: '<5-10 word recap>' to continue this agent)`. When usage is missing, the `subagent_tokens` line is not output.
- `Explore` can continue with SendMessage, so a synchronous result also carries the `agentId` and the usage trailer.
- Synchronous report: first output the `[Subagent hand-back]` note section (the report is model output and does not stand for user authorization), then output the report; the report first normalizes newline variants such as `\r\n`, `\r` and `\u2028` to `\n`, then indents each line by two spaces, so forged frame lines at the left margin inside the report can be recognized. The report takes the body of the last model step of this subagent run; when the last step's body is empty, it takes the most recent step of this run whose body is non-empty, searching backwards (the report is often written in the step that carries tool calls, while the last step returns only an empty body, or returns empty after a Stop hook or guide continuation), taking only the body and not the reasoning. A step means only the model requests of the subagent's own main loop (`ModelComplete` with `querySource: "subagent"`); sidecar requests such as compaction, goal validation and title generation also write `ModelComplete` but do not count as steps, so a summary from mid-turn compaction is not taken as the report, and a report written before compaction can still be found. Only when no step has a body is "(Subagent completed but returned no output.)" used, which also gets the frame. The foreground result and the background notification use the same report. The frame is decided only by the return path: when a background run (including a foreground timeout turned into background) completes, the `<result>` of the task-notification is the raw report, with no frame and no indentation; whether the default is foreground or background does not affect this rule. This text goes only to the model: the Agent card in the parent conversation has only a one-line summary and does not expand, and the process and output are viewed per child session from the right-side tab / phone drawer, so the frame prefix does not appear in the UI.
- Synchronous failure: when an error is reported after the subagent has started running and the runner has already marked the task as failed, the Agent tool call is still a failure, the card still shows "Execution failed", and `error.message`, `code`, `detail` and the hover still carry only the provider's original text. The error text for the model only appends three sections after the original text, separated by a blank line:
  1. When this run has body text, first write the truncation note `Everything below is PARTIAL output recovered from the agent before it was cut off. The agent did NOT finish its task — treat these results as incomplete.`, then write the partial report. The partial report follows the "synchronous report" rule: from `ModelComplete` with `querySource: "subagent"` of this run it takes the most recent non-empty body, searching backwards, and gets the same `[Subagent hand-back]` frame; beyond 10,000 characters only the head and tail are kept. When this run has no body text this section is not written.
  2. The same `agentId` line as on synchronous completion, so the parent model can use SendMessage to continue this subagent.
  3. The `<usage>` trailer: `subagent_tokens` uses the same basis as synchronous completion, summing the usage of this run's `ModelComplete` and of billed failed requests (`model_request_failed`), and is not output when neither exists; `tool_uses` is the sum of the tool call counts requested by each step of this run; `duration_ms` is the time spent until the failure. Only events of this child session count; events of other sessions forwarded by the event sink do not.

  Whether to append is unrelated to the error type: the tool call status stays failed and the original text stays on the first line, so there is no filtering by type such as rate limit or overload. It is not appended when the subagent failed before starting (child session not ready, task already revoked) or was stopped (killed); when writing the failure artifact or emitting `SubagentStopped` itself errors, what is thrown is that I/O error, and nothing is appended either; when the parent turn is cancelled, the executor's own cancellation result takes effect first, and nothing is appended either. The hand-off data is added directly to the original error as a non-enumerable property, the error is not copied, and the error identity and stack do not change. The partial report does not enter the error's `context`, so it is not written to logs; this text is persisted with the tool part's `metadata.modelContent` and replayed as is after a cold restore, and the bootstrap `message-mapper` strips it before sending to the App, so it does not appear in the UI. On a cold load the identity of the failed row and the child session entry come from the structured identity on the part; see "Transcript and Resume" below. When a background run (including foreground turned into background, and SendMessage continuation) fails, the `<result>` of the failure notification carries the partial report by the same rule; see "Background terminal notification" below.

- Background launch text: the first line carries "(This tool result is internal metadata — never quote or paste any part of it, including the agentId below, into a user-facing reply.)", and the third line says not to report or guess before the result arrives; when there is no output file it ends with "In your own words, briefly tell the user what you launched — do not echo this tool result. …". When there is an output file it gives `output_file` and a do-not-read hint; the hint does not mention transcript, because the output file is the subagent's output text, not a JSONL transcript. The output file is hinted only when the parent agent has `Read` or `Bash`. The App recognizes a background launch by four fragments such as the "Async agent launched successfully." prefix, and the new text still satisfies them.
- Task state after compaction: compaction adds back running agents and agents that ended less than 30 seconds ago (foreground or background alike), with text that carries no output file path. For the rules see "Background task state" in [rewind-compact](../rewind-compact.md).
- Background terminal notification (`<task-notification>`): each field is on its own line, in the order `task-id`, `tool-use-id`, `output-file`, `status`, `summary`, `note`, `result`, `usage`. Only `& < >` are escaped; quotes and apostrophes are kept as they are.
  - `status` has only three values: `completed`, `failed`, `killed`.
  - summary: completed is `Agent "<description>" finished`; failed is `Agent "<description>" failed: <reason>`, and when the reason is empty or only whitespace write `Unknown error` (the same for a structured error); killed depends on who stopped it: a model stopping with TaskStop gives `Agent "<description>" was stopped by ZCode`, a user stopping in the App gives `… was stopped by user`, and a system stop (rewind, idle task wrap-up and so on) gives `… was stopped`.
  - `<note>` is present on every one, with fixed text: `A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.` When a child ends it seals its own background notifications and does not resume by itself, so this sentence is also used when it is completed but still has background child tasks.
  - `<result>`: for completed it is the raw report. For failed it is the partial report of this run: by the "synchronous report" rule it takes the most recent non-empty step body of this run, the same segment as for a synchronous failure, but with no frame and no truncation note; when this run has no body text there is no `<result>`. killed carries no `<result>`. `task-id` is the agentId, and the parent model can use it with SendMessage to continue a failed subagent.
  - `<usage>` appears only for completed: `<usage><subagent_tokens>N</subagent_tokens><tool_uses>N</tool_uses><duration_ms>N</duration_ms></usage>`, and missing fields are not output.
  - `<error>` is no longer output. The terminal state and failure reason are delivered in structured form through the notification command's `originMeta.subagentResult` (`{ status, error? }`, where error appears only for failed and is the same string as the reason in summary; beyond 2000 characters it is cut to 2000 characters and ends with `…`, and summary is not cut), persisted in the notification message's metadata. The App reads the state and failure reason from it and does not parse summary; old sessions do not have it and read `<status>` / `<error>`. When several notifications are merged into one turn, the synthesized originMeta keeps only the base fields and carries no subagentResult, and the failure detail falls back to that task's own full summary sentence. The App parses block by block by `<task-notification>`: each block reads only the tags inside it and updates the corresponding row by its own `tool-use-id`; `originMeta.subagentResult` is used only when there is a single block. Reading across blocks would take the next notification's `<result>` as the reason of the previous failed task, and later tasks would not get a terminal state either. For a failed block carrying `<note>` (only a local agent notification carries `<note>`), the App discards `<result>` when parsing: it is a partial report for the model only; a merged turn has no structured error, and the App's failure reason falls back to `result` in turn, so if it were not discarded the card output and the failure hover would show a half-cut body instead of the failure reason in summary. A workflow failure notification carries no `<note>`, and its `<result>` is read as usual.
  - A whole notification longer than 120 000 characters is truncated (to keep a single notification from being too long).
- On a remote launch, the parent agent is prompted to briefly tell the user it has launched, then end this turn.
- The child agent's result is not shown to the end user automatically, and the parent agent must summarize it or continue executing.

### Capsule single-item stop

The foreground and background running items of the parent conversation capsule share the `stopSubagent` command, and do not change the model-visible Agent or
TaskStop tool schema. When the runner publishes the launch event after the child has been persisted, it carries the real stoppable task
identity and the `executionId` newly created for each execution; V4 `subagents.running.stopControl` is provided only when the current runtime has
single-item stop capability, as `{ taskId, executionId }`, and is removed on cold restore, invalidation and end. The App does not guess the capability from
`agentId` or `backgroundWorks`. The command checks ownership, running state and execution instance in the parent runtime,
and checks once more before the stop is committed, to prevent a late Stop from stopping a new execution of the same agentId resumed through SendMessage.
No capability, no target, identity mismatch or already finished are all rejected explicitly.

A stop cancels through the task's original controller and first decides a single terminal state: for foreground, the stop result is returned only through the original Agent tool call,
does not enter the background notification queue, and does not overwrite stopped as failed; background keeps sending the killed notification and
SubagentStopped(stopped). A race between natural completion and stop can only take effect for the side that commits first; other parallel child
and the parent execution are not affected. Desktop continuous and phone replayable share the same V4 capability projection and the parent runtime gate.

### Background Agent no-progress reminder

Principle: the runtime is only responsible for "discover and report"; whether to stop it or keep waiting is decided by the main agent, with no one-size-fits-all timeout. When the main agent has ended its turn,
or is idle waiting for a notification, there is otherwise no channel through which a stuck background Agent would be discovered.

- Progress: a new model request or reply from the child, a tool call starting or ending, an approval ending. The per-second `ToolCallProgress`
  heartbeat of Bash does not count (a hung command also sends heartbeats), and streamed tokens do not count on their own (the model stream has its own idle timeout).
  No reminder while waiting for user approval (someone is being waited on, and it is already visible in the UI). Approvals are counted per tool call: when several approvals are pending at once in a parallel tool group,
  all of them must end (approved, rejected, or the tool call ends with a result/error) before the timer resumes. The publication of an approval request may come later than the timeout or the
  end event after cancellation: an approval that has ended (by requestId) or a tool call that has ended (by toolCallId) is no longer suspended when a late
  `PermissionRequested` arrives. Child events belong to their execution (`executionId`): after SendMessage resumes into a new
  execution, late events of the old execution do not rewrite the new execution's activity snapshot.
- State: progress facts are written only on the local_agent snapshot of `RuntimeTaskRegistry` (`activity`: the last progress time,
  in-flight tools with a one-line summary, tool calls waiting for approval, from which `waitingForPermission` is derived), written by the parent runtime's child
  event sink. The stall clock
  (`subagent/background-stall.ts`) holds only each Agent's reminder count and derives the rest from the snapshot, aligning the single timer
  when the registry changes.
- Cadence: the first reminder after 15 minutes without progress; when the main agent does not stop it (that is, "keep waiting"), the next interval doubles: 30 minutes,
  60 minutes ... up to 4 hours. After new progress the count is reset and goes back to 15 minutes. No more reminders after the Agent ends or the session closes.
  `RuntimeConfig.subagents.backgroundStallNotifyMs` / `backgroundStallMaxIntervalMs` can override.
- For development acceptance, the environment variable `SPARK_SUBAGENT_STALL_NOTIFY_MS` (read by bootstrap, changing only the first threshold, in milliseconds):
  - Lower priority than `runtimeConfig.subagents.backgroundStallNotifyMs`;
  - Not effective when it is not a pure number or is <= 0, and the default 15 minutes is used;
  - Below 10 seconds is treated as 10 seconds: every reminder opens a model call round while the parent session is idle, and doubling from a tiny value takes dozens of rounds to reach
    the minute level, so a wrong setting would produce a large number of model requests in a short time;
  - A very large value (for example one meant to "turn off" the reminder) still takes effect. `setTimeout` can wait at most 2^31-1 ms (about 24.8 days),
    and beyond that Node changes it to 1 ms; the stall clock waits at most that long per segment, and at the due time first checks whether it is really due, and if not schedules the next segment,
    so it does not turn into a busy loop. A value passed in by `runtimeConfig` applies the same way;
  - The effective value is recorded in `subagentStallNotifyMs` in the runtime config log.
- Delivery: the same background notification queue as the terminal notification (`enqueueBackgroundTaskNotification`): when the parent session is idle it opens a
  model-only new turn, and when busy it is inserted inside the turn. `originMeta` is `backgroundSource=subagent`, `workId=agentId`,
  title "<description> — no progress for N min", with no `subagentResult`, so it does not change the Agent card state; the newly added
  `subagentStall` key is used only by the CLI to keep the reminder out of the telemetry for "consumed a background Agent result", and the App schema strips it:
  - The turn's `backgroundSource` (from which the App records `message_source`) looks only at the real results in the batch; a turn with only a reminder carries no
    source and is not recorded as `background_subagent`;
  - When the same batch has terminal notifications of other Agents, `<task-notification>` goes before the reminder: the App and V4 parse terminal states one by one and update tool rows only when the whole input starts with
    `<task-notification>`. The title and representative task (`workId`) of this turn are taken in the same
    order, and the title lists the ended Agents first;
  - At dequeue the reminder is dropped if it no longer holds: the Agent has ended, there was new progress after the reminder was generated, it is waiting for approval, or it has been resumed by SendMessage
    into a new execution (`subagentStall` carries the `lastProgressAt` and `executionId` at generation time, compared at dequeue). When the parent session
    is busy the reminder queues until the end of the turn, during which the situation may have changed; the model never reads an outdated "no progress".
    A dropped reminder (and a dropped background Bash notification in a sealed child session) is settled as
    `discarded` in the session input ledger, after the accounting write is done; otherwise a leftover `admitted` would make the resident session pool think there is unprocessed input forever,
    blocking the plugin auto-reload at idle time.
  - The previous-generation reconciliation on recovery (next section) recognizes only the task-id inside a `<task-notification>` block: an Agent that received a reminder and then
    crashed with the process is still reported as interrupted.
- Body (description, tool names and summaries are XML-escaped both in the XML block and in the note; the description is a single line limited to 200 characters, and the turn title likewise;
  at most 5 in-flight tools are listed and for the rest only the count is given; the whole is truncated at the standard notification limit): system notification banner + a `<background-agent-stall>` block (task-id, description, run time and no-progress duration, last progress
  time, in-flight tools and summaries, next report time) + a note. `<task-notification>` is deliberately not used: the App reads that tag with a
  tool-use-id as an Agent terminal state, and an unknown status would land as "completed". The note first says "this is a status report,
  not a failure; tests, builds, simulations and polling with sleep often take longer", then "if it matches expectations do nothing and end the turn",
  and only last "use TaskStop only when there is concrete evidence that it is stuck".
- The main agent's means: `TaskStop` to stop (already exists); `TaskOutput` (`block=false`) additionally, for a running local_agent,
  returns `activity` (the same facts as the reminder, with tool names and summaries XML-escaped), instead of only an empty output; no new "keep waiting" tool is added, and not stopping means continuing to wait.
  `SendMessage` takes effect only at the child's next tool round, so it is not a means when it is stuck inside a tool.

| | Foreground activity watchdog | Background no-progress reminder |
| --- | --- | --- |
| Activity | Any child event (including the Bash heartbeat) | Model request/reply, tool start/end, approval end |
| Action | Abort after one model stream idle window of silence (`ToolTimeout`) | Only report to the parent session, and the main agent decides |
| Reason | The parent turn is blocked by a foreground Agent, so a fallback is required | The parent session is not blocked, so leave it to the model's judgment |

### Agents left over from the previous generation runtime

The parent session of one workspace and all its children run in the same runtime process. When the process exits unexpectedly (for example the system runs out of committable
memory, Windows exit code `0xE0000008`), the children end with it, but no `SubagentStopped` is written and no
task-notification is sent; the new process's `RuntimeTaskRegistry` is empty, and the persisted background launch records and the Agent parts stuck at running
are not rewritten either. The old behavior therefore projected these children as running forever (the capsule timer keeps running and stop finds no
target), and the model did not know they were gone.

A background launch record means an Agent part whose `part.metadata.background` is `true`; the identity and output file are also read from the structured fields of the same part,
see "Transcript and Resume"; when these fields exist the reconciliation does not parse the launch receipt text. An old part without these fields (written before the upgrade)
is reconciled with the original logic, exactly as before: the launch receipt prefix `Async agent launched successfully.` means a background launch, the agentId is taken from
the `agentId:` line, and for `metadata.json` it first looks at the directory of the `output_file:` line, then at the directory derived from the runtime configuration
(`readLegacySubagentRunMetadata`), and the child session is the `childSessionId` recorded on the part, or when missing the runner's naming
`sess_subagent_<agentId>`. The criterion for new versus old parts and the child session directory lookup share core's `hasStructuredSubagentFacts` (`agentId`,
`childSessionId` and `outputFile` must all be present for a new part): the same part is not treated as new in the UI projection and as old in the reminder given to the model.
Fix reason (2026-11-11): when reconciliation recognized only structured fields, old parts were all skipped. In a session left over from a v3.18.0 crash and opened only after the upgrade, the child session
directory showed this Agent as ended under the old logic, yet the model never received the "interrupted" reminder and kept waiting for it to report back.

Criterion (only facts provable in this process, no timeout guessing):

- The Agent's start time (the time of this process's spawn event first, otherwise the start time of the Agent part) is earlier than this process's start
  time `performance.timeOrigin`;
- This process has no live fact for it: the registry has no such task, no child live projection, no spawn/stop event of this process,
  and it is not among the active tool calls of the parent projection;
- The child session has not been updated since this process started (when another process is still running it, it keeps writing to disk, and it is not judged as left over).

```text
Old process crashes ── new process starts (timeOrigin) ── parent session resumes ─────────── next round request
   │                                      │                         │
   └ child's last write < timeOrigin           ├ sessions query: left over → ended/lost (capsule cleared)
                                          └ reconciliation: not notified and no terminal state → stash reminder ─────┘ task_status reminder persisted and delivered
```

- Projection: `projectSessionSubagents` no longer counts a left-over Agent as running. The terminal state is taken in the following order, and an earlier one is not
  rewritten by a later one: background terminal state, child projection, tool error, `SubagentStopped` (only within this process), the left-over Agent's
  `metadata.json` terminal state (`completed`→success, `failed`→failed, `stopped`→cancelled, with the end time taken from its
  `completedAt`); when there is none and the child has no last result either, mark `lost`, with the end time taken from the child's last write.
  `metadata.json` is pre-read by the async layer (`listSessionSubagents` of V4 cold restore, TUI observation) with
  `loadPreviousRuntimeRunMetadata`, reading only candidates whose background launch is earlier than this process's start, with the directory taken from the part's
  `outputFile`; a new part and the reconciliation on recovery share core's `readSubagentRunMetadata`, so both sides see the same facts. The output directory is no longer derived from the current
  storage configuration: `outputFile` is the path fixed at launch, and a later change of the storage configuration by the user does not affect it. An old part without structured fields
  is looked up by the original logic, and the reconciliation uses the same function: first the `output_file:` line of the launch receipt, and when it cannot be read, derive from the current storage configuration
  `<outputRootDir>/<parent session>/<agentId>` (`readLegacySubagentRunMetadata`).
- A background launch (`part.metadata.background`; for an old part the launch receipt prefix) is synonymous with the structured `async_launched` output: the parent tool part's completed
  only means "launched", the terminal state comes from the child's last result, and when there is none it is `lost`. Fix reason: previously in a cold query a background
  Agent whose child had already failed was displayed as success.
- The persisted fact that distinguishes "interrupted by a crash" from "already has a terminal state, only the notification was not delivered" is `metadata.json` in the Agent output directory:
  it writes `running` at launch and at SendMessage resume, and is rewritten to `completed` / `failed` / `stopped` on completion, failure and stop.
  On a normal runtime shutdown the owner stops all tasks uniformly and writes `stopped`, and the notification is discarded because of the shutdown; only an unexpected process exit stays at
  `running`. Events such as `SubagentStopped` exist only in the process-memory event store, which the new process cannot read, so they cannot serve as the criterion.
- Model: when the parent session resumes, for background Agents that match the left-over criterion above, have no `task-id` notification of this run in the transcript, whose `metadata.json` is not a terminal state
  (judged by the child when it cannot be read), and whose child also has no terminal state (the last assistant message carries an error, or has no tool calls and is complete;
  a half-cut reply voided by stream recovery does not count), a standard local_agent
  notification is generated (`status=failed`, with the failure reason fixed as
  `the ZCode runtime process exited before it finished`), preceded by a note saying "the previous generation runtime exited unexpectedly,
  these background Agents will not report back, check the changes they already made before dispatching again". The recovery itself does not open a new round: opening an old session consumes no tokens, and does not immediately
  re-dispatch while memory is still tight; the reminder is persisted as a hidden `task_status` reminder before the first request of the next round and enters the context, and later recoveries
  deduplicate by the `task-id` in `<task-notification>` blocks of the transcript (a no-progress reminder also carries a task-id, which does not count). Deduplication is by "the most recent run": SendMessage resume reuses the same agentId and records
  `resumedAt` in `metadata.json`; only a notification later than it counts as having notified this run, and the completion notification of the earlier run cannot
  block the interruption of the run after the resume.
- A child that already has a terminal state (completed, failed, stopped, including the uniform stop on a normal shutdown) but whose notification was not delivered is out of scope for this section: it was not
  interrupted by a crash, no "process exited unexpectedly" reminder is sent, and the real stopper and error reason are not rewritten. Reporting such a terminal state to the model faithfully
  belongs to the existing problem of "terminal notifications discarded during shutdown", handled separately.
- When two processes open the same session at the same time (such as the desktop and the terminal TUI) there is no cross-process lease; the condition that the child is still writing to disk avoids judging a child that another
  process is running as left over. Known limitation: when a child runs a tool that does not write to disk for a long time, this criterion cannot block it;
  a strict distinction needs a cross-process session lease, or recording in `metadata.json` the process that runs it and checking that it is alive.

## Agent definition contract

Spark's user/project custom Markdown is loaded only from files directly under each `agents` root directory
(`.md` / `.markdown`, case rules unchanged), and subdirectories are not scanned; the standalone CLI, Host and Settings
use the same scope. Plugin agents keep following the existing plugin discovery rules. See `docs/subagent-runtime-refresh.md` in the root directory for details.

An agent definition has three kinds of source:

| Source   | Description                                                   |
| -------- | ------------------------------------------------------------- |
| built-in | Built into the code, system prompt generated dynamically      |
| custom   | A markdown or JSON agent in user, project, policy or flag settings |
| plugin   | An agent provided by a plugin, whose agent type carries the plugin namespace |

Core fields of an agent definition:

| Field | Description |
| --- | --- |
| `agentType` | Stable name used when the model calls `subagent_type` |
| `whenToUse` | Selection guidance written into the Agent tool prompt |
| `getSystemPrompt` | Sub-agent system prompt |
| `tools` | Allowed tool specs. Omitted or `["*"]` means the full available set, after filtering, is all allowed |
| `disallowedTools` | Removed again from the allowed full set |
| `model` | Agent default model; `inherit` means inherit the parent model |
| `effort` | Reasoning effort override |
| `permissionMode` | Permission mode for tools inside the agent. When omitted, Spark inherits the parent session mode and Plan state (same as built-in Explore); when the parent is guarded, yolo (including `bypassPermissions` and `dontAsk`) is always tightened to guarded. User-level profiles take effect as declared, project-level profiles are ignored, and plugin profiles can only tighten, see "Spark current implementation" |
| `maxTurns` | Maximum number of rounds of the agent's inner query loop |
| `skills` | Prompt skills preloaded at startup |
| `mcpServers` | Scope of parent MCP servers visible to the child; by design it can support references or inline config, and Spark currently accepts only a list of parent server names |
| `requiredMcpServers` | Precondition for agent availability: a matching server with tools must exist |
| `hooks` | Session-scoped hooks registered for the agent's lifetime |
| `background` | The agent always runs in the background |
| `initialPrompt` | Extension of the agent's initial prompt |
| `memory` | user/project/local agent memory |
| `isolation` | Default isolation mode of the agent |
| `injectAgentsMd` | Whether to inject AGENTS.md into the child; read-only built-in agents do not inject by default to save tokens, see below |

Load priority is built-in, plugin, user, project, flag, managed, overriding group by group; for an agent with the same name, a later source overrides an earlier one. A markdown file that fails to parse enters `failedFiles` only when it looks like an agent file.

### Spark AGENTS.md injection contract

Spark's custom agent Markdown additionally supports an optional frontmatter field `injectAgentsMd: boolean`. It only controls whether the child request injects the AGENTS.md already resolved by the parent runtime, and does not change the agent system prompt:

| Profile                | Default behavior of `injectAgentsMd` |
| ---------------------- | ----------------------------- |
| built-in `general-purpose` | Inject                        |
| built-in `Explore`         | Do not inject                 |
| custom                 | Inject; turned off when explicitly set to `false` |

The child runtime receives only a snapshot of the parent runtime's `contextSourceSnapshot.userInstructions`; when the parent has no snapshot nothing is injected, and the child neither re-reads files nor builds a fallback. The provider-visible position is the same as Main, reusing Main's Request User Context formatter:

```text
userInstructions already resolved by the parent runtime
              |
              v
child initial system (product prefix; dedicated prompt + launcher message section + Notes)
MCS on: user [context_prefix, child task] -> system [environment, model, skills, date]
MCS off: user [environment, model, skills, context_prefix, date, child task]
```

context_prefix appears only when injection is allowed and AGENTS.md is non-empty. The child task is submitted by the coordinator as
`coordinator_input` (the first-round task and the new task of a resumed terminal-state child), and its projection position is the same as Main's real user
prompt: announcements before the request are placed before it, and the user text immediately before it ends with a newline. Its identity is still not a real user.

AGENTS.md must not be spliced into the agent-specific prompt, the common Notes or the environment announcement; the child also does not inherit Main's Project Context or Project Memory. The Settings user custom agent form shows this field as a single-line "Inject AGENTS.md" switch below the system prompt editor, with the label and Switch vertically centered and no helper text; changes take effect at the next runtime/profile load, with no hot-refresh path added.
The instruction body shares the same formatter as Main, and is rendered once according to whether the aggregated request-user-context is non-empty.
The environment and the current execution model share `buildEnvironmentSections` and are delivered through each session's dynamic announcement history,
no longer placed in the child's initial system; the dedicated body of an ordinary custom child does not trigger Main's custom-system skip rule.
The child does not inherit Main's Project Memory, so in the child path the actual judgment is still equivalent to whether the parent snapshot contains a non-empty
AGENTS.md; Explore, a custom agent with injection explicitly turned off, and a parent snapshot without AGENTS.md all render nothing.

The child's initial context snapshot consists only of configuration passed down from the parent (envInfo, date, instruction snapshot); initialization does not call
`resolveContextSources`, does not look up the project root again, and does not probe Project Context. The child still holds the parent's
`ContextSourcePort`, used only for the cwd change inside the child and for the first environment announcement after a child cold restore,
`resolveEnvironment` (see `meta-user-context.md`).

## Tool Pool

A sub-agent does not simply inherit the parent's tools. An ordinary subagent uses:

1. Use the agent's `permissionMode` to generate the worker permission context. When omitted, Spark inherits the parent session mode; for rules by source see "Spark current implementation".
2. Assemble candidate tools from the worker permission context and the current MCP tools.
3. Apply the agent's `tools`, `disallowedTools` and the global subagent filter (distinguishing sync and background agents).
4. After the agent-specific MCP servers are initialized, their MCP tools are merged with the resolved tools and deduplicated by name.

Global filter rules:

- MCP tools are available to all agents.
- `ExitPlanMode` is specially allowed only in plan-mode agents.
- `TaskOutput`, `ExitPlanMode`, `EnterPlanMode`, `AskUserQuestion`, `TaskStop` and similar are by default forbidden for subagents.
- A subagent is forbidden to call `Agent` again, to avoid recursion.
- A custom agent inherits the same disallowed tools.
- An async agent may use only the background agent allowed tool set, including read/search/web fetch/shell/edit/write/notebook/skill/tool search/worktree enter-exit and so on.
- An in-process teammate has extra allowed task tools and `SendMessage`, used for team collaboration.

The `Agent(...)` tool spec has a special meaning: on the main thread it can carry a list of allowed agent types, limiting which `subagent_type` the model can choose. Inside a subagent this spec keeps only metadata and does not actually resolve to an `Agent` tool.

Fork path exception: a fork child uses the parent agent's exact tool array, and also inherits the parent's thinking config and non-interactive setting. This keeps the system prompt, tools, model, messages and thinking config byte-identical, so that the prompt cache is hit.

## Execution flow

Ordinary fresh subagent:

1. Check agent team permissions and the nested teammate limit.
2. Resolve `effectiveType`: an explicit `subagent_type` takes priority; when omitted, choose fork or `general-purpose` according to the fork gate.
3. Filter agents by MCP requirement and permission deny rule.
4. If a required MCP server is still pending, wait at most 30 seconds, polling every 500ms.
5. Resolve the model and record the agent selection event.
6. Get the agent system prompt and add environment details and available tool information.
7. Build a single user message whose content is `prompt`.
8. Assemble the worker tool pool.
9. If needed, create a worktree and run the later execution under that cwd.
10. Create the child execution context and run the child query loop.
11. The outer runner must also listen to the parent abort signal and maintain a foreground child activity watchdog.
    By default the watchdog reuses the model stream idle timeout window and is reset on child session events; if the child
    promise is still unresponsive after the silent window, it should end with `ToolTimeout` and write `SubagentStopped`. If the child promise does not settle after the parent
    aborts, it should end with `ToolCancelled`, so the foreground `Agent` does not stay
    at running for a long time. When moved to the background the watchdog is permanently released: the child still holds `reportActivity`, and in the old implementation the next child
    event would re-arm the abort, so a background Agent silent for one window was treated as failed and killed. Background no-progress is only reported, see
    "Background Agent no-progress reminder".
    When a child is stopped, times out or fails to start before it is ready (the startup phase), the parent session's subagent events must also be paired, and the Agent result is the same as after ready,
    all following the registry: before the `SubagentSpawned` write is issued, read the registry, and when this execution's task has been removed, replaced by another execution or
    is already in a terminal state, do not write Spawned. When a stop entry point (`stopTask`: single-item stop on the capsule, owner close) has already closed this execution as killed,
    the startup phase keeps that record, `stopTask` writes `SubagentStopped(stopped)`, and the Agent result is `ToolCancelled`
    (`Subagent was stopped by user`), with no extra `failed` written. In other cases the record is removed (when the record already belongs to another execution it is left alone); when Spawned has already started writing, wait for it to finish and add one
    `SubagentStopped` (`failed`, with the same error text as a foreground failure). The order is guaranteed by the dependency between writes, not by timing.
    Fix reason (2026-10-29): when stopped during the startup phase, the child's persistence was still completed, and then
    `SubagentSpawned` was still written with no `SubagentStopped`; the V4 projection therefore kept showing a running subagent,
    and it had no stop entry point. Fix reason (2026-11-12): `stopTask` waits for `SubagentStopped(stopped)` to finish writing before cancelling the foreground child,
    and during that time a child becoming ready would still write a Spawned ordered after the terminal state; the startup phase removed the killed record, and on owner close `stopTask`
    found no record and wrote no terminal state; the result of a single-item stop used to become an ordinary failure.
    Known limitations of the startup phase (2026-11-12 review record, to be handled together):
    - The `SubagentStopped(failed)` added in the startup phase writes no failure artifact, and `metadata.json` stays at `running`, the same as the original startup failure
      path. An error in the startup phase carries no agentId, so the parent model will not SendMessage to it; cold restore first judges by the error of the Agent part,
      and currently does not read this metadata.
    - While the startup metadata is being written (before the task's abort controller is registered), after a stop entry point (such as owner close) commits killed, the child cannot be cancelled:
      the runner starts the child as usual, and the child is rejected in `onSessionReady` after it persists. When this metadata write fails the record is still removed (including killed),
      and the Agent result is the write error, not `ToolCancelled`.
    - After being stopped in the startup phase, the child's already persisted session is not cleaned up and stays in the store (an orphan child session).
    - The `onSessionReady` of the background launch (`start()`) and of SendMessage resume still writes Spawned directly, without reading the registry before issuing the write,
      so there is a race of the same kind.
12. Collect the sub-agent messages, and forward tool progress, bash/powershell progress and token metrics.
13. At the end, extract the last assistant text, usage and the total number of tool uses.
14. If the auto mode classifier is on, run a security review of the subagent handoff.
15. Clean up the foreground task, hooks, skills, dump state and worktree.

fork subagent：

1. `subagent_type` is omitted and the fork gate is on.
2. First use `querySource` and the fork boilerplate tag in the messages to prevent a fork child from forking again.
3. Use a synthetic fork agent definition whose `agentType` is `fork`, `model` is `inherit`, `permissionMode` is `bubble`, and `tools` is `["*"]`.
4. The sub-agent uses the system prompt the parent session has already rendered. It is recomputed only if unavailable, but this may break the cache.
5. Clone all tool_use/thinking/text blocks of the parent assistant message, fill every tool_use with the same placeholder tool_result, and then append the per-child directive.
6. A fork child is forced to run in the background, and finally returns to the main loop through a task notification.
7. For fork + worktree, append a worktree notice reminding that the paths come from the parent cwd and need to be converted to the worktree, and that possibly stale files must be re-read.

background subagent：

1. Create the `agentId` in advance and register a `LocalAgentTask`.
2. The task output path is written to `output.txt` and `task.output`; the sub-agent's messages/parts and the session state needed for recovery are persisted by the session store (SQLite by default).
3. Return `async_launched`, and the parent agent continues with other work or ends the turn.
4. The background lifecycle consumes the child message stream and keeps updating progress.
5. On completion, first mark the task as completed, so that output readers are not blocked by the classifier or worktree cleanup.
6. Send status, summary, output file, usage and worktree information back into the main session through `<task-notification>`.
7. A stop is marked killed, and the notification carries the stopper (`SubagentStopOptions.initiator`: TaskStop passes `model`, App stop passes `user`, system paths pass nothing); other exceptions are marked failed. A failed notification must take the original message closest to the provider from the exception cause chain: the summary is written as `Agent "<description>" failed: <original text>`, not translated and with error codes not mapped, and the failure reason is not written into `<result>`; the failed `<result>` holds only the partial report of this run (see the background terminal notification above).
8. The initial `completed` of the parent-side Agent tool only means the background task was launched successfully; only a failed notification matching the `tool-use-id` can overwrite the launch ACK. Both the live event and snapshot/restore must overwrite with the notification's failed status and failure reason, so that the existing "execution failed" status text and hover error details are not lost after switching tasks. The failure reason comes from `originMeta.subagentResult.error` (old sessions read `<error>`); the turn hover for a single notification shows only the original text, without the `Agent "..." failed:` prefix; when several notifications are merged into one turn there is no structured reason, and the hover shows that task's own whole summary sentence (see the background terminal notification above). The V4 projection (desktop, Web, phone) shows both `killed` and the old sessions' `stopped` as stopped; the legacy snapshot path (bots' `getTaskSnapshot`, `sparkSessionProjection`) overwrites the launch ACK only with failed, and killed is still shown as completed.

Sync to background:

- A sync agent also registers a foreground task at the start.
- After more than 2 seconds the UI can show a background hint.
- After the user or automatic background triggers it, the current iterator first does `return()` cleanup, and then runs the child again in the background with the same task id.
- The result returned to the parent agent changes to `async_launched`.
- The background start event is written only once, and is not ordered after the terminal state (2026-10-30): the executor's tracker reads the registry synchronously before issuing the `BackgroundTaskStarted` write, and if the local Agent task is already in a terminal state (the runner wrap-up or `stopTask` has committed the terminal state, with `BackgroundTaskCompleted` written by the committer), Started is not written, and later tracking and wrap-up continue as before. This applies to every path into the background: a `run_in_background` child that finishes quickly, the `autoBackgroundMs` timed move to background, and immediate-send move to background. Fix reason: when the child ended before the tracker started tracking, Started(running) was ordered after Completed, and the projection, following the later event, kept showing it as running. The runner wrap-up changing the registry and issuing the Completed write, and the tracker reading the registry and issuing the Started write, are each in one synchronous piece of code, and the event store assigns the sequence number when the write is issued, so the two events cannot be reversed; `stopTask` writes the artifact before writing Completed, so when the tracker reads the terminal state Completed may not be written yet, but Started will no longer be written.
- Spark's trigger entries: the `subagents.autoBackgroundMs` timer, and immediate-send preemption (2026-10-29). On preemption the parent Agent's abort reason is `InputPreemptionAbortReason`; the runner registers a judgment function through the `SubagentRunOptions.inputPreemption` passed in by the caller, and the executor and runner handle the same result. It is claimed only while waiting in the foreground (the runner is waiting for the child to finish or for a background request): it calls `registry.requestBackground`, and on success the child is not cancelled and the runner returns `async_launched` immediately; the startup phase, the wrap-up phase (the child has completed, failed or idle-timed out, and the runner is writing the result file and completion event), `modelOverride.background: "deny"`, callers that passed no takeover point, an already ended task and a parent abort for other reasons are still cancelled as before.
- However the foreground wait ends (including child failure and idle timeout), it first closes the claim, then reads the registry, then picks the branch. When a move to background while waiting in the foreground and the child's completion or failure happen almost at the same time, the registry decides: if the registry is already marked background, take the background branch, and the result is sent back through task-notification (completed or failed). For the rules see [turn-steering foreground subagent to background](../loop/turn-steering.md#前台子代理转后台2026-10-29).

## Child context isolation

The child execution context isolates all mutable state by default:

| State                         | Default behavior                                                                               |
| ----------------------------- | ---------------------------------------------------------------------------------------------- |
| read file state               | Cloned from the parent, cleared at the end                                                     |
| abort controller              | A new child controller. A sync Agent can explicitly share the parent controller, and a background agent uses an independent controller |
| app state read                | Marked by default to avoid permission popups, preventing background agents from popping up interactive permission requests |
| app state write               | No-op by default. When task registration and kill are needed, write to the root store only through the task-dedicated entry |
| response length               | Can optionally be shared, so that the sub-agent counts into the parent response metrics        |
| memory/skill/dynamic triggers | fresh Set                                                                                      |
| content replacement state     | Clone of the parent; fork uses it to keep cache replacement decisions consistent               |
| query tracking                | New chain id, depth is the parent's plus one                                                   |

When running, the child also:

- Creates or uses the passed-in `agentId`.
- Filters incomplete tool calls for fork, so that an orphaned tool use does not break the API request.
- Loads user/system context; a read-only built-in agent may omit part of the context.
- Runs `SubagentStart` hooks, and adds the hook additional context to the initial messages as an attachment message.
- Registers the agent frontmatter hooks, and a Stop hook is converted into `SubagentStop`.
- Preloads the prompt skills named in the agent frontmatter.
- Initialize the agent-specific MCP servers, and clean them up at the end.
- Write the output artifact and metadata; `transcript.jsonl` is no longer written additionally, and the sub-agent history is stored in the database by the session store (SQLite by default).
- In finally, clean up MCP, session hooks, prompt cache tracking, read cache, todos, and background shell/monitor tasks.

## Transcript and Resume

Spark no longer writes a separate `transcript.jsonl` file. The sub-agent's messages/parts and the session state needed for recovery
are persisted by the session store (SQLite by default); the session event store is responsible for runtime event ordering, the live sink and
in-process event replay. The task artifact directory holds only `output.txt`, `task.output` and `metadata.json`.

metadata holds at least:

| Field          | Description                                                 |
| -------------- | ----------------------------------------------------------- |
| `agentType`    | Restores the original agent type on resume. A fork resume needs to know it is `fork` |
| `worktreePath` | Restores the cwd when a worktree agent resumes              |
| `description`  | The original description used by notifications             |

The Agent tool part in the parent transcript stores the subagent facts in a structured way on `part.metadata`:

| Field            | When present                                                                    | Source                                                              |
| ---------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `agentId`        | After the child session is ready (sync completed, sync failed, background launch) | Reported by the runner at the same moment the child session is ready and `SubagentSpawned` is emitted |
| `childSessionId` | Same as above                                                                   | Same as above                                                       |
| `outputFile`     | Same as above                                                                   | Same as above; the output file the runner fixed for this run, with `metadata.json` in the same directory |
| `background`     | When launch returns `async_launched` (explicit background, profile background, foreground to background), with the value `true` | The launch return value, the same object as the launch receipt visible to the model |

- Recording: when the child session is ready, the runner reports, through the launch option `onChildSessionReady`, `agentId`, `childSessionId`,
  `outputFile`; the Agent tool records them into the execution context (`recordSubagent`). When launch returns `async_launched`, the Agent tool records
  once more, with `background`. The executor attaches the last record to this tool result (on both success and failure), and writes it into the part at settlement;
  a running part carries none of these fields. A failure before the child session is ready (profile does not exist, metadata write failure and so on) has no child, so nothing is written.
  Writing only at settlement is enough: the model can get the agentId only from settled tool results (sync result, launch receipt, later notifications), and every agent it can
  continue with SendMessage already has these fields on the part.
- The reading side reads these fields first; when the fields exist it does not parse the model-visible text, and does not derive the output directory from the current storage configuration: a cold load rebuilding the Agent row, and the child session directory
  query, take the child session entry by identity; the child session directory query and the crash reconciliation on recovery judge "completed only means launched" by `background`;
  these two and the SendMessage cold recovery all find the `metadata.json` in the same directory by `outputFile` (see "Agents left over from the previous generation runtime"
  and "SendMessage current scope").
- Old parts written before these fields existed (sessions from before the upgrade): when `part.metadata` lacks this group of structured fields (`agentId`, `childSessionId`,
  `outputFile` are written together at settlement), the cold load, the child session directory query and the crash reconciliation on recovery follow the original logic, exactly as before these fields were introduced:
  the agentId is taken from the `agentId:` line in the receipt text, a background launch is recognized by the receipt prefix `Async agent launched successfully.`, the output directory is taken from the
  `output_file:` line, and when absent it is derived from the current storage configuration. The cold load keeps the original read order (first the structured `agentId`, and only when absent the receipt text);
  the child session directory query and the crash reconciliation read as a new part only when all three are present, the criterion being core's `hasStructuredSubagentFacts`, shared by both places.
  Fix reason (2026-11-11, !3624 review CR-01): when only structured fields were read, Agent rows from before the upgrade had no child session entry after a cold load,
  and the child session directory no longer listed them; the crash reconciliation skipped old parts, and a background Agent left over from a crash before the upgrade did not get the "interrupted" reminder (the reconciliation reminder shipped with
  v3.18.0). The compatibility is read-only and recognizes only old parts with missing fields; a new part still has the structured fields as its only source.
- One place that is not compatible with old parts (a known limitation): SendMessage cold recovery looks only in the index built from the structured `outputFile`, and an old part returns not found
  (this is a new feature, and sessions from before the upgrade could not be continued either).
- Known limitation: `outputFile` is an absolute path fixed at launch. After the contents of the storage directory are moved, the home directory is renamed, or a backup is
  restored on another machine, the recorded path no longer exists and is handled as `metadata.json` unreadable: the child session directory query and the crash reconciliation fall back to judging by the child
  session, and SendMessage cold recovery returns not found (`no_metadata`). When judging by the child session, the child session directory shows this Agent as
  `lost`, not its real terminal state; for a background Agent that was stopped normally, whose notification was not delivered and whose child has no last result, the crash reconciliation will wrongly send a
  "interrupted when the process exited" reminder. This is met only when CLI data is moved by hand: the App's data storage path setting does not move CLI data
  (see `docs/settings-storage-management.md` §1.2). The original reading also tried the directory derived from the current configuration when it could not read;
  when `outputFile` exists this fallback is not added, so the path has only this one source, otherwise two sources would each read a different copy again.
- Fix reason (2026-11-10): these facts used to exist only in model-visible text (the `agentId:` and `output_file:` lines and the launch receipt prefix),
  and the reading side could only find them in the text with regular expressions. A sync-failed part is in the error state, the `agentId:` line is only in `metadata.modelContent`,
  which a cold load cannot read, so the failed row's identity fell back to the tool call id with no child session entry, and when SendMessage continued after a cold recovery a new row was started;
  when the parent agent has no `Read` / `Bash`, the launch receipt carries no `output_file:` line, so the output directory could only be guessed from the current storage
  configuration, and was not found if the user had changed the storage configuration.

`SendMessage` can continue an already spawned subagent:

- `to` can be a registered name, or a raw `agentId`.
- When a running task receives a message, the text is only put into `pendingMessages` and drained at the next tool round boundary.
- A stopped task is resumed automatically through `resumeAgentBackground()`.
- When the task is not in the registry (after a cold recovery), the `metadata.json` is found by the output file recorded on the Agent part in the parent transcript, and the target is recovered, see "SendMessage current scope".
- Resume reads the messages/parts and session entries in the session store, filters unpaired tool use, rebuilds the content replacement state, restores the worktree cwd, and appends the new prompt as a user message.
- A fork resume must rebuild the parent system prompt, and does not pass in the original fork parent context slice again, to avoid duplicate tool_use ids.

The current persistence boundary is: the session store (SQLite by default) is responsible for child history and session state; the session event store
is responsible for runtime event ordering, live delivery and in-process replay. Resume reads from the session store, and no longer maintains a second copy
transcript sidecar。

## Permissions and side effects

If the read-only declaration of `Agent` were fixed to `true` (on the grounds that it only orchestrates, and the real side effects are permission-checked by the underlying tools the sub-agent calls), it would be convenient for the tool framework, but not fine-grained enough for Spark's audit semantics.

Spark suggests splitting it into two layers of declarations:

| Dimension               | Suggestion                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `orchestrationReadOnly` | `true`, spawn itself does not directly write files, run commands or use the network   |
| `effectiveReadOnly`     | Dynamic, depends on the agent tool pool, permission mode, prompt intent, isolation and background |
| `sideEffectScope`       | The union of `session`, `workspace`, `git`, `network`, `system`, `userInteraction`    |
| `concurrencySafe`       | Spawn orchestration can run concurrently, but write tools on the same worktree/cwd still need protection by the underlying tools and file locks |
| `destructive`           | If the agent can use write, shell, git or network tools, it should be raised to potentially destructive |

Permission rules:

- An `Agent(...)` permission deny can forbid a given agent type.
- Under auto mode it is allowed directly.
- A sub-agent should not automatically inherit the parent agent's tool restrictions; it is reassembled from its own tool pool and permission mode.
- But when the parent permission mode is `bypassPermissions`, `acceptEdits` or `auto`, the sub-agent inherits that capability boundary, and the agent definition is not allowed to override it to a lower permission. This is a high-risk point.
- Spark's current rule differs from the previous point: the child session mode is decided by the profile source, and a plugin declaration can only tighten, see "Spark current implementation".
- An async agent avoids permission prompts by default, unless the permission mode is `bubble` or showing prompts is explicitly allowed.
- `AskUserQuestion` is unavailable inside a subagent by default, so a sub-agent does not start interaction with the user directly.

Spark's permission system should generate a `SubagentPolicy` snapshot before spawn, recording the agent type, allowed tools, permission mode, side effect scopes, whether background is allowed, whether resume is allowed, whether worktree is allowed and whether a user prompt is allowed.

## Hooks、MCP、Skills

### Official Computer Use sub-agent boundary

When a sub-agent borrows the parent MCP port, the official `zcode-cua` cannot be inherited through a wildcard. Core uses the frozen
official server authority to remove it from the child snapshot, the tool allowlist and the SkillPort; when a profile
explicitly declares the official CUA server, tool, selector or Skill, it returns
`SUBAGENT_COMPUTER_USE_UNAVAILABLE` before the child's first model request. This rule applies to Explore, general-purpose, custom,
background and resume.

This filter changes only the child view, and does not change the parent snapshot, the MCP lifecycle or the main Agent's official CUA tools.
The Producer must still reject all CUA tool calls when `runtime_scope=subagent`, as an execution-time backstop that the tool surface cannot bypass.
See `docs/cua/2026-08-18-subagent-computer-use-unavailable-spec.md` for the full contract.

A subagent does not only run the model and tools, it also triggers the extension system:

- The `SubagentStart` hooks input includes `agent_id` and `agent_type`, and can return additional context.
- Agent frontmatter hooks are registered as session-scoped hooks, and cleaned up when the agent lifecycle ends.
- Agent Stop hooks are executed as `SubagentStop` events.
- Agent frontmatter `mcpServers` can by design be merged additively on top of the parent MCP clients, with the inline MCP client
  cleaned up at the end; Spark's current child only borrows parent-owned MCP connections and does not create an inline client.
- Under a plugin-only policy, user-controllable frontmatter MCP and hooks are skipped or restricted.
- `skills` are resolved and preloaded as a meta user message when the agent starts; plugin skills can be resolved by bare name, plugin prefix or suffix match.

Spark should treat hooks, MCP and skills all as external I/O or extension boundaries, which must carry trace, permission, timeout, cleanup and source trust.

## Failure paths

Key failure paths:

- Agent teams are not enabled but `team_name` is passed.
- A teammate tries to spawn a teammate again.
- An in-process teammate tries to spawn a background subagent, or the selected agent definition has `background: true`.
- A fork child triggers fork again.
- `subagent_type` does not exist.
- `subagent_type` exists but is forbidden by an `Agent(agentType)` deny rule.
- A required MCP server pending times out, failed, is unauthenticated or has no tools.
- Remote agent eligibility is not met, or bundle or session creation fails (remote is currently not supported).
- Getting the agent system prompt fails, falling back to the default agent prompt.
- Agent-specific MCP initialization fails.
- The child finishes running with no assistant message, and the result wrap-up phase reports an error.
- sync agent AbortError。
- A sync agent hits an exception after it starts running: the tool call is still a failure, and the error text given to the model carries the partial report (when there is body text), the `agentId` line and `<usage>`, see the rules above under "Sync failure". The runtime task error (read by TaskOutput), the `error` of `metadata.json`, `output.txt` / `task.output` and `SubagentStopped.payload.error` are the same as for background, and write the original provider message taken from the cause chain; the outer `Turn execution failed` cannot override it.
- An async agent AbortError is marked killed; the notification carries no `<result>` (killed carries no partial report for now, see the background terminal notification above).
- An async agent ordinary exception is marked failed; when this run has body text, the notification `<result>` carries the partial report, and the App does not show it.
- The provider original message of an async agent ordinary exception must enter the task notification summary, the runtime task error and `SubagentStopped.payload.error` at the same time; the outer `Turn execution failed` can only be kept as detail, and cannot override the failure reason seen by the parent model or the Agent card.
- Worktree cleanup fails or the worktree was deleted externally; on resume it falls back to the parent cwd.
- The classifier is unavailable or judges the handoff dangerous, and a warning needs to be inserted into the result visible to the parent agent.
- The child history is missing from the session store, and resume fails.
- The registry has no target (App restart, process crash, session closed when idle and opened again), and `SendMessage` reads `metadata.json` by the output file recorded in the parent transcript to recover the target; when it is not in the transcript, the file cannot be found, it does not belong to this session, or the child session or profile is missing, a structured failure is returned, see "SendMessage current scope" below for the rules.

## Spark Explore MVP (historical baseline)

This section records the narrowed scope of the original Explore MVP, and no longer represents the current full capability:

- The model-visible tool name is `Agent`, and the input includes `description`, `prompt`, an optional `subagent_type` and an optional `run_in_background`.
- The first version at the time supported only `subagent_type: "Explore"`, defaulting to `Explore` when omitted.
- `Explore` supports sync one-shot and `run_in_background: true` background running; after the background run completes it enters the next model request through a parent session notification.
- The first version at the time did not support resume, fork, worktree, team, MCP, hooks, agent skills or `SendMessage`.
- The child runtime uses an independent session id but inherits the parent `traceId`; `SubagentSpawned` / `SubagentStopped` events are written to the parent session, and child tool/model/turn events are written to the child session.
- child `tool_call_scheduled` / `tool_call_started` / `tool_call_progress` / `tool_call_result` /
  `tool_call_error` events must be mirrored to the parent runtime's live event sink, for compatible consumers, runtime diagnostics and telemetry to observe
  the tools running inside Explore. Mirrored events use the parent session id, the parent turn id and a namespaced toolCallId,
  and the payload keeps `source: "subagent"`, `parentToolCallId`, `childSessionId`, `childToolCallId`,
  `agentId`, `agentType` and `description`. Mirrored events are not written to the parent event store; the source of truth is still the original events already persisted in the child
  session, to avoid counting a child tool by mistake as a model-visible tool call of the parent agent.
- Spark Protocol V4 puts Agent/Task details uniformly in the child session. Before the parent ProductProjection materializes
  a tool row it must drop the mirrored lifecycle with `source: "subagent"`, and must not generate a parent `ToolCallRow`, plan
  or file summary; the child topic still generates complete tool rows from the original events. The waiting state of a foreground child is expressed by the parent Agent tool
  and the main turn phase, and a background child by the subagent manifest/background work; blocking interactions such as permission and questions
  continue to be proxied to the parent session by subagent origin. Desktop continuous and phone replayable use the same projection boundary.
- The child runtime's model comes only from the resolved Agent profile; when the profile configures no model, it inherits the parent runtime's `modelRef` and `modelProviderOptions` at that time. The `Agent` tool input offers no invocation-level model override, so that historical tool call parameters do not override the current configuration of Settings or the Markdown profile.
- The main runtime currently uses the embedded search branch by default; both the main model request and
  the Explore child request hide direct `Glob/Grep`, and hand broad file/code search to the Bash `find` / `grep` functions.
  When Windows CMD or the legacy shell fallback cannot inject Bash functions,
  it goes back to the non-embedded/direct branch and exposes `Glob/Grep`.
- The child tool pool switches by embedded search branch: by default `Bash`, `Read`, `WebFetch`, `WebSearch`, `TodoWrite`; the direct fallback branch additionally includes `Glob` and `Grep`. It always explicitly excludes `Agent`, `Write`, `Edit`, `ApplyPatch`, `Skill`, `AskUserQuestion` and other recursive, writing or user-interaction capabilities.
- `Agent` itself is declared as orchestration-layer read-only, `sideEffectScope: session`, and needs no approval; actual file reads are still done by the child's read-only tools through their own schema, permissions and trace. `Bash` is the only entry in the child tool pool that may produce side effects; its read-only constraint is carried jointly by the permission layer (inheriting the parent session mode and Plan state, with the shell AST judging read-only, see the next item), the read-only prohibition in the Explore system prompt, and the missing file-write tools.
- The child runtime inherits the parent session's permission mode, Plan state and permission service (allowedTools, disallowedTools, in-session grants), with a dedicated Explore system prompt. Whether Bash is read-only is judged by the shell AST: read-only commands are allowed; non-read-only commands request approval under parent-session build/edit (proxied back to the parent session), are rejected under Plan, are allowed under yolo, and under guarded get a single confirmation when they hit a dangerous command rule and are otherwise allowed; WebFetch is likewise judged by the parent session mode. Fix reason: Explore used to run fixed at yolo with an independent permission service, relying only on the prompt to constrain read-only, so after a prompt injection the model could run arbitrary Bash without approval through `Agent(Explore)` under a build or Plan parent session. Business code dispatches through `SubagentPort`, and does not depend directly on the runtime internals.

The original design source of the background subagent is [Background Subagent first-version implementation plan (historical)](./07-subagent-background-plan.md). That document explains the trade-offs of the first-version lifecycle, and does not override this section or the current `RespondToCoordinator` contract.

When this phase plans to add new agent types later, it must first add:

- `AgentDefinitionRegistry` or an equivalent contract, declaring the agent type, description, system prompt source, tool pool, permission boundary, and whether background/resume/worktree/user prompt is allowed.
- `ToolPoolResolver`, which resolves the agent declaration into model-visible tool contracts, with tests proving that recursive Agent, user interaction and write tools do not leak by accident.
- A storage contract for sub-agent session history / task state, supporting resume, kill, progress, notification and event replay.
- Declarations of capability, permission, timeout, cleanup and trace for extension boundaries such as hooks, MCP, skills and remote agent.

## Spark current implementation

The current implementation has grown from the original Explore MVP into a profile-backed local agent:

- The model-visible tool name is still `Agent`; when `subagent_type` is omitted it defaults to `general-purpose`, and an explicit value is resolved through the agent profiles already loaded by the current runtime.
- The "Agent always runs in the background" switch (2026-11-18, `AgentRuntimeConfig.subagents.alwaysBackground`, on by default). Fixed when the runtime is created: the CLI argument `--agent-always-background on|off` (prompt, target, TUI, valid only for this launch); the App setting "Subagents always run in the background" (`agentAlwaysBackgroundEnabled`, on by default), which the Host sends down with the session run preference, read once at creation or cold restore, with a hot runtime keeping its original value, fork and side sessions following the parent record, and an old Host that does not carry this field treated as on. For a root session newly created by session control (CreateSession): in the App it is created by the Host and reads the current setting; in the standalone CLI it only borrows the infrastructure and rebuilds the runtime configuration, does not inherit this launch's arguments, and defaults to on (the same as `--total-tokens-reminder`). Both tool registration entries (first assembly and branch refresh) get the value through `resolveRuntimeAgentAlwaysBackground`, and the schema, description and handler of the Agent and Task aliases switch together.
  - On: the model-visible input has no `run_in_background`, the background line of the description is `- Subagents run in the background; you'll be notified when one completes. Never fabricate …`, every call starts in the background and returns `async_launched`, and the result is sent back in a later turn through the completion notification. When a model or plugin instruction still passes `run_in_background` (any value), the runtime schema parsing drops this field, raises no error and does not affect the execution shape; only when the same input has other errors does the error list name it as an extra parameter. The profile's `background` does not change the result. Design reason: the parent turn is not blocked by sub-agents, and the user can keep giving other work while sub-agents run.
  - When on, an execution that forbids background (`modelOverride.background: "deny"`): the Agent silently changes to running in the foreground, with no error. Reason: when on, every call requests background, and keeping the error used when off would make every Agent call fail in an execution that forbids background.
  - Off: the same as before the switch appeared. The input has an optional `run_in_background` (placed last, so the tools segment bytes are the same as before), running in the foreground when omitted; running in the background when an explicit `true` or the profile `background: true`; when background is requested but forbidden it throws `Idle-time tasks do not support background agents. Run this agent in the foreground.`.
  - Workflow child sessions (`taskType: "workflow_child"`, for example the nodes of `/expert`) ignore the switch and always run as off, decided by `resolveRuntimeAgentAlwaysBackground` by taskType. Reason: a node result takes only the reply of one turn of the child session, and the later completion notification turn has no reader; the result of a sub-agent started in the background would be lost. An explicit `run_in_background: true` or profile `background: true` still runs in the background here and the result is lost in the same way, a limitation that existed before the switch.
  - Background tasks keep using `RuntimeTaskRegistry`, the child session, the completion notification and the runtime command queue, and no second set of task state is created.
- When the user sends immediately while a foreground agent is running, the agent moves to the background (the same agentId, the same background lifecycle), and the parent-side result is `async_launched`; an agent in the startup phase or wrap-up phase (the child has completed or failed) and an execution that forbids background are cancelled as before; Stop and other stops still cancel the foreground agent. When the switch is on, only executions that forbid background remain in the foreground, and this move-to-background path and `autoBackgroundMs` are triggered only when the switch is off.
- When the child runtime is created it records whether it was started by a foreground Agent (`subagents.startedInForeground`), and never changes it afterwards; a move from foreground to background does not update this value. A child resumed by SendMessage runs in the background (already registered as background before the resume), and the value is false. When the switch is on, the value is true only in executions that forbid background. The child's background Bash picks the background wording by this value (the sentence of the sync subagent "no notification after the final reply", see [04-bash.md](04-bash.md) "Model result mapping rules").
- The runtime registers the model-visible `SendMessage` only when `SubagentPort.sendMessage` is available; the current profile-backed child has the subagent capability fixed off and does not inject this port, so `SendMessage` is not registered. If a child provides this port in the future, the tool allowlist/disallowlist will still keep filtering the model-visible tools.
- Built-in agents include the default `general-purpose` and the read-only search `Explore`; project/user profiles can override the system prompt, tool policy, model, skills and background settings, with the permission mode in the next item. A profile's `tools: ["*"]` must still be narrowed through the global child tool filter, the profile `disallowedTools` and the runtime allow/disallow rules.
- Child session permission mode: when a profile omits `permissionMode` it inherits the parent session mode and Plan state, the same as built-in Explore; when the parent is guarded, a yolo from any source (including `bypassPermissions` and `dontAsk`) is tightened to guarded. A user-level profile takes effect as declared; the declaration of a project-level profile is stripped at parse time; a plugin profile (the same rule for official and third-party) takes effect only when stricter than the parent session mode, the strictness from strict to loose being plan, build, edit, guarded, yolo, with `auto` not implemented and treated as inherit. For the rules and threat boundary see [project config trust boundary](../../../../../../docs/security/deep-link-project-trust-boundary.md).
- When `SendMessage` resumes an ended child session, the child session mode is recomputed by the parent session's **current** mode and Plan state (same rules as above), overriding the execution state when the child session was persisted. Fix reason: the resume path used to keep the mode persisted with the child session, so after the parent session changed from yolo to build the resumed child session still ran as yolo, Explore and plugin bypass child sessions persisted as yolo before the upgrade were not bound by the above rules either, and a child session resumed after the parent session turned on Plan was not in Plan either.
- Both `Agent` and `SendMessage` are declared read-only (`readOnly: true`), so both can be called when the parent session has Plan on; the sub-agent's tools are judged by the child session mode computed above. Sending a message to a running sub-agent only delivers the message and does not recompute its mode. Fix reason: `SendMessage` used to be declared non-read-only and was rejected by the Plan gate, so under Plan the parent session could not wake an ended sub-agent to send a report again, and the Plan resume path of the previous item could not be reached from the model side either.
- The provider-visible `TaskStop` can stop a `local_agent` / `local_bash` of the current runtime that is already in the background; the result `command` of a `local_agent` uses the short `description`, and must not fall back to the full `prompt`.

### Built-in Explore identity boundary

- `AgentProfile.source` is an identity fact written by the loader, and frontmatter cannot override it. A project/user profile may override the built-in definition with an
  `Explore` of the same name, but after the override it still keeps its own source.
- Only `name === "Explore" && source === "built-in"` uses the built-in read-only prompt, the dynamic Explore
  tool pool, the `explore` toolset, the dedicated permission service, and the yolo used when no permission mode is explicitly set.
- A custom Explore of the same name is consistent with other custom profiles: it uses its own prompt and tools, and limits the visible range of the parent MCP by its own
  `mcpServers`; it uses the `main` toolset, and inherits the permission semantics of an ordinary custom agent.

### Child MCP ownership and startup snapshot

- The connection and close lifecycle of the MCP adapter belongs to the parent runtime. The child only waits for and reuses the startup snapshot saved by the parent
  `mcpStartupPromise`, and does not call the parent `status()` or `listTools()` again at creation.
- `mcpServers` accepts only a list of parent server name strings; omitted or an empty list means no extra restriction. A non-empty list limits the snapshot exactly by the
  descriptor's original `serverName`, and only descriptors whose state was connected at startup are visible.
- The wildcard/inherited tool set and the explicit MCP tool check use the same scoped snapshot; an explicit tool is matched by its full model-visible name,
  and does not infer the server by splitting `mcp__<server>__<tool>`.
- The child holds a snapshot-backed borrowed port: `status()` / `listTools()` only replay the fixed snapshot,
  `callTool()` delegates to the parent; connect, reconnect and disconnect are all rejected, and closing the child does not propagate to the parent.
- This is fixed startup snapshot semantics: a new descriptor that appears after the parent has started, through OAuth or reconnection, enters the subagent candidate tool set
  only after the parent runtime is rebuilt.

```text
Parent startup -> MCP snapshot -> parent registry
                         |
Child spawn     -> scoped fixed snapshot -> provider tools -> parent.callTool
                         |
Child finish    -> no parent MCP cleanup
```

### SendMessage current scope

- `to` must be the task/agent id of a `local_agent` started in this session. Name aliases are not supported for now. A message is delivered only to a task in this process's registry, and is not forwarded to a sub-agent running in another process; for one not in the registry, an ended sub-agent is recovered from `metadata.json` per "Recovering the target after a cold restore" below, and resumed in this process.
- The provider-visible description and field notes cover only the local-agent subset; Spark-unsupported team protocols such as teammate mailbox, shutdown and
  plan approval do not enter the tool description.
- Input schema (cross-session messages are not supported): `required` is `["to","message"]`; `summary` is optional,
  with the description `A 5-10 word summary shown as a one-line preview in the UI. Defaults to the first line of a plain-text message; longer summaries are truncated to 200 characters rather than rejected.`,
  the provider schema declares `maxLength: 200`, and the runtime does not reject an over-long one: beyond 200 UTF-16 code units it keeps the first 199 code units
  (and when the last is a high surrogate it drops it too, so surrogate pairs such as emoji are not cut) and adds `…`; the `message` description stays `Plain text message content`.
  Only the message is delivered to the child (whether or not it carries a summary; the summary is used only for preview), a whitespace-only message is judged an input error before the PreToolUse hook and permissions, and the model receives `<tool_use_error>message must not be empty</tool_use_error>`, without triggering PostToolUseFailure; when resuming a terminal child the original task description is kept and the summary does not change the description; the App's SendMessage card title uses the first non-empty line of the message (consistent with "Defaults to the first line" in the description). The description and length limit of `to` are unchanged; names, teammates and `"main"` are not supported.
- When a running agent has an active message sink, the message is delivered directly into the current turn, returning `steered` or `queued`; with no sink or when sink delivery fails it enters that task's pending message queue.
- When a terminal agent still keeps its profile and child session id, `SendMessage` reuses the original child session and resumes it in the background; when the target, profile or child session metadata is missing it returns a structured failure.
- Recovering the target after a cold restore: the registry exists only in process memory, so after an App restart, a process crash, or a session being closed by the resident pool when idle (no subscription for 10 minutes, more than 16 resident sessions) and opened again, the registry no longer has the earlier sub-agents, but the parent model can still get the agentId from the transcript. When the registry has no `to`, it reads the `metadata.json` in the same directory by the `outputFile` recorded on this agent's Agent part in the parent transcript, and rebuilds a terminal task snapshot (`agentId` and `parentSessionId` must both match this time, and it must have `childSessionId` and `profileId`), then takes the same resume path as above; the snapshot is written into the registry only at resume. The `agentId → outputFile` index is built from all messages already read when the parent session resumes, only in memory, with no extra IO: it uses all messages rather than the active branch, so agents from before compact and agents rewound away are also in the index, consistent with the in-process registry not filtering by branch; resume completes before the first turn, so SendMessage does not run before the index. The path comes only from the transcript and is not derived from the current storage configuration: it can be found even if the user changed the storage configuration afterwards. The rebuilt snapshot carries this `outputFile`, the resumed run writes `output.txt` and `metadata.json` in the same directory, and the next cold restore reads the latest state by the same path. When this agentId is not in the transcript (an old transcript, a wrong `to`) it returns not found. The state follows metadata: `completed` and `failed` are used as is, `stopped` is recorded as `killed`; `running` means that run wrote no terminal state, and it is resumed as `failed` only when the child session had stopped being written before this process started (judged by the same write time as the interruption reconciliation on recovery), otherwise another process may still be running it, and it is not resumed; the reconciliation also requires the child to have no terminal state, which is not required here: when the child already has a last result it is still resumed as `failed`, and continuing is not affected, only the success wording reads `stopped (failed)`. It is also not resumed when the child session does not exist. A case that is not resumed returns the same structured failure as target-not-found. When another SendMessage has already resumed the same target while the file is being read, the one in the registry wins, and no second runtime is started. Each recovery writes one info log (`event: subagent.send_message.cold_restore`): `outcome` is `snapshot_rebuilt` (the snapshot was rebuilt, with the state in metadata and the state used for resume; a later resume may still fail, for example when the profile is no longer available), or the reason for not resuming: `not_in_transcript`, `no_metadata`, `metadata_mismatch` (`parentSessionId` differs, or `childSessionId` / `profileId` is missing; the `mismatch` field lists the field names that do not match), `child_session_missing`, `may_be_running_elsewhere`. Fix reason (2026-11-10): the original returned not found directly when the registry had no target, and the parent model could not continue even holding the agentId from the transcript. Known limitation: `running` is judged only by the last write time of the child session. When another process is running this sub-agent and it is executing a tool that does not write to disk for a long time, the last write is earlier than this process's start, and it will be treated as interrupted and resumed in this process, with two runtimes writing the same child session in an interleaved way. To distinguish strictly, the process running it must be recorded in `metadata.json` and checked for being alive, which is not done for now (the same limitation as "Agents left over from the previous generation runtime"). Another case of the same limitation: two processes open the same parent session at the same time, neither registry has the target, and they call SendMessage on the same ended agent almost simultaneously, both reading the terminal state before the other writes `running`, each rebuilding a snapshot and resuming the same child session ("the registry wins" coordinates only calls inside this process). The current product does not support two processes opening the same session at the same time: the desktop is single-instance, and one workspace has only one CLI process; the standalone CLI/TUI has no official artifact, and using it together with the desktop is forbidden, and the same holds for using Preview and the production version together. So no cross-process lock is added. When opening the same session in several processes at once is supported in the future, the parent session itself will also be written concurrently by both sides, and cross-process session ownership should be introduced as a whole, rather than adding a lock only for sub-agent resume (!3624 review CR-01, 2026-11-11).
- It does not resume while the previous execution (`runExploreAgent`) has not ended, and returns the structured failure `Cannot resume local agent <agentId>: its previous run is still stopping. Wait a moment, then send the message again. If this keeps failing, start a new Agent instead.`, with the terminal state in the registry unchanged. A task being in a terminal state does not mean the execution has ended: on a watchdog timeout, TaskStop or App stop, the runner commits failed / killed first, and the child runtime is still wrapping up after receiving the abort (and may never settle after the abort); starting another runtime on the same child session at this point would make the two runs write this child session in an interleaved way. Whether it has ended is judged only by the execution promise: when the runner calls `runExploreAgent` it records it by child session, and removes it after it settles, with no timeout added; when the old execution never settles it keeps refusing, and the last sentence of the wording gives the fallback of using a new Agent. A refusal writes one info log (`event: subagent.send_message.resume_refused`, `reason: previous_run_stopping`). The cancel path waits for the child runtime to close before the execution settles; when it completes normally and there is still resident work, the execution returns first and the runtime retires in the background, which is not covered by this rule.
- The model-visible success wording for queued and terminal resume is fixed respectively as:
  `Message queued for delivery to ${to} at its next tool round.`；
  `Agent "${to}" was stopped (${status}); resumed it in the background with your message. You'll be notified when it finishes. Output: ${outputFile}`。
  `steered` is a Spark active-turn extension, and keeps its existing separate wording.
- When the target is not found (neither the registry nor the cold restore has it, or the target is not a local agent) it returns a structured failure, and the model receives plain text without `is_error`:
  `No agent named '${to}' is reachable.\nUse the agentId returned in the Agent result to message a local agent.`
  (2026-11-14, originally `No active local_agent task found for target ${to}.`). Spark has no tool that lists contactable targets,
  so the second line points to the agentId in the Agent result.
- A terminal resume still publishes only `SubagentSpawned(background=true, resumed=true)`; V4, in the same projection,
  reuses the original `agentId` / `childSessionId` to restore the running row and the cancellable background work, and keeps the original
  `Agent` tool call's `parentToolCallId` as the display anchor of the row. It must not be overwritten with this `SendMessage` call id,
  and `BackgroundTaskStarted` must not be added again for the same resume; Stop keeps following the existing runtime task abort path.
- `status: "success"` only means the message was accepted as `queued`, `steered` or through `resumed_background`, and does not mean the target agent has read it, accepted the task or replied.
- The lowercase `send_message` is an independent session mailbox tool, and does not reuse the local-agent routing, output or display semantics of `SendMessage`.
- There is currently no independent general resume tool, and fork, worktree, team or cross-session mailbox capabilities are not implicitly folded into `SendMessage`.

### RespondToCoordinator current scope

- `SendMessage` stays parent/main-only. A running child, at a legal round boundary after the current tool batch ends, receives a steer input marked with
  `Message from coordinator:`, without interrupting a single running tool or a parallel batch.
- Only when the coordinator response port is configured, `taskType === "subagent_child"` and it is not disabled by the global
  `toolDisallowlist` does the child expose the child-only `RespondToCoordinator`. The Explore runtime adds this child control tool back after the final
  allowlist intersection; Plan mode lets it through via an explicit capability, and does not disguise a session
  mutation as read-only.
- `RespondToCoordinator` only enqueues the reply into the parent runtime command queue, and does not end the child's current task; enqueue
  success does not mean the parent has read, persisted or replied to it.
- After the response command is drained by the parent, the complete `<summary>` / `<message>` carrier is written into the parent model history and session store with source
  `subagent_message` and visibility `model-only`. It does not enter user-visible
  messages, the session title or the read result of `ReadSession`, but raw session export, diagnostics, storage budget and compact
  must handle it as possibly containing this content.
- The synthetic user message source `subagent_message` is not the `SessionEventType.SubagentMessage`
  lifecycle/progress event, and not a mirror of the child transcript. See the complete contract at
  [Subagent RespondToCoordinator](../../../../../../docs/subagent-respond-to-coordinator.md)。

### SendMessage and TaskStop display projection

- Tool output and model content keep their own provider-visible contracts; the display-layer data is generated through an independent `ToolResultDisplayPayload`, and must not modify the model-visible result in reverse.
- `local_agent_message` contains only the business `status`, an optional `error` and an optional `message`; `error` and `message` are each bound by a 4 KiB UTF-8 budget.
- `task_stop` contains `taskId`, `taskType`, an optional `command`, `message` and an optional `truncated`; `command` and `message` are each bound by a 16 KiB UTF-8 budget.
- Display is generated from the handler's raw output, delivered through the live `tool_call_result.result.display`, and written into the versioned metadata of the completed tool part, and must not be mixed into hook additional context.
- For the Desktop/Web display spec see `docs/ui/tool-display-rendering.md`; the deferred adaptation and acceptance conditions of the CLI TUI are recorded in `TODO(TUI display parity)` of [Tool Change Chain](./00-tool-change-chain.md).

## Spark design conclusions

For the first version it is not recommended to write `SubagentTool` directly as one giant tool. It should be split into a set of stable interfaces:

- `SubagentTool`: model-visible schema, permission entry, result serialization.
- `AgentDefinitionRegistry`: loads built-in/project/user/plugin/policy agents, and handles override, parse failure reporting and capability filtering.
- `ToolPoolResolver`: resolves available tools by agent policy, permission mode, async/fork/team.
- `SubagentContextFactory`: creates an isolated `ExecutionContext`, responsible for trace, abort, read cache, content replacement and app state proxy.
- `AgentRuntime`: runs the query loop, consumes the message stream, and triggers hooks, skills and MCP cleanup.
- `SubagentTaskService`: manages foreground/background state, progress, kill, auto-background and notification.
- `SessionStorePort`：session messages/parts、session entries、resume hydration。
- `SubagentMessageRouter`: delivers messages by agentId/name, supporting the pending queue and stopped resume.
- `WorktreeIsolationPort`: creates, detects changes, cleans up and restores worktrees.
- `RemoteAgentPort`: remote agent eligibility, bundle, launch, status, notification.

Minimum test set:

- Omitting `subagent_type` selects `general-purpose` when fork is off, and goes through fork when fork is on.
- An unknown agent type and a denied agent type return different structured errors.
- Required MCP succeeds after pending, and reports an actionable error on failed or no tools.
- The agent tool pool correctly excludes `AskUserQuestion`, `TaskOutput`, a recursive `Agent` and so on.
- An async agent returns `async_launched`, and produces a task notification on completion.
- `SendMessage` to a running agent enters the pending queue, and a stopped agent can resume from the persisted session history.
- A worktree with no changes is cleaned up automatically, and one with changes keeps its path and branch.
- A fork sub-agent inherits the parent system prompt, tool pool and thinking config, and recursive fork is forbidden.
- A sync agent can be moved to background, and continues to complete with the same task id.
- Abort, silence timeout, exception, no assistant message and missing session history all have stable errors; among them abort
  must cover the case where the child runner/model promise never settles and the outer `Agent` can still stop waiting, and the silence timeout
  must cover the case where the child has no session event at all and the promise never settles.
- All spawn, tool call, hook, MCP, task state, notification and resume events carry the same `traceId`, and record the parent session/turn/toolCall/span relationship.
