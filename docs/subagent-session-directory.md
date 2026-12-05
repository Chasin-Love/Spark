# Subagent Session Directory

## Goal

The parent Session's subagent state uses one read-only projection, which drives the Activity capsule and its popover,
the subagent directory and the cleanup of invalid tabs at the same time. The directory shows only the Agent/Task calls in the currently valid conversation branch that can be reliably linked to
a persisted `subagent_child` session; it creates no placeholder session and adds no database table.

Workflow activity does not enter this projection, and the existing Workflow data structure and interaction stay unchanged.

## Authority and queries

```text
child runtime ── persist subagent_child session ── SubagentSpawned/status/stopped
                                                   │
                                                   ▼
CLI ProductProjection V4 snapshot.subagents
├─ revision
├─ childSessionIds[]（当前 branch manifest）
├─ running[]（完整、不分页）
└─ endedTotal
       │
       ├─ desktop-continuous ────────────────┐
       └─ web-remote-replayable snapshot/gap ├─ UI 纯消费
                                             └─ UI 仅用 session/subagents 查询 ended 分页详情
```

- V4 `snapshot.subagents` is the only runtime authority of the current branch; the composer count, status summary, running items and
  child tab invalidation cleanup all consume this projection directly, and no separate `session/subagents` query is sent to rebuild the running state.
- The UI uses `session/subagents` only for keyset pagination of ended details, and it takes no part in the running member count or the tab
  manifest; the old running/manifest fields in the response are only for protocol compatibility and CLI cold recovery checks, and are no longer renderer authority.
- Before `SubagentSpawned` becomes externally visible, the child session must already be persisted and readable as
  `taskType=subagent_child`. run, background start and resume use the same order, and the projection must not announce a child that does not yet exist
  first, nor self-heal through renderer delay, polling or Session switching.
- One CLI projection commit atomically updates `childSessionIds`, `running`, `endedTotal` and the matching Agent row;
  the UI does no second stitching between events and queries. `revision` increments only with that projection commit, and a late or duplicate delta must not roll the state back.

- The active branch uses the append-only transcript's `keptMessageIDs + branchCutAfterMessageID` semantics;
  compact only compresses the provider context and does not delete directory members.
- A child of an old branch removed by edit/retry leaves the projection immediately; a fork inherits and copies the reliable ended
  `childSessionId` references in the transcript, but does not inherit the original Session's running state.
- Association reads the `childSessionId` in the tool output/metadata first; when a foreground completion result has only a stable
  `agentId`, it is built by the Agent runtime's official `sess_subagent_{agentId}` identity rule and the matching
  session is verified again to really exist with `taskType=subagent_child`. A running foreground uses the parent event log's
  `parentToolCallId -> childSessionId` relation, and must still hit an active branch tool call; no guessing by title, time
  or list position.
- A child that has run is usually already persisted after a model request, tool or cancellation failure; if the failure happens before the first persistence,
  or the history cannot reliably prove the child association, no stub is shown.
- `running` includes foreground, background, blocked and waiting; success, failed, cancelled and lost
  all belong to `ended`, and each item keeps its specific state.
- A child still running when the previous-generation runtime process exited (started before this process, no live fact in this process, and the child not written to disk after this process started)
  no longer counts as running; terminal states written by the old process in the output directory's `metadata.json` (stop, failure, completion on a normal shutdown) are still shown as cancelled / failed / success, and those without a terminal state are marked `lost`. The criterion and the interruption reminder given to the model are in
  [Subagent tool "Agents left over from the previous-generation runtime" (上一代 runtime 遗留的 Agent)](../apps/spark-cli/docs/design/v2/tool/07-subagent.md).
- Cold recovery first rebuilds rows from the persisted transcript, then checks members against the verified
  `taskType=subagent_child` facts in the session store; ambiguous, unpersisted references in old history or ones removed by a branch cut cannot enter
  `snapshot.subagents`. The running recovery state is filled in by the runtime overlay, and cannot be guessed from history titles or time alone.
- The ended query response carries an independent query `revision`, uses a stable keyset cursor, 20 per page, newest first.
  `snapshot.subagents.childSessionIds` is the tab invalidation list of the current branch, not a second copy of display data.

## UI contract

```text
Activity capsule
├─ 运行项：Bash / 独立 Subagent / Workflow 顶层计数；Workflow 内部 Agent 去重
└─ 本批全部结束：保留结果到下次成功发送

Activity 浮层
├─ 当前运行项与本批已结束项；可打开详情，可控运行项提供 Stop
└─ Subagents · N -> 打开或复用 Subagent 目录 tab（N 为完整已结束总数）

Subagent directory（桌面 / 普通 Web）
├─ 正在运行（不分页）
└─ 已结束 · N
   ├─ newest first
   └─ 再显示 20 个
```

- The running count of Activity is the total of top-level Bash, standalone Subagent and Workflow items, shown as "Activity N" (活动 N);
  `snapshot.subagents.running` includes foreground, background, blocked and waiting together,
  and must not be narrowed to "background" (后台). Agents inside a Workflow are deduplicated by protocol identity.
- After this whole batch ends, the completed/stopped/failed summary is kept; the next successful send clears it, and a failed send keeps it.
  When only cleared history exists no capsule is shown, and no permanent capsule is added for the directory.
- The history directory entry sits at the bottom of the Activity popover list, and no "Agents" (智能体) collapsed section is created again.
- The running items of Activity use V4 `snapshot.subagents.running` as the fact source of child identity, display and Stop
  capability. Only when the runtime confirms the current execution supports single-item stop does a running item carry `stopControl`
  (`taskId` and this execution's `executionId`); the UI no longer associates `backgroundWorks` to infer Agent Stop,
  and must not guess by agentId, title or time. A click sends the parent session's `stopSubagent`, and that session's runtime
  checks task ownership, execution identity and the not-ended state; a late command cannot stop the new execution of the same agentId resumed through `SendMessage`.
  Without the capability field Stop is not shown. The button stops detail click bubbling; repeated operations are disabled during the request,
  failure feedback is visible, and after success the UI waits for the authoritative projection to remove the running item, and does not delete it early. `cancelBackgroundWork`
  is still used for the existing control of Bash/Workflow, and its semantics are not widened.
- Stop ends only the target child, and does not cancel the parent turn or other children. A foreground cancel returns a stop result through the original Agent tool call,
  sends no background terminal notification, and does not rewrite the stopped task as failed; background keeps the killed notification and
  `SubagentStopped(stopped)`. If writing artifacts or enqueueing the notification fails, the target is still cancelled and the end event published, and then the failure is explicitly
  reported, without rolling back killed.
  The end event carries `executionId`, and the projection rejects a late terminal state of an old execution. When completion and stop race, only the first terminal state
  is committed, and the other side must not overwrite it or notify again.
- `stopControl` is a current runtime capability, and is not persisted as a historical permission. Cold recovery only rebuilds members and display; old events,
  invalid children, ended tasks and running rows without live runtime proof do not offer Stop. Desktop continuous and
  phone replayable consume the same projection, and command execution still does runtime validation.
- Directory items use a 20px `WorkflowAgentFace` (the completion badge scales proportionally within the same SVG), keeping the agent config color (when absent the color is taken by type name). running uses the running expression, waiting/blocked use the waiting expression, success uses the completion badge, failed uses the failure expression, and cancelled/lost are shown statically; the completed state shows only the avatar completion badge, without repeating status text; other states keep localized text.
- The avatar is vertically centered with the first line of content and aligned by the actual line height, with no fixed top offset. Title, status and relative time are on the first line, and the summary or error on the second line; the title uses `text-ui-base`, and status, summary and time use `text-ui-sm`. The duplicate in-page title is removed; with no running items the running group and its empty state are hidden and the ended list goes straight to the top. The directory is read-only and adds no stop/cancel controls; data, sorting, pagination and original session navigation are unchanged.
- Live completion moves the same item out of running through the V4 projection and updates `endedTotal`; the directory then merges that item to the top by the ended-only
  query, but keeps the loaded pages and scroll position.
- The directory tab uses a 16px neutral static `SubagentCollectionIcon`, vertically centered with the title, and shows no single agent state or completion badge.
- The stable identity of the directory tab is
  `subagent-directory:{workspaceKey}:{rootSessionId}:{parentSessionId}`; the child tab is
  `subagent-session:{workspaceKey}:{rootSessionId}:{childSessionId}`。
- Clicking a directory item reuses the unified child detail open request. Repeated clicks within the same root reuse it; the original Session and the fork
  root differ, so each can hold a tab pointing to the same historical child.
- When edit/retry invalidates a child, the matching detail tab closes automatically and does not enter "recently closed" (最近关闭); if the currently active one is that tab,
  it returns first to an already open directory, otherwise to the previous visible tab. compact does not close tabs.
- The directory tab and child tabs are kept only in renderer memory, and are not restored across refresh.

## Multi-client boundary

- Desktop and the ordinary Web provide the directory and pagination.
- The phone `/remote` provides no directory; Agent/Task and Running rows can still open child details in the existing right drawer.
- Desktop keeps using `desktop-continuous` and the phone keeps using `web-remote-replayable`; both consume the same V4
  `snapshot.subagents`, and phone reconnect is still recovered by the existing snapshot/gap. The ended-only query reaches the same CLI/runtime through the current trusted host
  attachment, and adds no state in the relay, desktop main or Host.
- The remote workspace carries `workspaceIdentity` and `remoteSessionId` throughout; the identity key is always
  `workspaceIdentity?.trim() || workspacePath`。

## Accessibility, theme and internationalization

- The directory section and items use semantic headings, buttons and visible focus; state cannot be expressed by color alone.
- Use the surface/text/border/semantic tokens of `DESIGN.md`, compatible with Zai Light/Dark.
- Copy goes through the zh-CN/en-US locales; titles and summaries allow long text to wrap or truncate, and do not depend on Chinese length.

## Persisted workspace and execution directory (2026-10-26)

- Bash `cd` only changes the execution cwd. An Agent child runtime inherits the parent runtime's stable workspacePath / workspaceIdentity, and the body and parent-child relation are still persisted by the CLI.
- If a historical auxiliary session lacks a workspace identity, the directory owner may be found along the persisted parentID, and the old cwd may differ from the owner. Opening is allowed only when both the path and identity of the final owner match the requested workspace; an explicit external identity, deletion, a broken link or a cycle is always rejected. A child must not be written as an ordinary Host task.
- Metadata queries, explicit resume, desktop continuous and phone replayable cold subscriptions use the same parent chain judgment. The Host reverse callback consumes only the directorySessionId already verified by the CLI, and does not query the blocked CLI queue in reverse.
- Regression must actually run a Bash cd, then create an Agent, check the SQLite identity, then restart and open the history body; a historical wrong cwd is covered separately, and is not replaced by a new-data test.
