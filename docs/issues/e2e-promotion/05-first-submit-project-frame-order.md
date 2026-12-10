# Project First-Submit List Row Appears Before Detail Binding

Status: needs-triage

2026-10-17 promotion replay record. Per user request, record only; do not change the business implementation or loosen assertions for now.

- Spec: [first-submit visibility FSV05](../../task-first-submit-visibility.md) requires the list and detail to commit in the same submit; draft frames must not show the new task row early.
- Regression: [first-submit-visibility](../../../packages/desktop/test/e2e/conversation-session/composer/manual-review/pending/conversation-session-first-submit-visibility.test.ts). The test's global branch was fixed to explicitly create the draft from the global entry; the global branch passes, the project branch still fails.
- Evidence: `packages/desktop/.e2e-artifacts/pending-promotion-repair-state-1-2-20261016-02001f1247/FSV05-project-frames.json`. 32 frames total: at frames 30 and 31 the pane is still draft while the new sidebar row count is already 1; only frame 32 binds the formal session, with the row present and selected.
- Conclusion: a visible order inconsistent with the current spec is reproduced. The list-exists and selected assertions pass; the failure is two frames showing the row early; it is not a missing Provider response and not a locator failure. Where the business state is committed is still to be located; the E2E frame-by-frame assertions must not be changed into final-state waiting.

Acceptance: keep real frame-by-frame sampling; the first formal detail frame has the same selected row, and earlier draft frames always show zero new rows; the global and project entries pass separately.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

Both the global and project entries of `pending-resume-52cd-extra-a-908-pending-20261019` failed. The frame file `FSV05-global-frames.json` has 174 frames: frames 172 and 173 are still draft while the new row count is already 1; only frame 174 binds the detail. The project has 31 frames: frames 29 and 30 show the row early, frame 31 binds the detail. In both, the row and selection state of the first formal detail frame are correct; the failure remains the two early frames.
