# WSL Lifecycle Review Remediation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a deadline to deploy lock release, and use workspace generation/ACK to eliminate the race between pooled WSL workspace fast reconnect and stale release.

**Architecture:** deploy lock only closes out this owner stream; if not closed within 5 seconds the stream is destroyed and a diagnosable error returned; it does not dispose the backend directly. WSL Main/Host gain an acquire/release generation protocol; Main attaches the new RPC port only after the Host confirms the old release is invalidated or complete.

**Tech Stack:** TypeScript, Electron UtilityProcess postMessage, Zod runtime schema, Vitest, real Windows + WSL.

## Global Constraints

- All workspace isolation uses `workspaceIdentity?.trim() || workspacePath`.
- desktop attachment stays `desktop-continuous`, phone attachment stays `web-remote-replayable`.
- Docker/Server stay dedicated, SSH pool behavior unchanged.
- app quit/window close/update install still bypass the 60-second TTL and reclaim the full Host.
- Run `pnpm typecheck` and `pnpm lint`.

---

### Task 1: Deploy lock release deadline

**Files:**

- Modify: `packages/server/src/remote/remoteDeployLock.ts`
- Modify: `packages/server/src/remote/deploy.ts`
- Test: `packages/server/test/remoteDeployLock.test.ts`
- Test: `packages/server/test/remoteDeploy.test.ts`

**Interfaces:**

- `AcquireRemoteDeployLockOptions.releaseTimeoutMs?: number`, default `5_000`.
- `RemoteDeployLockHandle.release()` resolves/rejects within the deadline; the timeout error includes the owner and deadline.

- [x] Write a failing test where close never fires, asserting reject after the deadline and stdin/stdout/stderr destroyed.
- [x] Run `pnpm vitest run packages/server/test/remoteDeployLock.test.ts`, confirming RED is the release Promise not settling.
- [x] Implement bounded close wait and owner stream best-effort destroy; repeated release stays idempotent.
- [x] Add a deploy/release double-failure test, keeping both errors with `AggregateError`.
- [x] Run both targeted tests and confirm GREEN.

### Task 2: Workspace generation/ACK protocol

**Files:**

- Modify: `packages/shared/src/channels.ts`
- Modify: `packages/shared/src/validation.ts`
- Modify: `packages/shared/test/validation.test.ts`
- Modify: `packages/desktop/src/main/desktopRemoteSessions.ts`
- Modify: `packages/desktop/src/host/index.ts`
- Test: `packages/desktop/test/desktopRemoteSessions.test.ts`
- Test: host lifecycle test selected by repository search

**Interfaces:**

- Main → Host `AcquireRemoteWorkspace { requestId, generation, workspacePath, workspaceIdentity? }`。
- Main → Host `ReleaseRemoteWorkspace` gains a positive-integer `generation`.
- Host → Main `RemoteWorkspaceAcquired { requestId, generation, workspacePath, workspaceIdentity?, ok, error? }`。

- [x] Extend the schema test first, confirming the new message is RED before the schema is implemented.
- [x] Write a close → release pending → reopen test, asserting AttachServicePort is not sent before the ACK.
- [x] Write a stale generation/pending release Host test, asserting acquire invalidates the old pending release; ACK only after the in-flight release completes.
- [x] Implement Main generation, 10-second ACK waiter, Host generation state and serial release.
- [x] Verify Host exit/cancel/app shutdown reject the waiter, and the mobile owner uses the bound session generation.
- [x] Run shared/desktop/host targeted tests and confirm GREEN.

### Task 3: Documentation, self-review, and runtime verification

**Files:**

- Modify: `docs/architecture/forge-code-architecture-overview.md`
- Modify: `docs/wsl-remote-workspace-design.md`
- Modify: `docs/superpowers/specs/2026-07-20-window-scoped-wsl-host-pooling-design.md`

- [x] Self-review state ownership, message reordering, duplicate release/acquire, Host exit, timeout and app shutdown.
- [x] Self-review follow-up fix: pending connect residue after Acquire ACK failure/timeout, avoiding window cleanup double-releasing the pool owner.
- [x] Self-review SSH/Docker/Server, desktop continuous/mobile replayable, workspaceIdentity boundaries.
- [x] Run all targeted tests, `pnpm typecheck`, `pnpm lint`.
- [x] Verify on real Ubuntu/WSL the lock release deadline normal path and workspace close/reopen PID/log timing.
- [ ] Commit a Conventional Commit, push the current branch and check the remote hash.

### Task 4: Transactional Compensation for Attachment Failure After Acquire

**Files:**

- Modify: `packages/desktop/src/main/desktopRemoteSessions.ts`
- Test: `packages/desktop/test/desktopRemoteSessions.test.ts`

- [x] Write a test where desktop acquire ACK succeeds but renderer port transfer fails; assert RED is the missing `ReleaseRemoteWorkspace`.
- [x] Add a race test where the pending connect is cancelled after ACK success, ensuring no attach and compensating release.
- [x] Record the acquired generation at the caller; on attachment failure, compensating-release the workspace runtime, then release the pool owner.
- [x] Move mobile workspace generation validation before MessageChannel creation and Host port transfer.
- [x] Run targeted tests, typecheck, lint, and self-review attachment exceptions, cancellation races and mobile port transfer order.

### Task 5: Canonical WSL Pool Identity and Deploy-Lock Acquire Deadline

**Files:**

- Modify: `packages/server/src/remote/wsl-backend.ts`
- Modify: `packages/server/src/remote/remoteDeployLock.ts`
- Modify: `packages/server/src/remote/deploy.ts`
- Create: `packages/desktop/src/main/desktopWslTargetResolver.ts`
- Modify: `packages/desktop/src/main/desktopRemoteSessions.ts`
- Test: `packages/desktop/test/desktopRemoteSessions.test.ts`
- Test: `packages/desktop/test/desktopWslTargetResolver.test.ts`
- Test: `packages/server/test/remoteDeployLock.test.ts`
- Test: `packages/server/test/wslBackend.test.ts`

- [x] Write a default/explicit equivalent-target concurrent connection test, asserting RED is resolver not called and two WSL Hosts spawned.
- [x] Write a deadline test where the lock acquire marker never appears, asserting RED is the Promise not settling.
- [x] Implement an injectable canonical WSL resolver; enter the pool only after the resolved target, and re-check teardown after awaits.
- [x] WSL resolver returns the list canonical distro and the `id -un` actual user; failure Promises are not memoized.
- [x] acquire deadline defaults to 120 seconds and is passed through from DeployOptions; timeout only destroys the waiter owned stream.
- [x] Run targeted tests, typecheck, lint, re-review platform/lifecycle.
- [x] Real WSL briefly returned `CreateVm/HCS/0x800705aa`; after the environment recovered, re-verified default/explicit both resolve to `Ubuntu/dev`.
- [x] Commit and push.

## 2026-07-21 Runtime Evidence

- Environment: Windows + WSL2 Ubuntu, Desktop version `3.4.0`, remote server `3.4.0`.
- Cleaned up the historical orphan baseline: old `forge-server` PID `1160` (running about 7 hours) was precisely terminated, then confirmed no server process remained.
- First connection: session `ee2d9a74-a9f0-4ef5-a019-bf9c811aca41` succeeded; WSL `forge-server` PID `1156`, Windows pooled Host PID `15120`, launcher PID `24620`.
- Fast reconnect: `1.6ms` after closing the old session, a reconnect to the same workspace was initiated, succeeding in `77.1ms` with session `d4a7de35-f4db-45c8-994f-e23efa23a506`; WSL server still PID `1156`, no second server started.
- Whole-window close: after closing the only window via CDP, without waiting for the 60-second TTL, Electron main PID `25820` and WSL server PID `1156` both disappeared within 4 seconds.
- deploy lock closed out normally: `~/.spark/.deploy.lock` absent after connect and reconnect; no lock-holder residue observed.
- canonical identity: running `WSLBackend.resolveIdentity()` directly gives `Ubuntu/dev`; concurrent resolution of the default target and
  the explicit `{ distro: "ubuntu", user: "dev" }` both return `{ distro: "Ubuntu", user: "dev" }`, `equal=true`.

## Task 6: Idempotent Release of Pending WSL Owners

- [x] Two logical connections share one Host, one stuck in acquire and cancelled by requestId; RED caught `attach-error:idle-timeout` wrongful destruction.
- [x] A pending owner's cancel/acquire error/connect error/attach error all go through idempotent release.
- [x] Targeted tests, typecheck, lint, self-review, commit and push.

## Task 7: WSL spawn lifecycle gate

- [x] After pre-warming the resolved identity, make availability discovery pending; restore discovery after dispose completes; RED proved the old logic would still spawn.
- [x] `exec()` re-checks disposed before the final synchronous spawn, ensuring no new child is registered after the barrier.
- [x] Targeted tests, typecheck, lint, self-review, commit and push.

## Task 8: Abandoned WSL Acquire Generation Compensation Release

- [x] timeout/cancel tests assert an immediate same-generation Release is sent; a late success ACK compensates again and never attaches, RED observed first.
- [x] pending connect saves context/generation, closing out local abandonment paths with the idempotent helper; an unmatched success ACK performs safe compensation.
- [x] pending Host reject uniformly reuses the owner release helper.
- [x] Targeted tests, typecheck, lint, self-review, commit and push.

## Task 9: Manifest Deadline and GLM SHA Identity Merged from the Target Branch

- [x] Confirmed the current branch lacks the complete `manifestRequestTimeoutMs` pass-through and the GLM artifact SHA decision chain.
- [x] Merged the latest `origin/main`, keeping the deploy-lock acquire/release deadline and in-lock recheck.
- [x] A single deploy pins a fresh manifest, passing the same SHA snapshot through to GLM decisions and the release cache.
- [x] Ran manifest timeout, same-version different-SHA, deploy lock targeted regressions.
- [x] Ran typecheck, lint, diff check, and cross-checked `origin/main` remote deployment capability in reverse.
- [x] Independent code review found no Critical/High/Medium; committed and pushed.
