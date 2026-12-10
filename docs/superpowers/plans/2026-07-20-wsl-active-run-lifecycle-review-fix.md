# WSL Active Run Lifecycle Review Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the window-scoped WSL Host Pool mistaking a `sendPrompt` ACK for run completion, and make workspace release synchronously reclaim the Host side's task metadata and dynamic event subscriptions.

**Architecture:** `IZCodeTaskService` exposes a task-ready dynamic event driven by `ZCodeTaskIndexSyncer.onSessionReadyEvent`; the Host uses workspace/task as the only active-run source of truth, ending the count on ready or startup failure, and the Host total is aggregated by that tracker. After the workspace runtime is released successfully, the Host synchronously deletes that workspace's task meta, ready listeners, and dynamic event subscriptions, which can be re-established on re-attach.

**Tech Stack:** TypeScript、Vitest、Electron UtilityProcess、`@spark/rpc` dynamic event、Spark task index syncer。

## Global Constraints

- First update and follow the Active Run authority boundaries in `docs/superpowers/specs/2026-07-20-window-scoped-wsl-host-pooling-design.md`.
- Workspace identity uniformly uses `resolveWorkspaceKey({ workspaceIdentity, workspacePath })`; file execution still uses `workspacePath`.
- Desktop keeps using `desktop-continuous`; this change does not touch mobile's `web-remote-replayable` snapshot/gap/queue semantics.
- Fix reasons and key timing comments are written in Chinese.
- Run `pnpm typecheck`, `pnpm lint`, and the affected unit tests before finishing.

---

### Task 1: Expose the authoritative task-ready event

**Files:**
- Modify: `packages/services/src/session/zcodeTaskService.ts`
- Modify: `packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts`
- Test: `packages/services/test/zcodeLegacyTaskCompatTaskIndex.test.ts`

**Interfaces:**
- Consumes: `ZCodeTaskIndexSyncer.onSessionReadyEvent`; the event reasons are `prompt_completed | prompt_failed`.
- Produces: `ZCodeTaskReadyOutcome` and `IZCodeTaskService.onDynamicTaskReady(taskId): Event<ZCodeTaskReadyOutcome>`.

- [x] **Step 1: Write failing tests**

  In the adapter test, subscribe to `service.onDynamicTaskReady(taskId)`, inject `prompt_completed`, `prompt_failed`, and another task's ready event, and assert only the target task's two events arrive.

- [x] **Step 2: Verify the tests fail first**

  Run: `pnpm vitest run packages/services/test/zcodeLegacyTaskCompatTaskIndex.test.ts`

  Expected: FAIL, saying `onDynamicTaskReady` does not exist.

- [x] **Step 3: Implement the minimal interface and adapter mapping**

  ```ts
  export interface SparkTaskReadyOutcome {
    taskId: string;
    reason: "prompt_completed" | "prompt_failed";
  }

  onDynamicTaskReady(taskId: string): Event<SparkTaskReadyOutcome> {
    return Event.filter(
      Event.map(taskIndexSyncer.onSessionReadyEvent, (event) => ({
        taskId: event.target.taskId,
        reason: event.reason,
      })),
      (event) => event.taskId === taskId,
    );
  }
  ```

- [x] **Step 4: Verify the service tests pass**

  Run: `pnpm vitest run packages/services/test/zcodeLegacyTaskCompatTaskIndex.test.ts`

  Expected: PASS。

### Task 2: Drive the single active-run tracker by ready

**Files:**
- Modify: `packages/desktop/src/host/hostWorkspaceTaskTracker.ts`
- Modify: `packages/desktop/src/host/index.ts`
- Test: `packages/desktop/test/hostWorkspaceTaskTracker.test.ts`

**Interfaces:**
- Consumes: `onDynamicTaskReady(taskId)` and the `workspacePath/workspaceIdentity` in task meta.
- Produces: `begin(taskId, context)`, `finish(taskId, context)`, `getRunningTaskCount(context)`, `getTotalRunningTaskCount()`, `clearWorkspace(context)`; repeated begin for the same workspace/task is idempotent.

- [x] **Step 1: Write failing tests for ACK-before-ready, duplicate begin, cross-workspace aggregation, and clear**

  Test that after begin without finish (simulating only an ACK received) the workspace count stays 1; then simulate ready to drop it to 0. Also assert duplicate begin of the same task does not increment, two workspaces aggregate totals correctly, and clear only removes the target workspace.

- [x] **Step 2: Verify the tracker tests fail first**

  Run: `pnpm vitest run packages/desktop/test/hostWorkspaceTaskTracker.test.ts`

  Expected: FAIL, saying the new signatures or aggregation API do not exist.

- [x] **Step 3: Implement the task-keyed tracker and wire it into the Host**

  Set up the ready listener and begin before `sendPrompt`; an ACK does not end the count, only ready or a `sendPrompt` reject finishes. Delete the standalone `runningPromptCount`; `AgentRunningTaskCountChanged` is derived from `tracker.getTotalRunningTaskCount()`.

  ```text
  sendPrompt start -> subscribe ready -> begin(workspace, task) -> remote ACK
                                  |                         |
                                  |                         +-- stay active
                                  +-> prompt_completed/failed -> finish -> Main may release the workspace
  ```

- [x] **Step 4: Verify the tracker and Host typecheck pass**

  Run: `pnpm vitest run packages/desktop/test/hostWorkspaceTaskTracker.test.ts`

  Expected: PASS。

### Task 3: workspace release cleans up Host proxy state

**Files:**
- Create: `packages/desktop/src/host/hostRemoteWorkspaceProxyState.ts`
- Modify: `packages/desktop/src/host/index.ts`
- Test: `packages/desktop/test/hostRemoteWorkspaceProxyState.test.ts`

**Interfaces:**
- Consumes: the success result of `releaseWorkspacePreparation(context)` and `resolveWorkspaceKey(context)`.
- Produces: a workspace-keyed subscription disposable map, plus the behavior of cleaning up task meta, ready subscription, tracker entry, and the dynamic workspace subscription after release.

- [x] **Step 1: Write failing tests for release and re-attach**

  Extract a unit-testable workspace proxy-state registry; register task meta, a workspace subscription, and an active ready listener, then release and assert all three reference kinds are cleared, then re-subscribing the same workspace succeeds.

- [x] **Step 2: Verify the tests fail first**

  Run: `pnpm vitest run packages/desktop/test/hostRemoteWorkspaceProxyState.test.ts`

  Expected: FAIL, saying the registry/clear API does not exist.

- [x] **Step 3: Implement release cleanup**

  Clean up only after the underlying `releaseWorkspacePreparation` succeeds; the subscription container changes from `Set` to `Map<workspaceKey, Disposable>`, with `dispose()` called before deletion during cleanup, avoiding listener accumulation over the shared Host lifetime.

- [x] **Step 4: Run the full verification**

  Run:

  ```powershell
  pnpm vitest run packages/desktop/test/hostWorkspaceTaskTracker.test.ts packages/desktop/test/hostRemoteWorkspaceProxyState.test.ts packages/services/test/zcodeLegacyTaskCompatTaskIndex.test.ts
  pnpm typecheck
  pnpm lint
  ```

  Expected: all exit code 0.

- [x] **Step 5: Commit**

  ```powershell
  git add docs/superpowers/plans/2026-07-20-wsl-active-run-lifecycle-review-fix.md packages/services/src/session/zcodeTaskService.ts packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts packages/services/test/zcodeLegacyTaskCompatTaskIndex.test.ts packages/desktop/src/host/hostWorkspaceTaskTracker.ts packages/desktop/src/host/hostRemoteWorkspaceProxyState.ts packages/desktop/src/host/index.ts packages/desktop/test/hostWorkspaceTaskTracker.test.ts packages/desktop/test/hostRemoteWorkspaceProxyState.test.ts
  git commit -m "fix(remote): track WSL active runs until ready"
  ```
