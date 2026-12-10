# Historical diagnosis: an anomalous "Handled" at the Hook's original position (fixed)

> Status: **fixed** (2026-08-20); this document keeps the pre-fix root cause and current landing point to avoid duplicate fixes
> Related: workspace hook trust v2 (squash `59c750020f0`); a leftover issue after the hook session UI was removed

## Symptoms

After HookTrust's in-session UI was removed, an isolated
"Handled" collapsible header appeared at the position where hook executions used to show (in the conversation flow), with no content when expanded. It should not appear.

## Pre-fix root-cause chain

```
CLI core (apps/spark-cli/packages/core/src/hooks/)
  configured-runner.ts: workspace hook sourceKind="project"
  display-metadata.ts: clientVisible = sourceKind !== "internal" ⇒ true
  runner.ts 软门禁: 未信任 hook 不执行，但发 HookRunBlocked 事件
    （durationMs:0, outcome:"blocked"；成功执行的 hook 发 Started/Completed）
        │
        ▼
Bootstrap 投影 (apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/product-projection.ts,
onHookRunLifecycle)
  onHookRunLifecycle: HookRunBlocked/Completed ⇒ hookInvocation row
  （state:"completed"，row.appended 进会话 rows）
  ⚠ 这是为将来 hook UI 适配预留的数据链路，按设计工作
        │
        ▼
UI 分组 (packages/ui/src/v4/conversationTurnWorkSegments.ts:73)
  isAssistantWorkRow = kind !== "turnHeader" && kind !== "userInput"
  ⇒ hookInvocation row 被算进 workRows
        │
        ▼
UI 渲染
  ConversationRowView 无 hookInvocation 渲染分支（hook UI 已删）⇒ row 不可见
  resolveConversationTurnWorkStatus: workRows.length > 0 ⇒ hasWork=true
  ⇒ 空内容折叠段 ⇒ 兜底文案「已处理」(chat.history.worked，
    packages/ui/src/v4/ConversationTurnGroup.tsx:413)
```

## Historical characterization

The protocol layer (`workspace/hooks/trustGrant`, the hookInvocation row schema, projection) all worked as designed,
**and the projection layer never removed that data type**: the `hookInvocation` row is a chain reserved for future hook UI adaptation.
That version of the hook execution status UI (`HookInvocationRow.tsx` / `ToolHookInvocationGroup.tsx` /
`hookInvocationPresentation.ts`, etc.) only existed on the `origin/feat/desktop-hook-execution-status`
branch (never passed review) and had no Renderer consumer. The problem: the projection kept producing
`hookInvocation` rows, the UI had no render branch (rows invisible), but the grouping layer's
`isAssistantWorkRow` whitelist was not synced. The three combined made invisible rows still participate in work counting and segmentation,
producing content-free "Handled" segments. Both successfully executed hooks and hooks intercepted by the soft gate triggered it (not only blocked ones).

## Current fix status

```text
HookInvocationRow
  ├─ 不进入 assistant work / flow items /「已处理」折叠
  └─ ConversationTurnRenderUnit.hookInvocations
       -> ConversationHookDetailsAction
       -> turn footer Anchor + 只读详情 Popover
```

- `conversationTurnWorkSegments.ts` and `conversationTurnFlowItems.ts` now exclude
  `hookInvocation`; it no longer participates in work counting or generates empty collapsible segments.
- `ConversationHookDetailsAction` has become the Renderer consumer: it only shows the turn footer Anchor when a
  `didExecute=true` client-visible execution exists.
- An admission-only `HookRunBlocked` is not shown as "ran"; an actually started execution
  still keeps the safety summary, with desktop/web sharing the same Renderer path.
- Focused tests now cover a hook-only turn with no empty work, work statistics of mixed turns, a no-body terminal
  Hook action, and the details Popover.

The current-facts spec is `docs/chat/conversation-hook-turn-summary.md`. The historical
`session-hooks:<sessionId>` synthetic turn is now forbidden; a startup/resume SessionStart folds into the next
authoritative real product turn.
