# Plan Independent Execution State (Todo151)

This spec takes precedence over the mode=plan / prePlanMode implementation descriptions in older Plan docs, and does not change the existing model prompt text.

## Ownership and behavior

Composer saves the next submit's `{mode: build|edit|yolo, planEnabled: boolean}`. The Plan menu item sits on top,
with a divider below listing the three permissions; Plan is selected independently and does not change permissions. The Plan badge sits to the right of the permission, and its X only modifies the draft.
The Plan menu item keeps its original description "编辑前先出计划。" (make a plan before editing) plus its English translation, using the same two-line layout as the permission items.
After merging staging, the effective shortcut table keeps showing permission-switch hints; the old Plan/permission mixed cycle is not restored.
Submit, Guide, and turn end do not clear the flag; it is closed directionally only when an approval is processed. Rejection/feedback does not modify the draft.
A tool-initiated EnterPlanMode opens the flag directionally, and a tool-approved exit closes it directionally. 2026-09-15 simplified ruling:
when a new tool result arrives, set the flag directly, applying it even if the user manually changed the selection in between; the same result is processed only once.
No ignored-tools list or draft-modification version is maintained, no visible history events are added, and hidden EnterPlanMode rows are not restored.

```text
批准旧计划 -> 用户重新选择 Plan -> 批准结果到达 -> 清除 Plan 标记
                                               -> 同一结果重放不再清除
```

```text
草稿 -> command 接纳并固定两个值 -> Runtime 消费 -> 统一状态转换 -> 保存并同步
               |                    ^
               +-> Queue 原值往返 --+
Enter/ExitPlanMode -----------------+

desktop continuous：直接应用实时同步
mobile replayable：原有 snapshot/gap 恢复 -> 同一 Runtime，不创建新 owner
```

Plan overrides yolo's tool pass-through; ExitPlanMode always needs approval. Approval only closes Plan and continues the current Turn,
without changing permissions or sending a new user message. Rejection stops the current Turn, and feedback keeps planning along the existing user-message path.
Goal and Plan are mutually exclusive in both directions. A Guide with a pinned execution model keeps the model, but still consumes explicit permission and Plan.
The existing plan/exit reminders only change their trigger basis, not the prompt text, MCS, or the output-style freeze mechanism.

## Compatibility and storage

- New session_entry type runtime/execution_state, with data storing mode/planEnabled together; no new tables/columns.
- Written only on normal create/status update, with no scan-backfill of old records. Old session.permission and historical messages are untouched.
- New assistant messages carry planEnabled when saved normally, feeding the historical permission-boundary restore of the existing stable fork;
  the fork entry is saved atomically with the child. Old messages are not backfilled and are still interpreted under their original mode.
- A new session's record takes precedence over environment defaults; an old session missing the record reads the compatible format, and an old plan without a reliable base permission falls back to build.
- Explicit planEnabled (false counts) wins; an old request with only mode=plan turns it on, an old request with only a non-Plan mode
  turns it off per old semantics; when neither is present, the current value is pinned at the admission boundary. The queue must not guess again at consumption time.
- Old messages, tool results, task indexes, and auto-task configs keep the old enum readable. Drafts and Recent are independently compatible:
  an old Plan draft in the original session keeps its intent, while another new task does not inherit Plan.
- The new version's cold recovery guarantees the state saved this run. Rollback guarantees content readability, without claiming the old program accurately restores the new Plan state.
- Host declares support through the existing hello's independentPlanState optional capability. An old Host without support only rejects
  new submits with Plan=true, preventing the field being stripped into a yolo execution; ordinary sends, history reads, and the existing wire version are unchanged.
- Host must also confirm the actual CLI via runtime/capabilities, caching successful results per CLI client;
  a new Host connected to an old CLI likewise rejects Plan=true, never treating the Host version as a remote capability.
- A permission/Plan persistence failure must not report the state as synced; old data missing fields must not block opening historical content.

## Must test

Real queue event projection and promotion round-trip; in-place edit/reorder/Guide fallback; yolo+Plan=false executes correctly,
yolo+Plan=true stays restricted and approved; Enter/Exit tool types, Schema, permissions, returns, and feedback; cold recovery,
legacy-field compatibility, branch restore; new tasks default off; the race between approval and the manual X; desktop/phone replay isolation.
