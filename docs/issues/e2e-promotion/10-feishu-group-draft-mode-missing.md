# Feishu Group Draft Cannot Set Permission Mode

Status: needs-triage

2026-10-17: confirmed by promotion replay. Per the user's request, only the product defect is recorded; the product implementation is unchanged.

- Case: `packages/desktop/test/e2e/bots/channels/manual-review/pending/feishu-group-runtime.test.ts`.
- Repro: an authorized group member sends `/new`, then `/mode yolo`, then a normal task.
- Actual: the command replies "未找到模式。" ("Mode not found."); the saved `draftOptions` has no `mode`, and the new task's permission mode is `build` where `yolo` was expected.
- Root cause: `listDraftConfigOptions` in `packages/services/src/bots/botsService.ts` returns only `thought_level`; the group draft's `mode.set` still resolves modes from that list, so it finds no legal mode. The private-chat fixed-mode rule does not apply to this group entry.
- Runtime evidence: the `E2E_GROUP_MODE_RESULT` log in `pending-promotion-repair-boundary-final-1-2-20261016-02001f1247`, plus the permission assertions of the real task that followed.
- Spec: [Feishu group collaboration](../../bots-feishu-group-collaboration.md). Keep the real-command and real-task assertions; do not bypass the error by writing the draft mode directly.

```mermaid
flowchart LR
  A[Group /new] --> B[Group /mode yolo]
  B --> C[Draft config list has only thinking levels]
  C --> D[Replies mode not found]
  D --> E[New task keeps default build]
```

Acceptance: a legal mode command on a group draft saves the chosen mode and applies it to the next task; illegal modes are still rejected, and the private-chat fixed-mode boundary is unchanged.

## 2026-10-20 follow-up run evidence (staging 52cd1bc1d3)

`E2E_GROUP_MODE_RESULT` of `pending-resume-52cd-extra-a-900-pending-20261019` again records `/mode yolo` replying "未找到模式。" ("Mode not found."), with no mode in the draft; the next real task was build where the original assertion expected yolo. The failure is kept; the draft is not rewritten directly.
