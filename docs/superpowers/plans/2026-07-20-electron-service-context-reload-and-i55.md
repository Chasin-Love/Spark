# Electron Service Context Reload and I55 fix implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the 6 Electron service ContextId preflight timeouts, the real restart races of I38/I39/I42, and I55's missing explicit `high` precondition.

**Architecture:** Keep the existing `wdio-electron-service@9.2.1` launcher/capability contract, and use the project E2E service wrapper to fold the main-process probe into the `before` completion condition; when the old service swallows the first ContextId failure it reconnects the bridge only once. A real App reload uses `overwriteCommand` to insert an old-PID exit barrier between WebdriverIO `reloadSession`'s internal delete and the new session creation; the wrapper's `onReload` re-initializes the CDP bridge and window binding. I55 explicitly selects `high` through a real toolbar/V4 command before creating Session A, then verifies B's inheritance and A/B isolation.

**Tech Stack:** WebdriverIO 9、`wdio-electron-service` 9.2.1、Electron 41、Mocha、Vitest、TypeScript。

## Global Constraints

- No fixed sleeps; a healthy start allows exactly one readiness probe.
- The bridge retries at most once; a second failure must propagate as an infrastructure failure.
- After `reloadSession()`'s internal delete completes and before the new session is created, it must wait for the old Electron main PID to exit, then must rebuild the service via `onReload`; repeating `deleteSession()` at the outer layer is forbidden.
- I55's `high` may only be established by a real user configuration action, never faked with a localStorage seed after the renderer mounts.
- The bug causes and fix rationale keep their Chinese comments.
- Run the focused units, fixture check, target E2E, desktop E2E typecheck, full typecheck and lint.
- The final commit is a Conventional Commit.

---

### Task 1: Lock down the Electron service readiness and reload contract

**Files:**

- Create: `packages/desktop/test/e2e/helpers/e2e-electron-service.ts`
- Create: `packages/desktop/test/e2e/helpers/e2e-electron-service-lifecycle.ts`
- Create: `packages/desktop/test/e2eElectronServiceLifecycle.test.ts`
- Modify: `packages/desktop/wdio.conf.ts`

- [x] Write the failing tests first: a healthy init calls only once; a first probe failure resets/reconnects; a second failure propagates; the service module exports both the official launcher and the custom worker.
- [x] Configure WDIO to load the local reload-aware service module, keeping the original `wdio-electron-service` launcher capability and rootDir config.
- [x] The wrapper finishes the main-process bridge probe before the root preflight, distinguishing service readiness from renderer readiness in errors.

### Task 2: Add an old-process exit barrier and service reconnect for real App reload

**Files:**

- Create: `packages/desktop/test/e2e/helpers/e2e-electron-reload.ts`
- Create: `packages/desktop/test/e2eElectronReload.test.ts`
- Modify: `packages/desktop/test/e2e/helpers/model-provider-restart.ts`

- [x] Write the failing tests first: the quit request returns the old main PID; wait for the live process to exit; a timeout must report the PID; reload is called only after the exit completes.
- [x] `restartIntoWorkspace()` calls the safe reload helper after saving preferences; the helper wraps WDIO's internal delete, waits for the old PID before creating the new session, then restores localStorage and reloads the renderer.
- [x] Fix `waitForSelectedModel()` diagnostics to read the atomic `zcode-last-agent-config`, removing the misleading output of the old split keys.

### Task 3: Fix I55 per the confirmed semantics

**Files:**

- Modify: `packages/desktop/test/e2e/conversation-session/models/conversation-session-thought-level-session-isolation.test.ts`
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify: `docs/testing/conversation-session-e2e-human-readable-cases.md`

- [x] After `prepareV4ConversationE2E()` and before A's first send, really switch DeepSeek thought to `high` and wait for the V4 projection.
- [x] A's first send, B's inheritance, A→max and B/A follow-ups all keep the network capture assertions.
- [x] Never bend the provider default level or the shared localStorage seed to suit the case.

### Task 4: Verification and commit

- [x] Run the Electron lifecycle/reload, window target and preference seed focused units.
- [x] Run the fixture check for I55 and Turbo switch/recovery.
- [x] Run the I55 and I38/I39/I42 target E2E separately; I55 passed 3 consecutive times after the fix, I38/I39/I42 real reload passed 3/3.
- [x] Run `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck`, `pnpm lint`.
- [x] Check for no leftover Electron/host/agent/Chromedriver processes after the runs and re-review the final diff.
- [x] Stage only this task's files and commit a Conventional Commit.
