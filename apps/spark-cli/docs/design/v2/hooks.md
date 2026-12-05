# Spark CLI Hooks Design v2

## Document Scope

This document is the v2 plan of the hooks capability, with maturity `L3 Implementation Contract`. It defines events, configuration, runtime boundary, permission interaction, observability and test requirements, and together with the root
`docs/hooks-runtime-contract.md` serves as the acceptance basis of the existing 7 events.

The goal of Hooks is not to scatter business logic into user scripts, but to provide auditable, cancellable and testable extension points at the key safety boundaries of the agent loop. Spark's core principle still holds: core only expresses intent and does not touch the file system, network, child processes or environment variables directly; all external I/O converges through adapters/ports.

## Design Tradeoffs

Adopted:

- Layered config sources (user/project/local/policy settings, plugin hook, session hook, builtin hook), with a hooks config snapshot captured at startup, to avoid behavior drift caused by implicit config changes during a session.
- Full event semantics, including `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`, `UserPromptSubmit`, `SessionStart`, `Stop`, `PreCompact`, `PostCompact` and so on.
- A matcher is a regex over event-related fields. Tool-type events match `tool_name`, session start matches source, and compact matches trigger.
- The execution layer supports per-hook timeout, abort, progress events, stdout/stderr capture, JSON output and exit code 2 blocking.
- Per-Hook `onError` (`allow` default / `deny`): when a `PreToolUse` Hook itself fails (other non-zero exits, timeout, known field type errors), `deny` blocks the tool call as exit code 2; for the contract see `docs/hooks-runtime-contract.md` "stdout, exit codes and event effects".
- Decisions have an aggregation priority: deny/block first, then ask, then allow; a hook can modify the tool input, add context and replace part of the tool output.
- Independent hook progress/response events, permission request hook.
- Type-safe hook names, input/output separation, stable order, plugin-level capability aggregation.
- On security: workspace trust, managed policy switch, plugin root isolation, hook deduplication and Windows shell/path handling are required.

Not adopted:

- Default shell string commands, too many initial events, hooks scattered directly in the UI/AppState layer.
- Hooks implicitly changing state through mutable output; Spark needs eventization and schemas, so the output contract does not rely on an object reference convention.

## Design Goals

1. Provide the key extension points of the main NL->Code chain: user input, before and after tool execution, permission request, session start/end, before stop, before and after compact.
2. All hook inputs and outputs have a runtime schema, and across process, config, plugin and SDK boundaries do not rely only on TypeScript types.
3. Hook execution must carry and propagate `traceId`, `sessionId`, `turnId`, `toolCallId`.
4. The side effects of a hook itself converge through adapters such as `HookExecutionPort`, `HttpClient` and `ExecutionPort`.
5. A hook result can affect agent behavior, but must go through an explicit `HookDecision` and cannot directly modify core internal state.
6. Hook progress, results, failures and blocks all enter the session event stream, and the UI only consumes the projection.
7. The first version avoids adding `ZCODE_` environment variables. Config goes through the config file, a CLI/session override or SDK injection.

## Non-goals

- The first version adds no new Hook events beyond the existing 7 events.
- The first version does not implement prompt hook, agent hook, file watcher hook or worktree hook.
- The first version does not implement `if`, `once` or `asyncRewake`.
- The first version does not let hooks bypass plan mode, explicit deny rules, the sandbox or tool contracts.
- The first version does not inject large hook output directly into the model context.

## P0 Event Set

| Event                | Trigger point                                                     | Can block          | Can modify                        | Model-visible output                                |
| -------------------- | ----------------------------------------------------------------- | ------------------ | --------------------------------- | --------------------------------------------------- |
| `SessionStart`       | Before the first prompt after session create, resume or fork; after each compaction | No | Can append session context        | Yes, budget-limited                                 |
| `UserPromptSubmit`   | Before user input enters the turn                                 | Yes                | Can append context, does not change the original user text | Yes, budget-limited                |
| `PreToolUse`         | After tool input schema validation, before the permission check   | Yes                | Can replace the full tool input   | Can append context, attachment after the batch      |
| `PermissionRequest`  | When the permission service returns ask, before the broker UI     | Yes                | Can allow, deny or replace the full input | No, except the denial reason                |
| `PostToolUse`        | When the tool succeeds and the result is not an error, before the result returns to the model | No | Can append context; replacing output is supported in P1 | Yes, attachment after the batch; Hook stdin gets the full `tool_response` |
| `PostToolUseFailure` | After a tool fails (see "Definition of Failure" below), before the error returns to the model | No | Can append recovery context | Yes, attachment after the batch |
| `Stop`               | Just before the turn is about to complete                         | Yes, can require one more round | Can append feedback context | Yes                                          |

### Definition of Failure

Each tool call generally runs only one of `PostToolUse` and `PostToolUseFailure` (for the exception see the last item of this section). The following two cases count as failure and run `PostToolUseFailure`:

- Execution throws: the handler throws, times out, is cancelled, the handler returns `{ result: false }`, and serialization throws.
- The handler returns normally, but the result is an error result. The decision function is `isToolOutputError(toolName, output)` (`core/src/tool/executor/errors.ts`). The `is_error` of tool_result also uses this function, so the two places cannot disagree:
  - When the output carries a boolean `isError` / `is_error`, that value is used. An MCP return of `isError: true` belongs to this class.
  - Bash is judged by command semantics: a non-zero exit counts as failure, but a semantically non-error exit does not (for example grep and rg exiting 1 means "No matches found"). A hard timeout and being cancelled (`interrupted: true`) also count as failure.
  - Other output does not count as failure.
- Results returned before execution run neither event: PreToolUse denial, permission denial, input validation failure (including input rewritten by a Hook). The `is_error` of these results is still true, and the mailbox is not delivered here either.
- Hook input for the second case: `error.message` is the tool_result body the model sees (for example `Exit code 1\nls: …`), `error.type` is `tool_execution_failed`, and `isInterrupt` is `false`. There is no `toolResponse` in the input; a Hook that needs structured output should read `error.message` instead.
- The bytes, `is_error`, UI and events of the tool result are all unchanged; only the Hook event and the attachment title (`PostToolUseFailure:<ToolName> hook additional context: …`) change.
- The built-in session mailbox (`SPARK_MESSAGE_ENABLED=1`) registers both `PostToolUse` and `PostToolUseFailure`, and both queue mail as a guide. After an error result and an execution throw it is also delivered as usual, without waiting for the next successful call or `Stop`.
- Exception: when a step after the Hook run throws (for example writing the result event, registering a background task, official CUA frame validation), the catch path runs `PostToolUseFailure` once more. In that case the same call first runs `PostToolUse` or `PostToolUseFailure` once, and then `PostToolUseFailure` once more; the model only sees the Hook attachment of the catch path. This is rare and is not handled for now.

Implementation status:

- The contract/config schema/runner only declare and support: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`.
- Already connected to the tool executor: `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`.
- This stage completes the runtime main-chain hookup: `SessionStart`, `UserPromptSubmit`, `Stop`, and completes the model-visible behavior of `PreToolUse.additionalContext`.

To be considered in P1:

- `PreCompact` / `PostCompact`
- `SubagentStart` / `SubagentStop`
- `ModelRequest` / `ModelResponse`
- `ConfigChange`
- `CommandExecuteBefore`

## Hook Config Draft

`RuntimeConfig` adds a candidate `hooks` field:

```json
{
  "hooks": {
    "enabled": true,
    "timeoutMs": 60000,
    "maxOutputBytes": 32768,
    "events": {
      "PreToolUse": [
        {
          "matcher": "Bash|Write|Edit",
          "hooks": [
            {
              "type": "process",
              "command": "node",
              "args": ["scripts/check-tool.mjs"],
              "enabled": true,
              "timeoutMs": 30000
            }
          ]
        }
      ]
    }
  }
}
```

Config principles:

- `events.<event>[]` is a matcher list with stable order.
- `matcher` is a regex string. An omitted field or an empty string both mean matching all triggers of the current event. A non-empty string is matched as is, and tool-type events match the tool name.
- P0 persisted config supports two kinds of hook, `process` and `command`; the in-memory `callback` is only a core/SDK injection capability and is not written to config.
- `process` must use `command + args[]`, executed through the adapter's spawn/execFile semantics, with no default shell concatenation.
- `command` uses an explicit shell execution mode, mainly for Claude Marketplace compatibility; Windows shell/path fallback is handled by ExecutionPort.
- The `enabled` of each hook defaults to `true`; `enabled:false` must be skipped before Runner registration.
- `command.async:true` uses fire-and-forget semantics, and stdout cannot block, modify input or inject context; background completion/failure must still record a lifecycle event.
- The process hook input is passed in as stdin JSON, stdout is parsed as hook output, and stderr goes into diagnostics and the hook result event.
- Config merging keeps the existing priority: system < user < project < session < env < CLI. P0 declares no environment variable entry.

## Hook Input Contract

All hook inputs inherit the base fields:

- `hookEventName`
- `sessionId`
- `turnId`
- `traceId`
- `cwd`
- `mode`
- `agentName`
- `timestamp`

Event-specific fields:

- `PreToolUse`：`toolCallId`、`toolName`、`toolInput`、`riskLevel`、`sideEffectScope`
- `PermissionRequest`：`requestId`、`toolCallId`、`toolName`、`toolInput`、`reason`、`riskLevel`、`sideEffectScope`
- `PostToolUse`: `toolCallId`, `toolName`, `toolInput`, the full `toolResponse`, `toolResultPreview`, `artifactRefs`
- `PostToolUseFailure`: `toolCallId`, `toolName`, `toolInput`, `error` (`{ message, type }`; the stdin-compatible field `error` is the message string), `isInterrupt`. There is no `toolResponse`, see "Definition of Failure"
- `UserPromptSubmit`：`prompt`、`attachmentsSummary`
- `SessionStart`：`source`
- `Stop`：`responsePreview`、`toolCallCount`

The model side still receives only tool results constrained by the result budget; the Hook compatibility boundary passes the full structured
`tool_response` following Claude Code. `toolResultPreview` and artifact references are kept as Spark extensions and cannot replace
`tool_response`。

## Hook Output Contract

P0 uses one unified JSON output:

```json
{
  "continue": true,
  "reason": "optional human-readable reason",
  "suppressOutput": false,
  "systemMessage": "optional user-visible message",
  "hookSpecificOutput": {
    "hookEventName": "PreToolUse",
    "permissionDecision": "allow",
    "updatedInput": {}
  }
}
```

Event-specific output:

- `PreToolUse`
  - `permissionDecision`: `allow | ask | deny`
  - `permissionDecisionReason`
  - `updatedInput`: fully replaces the input, and must pass tool input schema validation again. The model's original input must first pass the JSON Schema and
    the runtime schema before PreToolUse runs, so a hook cannot fix an invalid original input (root `docs/model-tool-call-validation.md`).
  - `additionalContext`
- `PermissionRequest`
  - `decision.behavior`: `allow | deny`
  - `decision.updatedInput`
  - `decision.permissionUpdates`
- `UserPromptSubmit`
  - `additionalContext`
  - `continue: false` means blocking this prompt.
- `SessionStart`
  - `additionalContext`
- `PostToolUse` / `PostToolUseFailure`
  - `additionalContext`
- `Stop`
  - `continue: false` or no output returned means the turn may end.
  - `continue: true` with `additionalContext` means injecting the feedback into the next model request.
  - `continue: true` without `additionalContext` is treated as a no-op, to avoid an empty loop.

Non-JSON stdout does not enter the model context in P0 and is only recorded as a hook diagnostic event. Unknown JSON fields
are ignored and must not make the whole Hook fail; a type error in a known field is still classified as a single-Hook contract violation.

### Event-aware Semantics

The `continue` field cannot be interpreted as the same action in all events:

- `UserPromptSubmit continue:false`: blocks the current prompt, writes no user message, makes no model request, and returns the hook reason.
- `PreToolUse continue:false`: blocks the current tool, equivalent to hook deny.
- `PermissionRequest continue:false`: rejects the current permission request, equivalent to hook deny.
- `PostToolUse` / `PostToolUseFailure continue:false`: P0 does not block an already completed tool, and only records a hook blocked event and reason.
- `SessionStart continue:false`: P0 ignores the block and only records a blocked diagnostic; the session can still continue.
- `Stop decision:"block"`: continues to the next model request only when a reason or `additionalContext` exists.
- For compatibility with existing Spark configs, `Stop continue:true` with `additionalContext` also continues to the next round.

## Decision Priority

Tool execution path:

1. `ToolExecutor` validates the original input.
2. `HookRunner.run(PreToolUse)`。
3. If any hook returns deny, the tool is not executed, and a hook blocked and a tool error are recorded.
4. If a hook returns updatedInput, the full replacement input is used, and the schema is validated again.
5. `PermissionService.checkPermission` applies the static policy to the valid input.
6. Explicit deny rules, the plan mode write ban and the tool contract hard guard cannot be bypassed by a hook allow.
7. If ask is needed, the `PermissionRequest` hooks and the interactive broker **race concurrently** (see
   `permission-responder-race.md`): the broker's reply channel is set up first, and the hook chain starts at the same time.
8. The decision that arrives first takes effect: if a hook allow/deny/modify arrives first, it closes out and aborts the broker wait; if the user's reply through the
   broker arrives first, it closes out and aborts the hook chain. A hook with no decision or a failure is treated as withdrawing from the race, leaving only the broker
   one-sided wait. A hook decision is no longer guaranteed to precede the user's reply; for a mandatory denial the user cannot override, use
   `PreToolUse` deny or a permission deny rule.
9. When the tool succeeds and the result is not an error, `PostToolUse` runs; on failure (see "Definition of Failure") `PostToolUseFailure` runs. Generally only one of the two runs, with the exception in "Definition of Failure".

Aggregation rules:

- deny/block > ask > allow > passthrough。
- With multiple `updatedInput`, the "last valid full replacement input" is applied in execution order. If later validation fails, it is attributed to a hook contract violation, and the tool is not executed.
- Multiple `additionalContext` of tool Hooks are kept as multiple items in hook order, not concatenated. Lifecycle Hooks (`SessionStart` / `UserPromptSubmit` / `Stop`) still merge multiple items into one `hook_context`, each with a `#n` number.
- Each context of a tool Hook (`PreToolUse` / `PostToolUse` / `PostToolUseFailure`) is written as
  `<Event>:<ToolName> hook additional context: <context>`, placed as a `tool_hook_context` attachment after this batch of
  tool results and before the other batch hints; grouped in tool result order, with the Pre of the same tool first. The tool_result holds only the tool's original text,
  Hook text does not use the tool result budget and does not go into the `tool_call_result` event. Early failures such as PreToolUse denial, validation failure after a Hook rewrite and
  permission denial likewise carry only the attachment. The attachment is persisted with the history, and under MCS is merged with the same batch's attachments into one system. microcompact only clears tool results and does not clear `tool_hook_context` attachments.
- Each context of a tool Hook is length-counted separately, with an upper limit of 10000 characters; lifecycle Hooks are not subject to this limit. When not over the limit it is used as is.
  When over, the whole item is written to a session artifact, and `<context>` is replaced with a `<persisted-output>` wrapper: the original size, the full file path,
  and a 2KB preview of the first part (the same format as a Bash persisted result). When the write fails or there is no artifact store, the first 10000 characters are kept, followed by
  `\n\n[Hook additionalContext truncated at 10000 chars — persist-to-disk failed: <reason>]`. The official CUA frame credential filtering
  runs before the write to disk, and a filtered context is not written to a file.
- `Stop` allows at most 3 consecutive continuations; beyond that it is forcibly ended and a hook diagnostic is recorded, to avoid an infinite loop caused by hook config.

## Runtime Architecture

Module boundaries:

- `packages/contracts/src/hooks/`
  - hook event enum
  - hook input/output JSON schema
  - hook config schema
  - hook result/error types
- `packages/core/src/hooks/`
  - `HookRunner`
  - `HookRegistry`
  - matcher resolver
  - decision aggregator
- `packages/adapters/src/hooks/`
  - `NodeProcessHookExecutionAdapter`
  - Later `HttpHookAdapter`
- `packages/bootstrap`
  - Assemble the hook registry and adapters from config
  - Inject `HookRunner` into `AgentRuntime`

Core boundaries:

- core does not `spawn` directly, does not read the config file directly, and does not read `process.env` directly.
- A process hook uses the existing execution adapter or a dedicated `HookExecutionPort`, and both must support timeout, abort, output truncation, cwd and Windows executable resolution.
- The hook runner only returns a structured `HookRunResult` and does not write the UI directly.
- Runtime lifecycle hooks are triggered uniformly through `packages/core/src/runtime/methods/hooks.ts`, to avoid scattering hook calls throughout the turn loop.
- The additional context of a lifecycle hook is injected into the message history as a synthetic user/system reminder; the original user text is not modified by the hook. For the DB write and position see the next section.

### Persistence of Lifecycle Hook Context

The additional context of `SessionStart`, `UserPromptSubmit` and `Stop` is a `hook_context` hidden reminder.
It is written to the DB first, then enters the message history and the request of this round. Cold recovery replays it at the original position, so the hot-state request and the request after cold recovery have the same prefix.

| Source                           | When it runs                                                   | When it is written to the DB | Position                                                                               |
| -------------------------------- | -------------------------------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------- |
| `SessionStart` `startup`         | After the first-round context initialization                   | After the first-round session is written to the DB | Before the first-round input                                             |
| `SessionStart` `resume` / `fork` | At `resumeFromStore`                                           | After the next-round session is written to the DB | Before the next-round input; for a notification-type round whose input was written to the DB before the round started, it is placed after that input |
| `SessionStart` `compact`         | After each compaction generates the summary and before the commit (manual, auto, reactive) | In the same commit as the compaction output | The last item of the compaction attachments (after the boundary, summary, preserved tail and attachments) |
| `UserPromptSubmit`               | Before the user input is written (can block)                   | At the first input-attachment collection of this round | After the prompt, after this round's input attachments, before the pre-request announcements (instructions / session_context / date) |
| `Stop`                           | Before preparing to end                                        | Immediately                  | After that assistant                                                                   |

Rules:

- The `SessionStart` startup / resume / fork results are first put into a pending-write slot in runtime memory and not written to the DB directly. Reason: at startup the session row has not been created yet; resume only opens the session, and writing to the DB would add a row on every open.
  The next round commits the pending-write slot after the session is written to the DB (`ensureSessionPersisted`): write to the DB first, then enter the history.
  When a session is only opened and no message is sent, nothing is written to the DB. When the runtime is released, the pending-write slot is discarded with it.
- Each runtime runs `startup` / `resume` / `fork` only once, so resuming the same runtime multiple times does not write repeatedly.
- Before committing the pending-write slot, look backward in the current history for the most recent `hook_context` starting with `SessionStart hook additional context: `.
  If the two bodies are identical verbatim, the pending content is discarded, with no DB write and no entry into the history; if different, commit as usual. The judgment depends only on the history and adds no new state.
  - Reason: the resident pool releases a runtime after 10 minutes idle, and every reopen with a concurrent message runs resume once. If a hook with unchanged output wrote each time, the context would keep accumulating.
  - The comparison is placed at commit time, not at staging time: a rewind may happen between reopening and the next round, cutting off the most recent copy; the history at commit time is the history really sent to the model this round.
  - The pending-write slot is not in the history before the commit, and the commit is before this round's request, so identical content does not enter any request.
  - A hook whose output differs every time (for example with time or git state) still writes one copy on each reopen; only dedup is used, with no extra policy.
- The pending-write slot keeps only the latest non-empty result.
- `fork`: when the child session has no input yet after the fork prompt (user rows such as prompt and notifications that are not hidden reminders), every open uses `fork`; after the first input it uses `resume`. It is derived from the history and no extra state is stored.
  The startup context copied from the parent session is kept; when the body of `fork` is the same as it, it is not written again under the rule above.
- `compact`：
  - Not subject to the once-per-runtime limit; it runs on every compaction.
  - Like other sources it first goes through workspace hook admission: `activate("compact")` is called every time, the Trust state is re-evaluated, and one `WorkspaceHookAdmissionUpdated` session event is reported.
  - Runs after the summary is generated and before the commit. The result is the last item of the compaction attachments, committed together with the boundary, summary and attachments in one commit, and counted in the post-compaction tokens.
    It cannot be written separately after the commit: an error in that step would treat the already committed compaction as failed, and the post-compaction tokens would not count it either.
  - An auto / reactive compaction in the middle of a round directly continues this round's request with the compacted entries, and the next request carries it.
  - Dedup likewise: compare with the most recent SessionStart context in the preserved part after compaction, and do not write if the same. In the post-compaction history only the preserved part may contain SessionStart context.
    Manual compaction keeps no tail, so it always writes; only auto / reactive may skip writing because of dedup.
  - When the hook has a result (including not writing because of dedup), after the compaction commit succeeds the not-yet-committed startup / resume result is discarded; when there is no result it is kept, and committed as usual in the next round.
  - The hook runs before the commit: when the commit fails the hook has already run; an auto retry runs it once more.
  - When the user stops during the hook run: it ends as cancelled, and the compaction is not committed.
    Reason: the hook runner treats cancellation as a single hook failure and does not throw; after the hook returns, cancellation must be checked once more, otherwise the compaction commits anyway.
- The context of `UserPromptSubmit` is written only at the first input-attachment collection of this round, and collection after a tool batch no longer writes it.
- The context of `UserPromptSubmit` is after the prompt, and is deleted together when rewind / retry cuts to this prompt.
  The context of `SessionStart` is before the prompt and is kept; when the same runtime reruns, SessionStart does not run, so it is not repeated.
- The first request of a new-round notification (task notification, subagent reply) collects no input attachments, and such rounds do not run `UserPromptSubmit` either.
- Sessions from before the upgrade: context that was previously only in memory cannot be recovered. The prefix changes once on the first cold recovery of an old session, then stays stable.

Known limitations:

- When the prompt has been written to the DB but this round ends before the first input-attachment collection (model creation failure, abort), this round's `UserPromptSubmit` context is not written. A retry reruns the hook and is not affected.
- For the `compact` SessionStart run by an auto / reactive compaction in the middle of a round, the Hook summary row is attached to the current round in the live UI and to the next round after a cold merge. This only affects the UI and not the model request.

## Session Event and Observation

New session events:

- `hook_run_started`
- `hook_run_progress`
- `hook_run_completed`
- `hook_run_failed`
- `hook_run_blocked`

The event payload contains at least:

- `hookRunId`
- `hookEventName`
- `hookSource`
- `matcher`
- `hookIndex`
- `toolCallId` or `requestId`
- `durationMs`
- `outcome`
- `stdoutPreview`
- `stderrPreview`
- `outputBytes`
- `truncated`

Logging requirements:

- All hook logs carry `traceId`.
- The default log does not record the full `toolInput`, the full prompt or secrets.
- verbose/debug can record fuller hook I/O through a controlled artifact.
- A hook failure does not crash the whole turn by default, unless the event semantics allow blocking and the hook explicitly blocks/denies.

## Security and Cross-platform

- P0 supports the argv form of `process` and the explicit shell form of `command`; the latter is for Claude Marketplace compatibility.
- On Windows, resolving `.cmd` / `.exe`, paths with spaces and cwd failures must be handled by the adapter.
- `process` has no default shell; only `command` can use shell syntax such as pipes and redirection.
- The cwd of a process hook defaults to the session working directory.
- Relative paths in hook config are resolved against the directory containing the config file, not against the current process cwd.
- Hook output size must be limited, and over-limit output goes to an artifact or is truncated.
- A hook timeout must cancel the child process and record `hook_timeout`.
- A hook being cancelled must propagate the abort signal and leave no pending promise.
- User/project hooks should later connect to workspace trust or an equivalent security confirmation; in P0 the TUI/CLI can first require, by default, that local project config explicitly enable `hooks.enabled`.
- For the product spec of Workspace Hook Trust see `docs/specs/workspace-hook-trust.md`. The CLI-side Trust identity (D23) is computed only through `resolveWorkspaceHookTrustIdentityForWorkspace` of `@spark/adapters/config`. It calls the shared resolver of `@spark/shared/managed-worktree`, the file port is provided by the adapter, and the data root directory keeps using `SPARK_DATA_BASE_DIR` (homedir when empty), with no new environment variable. Usage locations:
  - Runtime snapshot: `createSparkApp` computes the identity first and then writes it into the snapshot through `createConfig({ workspaceHookTrustIdentity })`;
  - The `zcode hooks trust` command and the protocol `workspaceHookTrust/grant`: both the record key and the policy evaluation use the Trust identity;
  - Review controller: the target of `requestReview`, `respond` and `revokeCurrent` carries a workspaceKey, which is first resolved into a Trust identity and then compared with the snapshot;
  - Trust reload notification within the same process: active sessions are matched by Trust identity, so after the source repo is granted, its managed worktree sessions also reload; cross-process notification is the Host's responsibility.
- Security Revision is counted by the snapshot's Trust identity. The source repo and its managed worktrees share the same revision key.
- Outward fields only send the key of the workspace the session belongs to (remote = identity; local = the workspace key passed in by the protocol entry, for a managed worktree session the project key, for the standalone CLI the working directory by default), including `WorkspaceHookAdmissionUpdated.workspaceIdentity`, the `workspaceIdentity` of the review request and the V4 projections derived from them. The Trust identity is used only for Trust record reads/writes, policy evaluation, Security Revision counting and internal snapshot comparison. The review binding and command routing match by workspaceKey; the workspaceKey brought back by a command target is resolved by the controller into a Trust identity and then compared with the snapshot.

## Implementation Stages

### Phase 1: Spec + Contract

- Add this document.
- Define the hook event, config, input/output and result schema in contracts.
- Add `hooks` to the config schema; when not configured nothing runs, and the config must explicitly set `hooks.enabled:true`.
- Add config parser and schema tests.

### Phase 2: Core Runner

- Implement the matcher resolver and decision aggregator.
- Support in-memory callback hooks, convenient for unit tests and later SDK/Spark app-server hookup.
- Connect `PreToolUse`, `PermissionRequest`, `PostToolUse` and `PostToolUseFailure` in `ToolExecutor`.
- Add hook session events.

### Phase 3: Runtime Lifecycle Hooks

- `AgentRuntime` holds the same `HookRunner`, shared by the tool executor and the runtime lifecycle.
- Connect `SessionStart`: triggered after context initialization and before the first user prompt enters the model; `source=startup|resume|fork|clear|compact`.
- Connect `UserPromptSubmit`: triggered before user input is converted into message history; it can block and append context but is not allowed to modify the original prompt. The appended context is written after the prompt.
- Connect `Stop`: triggered when there is no client-side tool call and before preparing to complete; it can inject feedback to continue the next round.
- Add focused unit tests and headless runtime tests for the lifecycle hooks.

### Phase 4: Runtime Diagnostics + Hardening

- Fill in stdout/stderr preview, output bytes, truncated and duration for hook lifecycle events.
- Relative paths of a process hook are resolved against the config source directory; if the source is unknown, against the session working directory.
- Add tests for timeout/cancel, invalid JSON, exit code 2 and the stop continuation limit.

### Phase 5: Process Adapter

- Implement the Node process hook adapter.
- Support stdin JSON, stdout JSON, stderr diagnostics, timeout, abort and output truncation.
- Config-file hooks can actually run.

### Phase 6: User-Facing Integration (the shared desktop/Web settings page is done)

- The settings page lists the user/project config, legacy import-only config and the hooks of enabled/disabled plugins.
- The settings page supports add, edit, delete, per-item enable/disable and one-click legacy import; write-back only modifies `.spark/config.json`.
- After the config is modified the deferred draft session is discarded, and the next send uses the new runtime snapshot.
- TUI progress and the latest execution result remain follow-up enhancements.

### Phase 7: Expanded Events

- Connect compact hooks.
- Evaluate HTTP / prompt / agent hooks; shell command and plugin hooks are done.

## Test Requirements

Phase 1：

- The config schema accepts a valid hooks config and rejects unknown hook events, illegal hook types and non-array args.
- Config merge keeps the priority stable.
- The default config enables no hook.

Phase 2：

- `PreToolUse` deny blocks tool execution and emits hook/tool events.
- `PreToolUse` updatedInput is re-validated; an illegal input fails and the tool is not executed.
- A hook allow does not override an explicit deny rule or plan mode.
- `PermissionRequest` allow skips the broker and executes the tool.
- `PermissionRequest` deny does not execute the tool and removes the pending permission.
- `PostToolUse` additionalContext enters the next model request as an attachment after the tool batch, without changing the tool result.
- abort cancels a hook that is being waited on.

Phase 3：

- `SessionStart` runs only once before the first turn, and the resume source is distinguishable.
- `UserPromptSubmit continue:false` blocks before the user message is written and before the model request is made.
- The `additionalContext` of `UserPromptSubmit` / `SessionStart` enters the next model request.
- The context of startup, `UserPromptSubmit` and `Stop` stays verbatim unchanged and in the same position before and after cold recovery; when every source returns the same static text (the built-in design plugin), every request after cold recovery is verbatim the same as the hot state.
- The resume context is written before the next-round prompt; nothing is written when no message is sent after resume; multiple resumes do not repeat; when the next round is a notification round it is written after the notification.
- A round with tool calls writes only one copy of the `UserPromptSubmit` context.
- Not written when the body of startup / resume / fork is the same as the most recent SessionStart context in the history; written when different; written as usual when a rewind after reopening cuts off the most recent copy.
- A fork child session uses `fork` before the first input and `resume` after.
- `compact` runs after all three kinds of compaction (manual, auto, reactive); the context is the last item of the compaction attachments, committed in the same commit as the compaction output and counted in the post-compaction tokens; not written when the same as the most recent copy in the preserved part; when there is a result (including not writing because of dedup) the pending startup / resume context is discarded, and kept when there is no result; the compaction is not committed when stopped during the hook run.
- A static-text SessionStart is written back once after all three kinds of compaction, there is only one copy in the post-compaction request, and the request after cold recovery is verbatim unchanged.
- A committed SessionStart context does not stay in the pending-write slot: after being replaced by the summary, no extra copy is written even when there is no compact result.
- No duplicate hook context is left after a retry.
- `Stop continue:true + additionalContext` continues one more model request, protected by the consecutive-count limit.
- `PreToolUse additionalContext` enters the next model request as an attachment after the tool batch on the success, failure and denial paths of the tool.

Phase 4：

- hook lifecycle events contain stdout/stderr preview, output bytes, truncated, duration.
- When the `Stop` continuation exceeds the limit a diagnostic is recorded and the turn ends normally.
- abort cancels a lifecycle hook that is being waited on.

Phase 5：

- The process hook stdin receives structured JSON.
- Valid JSON stdout is parsed; non-JSON stdout only records a diagnostic and does not make the hook fail.
- stderr enters the model context as a reason only when a Hook blocks (exit code 2) or an `onError: deny` failure rejects the tool; for the wording see the root
  `docs/hooks-runtime-contract.md`; in other cases only a diagnostic is recorded.
- A timeout kills the child process and records `hook_timeout`.
- Windows paths, `.cmd` and paths with spaces are at least simulated by adapter unit tests.

Phase 6：

- The TUI can show hook running/completed/blocked.
- Session resume does not rerun historical hooks.
- Hook events can be associated to the corresponding turn/tool call by traceId.

## Suggested First-batch Commit Split

1. `docs: add hooks v2 design`
2. `feat(contracts): add hook schemas and config contract`
3. `feat(core): add hook runner and in-memory callbacks`
4. `feat(core): wire tool lifecycle hooks`
5. `feat(core): wire runtime lifecycle hooks`
6. `feat(adapters): add process hook execution adapter`
7. `feat(cli): surface hook progress in TUI`

## Key Decisions

- The first version of Spark adopts full event semantics and the deny > ask > allow decision priority, while using typed hook names and stable order.
- `process` is the cross-platform first choice; `command` is kept as an explicit shell-compatible form, distinguished by type.
- A hook does not modify core state directly and only returns an explicit decision/context/input replacement.
- A permission hook does not replace the permission system and only provides an automatic decision entry at the `ask` stage.
- All hook I/O must be observable, cancellable and testable, and hang on the same trace chain.
