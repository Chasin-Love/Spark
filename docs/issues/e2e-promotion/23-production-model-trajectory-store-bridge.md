# Production Renderer Unconditionally Exposes the Model Trajectory Test Store

Status: needs-triage

2026-10-20, confirmed by the SPR01 production CDP replay of staging `52cd1bc1d3`. Per user request, the business implementation is not changed.

- The production renderer is built with `NODE_ENV=production`, `VITE_SPARK_E2E_STORE_BRIDGE=0` and coverage=0; the product environment is test, separate from the E2E bridge switch.
- A read-only runtime CDP query still returns `__forgeModelTrajectoryStoreE2E`. SPR01's zero Store bridge precondition assertion failed; the 136 switches and heap checks have not run, so no memory release failure can be claimed.
- Root cause: [modelTrajectoryStore.ts](../../../packages/ui/src/store/modelTrajectoryStore.ts) only checks whether window exists and directly registers a mutable global Store; it does not use the existing `shouldExposeE2EStoreBridge()` gate. Other Session/Tab Stores are registered through the gate.
- Evidence: `packages/desktop/.e2e-artifacts/pending-resume-20261019-52cd1bc1d3/retention-production-bridge-proof.json` and `retention-formal-52cd/test.log`. The earliest standalone App failed to start because the test stage lacked the root dependency yauzl; full dependency resolution has been added, and that failure is not evidence of this business issue.
- The test also fixed CDP connection cleanup when the precondition assertion fails; the zero bridge assertion is still kept, without deleting the global variable or narrowing the match scope to bypass the issue.

Acceptance: a production build with the bridge explicitly off does not expose the model trajectory test Store; a test build with the E2E bridge on still works. Then rerun SPR01's full heap checks before deciding whether it can be promoted.
