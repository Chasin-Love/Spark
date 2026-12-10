# Wrong Session Source Telemetry on the Project Create Entry

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. Per user request, this round only maintains E2E; business logic is not changed for now.

- Spec: [TEL11](../../conversation-session-case-catalog.md).
- Repro: after a first submit from the project entry, `session_create.create_source` should be `project` but is actually `session`.
- Root cause: `useRootWorkspaceActions.startDraftInWorkspace` does not pass `createSource`, so the store uses the default `session`.
- Code: [project entry](../../../packages/ui/src/root/useRootWorkspaceActions.ts).
- Regression: [create-telemetry](../../../packages/desktop/test/e2e/conversation-session/telemetry/manual-review/pending/conversation-session-create-telemetry.test.ts). The failing assertions are kept.
- Evidence: `packages/desktop/.e2e-artifacts/pending-promotion-resume-3-20261016-02001f1247/`.

Acceptance: after the source passing is fixed, replay with the common + case-local fixture passes, and the assertion that later sends do not report again is kept.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-907-pending-20261019` again captured the project entry's `session_create.create_source=session`; the expected value is still `project`. The original telemetry assertions and pending state are kept.
