# V4 Chat Turn Render Units

## Goals

The v4 conversation protocol keeps the `ConversationRow[]` flat fact model; the UI does not treat each row directly as a visible message, but first derives visual turn render units and then renders the chat interface.

The core goal is to replicate the old ChatView's reading semantics:

- The user query is on top, with the assistant work below that user query.
- `turnHeader` is a protocol boundary and diagnostic fact, not displayed directly as a user-visible row.
- The assistant's reasoning, tool, explore, subagent, compact timeline and body all belong to the same round of assistant work.
- Every initial input or successfully injected guided input opens its own visual work segment; a normally completed segment collapses to "已工作 N 秒" (Worked N seconds) by default, while a currently running segment or one closed abnormally with interrupted / failed / error is force-expanded.
- Manual `/compact` is a maintenance command; no `/compact` user bubble is shown, only the compact timeline / assistant work activity.

## Structure

```text
ConversationSnapshot.rows.window
  |
  | buildConversationTurnRenderUnits(rows)
  v
ConversationTurnRenderUnit[]
  |
  +-- product turn identity / final action target
  +-- workSegments[]
      +-- trigger user input（首段为原始输入，后续为 guided input）
      +-- history status + rows（每段独立折叠）
      +-- assistant text / following rows
  +-- tail boundary rows
```

`ConversationTurnRenderUnit` is a UI view model; it does not change v4 protocol facts and does not participate in command target, snapshot recovery or replayable gap decisions.

## `/compact` visibility

Manual `/compact` is triggered via the v4 `compact` command. It is not a real user query:

```text
composer "/compact"
  -> command compact
  -> runtime compact turn
  -> compact timeline marker
  -> no visible user bubble
```

runtime / projection must provide `inputVisibility="model-only"` or equivalent maintenance semantics, so the projection
generates no visible `userInput` row. The UI view model must not sniff `userInput.text === "/compact"`; old history
missing fields is normalized by CLI transcript hydration into canonical visibility/origin/marker before being delivered.

turn actions consume `row.actions` row by row. Any assistant row carrying an action must render the action entry;
do not hide CLI-authorized actions again using `lastFlowRow`, array position within the turn, or a "last assistant row" rule.

## Assistant Work History

Each product turn is first split into visual work segments by guided `userInput`, then split within each segment by the rules below. This split only affects the UI work area and creates no new `turnId` / `productTurnId`:

- `latestAssistantTextRow`: the last `assistantText` row of the turn, shown as the latest body.
- `historyRows`: reasoning, toolCall, subagent, compact marker and earlier assistantText rows before the latest assistant text in the turn.
- `tailRows`: boundary rows after the latest assistant text in the turn, such as fork notice / goal verification. They belong to the end of the turn but are not assistant work history, and must not be folded above the body by the "已工作 N 秒" (Worked N seconds) collapse.
- If there is no latest assistant text, all assistant rows are history rows and must be expanded, avoiding an empty assistant that shows only "已工作" (Worked) with no content.
- While the whole product turn is running, all segments' history stays expanded, with no work duration or divider at the top; each segment's completion state and collapse entry appear only after the whole turn ends. guided input still gets its own segment and does not change protocol boundaries.
- The abnormal terminal states `completedInterrupted`, `failed` and `error` must force history expanded, even if an interrupted / failed assistant partial already exists; abnormal context must not hide inside the "已工作" (Worked) collapse. `completedSuccess` keeps following the normal default collapse rule.
- When cold recovery finds a transcript assistant message missing its completion time, the app or Agent exited before the turn closed; hydration must normalize that orphan turn to `completedInterrupted` and must not fabricate `completedSuccess` and trigger the normal collapse.
- The assistant work history status label must distinguish running, normal completion and interruption: while running, only the bottom shows the Orbit, "工作中" (Working) and a continuous timer, with no label at the top; on normal completion the top shows "已工作 N 秒" (Worked N seconds); the final segment of `completedInterrupted` shows only "已停止"/`Stopped`, with no duration. guide turns prefer the authoritative segment timing of `turnHeader.workSegments`; only plain/old snapshots without segment facts fall back to turn-level `activeMs`, `endedAt - startedAt` or the runtime UI clock.
- `turnHeader.executionKind` is the authoritative fact of whether an Agent work lifecycle exists. A `controlOnly` turn only carries visible control input and produces no work status; old snapshots missing the field derive it for compatibility only when there are real work rows, running state or active work time.
- `lightBoundary` (for example model change) is separated from assistant work rows before work status is computed; a boundary row itself must not push a control-only query into "工作中/已工作" (Working/Worked).

```text
turn
  workSegment(initial)
    userInput(real user)
    historyStatus(仅整轮结束后显示 "已工作 11 秒")
    historyRows(collapsed by default)
    assistantText
  workSegment(guide-1)
    userInput(guided)
    historyStatus(independent)
    assistantText
  tailRows(always after product-turn final assistant text)
```

State chain of the running label:

```text
ConversationSnapshot.rows
  -> buildConversationTurnRenderUnits(rows, nowMs)
  -> split leadingBoundaryRows / assistantWorkRows
  -> unit.workSegments[].workStatus { state, durationMs } | undefined
  -> each segment AssistantHistoryStatus
       state=running   => 顶部隐藏；整轮底部显示 Orbit、工作中与连续计时
       state=completed => "已工作 N 秒"
       state=interrupted => "已停止"
       undefined       => 不渲染工作状态
```

The `/goal` visible query and the real continuation are two product turns, but only the latter executes the Agent:

```text
model A completed
  -> select model B
  -> /goal controlOnly turn
       leadingBoundary(modelChange) + userInput
       no session running / activeWorks / workStatus
  -> goalContinuation agent turn
       session running + one work segment status
```

## Virtual scroll boundaries

The virtual scroll unit is the turn render unit, not the raw row. Reasons:

- A user query and its assistant work must not be split apart by a `turnHeader` or tool rows.
- explore / agent / subagent tools already have their own collapse and aggregation semantics inside; virtual scrolling must not enter these aggregations.
- The history collapsed state must be remembered by turn / assistant work key, not by transient row index.

## Explore aggregation and reasoning visibility

Explore is a UI aggregation view of assistant work and does not change the original order of `ConversationRow[]`. Aggregation boundaries must match the current message flow's reasoning visibility:

- With "显示思考过程" (Show thinking process) on, every reasoning is visible and is a hard boundary of Explore; read-only tools on either side of a reasoning are aggregated separately.
- With "显示思考过程" (Show thinking process) off, each turn's first reasoning is still shown under the existing rules and keeps its boundary; the other hidden reasonings are transparent to Explore aggregation, and consecutive read-only tools before and after merge into one Explore.
- The transparency rule applies only to reasoning rows hidden by the reasoning switch. Visible assistant text, visible reasoning, non-explore tools, subagents, timeline markers etc. still end the current Explore; original row order must not be rearranged to enlarge an aggregation.
- This is shared UI view-model semantics; Desktop, Web and mobile remote control use the same result; do not modify the message boundaries of conversation snapshot, `desktop-continuous` or `web-remote-replayable`.

```text
raw rows:       Explore(A) -> reasoning(2) -> Explore(B)
                                  |
showReasoning: on                visible
render items:   Explore(A) -> reasoning(2) -> Explore(B)

showReasoning: off               hidden / transparent
render items:   Explore(A + B)
```

## Reasoning expansion state

Whether a reasoning row in the message flow is shown is decided by the "显示思考过程" (Show thinking process) setting and the first-reasoning-per-turn rule; once shown, its content expansion follows uniform low-interruption semantics:

- streaming and complete reasoning are both collapsed by default when they first appear, showing only the "正在思考" (Thinking...) or "思考" (Thought) trigger.
- Content expands only after the user clicks the trigger; later streaming chunks and `streaming -> complete/interrupted` state transitions must not override the user's manual expand/collapse choice.
- `isStreaming` still drives the running-state copy and duration stats; it is no longer implicitly equivalent to `open=true`.
- Expansion state is shared-UI local interaction; it is not written into the conversation snapshot and does not change Desktop continuous or Web remote replayable row order.

```text
reasoning row visible
  -> default closed
  -> user toggles open/closed
  -> streaming state updates preserve the user's choice
```

## Status panel

The top-right of v4 chat restores the old ChatView status panel semantics, without summary pills:

- Git tools: worktree change summary, branch, commit/push/create branch actions.
- Goal: current goal state.
- Todo / Plan: prefer v4 `plan.items`; if the v4 snapshot later adds `todoGroups`, restore goal iteration todos then.
- Running: running bash/subagent items in `backgroundWorks`.

The status panel is a UI-derived layer; it does not modify conversation stream, queue, owner command, desktop continuous or mobile replayable semantics.

The status panel form reuses the old ChatView summary panel interaction rather than being fixed open once:

- The panel has only two renderable forms, `panel` / `mini`; `auto` is the resolution strategy when the user override is empty, not a third DOM.
- JavaScript no longer measures chat container width or auto-switches `panel` / `mini`; with no user override it resolves to `panel` by default, and narrow/wide layouts are handled uniformly by CSS going forward.
- The expanded state's top-right menu shows only "自动" (Auto), used to set the override back to `null`; manual `panel` / `mini` are still written by the panel's collapse/expand buttons, and the "始终展开 / 始终收起" (Always expand / Always collapse) menu options are no longer shown.
- `mini` is the collapsed state of the same floating shell, showing the single most important summary line: in-progress todo / goal, running, Git diff, completed goal or todo progress. As long as the goal section has content, `active`, `notSatisfied`, `paused`, `verifying` and `verified` must all keep a clickable goal summary row and never leave an empty shell; the title shares `summaryTitle.trim() || objective.trim()` with the expanded state and must not degrade into a long objective or empty text when collapsed.
- The expanded state's top keeps the title, more menu and collapse button; inside, sections are divided into Git / Goal / Todo / Running, each independently collapsible.
- This override is a workspace shell UI preference, passed along `WorkspaceShellLayout -> V4WorkspaceChatArea -> WorkbenchPane -> SessionPane`, and must not land in the v4 conversation snapshot.

The main chat area goes through `WorkspaceShellLayout -> V4WorkspaceChatArea -> WorkbenchPane -> SessionPane`. `V4WorkspaceChatArea` must put the workspace Git summary, dirty file count, worktree change summary, active task change summary, summary panel variant and refresh handler the shell already holds into the primary pane's shell binding; `WorkbenchPane` then passes workspace-level Git/status props through to `SessionPane` only for the shell workspace pane, with the active task change summary passed only to the primary pane. Non-primary panes across workspaces must not reuse the current shell workspace's Git summary, avoiding showing the wrong repository state in a split view.

Git Tools shows only when the worktree has `added + removed > 0`; a clean repository must not mount the status panel merely for being a Git repository.

## Multi-platform boundaries

- Desktop `desktop-continuous` still uses the direct continuous main path.
- Mobile `web-remote-replayable` still recovers via replayable snapshot / gap, and does not pull full history because of UI virtual scrolling.
- `workspaceIdentity?.trim() || workspacePath` is used only for workspace identity isolation; file display and command cwd still use `workspacePath`.

## Completion collapse and bottom running feedback

During a run, the bottom persistently shows a 13px Orbit square, the working copy and a timer refreshing every 100ms, showing minutes and seconds after one minute. The duration starts from the authoritative workStatus.durationMs; the local clock is only for display interpolation and is never written back to business state. The feedback sits 12px below the process above it, and abnormal retries still use the existing prompt. The running top status label and divider are not shown, avoiding duplicate state.

Background-result wake turns reuse the same completion behavior: no top divider while running; after completion the process is collapsed by default, with the final reply kept fully outside the collapse area; abnormalities or a missing final reply follow the force-expand rule. Only this wake turn's duration is counted; background waiting time is excluded. In-tool Explore, thinking and consecutive tool aggregation keep their existing logic; no secondary grouping is introduced this round.

The background result's collapse entry and content must consume the same visible work-item projection. When there are no displayable history work items,
keep the duration status and the background identity title; the status is plain text, with no arrow, clickable trigger or empty
CollapsibleContent; when there is a final body, the body is still shown in full. A subagent notification's model-only original text does not become
visible content because of this. When there is history content, the spacing before the content goes into the height animation layer; an outer flex gap must not be used, which would remove 20px at once when
display:none takes effect. Desktop and mobile Web share this rule, with no added timing or scroll compensation.

```text
后台通知 → 原有模型处理 / 行投影 → 可见历史工作项
                                  ├─ 空：静态状态 + 标题 + 已有正文
                                  └─ 非空：状态触发器 + 含间距的折叠内容
```

## Panel and scroll presentation

Desktop conversation and side panel borders are 0.5px, the gap between the conversation and the Side Pane is 3px (see [独立面板布局规格](../design/workspace-independent-panels.md)), and panels use a faint shadow. The input box reserves symmetric scrollbar space on both sides with an extra 8px of padding; the normal conversation input area keeps the release's original sticky layout, and the scrollbar keeps the full scroll area; the floating window keeps its original absolute positioning, input-area height avoidance and mask exemption. Undo the area truncation and its derived queue, input box and interaction card height budgets; keep show-on-scroll and hide 1 second after stopping. The input box and user bubbles use continuous corners after support detection; the send and stop buttons are circular in shape, and the stop icon remains a square.

Scroll containers in the sidebar, conversation and side pane hide the thumb by default, show it while scrolling, and fade it out over 200ms one second after stopping; hovering the thumb strengthens its color, dragging strengthens it further and keeps it visible. Only colors change; overflow and track width do not switch, avoiding horizontal layout jitter. Animations are cancelled under the reduced-motion preference. Mobile Web reuses the message presentation but keeps its existing layout without panel borders.

The background identity title, workflow notification cards and their open run/artifact entries always stay outside the process collapse; tail rows stay after the final body. When workStatus is missing and there is no collapse entry, the process is force-expanded. The bottom timer rounds to tenths of a second first, then splits into hours, minutes and seconds, with localized units; the changing timer is hidden from screen readers, which announce only the stable running state. The floating window placeholder uses the original whole-second summary and is not text-equality-compared against the bottom decimal format. The input area uses CSS scrollbar-gutter: stable both-edges to reserve symmetric space, with no new gutter measurement logic.
