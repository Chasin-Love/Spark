# Phone remote-control home covered by occupation onboarding

Status: needs-triage

## 2026-10-11 baseline re-check

The full batch of business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`,
`r3-server-20261011105317614-4a6780`, already shows real remote projects in `soakdual/mobile-initial.json`, plus
the original task ID and first-turn messages, with `failures=[]` and no `onboarding-page`. This 146.2-second failure came from the pairing helper
still waiting for the retired "已连接到当前桌面窗口" (connected to the current desktop window) copy, not a reoccurrence of the old onboarding problem below.

The test now waits for the caller-specified task/project node, then the original case checks Desktop's phone connection state;
an empty sidebar does not count as success. The draft-focused case uses the original projectId's new-task entry, still requiring zero model messages.
Unit tests reproduced the old hint's absence and verified the new readiness criterion; the real-phone follow-up path and the 10-minute long soak still need re-running.
The old baseline evidence below is kept; this round does not judge from the old problem that phones are still blocked by onboarding.

## Expected vs actual

The [手机远控合同 (phone remote-control contract)](../../web-remote-control/web-remote-control-architecture.md) requires entering the task home after scanning, browsing the current desktop window's workspaces and tasks.
On the current branch, the phone browser loaded the same-version Web resources and entered the home-only Root, yet shows the three-step occupation onboarding, covering the task home and pairing status copy.
This keeps `mobile` and `mobileperm` from verifying task switching, permissions and offline recovery; skipping the onboarding or seeding phone state must not mark these paths passed.

## Actual evidence

- Business baseline: `54ece08f23f79ae54aea1f51e0d941497d627392`, no business code modified.
- Batch: `r3-server-20260924051309226-ac32d1`, server `/home/e2e/z-code-stability-20260924`.
- `mobile` and `mobileperm` each used their own Desktop HOME, container and Playwright context, both failing while waiting for the home page.
- Both `mobile-pairing-1.json` files record `testIds: ["onboarding-page"]`, with the body showing「工作方向 / UI 模式 / 助手偏好」and an empty resource-load error array.
- The independent batch `r3-server-20260924054830817-45203b`'s `soakdual` also showed the same page, failing after 199 seconds; the 10-minute observation was never reached, so stability cannot be claimed verified from this.
- The current branch Web build was hosted on the test host loopback, HTML and JavaScript actually returning 200; the real test relay and product pairing flow were unchanged.
- Local evidence: [mobile](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/mobile-pairing-recheck07.json), [mobileperm](../../../packages/desktop/.e2e-artifacts/remote-stability-20260924/mobileperm-pairing-recheck07.json). Full artifacts are kept on the server at `.e2e-artifacts/<batch>-<case>/`, without public pairing credentials.

## Code location

1. `packages/web/src/main.tsx`'s `renderExternalRelayHomeOnlyRoot` uses `createHomeOnlyWebRemoteControlServices()`; its settings only carry recentProjects/locale, providing no onboardingRecordService.
2. `packages/ui/src/Root.tsx` wraps workspace/home content in `OccupationOnboarding` on both desktop and phone paths.
3. `packages/ui/src/onboarding/useOnboardingTrigger.ts` falls back to `!hasStoredOccupation` when the record service is absent, so home-only services trigger onboarding.

This call-chain location matches the real-device results; the implementation is unmodified, and it has not been attributed to relay or SSH failure.

## Reproduction and acceptance

Run `node harness/remote/run-queue.mjs mobile mobileperm` in the prepared remote harness.
The fix should keep the phone home's read-only empty-service boundary, never creating a standalone Host/Agent or force-connecting a workspace just to initialize the home page.
Then verify fresh context, re-pairing and disconnected-workspace home all reach the task list, and continue through the original mobile/mobileperm/soakdual assertions.

A separate environment issue is the script 404 on the published test site `/remote/v4?app_version=3.12.2`; see the [harness 记录 (harness record)](../../../harness/remote/README.md). That 404 must not be conflated with this Issue's same-version resource onboarding coverage.
