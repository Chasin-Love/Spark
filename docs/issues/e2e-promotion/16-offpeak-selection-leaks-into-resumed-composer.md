# After Resuming a Conversation from a Completed Off-Peak Task, the Composer Still References the Hidden Off-Peak Model

Status: needs-triage

2026-10-17 promotion replay record. This round only records the business issue; the business implementation is not changed.

- Spec: [D23/D33](../../off-peak-task/decisions.md) requires idle-plan to belong only to the automatic execution round and never be written to the persistent session selection; manual input after a terminal state uses the user Provider.
- Case: [off-peak subagent model inheritance](../../../packages/desktop/test/e2e/conversation-session/automations/manual-review/pending/conversation-session-offpeak-subagent-model-inheritance.test.ts). The model and ticket assertions for foreground subagents, background sub-requests and wakeup rounds all pass.
- New read-only evidence lives in `packages/desktop/.e2e-artifacts/pending-promotion-repair-observed-current-1-4-20261016-02001f1247/`. `offpeak-selection-before-background-wakeup.json` records the real UI selection `e2e-upstream / deepseek-v4-flash / high`; `offpeak-selection-after-reopening-completed-task.json` records that after reopening it became `account:bigmodel-offpeak-idle-plan / GLM-5.3 / max`, with the available tier list empty.
- After reopening it shows "选择模型" ("select model"); after typing a normal message the send button is unavailable and the request never reaches the normal Provider. The persisted draft is empty at this point; whether "an empty draft with only a model change is kept" can affect the user's choice, but it cannot explain why the restored value lands on a hidden Provider that humans cannot select. The write and restore sources of the persistent selection still need tracing.
- The issue was not masked by reselecting the model, adding waits or skipping the normal-message assertions. Acceptance must prove all of: background wakeup keeps this round's off-peak model, manual messages after the terminal state can use the user Provider, and idle-plan does not leak into the persistent selection.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

The two offpeak-selection diagnostics of `pending-resume-52cd-extra-a-912-pending-20261019` show again: before background wakeup it is `e2e-upstream / deepseek-v4-flash / high`; after resuming the completed task it is `account:bigmodel-offpeak-idle-plan / GLM-5.3 / max`, with the available tier list empty. The normal message send button is unavailable and the request never reaches the normal Provider.
