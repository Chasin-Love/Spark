# EnterPlanMode / ExitPlanMode

## Goals

Provide plan mode provider tools, so that the model can actively request to enter plan mode, submit a plan to the user after finishing read-only exploration, and exit plan mode to start implementing once the user approves.

The first Spark version does not introduce all-in-one features that the current runtime lacks, such as a plan file, an auto mode gate, a teammate mailbox or a dedicated plan model. The plan body is passed in directly through `ExitPlanMode.plan`, and if a plan artifact/file is to be introduced later, this spec needs a separate extension.

## Tools

### EnterPlanMode

- Name: `EnterPlanMode`
- Input: the empty object `{}`
- Output: `{ message, previousMode, mode: "plan" }`
- Capability: enter plan mode directly, for exploration and solution design before a complex implementation task starts.
- Permission: `EnterPlanMode` shows no user approval, and a successful call switches to plan mode at once. Entering plan does not relax the permission of any tool:
  plan only tightens on top of the original mode, see [Plan Mode Approval Boundary](../../../../../../docs/plan-mode-approval-boundary.md).
- Side effects: `sideEffectScope: "session"`, not read-only.
- Concurrency: unsafe, must be serial. A mode change cannot run in parallel with other session mutations.
- Failure:
  - Tool execution failure: returns a tool error, and the mode is unchanged.
  - The runtime did not inject the session mode port: configuration error.

The model-visible description must cover:

- For a non-trivial implementation task this tool should be used proactively, to first get the user's agreement on the direction of the solution, and avoid rework after writing code directly.
- Except for simple tasks, enter plan mode first in these scenarios: new feature implementation, several feasible approaches, changing existing behavior or structure, architecture decisions, multi-file changes, unclear requirements, and implementation choices clearly affected by user preference.
- After entering, only read-only tools such as `Glob`, `Grep` and `Read` may be used to explore, identify existing patterns and architecture, and design the implementation plan.
- Use `AskUserQuestion` when the approach needs clarification; plan approval must use `ExitPlanMode`.
- Do not overuse it for a one-line/small obvious fix, a clear small function, a case where the user has already given detailed implementation steps, or a pure research/exploration task; for pure research/exploration the prompt uses `Agent`, and does not bind a specific agent type in that sentence.
- The model prompt must include positive and negative examples: authentication, database optimization, dark mode, a delete button and API error handling should enter plan mode; a README typo, a simple debug log and asking about a route file should not enter plan mode.

### ExitPlanMode

- Name: `ExitPlanMode`
- Input:
  - `plan: string`: the plan body shown to the user for approval.
  - `allowedPrompts?: { tool: "Bash"; prompt: string }[]`: the first version keeps it only in the input/output and the UI/permission projection, and does not automatically write permission rules.
- Output: `{ plan, previousMode, mode, approved: true, allowedPrompts? }`
- Capability: submit the final plan in plan mode, and request the user's agreement to exit plan mode.
- Permission: by default it must go through user approval. After approval passes, the mode before entering plan mode is restored; when there is no record, `build` is restored. If it was `yolo` (bypass permissions) before entering, `ExitPlanMode` restores `yolo` directly, with no approval shown.
- Side effects: `sideEffectScope: "session"`, not read-only.
- Concurrency: unsafe, must be serial.
- Failure:
  - Not currently in plan mode: a stable failure, with no pointless approval shown.
  - `plan` is empty: schema validation fails.
  - The user rejects: returns a permission denied tool error, and plan mode is kept.

The model-visible description must cover:

- Call it only in plan mode, when the implementation plan is done and ready to hand to the user for approval.
- The tool must pass the complete plan through the `plan` parameter; the model must not assume a plan file exists, and must not send empty input only.
- The `plan` parameter is exactly what the user sees at approval, and must be complete, clear and executable.
- In normal mode, calling this tool requests user approval; when plan was entered from `yolo`, this tool exits directly back to `yolo`, and does not request approval.
- Use it only for implementation tasks that need code to be written; do not call it for pure research, searching files, reading files or understanding the codebase.
- If the requirement or approach still has open questions, clarify first with `AskUserQuestion`.
- Do not use `AskUserQuestion` to ask "is the plan OK" or "continue or not"; approval is the responsibility of this tool.
- After the tool result is approved, the model can start implementing, and should update the todo first (if applicable).
- The model prompt must include positive and negative examples: understanding the vim mode implementation should not call it; implementing yank mode should call it after planning is done; for an authentication feature, if the authentication method is not decided, `AskUserQuestion` first, then `ExitPlanMode`.

### Plan file continuity after approval

The current transitional implementation still keeps the provider-visible input shape of `ExitPlanMode({ plan, allowedPrompts? })`. After approval passes, the runtime writes the original string of the finally approved plan to `.spark/plans/plan-${sanitizedSessionId}.md` under the workspace root; a write failure does not block the approved exit from plan mode, and only degrades the later compact continuity to having no plan file reference.

This file is not a new provider-visible input, and not a complete plan-file schema; it is used only for compact/resume continuity. When compact succeeds, if this plan file exists and is non-empty, the runtime persists a `plan_file_reference` model-only reminder in the post-compact history:

```text
A plan file exists from plan mode at: ${planFilePath}

Plan contents:

${planContent}

If this plan is relevant to the current work and not already complete, continue working on it.
```

This way, even if compact happens right after `ExitPlanMode`, the next-round provider context after recovery can still get the complete approved plan.

Projection role: `plan_file_reference`, like other compaction attachments, takes part in bubbling, and attachments keep their generation order (after file recovery, before runtime_mode). When MCS is supported it enters the mid-conversation system message at the end of the user run, and does not stay on the user side; when MCS is not supported it is a user-side reminder.

The current transitional implementation adds no plan file retention cleanup. If expired `.md` files in the plans directory are to be cleaned by retention days, it should be brought in as an independent retention cleanup change, rather than deleted on the spot at compact/session time.

## Planning reminder

The main session full reminder uses a five-phase flow; writing files is still forbidden during planning, and no plan file editing exception is granted:

1. Initial Understanding: keep the Explore exploration guidance, first look for reusable implementations, with at most three exploration tasks in parallel.
2. Design: based on the exploration results, state the background, file paths, requirements and constraints, and form a detailed plan. There is currently no dedicated Plan
   agent type, so the current agent designs it, and does not prompt calling a type that does not exist.
3. Review: look back at the key files identified in the exploration, check the user's intent, and clarify the remaining questions with AskUserQuestion.
4. Final Plan: prepare the complete body to be used as the `ExitPlanMode.plan` parameter. Use Context to state the motivation, the problem and the expected
   result; give only the recommended approach; keep it readable and executable; list the key modification paths, and for repeated patterns give only representative paths; cite reusable
   functions and tools with their paths; include an end-to-end verification method. The model does not create or edit a plan file.
5. Call ExitPlanMode: submit the complete body with the `plan` parameter; clarification goes through AskUserQuestion, plan approval goes through
   ExitPlanMode, and an ordinary text question is not used to request approval.

The short reminder corresponds to the five phases; the full/short reminder still switches on the existing cycle of five user-input intervals and every five announcements. User turns are counted by the ordinary user messages in the history: a real new prompt, a background notification that starts a new turn together with the agent reply, an interruption marker and a compact summary all count; a mid-turn message inserted within a turn (including a human steer) does not count toward the interval (a mid-turn message is an attachment, not a user turn).
The prompt of the current turn is not counted before the model responds to it: collection before the first request of the turn does not count it, and collection after the turn's tool batch does count it.
So in the round where the interval reaches five, no reminder is sent with the first request of the round, and it is sent only with the request after the first tool batch; when the round has only a text reply,
the reminder is sent with the first request of the next prompt.
Both counts only check the history after the most recent `plan_mode_exit`. User inputs and
planning reminders before the exit boundary do not take part in the count of a new stretch of plan mode; on re-entry the full reminder is sent at once, and from that reminder
the interval and the full/short cycle are recomputed. The body and permission behavior of the exit reminder are unchanged.
The full, short and exit reminders, like other dynamic announcements, are persisted as hidden reminders (no top-level source written),
and `runtimeMessage.source` keeps `runtime_mode` or `plan_mode_exit`. Only after a successful save are they added to the
request history and the exit marker consumed; cold restore reuses the existing hydration, keeping the original position, body and count boundary,
and does not inject an extra full reminder because of a restart. When an old session lacks these history records, the first-injection rule used when reminders are missing continues to apply.
Persistence of the approved plan and compact/resume continuity follow the contract of the previous section.

A child session (derived by the Agent tool, `taskType: "subagent_child"`) that inherits the parent session's Plan state receives only a condensed reminder:
it states that Plan is on, only read-only operations may be done, and the delegated query must be answered in full; when the child session can see `AskUserQuestion`, it is further prompted that it can use it to clarify.
The condensed reminder has no five-phase flow, and does not ask the child to end the round with `AskUserQuestion` or `ExitPlanMode` (a child session has no
`ExitPlanMode`, and cannot derive child agents again). The reminder interval, persistence and recovery rules are the same as the main session, with no distinction between full and short; when the reminder is re-sent after compact
the body is likewise chosen by session type, and what a child session re-sends is still the condensed reminder.
Fix reason: a child session inheriting the parent's Plan used to receive the main session's full five-phase reminder, was asked to derive Explore again and could only end with
`AskUserQuestion` or `ExitPlanMode`, which the child session has neither of.

## Runtime and events

The tool handler does not import bootstrap or UI state directly. core injects the mode operations through `SessionModePort`:

- `getMode()`
- `getPrePlanMode()`
- `enterPlanMode({ toolCallId, traceContext })`
- `exitPlanMode({ toolCallId, traceContext })`

the runtime implementation is responsible for saving `prePlanMode`, updating `config.mode`, writing the `SessionModeChanged` event, and setting a one-time `plan_mode_exit` reminder after exit. The event reducer must update `SessionProjection.mode` with this event, so that the snapshot, resume, debug and the Spark app-server see the same fact.

## UI / Spark app-server

- The permission request still reuses the existing `PermissionRequested` / `PermissionResolved` protocol.
- The `plan` of `ExitPlanMode` stays in the tool input / result payload, and the existing plan mode tool panel can parse and show it.
- Both desktop continuous and web remote replayable consume only session events / snapshots; relay and main do not save plan mode business state.

## Tests

- contracts: input/output schema success/failure, JSON Schema projection.
- core: the registry exposes the two tools; metadata/permission do not disguise as read-only.
- permission: `EnterPlanMode` is allowed directly; `ExitPlanMode` requests approval in a plan mode entered from non-yolo, and is allowed directly in a plan mode entered from yolo; neither is wrongly blocked by the read-only prohibition.
- permission: other tools under plan first pass the Plan gate and are then judged by the original mode, and plan is no wider than the original mode;
  a read-only tool that needs approval is left to the original mode, and a non-read-only MCP asks once under build/edit and an allow rule cannot skip it.
  For the rules see [Plan Mode Approval Boundary](../../../../../../docs/plan-mode-approval-boundary.md).
- runtime: after a successful `EnterPlanMode` call mode=plan; after `ExitPlanMode` approval passes the previous mode is restored; after a rejection the mode is unchanged.
- events: `SessionModeChanged` can update the projection, and the snapshot uses the projection mode.
- reminder: after exit, `plan_mode_exit` is injected in the next round, and only once.
