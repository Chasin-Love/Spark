# Main Active Runtime Snapshot Implementation Plan

> Status (2026-07-15): historical legacy UI implementation plan. `isMainActive` still exists in the task compatibility layer,
> but the V4 conversation main path determines foreground work from the snapshot phase, active works, and rows/control projection;
> The `useTaskRestore`, task-stream handler, and old E2E paths below are not the current implementation entry points.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Converge `isMainActive` from a local ad-hoc UI guess into an ephemeral projection synced from the runtime snapshot / live monitor, ensuring that when main is idle + background is running, no bottom fake loading is shown, ordinary messages do not enter the queue, queued prompts drain normally, and restore / reconnect does not misjudge a main turn that is still running.

**Architecture:** `mainActive` is an ephemeral field of `ZCodeSessionRuntimeSnapshot.runtime`, projected from the agent runtime active turn; the UI syncs it uniformly to `TaskUiState.isMainActive` via `applyTaskSnapshotEphemeralRuntimeState()` and the live stream/background monitor. The existing `runtime.status`, `activeInputId`, and `activeTurnKind` state flows stay unchanged; `isMainActive` is read by only three consumer points: main loading display, ordinary-send queue decision, and queued prompt drain decision.

**Tech Stack:** TypeScript、Zod protocol schema、Zustand store、Vitest、WDIO conversation-session E2E、pnpm workspace。

## Global Constraints

- Do not auto-commit; after implementation and verification pass, keep the working-tree changes waiting for user confirmation.
- Do not write `runtime.activeTurnId` into `activeInputId`; the two have different semantics.
- Do not change the existing `runtime.status` / `displayedStatus` / `activeInputId` main state flows.
- Do not let background-only events set `isMainActive` to `true`.
- Snapshot sync must respect the existing stale / terminal freshness checks; an old snapshot must not roll `isMainActive` back to a wrong state.
- Each phase must first add its corresponding unit tests and have them pass before entering the next phase.
- Finally, targeted E2E must run to verify the three user-visible paths: foreground, background-only, and queue/drain.

---

## Scope And Non-Goals

### In Scope

- Add `mainActive` to the protocol/runtime snapshot surface.
- The mapper/projection layer generates `mainActive` from the runtime active turn.
- UI snapshot restore / snapshot sync syncs `mainActive`.
- The background monitor / foreground live stream events continue to maintain `isMainActive`.
- Add unit tests and targeted E2E.

### Out Of Scope

- Do not change background task control, TaskStop, the subagent runtime registry, or Bash auto-background behavior.
- Do not adjust provider-visible content.
- Do not refactor the overall ChatView status system.
- Do not add new persistent DB fields; `mainActive` is a runtime ephemeral snapshot, not task-index persistent state.

---

## Current Files And Responsibilities

- `packages/shared/src/zcode-protocol/index.ts`
  - Defines the Zod schema for the session runtime snapshot.
  - Add `runtime.mainActive?: boolean`.

- `packages/shared/src/zcode-task-types.ts`
  - Defines the snapshot TypeScript interface consumed on the UI/service side.
  - Add `ZCodeSessionRuntimeSnapshot.mainActive?: boolean`.

- `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`
  - Converts the agent runtime projection / active turn into a Spark protocol snapshot.
  - Responsible for setting `mainActive: Boolean(input.activeTurn)`.

- `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`
  - Covers the session mapper's generation of `mainActive`.

- `packages/ui/src/hooks/taskSnapshotRuntimeStateSync.ts`
  - The UI uniformly restores runtime ephemeral state.
  - Adds the sync of `runtime.mainActive` to `TaskUiState.isMainActive`.

- `packages/ui/src/hooks/taskStreamEventSnapshotSync.ts`
  - The alignment entry that pulls a snapshot after a live event.
  - Applies `mainActive` only on the accepted snapshot path; it must not bypass the existing stale check.

- `packages/ui/src/hooks/useTaskRestore.ts`
  - Reads a fresh snapshot and calls `applyTaskSnapshotEphemeralRuntimeState()` when switching/restoring a task.
  - Confirms the restore path restores `isMainActive` through the new field.

- `packages/ui/src/store/zcodeSessionStoreTaskSlice.ts`
  - Existing cleanup logic with `setTaskMainActive()` and `setTaskRuntimeState(non-running)`.
  - Adjust only minimally when necessary; avoid adding duplicate cleanup paths.

- `packages/ui/src/hooks/taskStreamEventHandlers.ts`
  - foreground live stream event handler。
  - Keep main activity events setting `isMainActive=true`; do not let background child tool events set true.

- `packages/ui/src/lib/zcodeTaskRuntimeMonitor.ts`
  - inactive/background task event monitor。
  - Keep active task run started / main chunks setting true; terminal clears false via runtime non-running.

- `packages/ui/test/chatStatus.test.ts`
  - Covers mainActivity status derivation.

- `packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts`
  - Covers whether an ordinary send enters the queue.

- `packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts`
  - Covers queued prompt drain.

- `packages/ui/test/taskSnapshotRuntimeStateSync.test.ts`
  - Modify it if it already exists; create it if not.
  - Covers snapshot sync of `mainActive`.

- `packages/desktop/test/e2e/conversation-session/background/conversation-session-background.test.ts`
  - Targeted E2E covers foreground loading, background-only no fake loading, and direct send of ordinary messages while background is running.

---

## Phase 0: Baseline Audit And Red Test Plan

**Purpose:** Before changing the implementation, confirm the current consumers and gaps of `isMainActive`, and write the tests that must fail this round.

**Files:**
- Inspect: `packages/ui/src/store/zcodeSessionStoreTaskSlice.ts`
- Inspect: `packages/ui/src/hooks/taskSnapshotRuntimeStateSync.ts`
- Inspect: `packages/ui/src/hooks/taskStreamEventSnapshotSync.ts`
- Inspect: `packages/ui/src/hooks/useTaskRestore.ts`
- Inspect: `packages/ui/src/hooks/taskStreamEventHandlers.ts`
- Inspect: `packages/ui/src/lib/zcodeTaskRuntimeMonitor.ts`
- Inspect: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`
- Inspect: `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`

### Checklist

- [ ] Run current usage scan:

```bash
rg -n "isMainActive|setTaskMainActive|mainActive|activeTurnId|activeTurnKind" \
  packages/ui/src packages/ui/test packages/shared/src apps/spark-cli/packages/bootstrap
```

Expected:
- `isMainActive` appears only in store, explicit main-active writers, send/queue/drain/display consumers, and tests.
- No existing `mainActive` protocol field yet.

- [ ] Confirm current tests still pass before starting:

```bash
pnpm exec vitest run \
  packages/ui/test/chatStatus.test.ts \
  packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS before this plan starts changing snapshot behavior.

- [ ] Write down the RED expectations for Phase 1 and Phase 2:
  - Protocol snapshot from active turn should contain `runtime.mainActive === true`.
  - Protocol snapshot from idle runtime should contain `runtime.mainActive === false`.
  - UI snapshot sync should set `TaskUiState.isMainActive` from `runtime.mainActive`.
  - Accepted terminal runtime should leave `isMainActive === false`.

**Phase 0 Exit Criteria**

- [ ] Current baseline tests pass.
- [ ] No code has been changed except, if desired, local notes in this plan.
- [ ] Proceed to Phase 1 only after confirming the test targets and file paths.

---

## Phase 1: Add `runtime.mainActive` To Protocol Snapshot Surface

**Purpose:** Let the snapshot itself carry whether main is active, avoiding ad-hoc UI guesses from `activeTurnId`.

**Files:**
- Modify: `packages/shared/src/zcode-protocol/index.ts`
- Modify: `packages/shared/src/zcode-task-types.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`
- Test: `apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`

**Interfaces Produced:**

```ts
// packages/shared/src/zcode-task-types.ts
export interface SparkSessionRuntimeSnapshot {
  mainActive?: boolean;
}
```

```ts
// packages/shared/src/zcode-protocol/index.ts
mainActive: z.boolean().optional()
```

**Implementation Notes:**

- In the session mapper, compute:

```ts
const mainActive = Boolean(input.activeTurn);
```

- Include `mainActive` in the runtime snapshot object.
- Keep `activeTurnId` and `activeTurnKind` unchanged.
- Emit explicit `false` for idle snapshots when the mapper owns the runtime object. Keep schema optional for backward compatibility with older snapshots.

### Checklist

- [ ] Add RED protocol test for active turn snapshot.

Add a test near existing active turn snapshot tests in:
`apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts`

Test intent:

```ts
it("marks runtime mainActive while a session active turn exists", async () => {
  // Arrange fake app runtime with getActiveTurnInfo() returning a regular active turn.
  // Act buildSessionSnapshot(...).
  // Assert snapshot.runtime.mainActive === true.
  // Assert snapshot.runtime.activeTurnId is still the runtime turn id.
});
```

Expected RED before implementation:

```bash
pnpm --filter @spark/zcode-cli-bootstrap test -- zcode-protocol.test.ts -t "marks runtime mainActive"
```

If the package script differs locally, use:

```bash
pnpm exec vitest run apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts -t "marks runtime mainActive"
```

Expected: FAIL because `runtime.mainActive` is missing.

- [ ] Add RED protocol test for idle snapshot.

Test intent:

```ts
it("marks runtime mainActive false when no session active turn exists", async () => {
  // Arrange fake runtime getActiveTurnInfo() returns undefined.
  // Assert snapshot.runtime.mainActive === false.
  // Assert snapshot.runtime.activeTurnId is undefined.
});
```

- [ ] Implement schema/type changes.

Change:
- `packages/shared/src/zcode-protocol/index.ts`
- `packages/shared/src/zcode-task-types.ts`

- [ ] Implement mapper change.

Change:
- `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`

Add `mainActive` to the runtime snapshot object generated from active turn state.

- [ ] Run Phase 1 tests.

```bash
pnpm exec vitest run apps/spark-cli/packages/bootstrap/tests/zcode-protocol.test.ts -t "mainActive"
pnpm typecheck
```

Expected:
- New protocol tests pass.
- Typecheck passes.

**Phase 1 Exit Criteria**

- [ ] Active runtime snapshot has `mainActive: true`.
- [ ] Idle runtime snapshot has `mainActive: false`.
- [ ] `activeTurnId` is still not used as `activeInputId`.
- [ ] Phase 1 tests and `pnpm typecheck` pass before Phase 2.

---

## Phase 2: Sync `mainActive` From Accepted Snapshots Into UI Store

**Purpose:** Let restore / reconnect use the `mainActive` from the snapshot, applying it only on the accepted snapshot path to avoid stale snapshots rolling back state.

**Files:**
- Modify: `packages/ui/src/hooks/taskSnapshotRuntimeStateSync.ts`
- Modify: `packages/ui/src/hooks/taskStreamEventSnapshotSync.ts`
- Test: `packages/ui/test/taskSnapshotRuntimeStateSync.test.ts` or create it if missing
- Test: `packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts`

**Interfaces Consumed:**

```ts
runtime?: Pick<
  SparkSessionRuntimeSnapshot,
  | "activeTurnKind"
  | "mainActive"
  | "contextUsage"
  | "apiRetry"
  | "goalStats"
  | "goalVerifications"
  | "plan"
  | "todoGroups"
>
```

**Implementation Notes:**

- `applyTaskSnapshotEphemeralRuntimeState()` should apply `runtime.mainActive` only when the field is present:

```ts
if (runtime?.mainActive !== undefined) {
  store.setTaskMainActive(workspacePath, taskId, runtime.mainActive, workspaceIdentity);
}
```

- Do not infer `mainActive` from `activeTurnId` in UI.
- Do not write `activeTurnId` into `activeInputId`.
- `setTaskRuntimeState(non-running)` remains the terminal cleanup path and still clears `isMainActive=false`.
- In `syncTaskSnapshotAfterEvent()`, keep calling `applyTaskSnapshotEphemeralRuntimeState()` only after the existing freshness/stale decisions have accepted the snapshot for ephemeral sync.
- If a test exposes that stale terminal snapshots still apply ephemeral fields, adjust the call site by passing a filtered runtime object for stale terminal branches rather than adding ad hoc guards inside the store.

### Checklist

- [ ] Add RED test: snapshot runtime restores main active.

Create or update:
`packages/ui/test/taskSnapshotRuntimeStateSync.test.ts`

Test intent:

```ts
it("restores isMainActive from runtime.mainActive", () => {
  applyTaskSnapshotEphemeralRuntimeState({
    runtime: {
      mainActive: true,
      activeTurnKind: "regular",
    },
    workspacePath,
    taskId,
  });

  expect(getTaskUiState(workspaceState, taskId).isMainActive).toBe(true);
});
```

Expected RED:

```bash
pnpm exec vitest run packages/ui/test/taskSnapshotRuntimeStateSync.test.ts -t "restores isMainActive"
```

Expected: FAIL before implementation.

- [ ] Add RED test: snapshot runtime can clear main active.

Test intent:

```ts
it("clears isMainActive when accepted runtime.mainActive is false", () => {
  store.setTaskMainActive(workspacePath, taskId, true);
  applyTaskSnapshotEphemeralRuntimeState({
    runtime: { mainActive: false },
    workspacePath,
    taskId,
  });

  expect(getTaskUiState(workspaceState, taskId).isMainActive).toBe(false);
});
```

- [ ] Implement `mainActive` sync in `applyTaskSnapshotEphemeralRuntimeState()`.

- [ ] Run Phase 2 focused tests.

```bash
pnpm exec vitest run \
  packages/ui/test/taskSnapshotRuntimeStateSync.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS.

- [ ] Run regression tests for send/queue policy.

```bash
pnpm exec vitest run \
  packages/ui/test/chatStatus.test.ts \
  packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS.

**Phase 2 Exit Criteria**

- [ ] Restore path can set `isMainActive=true` from snapshot.
- [ ] Accepted snapshot can clear `isMainActive=false`.
- [ ] No UI code infers `mainActive` from `activeTurnId`.
- [ ] Focused UI tests pass before Phase 3.

---

## Phase 3: Align Live Event And Background Monitor Updates

**Purpose:** Ensure that after moving to the background, the monitor maintains `isMainActive` the same way it updates other runtime state, while background-only events do not pollute main active.

**Files:**
- Modify: `packages/ui/src/hooks/taskStreamEventHandlers.ts`
- Modify: `packages/ui/src/lib/zcodeTaskRuntimeMonitor.ts`
- Test: `packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts`
- Test: `packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts`

**Implementation Notes:**

- Keep setting `isMainActive=true` for main turn facts:
  - `task_run_started`
  - `goal_iteration_started`
  - running context compaction timeline
  - `agent_message_chunk`
  - `agent_thought_chunk`
  - background monitor `task_run_started` for inactive task
- Do not set `isMainActive=true` for background-only facts:
  - `background_bash_jobs_update`
  - mirrored child `tool_call` / `tool_call_update` from background subagent
  - background control UI updates
- Do not duplicate terminal cleanup; terminal/non-running remains centralized in `setTaskRuntimeState(non-running)`.

### Checklist

- [ ] Audit live writers.

```bash
rg -n "setTaskMainActive" packages/ui/src/hooks packages/ui/src/lib
```

Expected:
- Writers correspond to main turn start/chunk paths or queued prompt drain/direct send.
- No background-only update path writes `true`.

- [ ] Add or confirm test: background-only streaming does not queue normal prompt.

Existing target:
`packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts`

Expected assertion:

```ts
expect(
  shouldQueuePromptForMainActivity({
    currentStatus: "idle",
    runtimeState: { activeInputId: "background-run", status: "streaming" },
    isMainActive: false,
    stopRequested: false,
    queuedPromptCount: 0,
  }),
).toBe(false);
```

- [ ] Add or confirm test: main-active streaming still queues normal prompt.

Expected assertion:

```ts
expect(
  shouldQueuePromptForMainActivity({
    currentStatus: "idle",
    runtimeState: { activeInputId: "main-run", status: "streaming" },
    isMainActive: true,
    stopRequested: false,
    queuedPromptCount: 0,
  }),
).toBe(true);
```

- [ ] Add or confirm test: queued drain proceeds when only background keeps runtime streaming.

Existing target:
`packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts`

Expected assertion:
- runtime status can be `streaming`
- activeInputId can be set to a background id
- `isMainActive` remains false
- `triggerTaskQueuedPromptDrain(...)` calls `sendPrompt(...)`

- [ ] Run Phase 3 focused tests.

```bash
pnpm exec vitest run \
  packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS.

**Phase 3 Exit Criteria**

- [ ] Live main events set `isMainActive=true`.
- [ ] Background-only events do not set `isMainActive=true`.
- [ ] Terminal cleanup is not duplicated.
- [ ] Queue policy and drain tests pass before Phase 4.

---

## Phase 4: Restore / Reconnect Regression Coverage

**Purpose:** Fill this round's real gap: keep `isMainActive` consistent with the runtime snapshot on restore/reconnect.

**Files:**
- Test: `packages/ui/test/taskSnapshotRuntimeStateSync.test.ts`
- Test: `packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts`
- Optional Test: `packages/ui/test/taskStreamEventSnapshotSync.test.ts` if existing helpers make stale snapshot behavior easy to isolate

### Checklist

- [ ] Add unit test: restore active snapshot makes normal send queue.

Test structure:

```ts
// 1. Apply snapshot ephemeral runtime { mainActive: true, activeTurnKind: "regular" }.
// 2. Set task runtime state to streaming.
// 3. Call shouldQueuePromptForMainActivity(... isMainActive from store ...).
// 4. Expect true.
```

- [ ] Add unit test: restore completed snapshot allows direct send.

Test structure:

```ts
// 1. Set isMainActive true.
// 2. Apply accepted runtime { mainActive: false } or setTaskRuntimeState(..., "completed").
// 3. Call shouldQueuePromptForMainActivity(...).
// 4. Expect false when no queued prompt, stop, timeline, or goal active.
```

- [ ] Add stale-snapshot regression if feasible.

Test intent:
- Current store has a new main active run.
- A stale terminal snapshot for an older run is processed.
- Existing stale guard prevents runtime terminal application.
- `isMainActive` remains true.

If the current test harness cannot call `syncTaskSnapshotAfterEvent()` cleanly without heavy setup, record this as covered by existing stale runtime tests and do not introduce a brittle mock-heavy test.

- [ ] Run Phase 4 tests.

```bash
pnpm exec vitest run \
  packages/ui/test/taskSnapshotRuntimeStateSync.test.ts \
  packages/ui/test/chatStatus.test.ts \
  packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS.

**Phase 4 Exit Criteria**

- [ ] Active snapshot -> `isMainActive=true` -> normal send queues.
- [ ] Completed snapshot / terminal runtime -> `isMainActive=false` -> normal send can direct-send.
- [ ] Stale snapshot does not overwrite current active main semantics.
- [ ] Phase 4 tests pass before E2E.

---

## Phase 5: Targeted E2E Validation

**Purpose:** Verify user-visible behavior has not regressed; in particular, background-only no longer causes fake loading, while foreground keeps its original loading.

**Files:**
- Modify if needed: `packages/desktop/test/e2e/conversation-session/background/conversation-session-background.test.ts`
- Modify if needed: `docs/conversation-session-case-catalog.md`
- Modify if needed: `docs/testing/conversation-session-background-e2e-coverage-matrix.md`
- Modify if needed: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify if needed: E2E fixture JSON files under:
  - `packages/desktop/test/e2e/fixtures/cases/conversation-session/conversation-session-background.json`
  - `packages/desktop/test/e2e/fixtures/upstream/conversation-session/conversation-session-background.json`

### Checklist

- [ ] Confirm or add E2E: background subagent child tool update does not show main loading.

Expected:
- Background Agent control row is visible.
- Renderer store may receive child tool update.
- `chat-view` remains idle for main.
- No visible bottom `chat-loading`.

- [ ] Confirm or add E2E: foreground subagent child tool update still shows main loading.

Expected:
- Foreground Agent child tool update keeps main streaming.
- Bottom `chat-loading` appears.

- [ ] Confirm or add E2E: background running does not queue normal user prompt.

Expected:
- Main is idle.
- Background task is still running.
- User sends ordinary text.
- Provider receives the message as a new request.
- `queueCount` remains 0.

- [ ] Run targeted E2E only.

```bash
# workdir: packages/desktop
./node_modules/.bin/wdio run wdio.conf.ts \
  --spec ./test/e2e/conversation-session/background/conversation-session-background.test.ts \
  --mochaOpts.grep "background subagent 的 child tool update|foreground subagent 的 child tool update|background task running 时用户普通消息应直接发送"
```

Expected:
- Targeted E2E passes.

**Phase 5 Exit Criteria**

- [ ] Targeted E2E passes.
- [ ] E2E docs / matrix / fixtures stay consistent if any E2E case is added or renamed.
- [ ] No broad E2E run is required unless targeted E2E or unit tests expose shared fixture risk.

---

## Phase 6: Final Verification And Review

**Purpose:** Full verification before committing, but do not auto-commit.

### Checklist

- [ ] Run focused unit tests.

```bash
# workdir: apps/spark-cli
./node_modules/.bin/vitest run \
  packages/bootstrap/tests/zcode-protocol.test.ts -t "mainActive|last projected turn"
pnpm exec vitest run \
  packages/ui/test/taskSnapshotRuntimeStateSync.test.ts \
  packages/ui/test/chatStatus.test.ts \
  packages/ui/test/useZCodeChatSendPromptQueuePolicy.test.ts \
  packages/ui/test/zcodeTaskRuntimeMonitorQueueDrain.test.ts
```

Expected: PASS.

- [ ] Run typecheck.

```bash
pnpm typecheck
```

Expected: exit 0.

- [ ] Run lint.

```bash
pnpm lint
```

Expected: exit 0. Existing warnings are acceptable only if lint exits 0 and none are introduced by this change.

- [ ] Run whitespace check.

```bash
git diff --check
```

Expected: no output.

- [ ] Run targeted E2E from Phase 5.

Expected: PASS.

- [ ] Review diff boundaries.

```bash
git diff --stat
rg -n "mainActive|isMainActive|setTaskMainActive|activeTurnId|activeInputId" \
  packages/shared/src packages/ui/src packages/ui/test apps/spark-cli/packages/bootstrap
```

Expected:
- `mainActive` appears in protocol type/schema, mapper, UI snapshot sync, store, tests.
- `activeTurnId` is not written into `activeInputId`.
- `isMainActive` is consumed only by main loading, normal send queue decision, queued prompt drain, and tests.

**Phase 6 Exit Criteria**

- [ ] Unit tests pass.
- [ ] Typecheck passes.
- [ ] Lint exits 0.
- [ ] `git diff --check` passes.
- [ ] Targeted E2E passes.
- [ ] Final response reports verification evidence.
- [ ] Do not commit automatically.

---

## Expected Final Behavior

- Foreground main turn running:
  - `runtime.status` can be `streaming`
  - `TaskUiState.isMainActive === true`
  - bottom loading is visible
  - ordinary user send enters queue
  - queued prompt drain waits

- Background-only task running while main idle:
  - `runtime.status` may still be `streaming` because background task/control state is active
  - `TaskUiState.isMainActive === false`
  - bottom fake loading is hidden
  - ordinary user send goes directly
  - queued prompt drain can proceed

- Restore/reconnect active main turn:
  - snapshot carries `runtime.mainActive === true`
  - UI restore sets `TaskUiState.isMainActive === true`
  - bottom loading and queue behavior match an active main turn before live chunk arrives

- Restore/reconnect completed task:
  - snapshot carries `runtime.mainActive === false` or terminal runtime clears it
  - UI restore leaves `TaskUiState.isMainActive === false`
  - no fake loading
  - ordinary user send can start a new turn

---

## Self-Review Checklist

- [ ] The plan does not introduce a new durable DB field.
- [ ] The plan does not rename or repurpose `activeInputId`.
- [ ] The plan does not infer `mainActive` in ChatView/useZCodeChat from `activeTurnId`.
- [ ] The plan keeps terminal cleanup centralized in `setTaskRuntimeState(non-running)`.
- [ ] The plan includes RED/GREEN unit tests before each implementation phase.
- [ ] The plan includes targeted E2E before final completion.
- [ ] The plan explicitly says not to auto-commit.
