# When concurrent navigations enter the same remote project, the shared session is destroyed early

Status: ready-for-human

Diagnostic baseline `5127628d4b` (data-sync integration branch). Environment: macOS Apple Silicon, local Docker remote runner (`harness/remote/run-local-docker.mjs`), linux/arm64 container, test remote package. Method: run the unmodified baseline first, then add temporary diagnostic logs in the renderer and optionally widen the race window; everything was reverted after diagnosis. The raw run artifacts were not kept, and the logs below are excerpts.

Conclusion: this is a product bug, caused by two defects stacked together. Clicking "New task" right after saving a remote project triggers it, and both user actions and E2E cases hit it. Defect 1 is a design defect, and the approach needs confirmation before the fix (option a is suggested). The data-sync MR does not include this fix ([data-sync spec](../../remote/data-sync.md)).

## 1. Symptom

After a remote project is saved, `remote-projects.connectHost` is called twice within 300-500ms. The renderer attachment of the first connection is disposed a few milliseconds after ready (`remote-session-disposed, connections=0`). In the end no remote tab exists, `waitForRemoteTab` times out, and the error is as follows:

```
E2E_DSYNC_04_SKILL_PUSH: remote tab identity/session 没有收敛，latest={"activeWorkspaceIdentity":null,...,"remoteSessionId":null,...}
```

## 2. Reproduction rate

| Run                                              | Condition                 | Result                                                                |
| ------------------------------------------------- | -------------------- | ------------------------------------------------------------------- |
| SSH P0 connection (baseline)                               | Single runner            | 7/7 PASS                                                            |
| DSYNC-04 (baseline)                                  | Concurrent with another runner | 4/4 PASS                                                            |
| DSYNC-07+08 same batch (baseline)                          | Single runner, 2 specs    | 4/4 PASS(8 spec runs)                                          |
| DSYNC-07+08+04 same batch (instrumented, no delay)               | Single runner, 3 specs    | 2/2 PASS                                                            |
| SSH P0 (instrumented, no delay)                            | Concurrent with another runner | 2/2 PASS(1 of them hit the race but self-healed by luck)                             |
| DSYNC-04 (instrumented)                                  | Concurrent with another runner | **FAIL**。The failure happened before bind, the delay switch had no effect, a natural reproduction    |
| 3 concurrent runners under load (P0×2, DSYNC-04×2, 07+08×1) | High machine load           | **1/5 FAIL**(DSYNC-07, same mechanism as the previous row)                          |
| SSH P0 (instrumented, 1000ms delay after bind)                | Window widened artificially         | Stably reproduces the "destroyed after reuse" variant; the case still PASSes (assertion gap, see 5.3) |

- Across all runs (30+ spec runs), **every** run had two connectHost calls. A failure happens only when the two navigations overlap in time.
- The overlap probability rises with machine load. Under high load the first sync of provider provisioning grows from about 140ms to 500-960ms (see evidence 3.2), and the race window widens with it. The agents of the various worktrees running runners at the same time are exactly this kind of high load.
- With a single runner and no concurrency, the natural failure rate is below 1/20. Under high machine load it is about 1/5-1/3.

## 3. Evidence

### 3.1 Who initiated the second connectHost

Both enter `startNewTaskFromActiveWorkspace` (source is `"sidebar new task"` in both logs), with `navigationSequence` 1 and 2:

```
03:19:54.670 [renderer] [DIAG] {"at":"ProjectCreation.saved->onCreateTask","projectId":"3bc2334f-..."}
03:19:54.670 [renderer] [DIAG] {"at":"startNewTask","source":"sidebar new task","sequence":1,...}   ← A：保存后自动选中项目
03:19:55.054 [renderer] [DIAG] {"at":"startNewTask","source":"sidebar new task","sequence":2,...}   ← B：用例点击 virtual-project-create-task
```

- A: `packages/ui/src/project-sidebar/ProjectCreation.tsx:172`. `saved()` calls `onCreateTask({projectId, hostId})` after the project is saved, i.e. "switch the draft to the new project after creation".
- B: `packages/desktop/test/e2e/helpers/ssh-remote-p0.ts:729`. `selectSSHRemoteDirectory` clicks `virtual-project-create-task` once more after the new project row appears.
- When B starts it runs `++navigationSequence` (`packages/ui/src/root/useRootWorkspaceActions.ts:215`, `:224`), after which A's `isCurrent()` always returns false.

### 3.2 Natural failure timeline (two independent reproductions, same shape)

```
03:19:54.733 [forge-host] remote-projects.connectHost OK                      ← A
03:19:54.734 [forge-host] connecting window-scoped remote source, requestId=6cb12fa7…
03:19:54.825 [forge-host] window Host topology, reason=remote-connected, logicalSessions=1
03:19:55.119 [forge-host] remote-projects.connectHost OK                      ← B（与 A 相隔 386ms）
03:19:55.121 [renderer] [DIAG] {"at":"attach.findSession",...,"existing":null}
03:19:55.123 [forge-host] connecting window-scoped remote source, requestId=806bbcce…
03:19:55.158 [error] [main] [connect-remote] caught error: {"message":"远程 workspace route 尚无可用 renderer attachment，sessionId=[redacted]",...}
03:19:55.162 [renderer] [DIAG] {"at":"startNewTask.catch","sequence":2,"current":true,"error":"Error: 远程 workspace route 尚无可用 renderer attachment…"}
03:19:55.326 [main] [provider-provisioning] Environment sync completed {...,"durationMs":501.09}
03:19:55.334 [main] [window-host-remote] renderer attachment ready, sessionId=cb16a52d…, reason=connect
03:19:55.338 [renderer] [DIAG] {"at":"attach.connected","sessionId":"cb16a52d…","reused":false,"current":false}
03:19:55.339 [renderer] [DIAG] {"at":"attach.catch",...,"willCancel":true,"current":false,"error":"Error: project.navigation-cancelled"}
03:19:55.339 [renderer] [DIAG] {"at":"cancelRemoteProject","sessionId":"cb16a52d…"}
03:19:55.340 [forge-host] window Host topology, reason=remote-session-disposed, connections=0, logicalSessions=0
```

Second reproduction under load: the two connectHost calls are 510ms apart, provisioning takes 784ms, B likewise reports "尚无可用 renderer attachment" (no usable renderer attachment yet), and A likewise cancels and disposes immediately after ready.

### 3.3 Another variant after widening the window (B reuses A's session, then A destroys it)

```
03:14:16.120 [renderer] [DIAG] {"at":"select.bound","sessionId":"f30e0f64…"}                    ← A 已 bind，正在等待
03:14:16.245 [renderer] [DIAG] {"at":"startNewTask","sequence":2}                              ← B
03:14:16.263 [renderer] [DIAG] {"at":"attach.findSession",...,"existing":"f30e0f64…"}            ← B 复用 A 的 session
03:14:17.124 [renderer] [DIAG] {"at":"attach.catch","sessionId":"f30e0f64…","existing":null,"willCancel":true,"error":"…navigation-cancelled"}
03:14:17.126 [forge-host] window Host topology, reason=remote-session-disposed, connections=0  ← A 销毁了 B 正在用的 session
03:14:17.275 [renderer] [DIAG] {"at":"select.addTab","sessionId":"f30e0f64…"}                    ← B 把 tab 挂到一个已死的 session
03:14:17.331 [renderer] [DIAG] {"at":"attach.catch",...,"error":"Error: project.workspace-identity-mismatch"}
```

The baseline also had one natural case of "B arrives while A is binding". In that case B's `findSession` landed right after A unregistered, so B reconnected and succeeded. It succeeded only because of lucky timing; the code does not guarantee that result.

## 4. Event sequence diagram (natural failure shape)

```
Renderer A (seq=1, ProjectCreation.saved)     Renderer B (seq=2, 点击 create-task)     Main desktopRemoteSessions        Host
──────────────────────────────────────────    ────────────────────────────────────    ──────────────────────────        ─────
prepareSession → connectHost
findSession(identity) = ∅
connect(target) ─────────────────────────────────────────────────────────────────────▶ pending(reqA) ─────────────▶ connectSource
                                                                                                                       logical session S
                                                                                       descriptor(S) ◀──────────── remote-connected
                                                                                       route(S) 建立
                                                                                       等 provisioning.initialSync
                                                                                       (140ms～960ms，负载越高越长)
                                              ++navigationSequence   ← A 从此 isCurrent()=false
                                              prepareSession → connectHost
                                              findSession(identity) = ∅（S 尚未 bind）
                                              connect(target) ──────────────────────▶ pending(reqB) ─────────────▶ join 同 target
                                                                                       descriptor(S) ◀──────────── 复用 S
                                                                                       existingRoute(S) 命中
                                                                                       waitForJoinedRouteReady:
                                                                                         无 pendingRendererAttachment
                                                                                         无 rendererAttachmentId
                                              ✖ 立即 reject「尚无可用         ◀────── ✖ 缺陷 2
                                                renderer attachment」
                                                                                       initialSync 完成
                                                                                       attachRendererPort → ready
connect 返回 S ◀──────────────────────────────────────────────────────────────────── resolve(reqA)
assertCurrent() ✖ navigation-cancelled
!existing → cancel(S) ── disposeRemoteSession ───────────────────────────────────────▶ ─────────────────────────────▶ dispose S（connections=0）
                                                                                                                  ✖ 缺陷 1
结果：A 被取消，B 失败，S 被销毁 → 没有远程 tab → waitForRemoteTab 超时
```

## 5. Root cause

**In one sentence**: the automatic navigation after saving the project and the following "New task" navigation enter the same remote project concurrently. The Host makes both connects join the same logical session, but Main and Renderer both treat this shared session as "exclusive to one request". The result: a later join is rejected outright when the first attachment is not yet attached (defect 2), and the superseded navigation disposes the shared session as "created by this request" (defect 1).

### 5.1 Defect 1 (design defect, approach needs confirmation): the superseded navigation destroys the shared session

- `packages/ui/src/project-sidebar/remote-navigation.ts:62-77`: `existing = findSession(identity)`. If none is found it runs `connect`, and in `catch` it runs `if (!existing) await input.cancel(sessionId)`. The original intent of the comment was "only reclaim the attachment created by this request".
- But "created by this request" does not mean "exclusive":
  - The Host joins a connect to the same target into the same logical session. B's `connect` gets A's S (3.2).
  - After A finishes bind, S enters `useRemoteWorkspaceSessionStore` with its identity, and B's `findSession` can get it (3.3).
- After A is superseded by `navigationSequence` it goes through `handleCancelRemoteProject` (`packages/ui/src/root/useRemoteWorkspaceHistory.ts:1309`). This calls `platform.disposeRemoteSession` directly, and the Host-side `DisposeRemoteWorkspaceSession` (`packages/desktop/src/host/index.ts:3605`) tears down the attachment and the logical session together.
- "Who is using S" has no single source of truth: the navigation request, the Host join and the session store each decide on their own, and none keeps a count.

### 5.2 Defect 2 (bug): joining a route whose first attachment is not yet attached is rejected immediately

- `packages/desktop/src/main/desktopRemoteSessions.ts:572-581`: after a new route is created it first waits for `registration.initialSync` (provider provisioning), then calls `attachRendererPort(…, "connect")`. Before that, the route has neither `pendingRendererAttachment` nor `rendererAttachmentId`.
- The join branch at `:554` in the same file calls `waitForJoinedRouteReady` → `waitForRendererAttachmentReady` (`:399-410`). When both fields are empty it rejects directly: "远程 workspace route 尚无可用 renderer attachment" (the remote workspace route has no usable renderer attachment yet).
- That is, the state "the first attach is in progress" is not recorded on the route, and the joiner cannot see it. The `mobileOnly` branch (`:531-547`) and the `:958` path record this state with `providerProvisioningReady`, while the ordinary connect path (`:562-581`) does not.

### 5.3 Test side: it triggers the race, and the assertions still have a gap

- After saving, the case clicks create-task once more (`ssh-remote-p0.ts:729`), which equals a repeated user action. This is legitimate in itself, but it makes every remote case step into this race window.
- `waitForRemoteTab` only checks `remoteSessionId` and identity in the tab store, and does not check whether the session is still alive. In the variant of 3.3 the tab hangs on a destroyed session and the P0 case still PASSes, because the remote happens not to be used before it ends.

## 6. Related phenomenon: DSYNC-07+08 in the same batch fail at `virtual-project-add`

- **Not reproduced**: in 7 same-batch runs (4×07+08, 2×07+08+04, 1×high-load 07+08), none failed at `virtual-project-add`. The original failure artifacts of 08 are gone.
- **Runner fact**: `harness/remote/remote-wdio-env.mjs:111` forces `SPARK_E2E_MAX_INSTANCES=1`, so the "two workers" actually run 0-0 and 0-1 **serially** in the same batch. They share one container and one run-level `SPARK_HOME` (the staggered capturedAt in `workers.ndjson` proves they are serial). There is no case of two Electron instances competing in parallel.
- **Relation to item 2**: `virtual-project-add` is the first step of `openRemoteProjectSelection` (`ssh-remote-p0.ts:289-304`), and happens before any connectHost. The race of item 2 happens after the project is saved. By phase, the two are **not the same root cause**. A DSYNC-07 failure did occur in the high-load same-batch run, but the error was item 2's "remote tab … did not converge", not `virtual-project-add`.
- **Guess (unverified)**: at that time the runners of several worktrees ran at once, the load was high, and the sidebar `virtual-project-add` did not become clickable within the 10s `waitForClickable`. When it happens again, keep `failures/<cid>/…/video.webm` and the desktop log before judging. After item 2 is fixed, the part of the same-batch failures that belongs to item 2 will disappear.

## 7. Suggested fix (find the single source of truth, no timeouts or retries)

1. **Main: make "the first attachment is being attached" the single fact on the route** (fixes defect 2, a bug fix)
   - When the route is created, set `registration.initialSync.then(() => attachRendererPort(win, route, "connect"))` as `route.initialAttachment` (or reuse the existing `providerProvisioningReady` field).
   - Change the check order of `waitForRendererAttachmentReady` to: pending → existing attachment → `initialAttachment`. Reject only when none of the three exists.
   - What the joiner waits on is the first connection's own promise, and when the first connection fails the joiner fails with it. No new timer is added.
   - File: `packages/desktop/src/main/desktopRemoteSessions.ts` (`handleDescriptor` about :514-610, `waitForRendererAttachmentReady` :399, `waitForJoinedRouteReady` :420).

2. **Ownership of the shared session: one owner keeps a usage count, and navigation cancel releases only its own share** (fixes defect 1, a design defect, approach needs confirmation first)
   - Current state: both the Host join and the renderer `findSession` let several navigations share S, but the dispose decision is based on the single request's `existing`.
   - Suggested single source of truth, pick one of two:
     - a. Main route keeps a claim count: +1 on every connect (new or join), −1 on release sent by the renderer for a navigation cancel, and only when it reaches zero and no tab is bound does it send `DisposeRemoteWorkspaceSession` to the Host.
     - b. The Renderer's `useRemoteWorkspaceSessionStore` keeps a lease: acquire when `findSession` and `connect` return, change the catch of `attachRemoteProjectWorkspace` to release; `handleCancelRemoteProject` disposes only when the lease is 0 and no tab references it.
   - I prefer a: the join happens in Main/Host, the renderer cannot see the Host join, and only Main can see both sources, "new" and "join".
   - Files: `packages/desktop/src/main/desktopRemoteSessions.ts`, `packages/ui/src/project-sidebar/remote-navigation.ts`, `packages/ui/src/root/useRemoteWorkspaceHistory.ts` (`handleCancelRemoteProject`), and possibly `packages/ui/src/Root.tsx:771` (`openPreparedRemoteProjectWorkspace`).
   - Optional reduction: if a new-task request for the same `{hostId, projectId}` already has one in progress, the new request reuses it (single-flight) and no longer increments `navigationSequence` (`useRootWorkspaceActions.ts:212`). This only removes the "click again after saving" trigger and cannot replace item 2: quickly switching between different projects on the same device still shares a Host session.

3. **Tests** (write the tests before the fix)
   - Unit test: in `desktopRemoteSessions`, "join while first-connection provisioning is not finished" should wait for the first connection to be ready, not reject immediately; after a navigation cancel releases its claim, a session that is still joined is not disposed.
   - E2E: add a case that clicks create-task immediately during the first connection after saving a remote project, requiring the remote tab to converge and the session to stay alive. Also strengthen `waitForRemoteTab` to check that the session exists in `useRemoteWorkspaceSessionStore` (or logicalSessions ≥ 1 in the Host topology), so a tab hanging on a dead session is not judged as passing.
   - After the fix, the second click in `selectSSHRemoteDirectory` can stay, since it covers exactly the user's repeated action.
