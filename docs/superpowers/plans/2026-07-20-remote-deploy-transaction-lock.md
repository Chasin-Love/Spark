# Remote Deploy Transaction Lock Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serialize cross-Host/cross-process remote deploys within the same install root, and eliminate interleaving between directory uploads' fixed archives and final directory replacement.

**Architecture:** A new remote lock-holder manages `${REMOTE_BASE}/.deploy.lock` with a remote atomic `mkdir`, a UUID owner, a 30-second heartbeat, and a 600-second stale takeover; `deployServer` re-runs the deploy decision inside the lock and completes all component installation. LocalUpload, RemoteDownload, and dev-mode directory installs each use owner-unique archive/extract staging, and on failure only clean up their own paths.

**2026-07-23 SSH exception:** The desktop currently has a single window, and the same window and SSH target reuse shared SSH host readiness; given the product premise that multiple clients deploying to the same SSH install root are not considered, and that old remote commands after a disconnect may briefly overlap with a reconnect, desktop `InitRemoteSshHost` shared-host calls declare caller-side serialization and skip the remote lock-holder. Dedicated SSH runtime, WSL, Docker, and calls that do not explicitly declare caller-side serialization keep using the remote lock defined in this plan.

**Tech Stack:** TypeScript、Vitest、POSIX shell、`IRemoteBackend` stdio。

## Global Constraints

- Except for the desktop shared SSH host explicitly declaring caller-side serialization, the lock covers the full `deployServer` transaction and cannot shrink to a single asset installer.
- The workspace/distro/user install root stays `~/.spark/server`; `wsl --terminate` is not called.
- The owner token must be unpredictable; release and stale takeover use no broad globs.
- Keep POSIX backend compatibility for WSL, Docker, and SSH calls that still use the lock; do not rely on `flock`, GNU `mv -T`, or the system tar.
- Run targeted tests, `pnpm typecheck`, and `pnpm lint` before finishing.

---

### Task 1: Remote deploy lock-holder

**Files:**
- Create: `packages/server/src/remote/remoteDeployLock.ts`
- Test: `packages/server/test/remoteDeployLock.test.ts`

**Interfaces:**
- Produces: `acquireRemoteDeployLock(backend, options?): Promise<RemoteDeployLockHandle>`。
- Produces: `RemoteDeployLockHandle.release(): Promise<void>`; repeated release is idempotent.

- [x] **Step 1: Write failing tests**

  Test that the command contains the atomic `mkdir`, owner token, 30-second heartbeat, 600-second stale check, and owner-checked cleanup; with a controllable stdio backend, verify the Promise does not resolve before the acquired marker, resolves after it, and release writes the owner token then waits for close.

- [x] **Step 2: Run the tests and confirm RED**

  Run: `pnpm vitest run packages/server/test/remoteDeployLock.test.ts`

  Expected: FAIL, the module or `acquireRemoteDeployLock` does not exist.

- [x] **Step 3: Implement the minimal lock-holder**

  ```ts
  export interface RemoteDeployLockHandle {
    ownerToken: string;
    release(): Promise<void>;
  }

  export async function acquireRemoteDeployLock(
    backend: IRemoteBackend,
    options?: { lockDir?: string; ownerToken?: string },
  ): Promise<RemoteDeployLockHandle>;
  ```

  stdout resolves only after seeing `zcode-deploy-lock-acquired:<owner>`; an early stream close rejects. release writes
  `zcode-deploy-lock-release:<owner>\n`, ends stdin, then waits for the lock-holder to close.

- [x] **Step 4: Run the tests and confirm GREEN**

  Run: `pnpm vitest run packages/server/test/remoteDeployLock.test.ts`

  Expected: PASS。

### Task 2: Deploy transaction and in-lock version recheck

**Files:**
- Modify: `packages/server/src/remote/deploy.ts`
- Test: `packages/server/test/remoteDeploy.test.ts`

**Interfaces:**
- Consumes: `acquireRemoteDeployLock()`。
- Produces: `deployServer()` calls `checkServerDeployDecision()` after acquiring the lock, and releases at every success/failure exit.

- [x] **Step 1: Write failing tests**

  Inject a controllable lock backend: the first deploy decision says deploy is needed, and while waiting for the lock another owner is simulated to have finished; the second decision after acquiring the lock says versions match, asserting no upload happened and the lock was released. Then make the installer fail and assert the exception path still releases the lock.

- [x] **Step 2: Run the tests and confirm RED**

  Run: `pnpm vitest run packages/server/test/remoteDeploy.test.ts`

  Expected: FAIL, the deploy decision currently runs only once, or there is no lock-holder command.

- [x] **Step 3: Wire in the full transaction**

  `deployServer()` computes `serverDeployDecision` only after acquiring the lock; `options.force` keeps its forced-deploy semantics, ordinary waiters enter the skip/repair path based on the in-lock recheck result; `finally` releases unconditionally.

- [x] **Step 4: Run the tests and confirm GREEN**

  Run: `pnpm vitest run packages/server/test/remoteDeploy.test.ts`

  Expected: PASS。

### Task 3: Owner-unique directory staging and cleanup

**Files:**
- Modify: `packages/server/src/remote/remoteAssetInstaller.ts`
- Modify: `packages/server/src/remote/zcodeAgentDevDeploy.ts`
- Test: `packages/server/test/remoteAssetInstaller.test.ts`
- Test: `packages/server/test/remoteDeploy.test.ts`

**Interfaces:**
- Consumes: the deploy-root transaction lock guarantees serialized final directory replacement.
- Produces: a unique `remoteArchivePath`, `extractRoot`, and `stagingDir` per directory deploy; failure cleanup only references these owner paths.

- [x] **Step 1: Write failing tests**

  Call LocalUpload `installDirectory()` twice concurrently and assert the two remote tar/extract paths differ; assert the command contains the owner cleanup trap. Dev-mode directory upload asserts the fixed `packages.tar.gz` is no longer used; RemoteDownload asserts unique staging only executes inside the transaction lock.

- [x] **Step 2: Run the tests and confirm RED**

  Run: `pnpm vitest run packages/server/test/remoteAssetInstaller.test.ts packages/server/test/remoteDeploy.test.ts`

  Expected: FAIL, LocalUpload and dev mode still reuse the fixed tar.

- [x] **Step 3: Implement directory staging and failure cleanup**

  LocalUpload first uploads to `${remoteDir}.tar.gz-<owner>`, extracts to `${remoteDir}.extract-<owner>`, and moves the basename
  directory inside it to the final location; the shell trap and upload-failure catch only clean up these two paths. Dev mode follows the same owner rules;
  RemoteDownload keeps its existing unique staging, adding an explicit transaction-lock comment and a failure cleanup trap.

- [x] **Step 4: Fully verify and commit**

  Run:

  ```powershell
  pnpm vitest run packages/server/test/remoteDeployLock.test.ts packages/server/test/remoteAssetInstaller.test.ts packages/server/test/remoteDeploy.test.ts
  pnpm typecheck
  pnpm lint
  ```

  Expected: exit code 0; then commit `fix(remote): serialize remote asset deployment` and push the current branch.
