# Edit-Resend and Fork Do Not Use the Composer's Current Model

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. Per user request, this round only maintains E2E; the business logic is not changed for now.

- Spec: [N03/N04](../../conversation-session-case-catalog.md).
- Repro: finish one flash reply, switch to pro in the Composer, then edit-resend or Fork; the request and child session still use flash, while the spec requires the current selection. The same kind of case with tool history also reproduces.
- Root cause: [SessionPane](../../../packages/ui/src/v4/SessionPane.tsx)'s `handleEdit/handleFork` do not pass the Composer's current model selection and keep using the session's original config.
- Regression: [plain history](../../../packages/desktop/test/e2e/conversation-session/models/manual-review/pending/conversation-session-model-switch-edit-fork.test.ts), [tool history](../../../packages/desktop/test/e2e/conversation-session/models/manual-review/pending/conversation-session-model-switch-tool-edit-fork.test.ts). The failing assertions are kept.
- Evidence: `packages/desktop/.e2e-artifacts/pending-promotion-recheck-final-1-8-20261016-02001f1247/` and the same batch `1-10`, with real request bodies and failure recordings.

Acceptance: after both entries carry the current selection, the model, reasoning tier and Provider identity assertions all pass; expectations are not rewritten to the old model.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-910-pending-20261019` again used flash instead of pro after editing completed history. The tool-history `extra-a-911` tool probe passed, and editing likewise returned flash; that file's Fork sub-item stopped at the model config precondition assertion and never executed a Fork request, so it cannot count as an independent Fork repro this round.
