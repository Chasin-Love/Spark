# Bash Background Auto-Background Narrow Boundary Refactor Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** remove the generic `runBackgroundable` abstraction added in this round of Bash background, pull Bash timeout auto-background back into a Bash-specific path, and reuse the existing background notification / wake / runtime command queue.

**Architecture:** keep the existing `ExecutionPort.run()`, `ExecutionPort.start()`, `getBackgroundTask()`, `cancelBackgroundTask()` as the public execution boundary; the new capability is only a narrow structured capability between the Bash handler and the Node execution adapter, without extending the public `ExecutionPort`. Bash auto-background is only responsible for "promoting the same foreground process to a background task after a timeout", and after completion it still goes through `BackgroundTaskTracker` into the existing task-notification, runtime wake, runtime command queue, and post-turn goal driver.

**Tech Stack:** TypeScript, Vitest, pnpm, `@spark/contracts`, `@spark/adapters`, `@spark/core`, current workspace source only.

## Global Constraints

- Only reference the current worktree source and `docs/bash-background-parity.md`; do not reference other branches.
- Do not commit automatically; neither this plan nor the execution includes `git commit` unless the user explicitly asks in the current task.
- Add no generic foreground-promotion API; extending `ExecutionPort.runBackgroundable`, `BackgroundableExecutionRunOptions`, `BackgroundableExecutionRunResult` further is forbidden.
- Do not expose Bash auto-background's internal persistence details as caller-visible `persistOutput: "always"` semantics.
- Add no feature flag, fallback timer, poller special-casing, or manual background operation entry.
- New code, test names, comments, and provider-visible copy use only locally semantic names, with no external product names.
- Before each phase starts, re-read the current phase of this plan and run `git status --short` to confirm no new user changes get overwritten.
- After each phase, run that phase's designated unit tests and typecheck; on failure, stop at the current phase and do not enter the next.

---

## Current Refactor Target

In the current worktree the Bash background WIP already implements most of the notification/wake/queue capability, but the auto-background entry is too broad:

- `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts` added `runBackgroundable`, `waitForBackgroundTask`, and `BackgroundableExecution*` types.
- `apps/spark-cli/packages/adapters/src/exec/index.ts` does foreground completion and timeout promotion inside `NodeExecutionAdapter.runBackgroundable()`.
- `apps/spark-cli/packages/core/src/tool/handlers/bash.ts` calls auto-background via `executionPort.runBackgroundable()` and forces `persistOutput: "always"`.
- `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts` can already send Bash `local_bash` task notifications and use a direct waiter to avoid the Bash poller.

Target shape:

- The public `ExecutionPort` no longer shows `runBackgroundable` / `BackgroundableExecution*`.
- The Bash handler calls auto-background only through a Bash-specific capability, e.g. `runBashWithAutoBackground(request, options)`.
- This capability is not a generic execution contract and only serves the Bash handler; other callers keep using `run()` or `start()`.
- Bash auto-background keeps reusing the existing `BackgroundTaskTracker`, `formatTaskNotification({ taskType: "local_bash" })`, `enqueueBackgroundTaskNotification`, and the runtime command queue.

## File Structure

- Modify: `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
  - Remove the generic auto-background types and interface methods.
  - Keep the existing `BackgroundExecutionStartResult`, `BackgroundExecutionSnapshot`, `ExecutionPort.start/getBackgroundTask/cancelBackgroundTask`.

- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`
  - Delete `NodeExecutionAdapter.runBackgroundable()`.
  - Add the narrow method `runBashWithAutoBackground(request, options)`, handling only Bash timeout promotion.
  - Keep `waitForBackgroundTask(taskId, options?)` on the class as an internal structured capability, but do not put it back on the public `ExecutionPort`.
  - Limit foreground artifact cleanup to the forced-persistence case inside Bash auto-background, without breaking the `persistOutput` semantics of a normal `run()`.

- Create: `apps/spark-cli/packages/core/src/tool/handlers/bash-auto-background.ts`
  - Hold the narrow types, type guards, and wrapper used by the Bash handler.
  - Keep `bash.ts` from writing structural casts directly.

- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
  - Remove `createAutoBackgroundExecutionRequest()` and `restoreForegroundOutputPersistence()`.
  - Call `runBashWithOptionalAutoBackground()` instead.
  - Keep explicit `run_in_background` going through `executionPort.start()`.

- Modify: `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts`
  - Change the direct waiter's type check to a structural capability internal to this file, not depending on `ExecutionPort["waitForBackgroundTask"]`.
  - When a Bash direct waiter exists, keep avoiding the poller; when it does not, keep the original `getBackgroundTask()` fallback.

- Modify: tests
  - `apps/spark-cli/packages/adapters/tests/exec.test.ts`
  - `apps/spark-cli/packages/core/tests/bash-run-conformance.test.ts`
  - `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
  - `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

- Modify: docs
  - `docs/bash-background-parity.md`
  - Keep this plan as execution checklist: `docs/superpowers/plans/2026-07-01-bash-background-refactor.md`

---

## Phase 0: Baseline And Target Behavior Recheck

**Purpose:** re-confirm the current diff and the target Bash background behavior before touching code, avoiding continued patching on stale conclusions.

**Files:** no code changes in this phase.

**Checklist**

- [ ] **Step 0.1: Confirm dirty worktree**

Run:

```bash
git status --short
```

Expected:

- The current Bash background WIP files are visible.
- If new files outside this plan or new user changes appear, stop and read the diff first.

- [ ] **Step 0.2: Confirm generic abstraction is current WIP, not HEAD baseline**

Run:

```bash
git show HEAD:apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts | rg -n "runBackgroundable|BackgroundableExecution|waitForBackgroundTask|BackgroundExecution" -C 2
```

Expected:

- Only `BackgroundExecution*`, `start()`, `getBackgroundTask()`, `cancelBackgroundTask()` should be visible.
- `runBackgroundable` or `BackgroundableExecution*` should not appear.

- [ ] **Step 0.3: Confirm current WIP references to remove or narrow**

Run:

```bash
rg -n "runBackgroundable|BackgroundableExecution|autoBackgroundOnTimeout|waitForBackgroundTask" apps/spark-cli/packages docs/bash-background-parity.md
```

Expected:

- List the to-be-refactored references in the current WIP.
- After the later phases finish, `runBackgroundable|BackgroundableExecution|autoBackgroundOnTimeout` should be 0 under `apps/spark-cli/packages`.

- [ ] **Step 0.4: Recheck target Bash background facts**

Run:

```bash
rg -n "assistantAutoBackgrounded|backgroundTaskId|persistedOutputPath|run_in_background|TaskOutput" apps/spark-cli/packages/contracts/src/tools/bash.ts docs/bash-background-parity.md
```

Expected:

- Bash output schema includes `backgroundTaskId`, `backgroundedByUser`, `assistantAutoBackgrounded`, `persistedOutputPath`.
- Bash auto-background call path is Bash tool owned, not generic public execution contract.
- Task output path is task-owned and model is notified with task output path after backgrounding.

**Phase 0 Pass Criteria**

- Current abstraction source and target behavior are re-confirmed.
- No code changed.

---

## Phase 1: Test Desired Narrow Boundary First

**Purpose:** move the tests from the generic API to the Bash-specific capability first, forming failing tests for the refactor target.

**Files:**

- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/bash-run-conformance.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

**Interfaces:**

- Produces expected method name: `runBashWithAutoBackground(request: ExecutionRequest, options?: ExecutionRunOptions): Promise<BashAutoBackgroundRunResult>`
- Produces expected direct waiter shape: `waitForBackgroundTask(taskId: string, options?: { signal?: AbortSignal }): Promise<BackgroundExecutionSnapshot | undefined>`

**Checklist**

- [ ] **Step 1.1: Replace adapter test entrypoint**

In `apps/spark-cli/packages/adapters/tests/exec.test.ts`, rename auto-background tests so they call `runBashWithAutoBackground` instead of `runBackgroundable`.

Use this structural helper in the test file:

```ts
type BashAutoBackgroundCapableAdapter = NodeExecutionAdapter & {
  runBashWithAutoBackground?: (
    request: ExecutionRequest,
    options?: ExecutionRunOptions,
  ) => Promise<
    | { kind: "completed"; result: ExecutionResult }
    | {
        assistantAutoBackgrounded: true;
        kind: "backgrounded";
        task: BackgroundExecutionStartResult;
      }
  >;
  waitForBackgroundTask?: (
    taskId: string,
    options?: { signal?: AbortSignal },
  ) => Promise<BackgroundExecutionSnapshot | undefined>;
};
```

Add one explicit boundary assertion near the first auto-background adapter test:

```ts
expect("runBackgroundable" in adapter).toBe(false);
expect(typeof capable.runBashWithAutoBackground).toBe("function");
```

- [ ] **Step 1.2: Replace Bash handler conformance fake**

In `apps/spark-cli/packages/core/tests/bash-run-conformance.test.ts`, change the fake execution port test from `runBackgroundableCalled` to `runBashWithAutoBackgroundCalled`.

The fake method should return:

```ts
async runBashWithAutoBackground() {
  runBashWithAutoBackgroundCalled = true;
  return {
    assistantAutoBackgrounded: true,
    kind: "backgrounded" as const,
    task: {
      outputPath: "/tmp/zcode-bash-output.log",
      startedAt: new Date(),
      status: "running" as const,
      taskId: "exec_auto_background",
    },
  };
}
```

Expected assertion:

```ts
expect(runBashWithAutoBackgroundCalled).toBe(true);
expect(output.status).toBe("backgrounded");
expect(output.assistantAutoBackgrounded).toBe(true);
```

- [ ] **Step 1.3: Add no-generic-contract regression**

In `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`, add a runtime shape check that Bash provider schema still exposes background result fields but does not rely on execution-port generic promotion.

Use this expectation style:

```ts
expect(BashOutputJsonSchema.properties).toHaveProperty("backgroundTaskId");
expect(BashOutputJsonSchema.properties).toHaveProperty("assistantAutoBackgrounded");
expect(BashInputJsonSchema.properties).toHaveProperty("run_in_background");
```

Do not assert any provider-visible field for `runBackgroundable`; it must remain implementation-only and absent from tool schema.

- [ ] **Step 1.4: Run focused tests and confirm failure**

Run:

```bash
../../node_modules/.bin/vitest run packages/adapters/tests/exec.test.ts -t "auto-background|foreground results foreground|persisted output"
../../node_modules/.bin/vitest run packages/core/tests/bash-run-conformance.test.ts -t "auto-backgrounds eligible foreground commands"
```

Expected:

- Fails because `NodeExecutionAdapter.runBashWithAutoBackground` does not exist yet.
- Fails because `bashHandler` still calls `runBackgroundable`.

**Phase 1 Pass Criteria**

- Tests encode the desired narrow API.
- Failure reason is missing/old API only, not unrelated behavior.

---

## Phase 2: Remove Generic Public ExecutionPort Surface

**Purpose:** remove the generic foreground-promotion API from the public contracts, narrowing the boundary first.

**Files:**

- Modify: `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
- Modify imports in `apps/spark-cli/packages/adapters/src/exec/index.ts`
- Modify imports in affected tests

**Checklist**

- [ ] **Step 2.1: Remove generic types from contracts**

Delete these declarations from `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`:

```ts
export interface BackgroundableExecutionRunOptions extends ExecutionRunOptions {
  autoBackgroundOnTimeout?: {
    taskId?: string;
    enabled: boolean;
  };
}

export type BackgroundableExecutionRunResult = ...
```

- [ ] **Step 2.2: Remove generic methods from `ExecutionPort`**

Remove these optional methods from `ExecutionPort`:

```ts
waitForBackgroundTask?(
  taskId: string,
  options?: { signal?: AbortSignal },
): Promise<BackgroundExecutionSnapshot | undefined>;
runBackgroundable?(
  request: ExecutionRequest,
  options?: BackgroundableExecutionRunOptions,
): Promise<BackgroundableExecutionRunResult>;
```

Keep:

```ts
start?(
  request: ExecutionRequest,
  options?: ExecutionRunOptions,
): Promise<BackgroundExecutionStartResult>;
getBackgroundTask?(taskId: string): Promise<BackgroundExecutionSnapshot | undefined>;
cancelBackgroundTask?(taskId: string): Promise<BackgroundExecutionSnapshot | undefined>;
```

- [ ] **Step 2.3: Remove stale imports**

In `apps/spark-cli/packages/adapters/src/exec/index.ts`, remove imports of:

```ts
BackgroundableExecutionRunOptions,
BackgroundableExecutionRunResult,
```

- [ ] **Step 2.4: Typecheck contracts**

Run:

```bash
cd apps/spark-cli/packages/contracts && ../../../../node_modules/.bin/tsc --noEmit
```

Expected:

- PASS.

**Phase 2 Pass Criteria**

- `ExecutionPort` no longer exposes generic auto-background.
- Contracts typecheck passes.

---

## Phase 3: Add Bash-Specific Auto-Background Capability In NodeExecutionAdapter

**Purpose:** keep the same-process timeout promotion capability, but confine it to a Bash-specific adapter capability.

**Files:**

- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`
- Modify: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

**Interfaces:**

Add local adapter-only types near the existing background task types in `index.ts`:

```ts
interface BashAutoBackgroundRunOptions extends ExecutionRunOptions {}

type BashAutoBackgroundRunResult =
  | {
      kind: "completed";
      result: ExecutionResult;
    }
  | {
      assistantAutoBackgrounded: true;
      kind: "backgrounded";
      task: BackgroundExecutionStartResult;
    };
```

Add class method:

```ts
async runBashWithAutoBackground(
  request: ExecutionRequest,
  options: BashAutoBackgroundRunOptions = {},
): Promise<BashAutoBackgroundRunResult>
```

**Checklist**

- [ ] **Step 3.1: Rename and narrow method**

In `NodeExecutionAdapter`, replace `runBackgroundable()` with `runBashWithAutoBackground()`.

Required semantic changes:

- Remove `autoBackgroundOnTimeout` options object.
- Use `request.timeoutMs ?? DEFAULT_TIMEOUT_MS` as the auto-background threshold.
- If threshold is `<= 0`, return `{ kind: "completed", result: await this.run(request, options) }`.
- Generate task id internally with `exec_${crypto.randomUUID()}`.
- Do not accept caller-supplied task id.

- [ ] **Step 3.2: Keep forced persistence internal**

Inside `runBashWithAutoBackground()`, create an internal run request:

```ts
const originalPersistOutput = request.outputLimit?.persistOutput ?? "none";
const runRequest: ExecutionRequest = {
  ...request,
  timeoutMs: 0,
  outputLimit: {
    ...request.outputLimit,
    persistOutput: "always",
  },
};
```

This internal `persistOutput: "always"` must not be created in `bash.ts`.

- [ ] **Step 3.3: Normalize foreground completion**

Replace `cleanupAutoBackgroundForegroundArtifacts()` with a narrower helper:

```ts
private normalizeBashAutoBackgroundForegroundResult(
  result: ExecutionResult,
  paths: ExecutionOutputPaths,
  originalPersistOutput: OutputPersistenceMode,
): ExecutionResult
```

Required behavior:

- If `originalPersistOutput === "always"`, return `result` unchanged.
- If `originalPersistOutput === "on_truncate"`, preserve artifact metadata only for streams where `stream.truncated === true`; delete internal non-truncated output files.
- If `originalPersistOutput === "none"`, delete internal output files and remove artifact metadata from both streams unless the stream is truncated by existing output-limit semantics.

- [ ] **Step 3.4: Keep output-limit kill only after promotion**

Preserve the current fixed behavior:

```ts
let backgrounded = false;
let persistedLimitReached = false;

const backgroundRunOptions: InternalExecutionRunOptions = {
  ...options,
  signal: controller.signal,
  onPersistedLimit: () => {
    persistedLimitReached = true;
  },
  onEvent: (event) => {
    this.updateBackgroundTaskRecordFromEvent(record, event);
    return options.onEvent?.(event);
  },
  shouldStopOnPersistedLimit: () => backgrounded,
};
```

When timeout promotion wins:

```ts
backgrounded = true;
this.backgroundTasks.set(taskId, record);
if (persistedLimitReached) {
  controller.abort("output_limit");
}
```

- [ ] **Step 3.5: Keep direct waiter off public contract**

Keep this method on `NodeExecutionAdapter`:

```ts
async waitForBackgroundTask(
  taskId: string,
  options: { signal?: AbortSignal } = {},
): Promise<BackgroundExecutionSnapshot | undefined>
```

Do not re-add it to `ExecutionPort`.

- [ ] **Step 3.6: Run adapter tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/adapters/tests/exec.test.ts -t "auto-background|foreground results foreground|persisted output"
```

Expected:

- PASS.
- Fast foreground command does not leave hidden artifact files when original request did not ask for persistence.
- Auto-backgrounded command can be waited through `waitForBackgroundTask`.

**Phase 3 Pass Criteria**

- Adapter supports Bash auto-background without `runBackgroundable`.
- Adapter tests pass.
- `rg -n "runBackgroundable|BackgroundableExecution|autoBackgroundOnTimeout" apps/spark-cli/packages/adapters apps/spark-cli/packages/contracts` returns no matches.

---

## Phase 4: Move Bash Handler To Narrow Helper

**Purpose:** make the Bash handler use the Bash-specific capability, and delete the forced persistence patch in the handler.

**Files:**

- Create: `apps/spark-cli/packages/core/src/tool/handlers/bash-auto-background.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- Modify: `apps/spark-cli/packages/core/tests/bash-run-conformance.test.ts`

**Interfaces:**

Create `apps/spark-cli/packages/core/src/tool/handlers/bash-auto-background.ts`:

```ts
import type {
  BackgroundExecutionSnapshot,
  BackgroundExecutionStartResult,
  ExecutionPort,
  ExecutionRequest,
  ExecutionResult,
  ExecutionRunOptions,
} from "@spark/contracts";

export type BashAutoBackgroundRunResult =
  | {
      kind: "completed";
      result: ExecutionResult;
    }
  | {
      assistantAutoBackgrounded: true;
      kind: "backgrounded";
      task: BackgroundExecutionStartResult;
    };

export interface BashAutoBackgroundExecutionPort extends ExecutionPort {
  runBashWithAutoBackground(
    request: ExecutionRequest,
    options?: ExecutionRunOptions,
  ): Promise<BashAutoBackgroundRunResult>;
  waitForBackgroundTask?(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BackgroundExecutionSnapshot | undefined>;
}

export function supportsBashAutoBackground(
  executionPort: ExecutionPort,
): executionPort is BashAutoBackgroundExecutionPort {
  return typeof (executionPort as Partial<BashAutoBackgroundExecutionPort>)
    .runBashWithAutoBackground === "function";
}

export async function runBashWithOptionalAutoBackground(input: {
  eligible: boolean;
  executionPort: ExecutionPort;
  options: ExecutionRunOptions;
  request: ExecutionRequest;
}): Promise<BashAutoBackgroundRunResult> {
  if (input.eligible && supportsBashAutoBackground(input.executionPort)) {
    return await input.executionPort.runBashWithAutoBackground(input.request, input.options);
  }
  return {
    kind: "completed",
    result: await input.executionPort.run(input.request, input.options),
  };
}
```

**Checklist**

- [ ] **Step 4.1: Add helper file**

Create `bash-auto-background.ts` exactly for the narrow Bash capability and wrapper. Do not export this from contracts.

- [ ] **Step 4.2: Update `bash.ts` call site**

Replace the current runResult block with:

```ts
const runResult = await runBashWithOptionalAutoBackground({
  eligible: isBashAutoBackgroundEligible(parsed),
  executionPort,
  options: runOptions,
  request,
});
```

- [ ] **Step 4.3: Delete handler-level forced persistence helpers**

Remove from `bash.ts`:

```ts
function createAutoBackgroundExecutionRequest(...)
function restoreForegroundOutputPersistence(...)
```

Also remove any now-unused imports:

```ts
type ExecutionResult
```

- [ ] **Step 4.4: Run Bash conformance tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/core/tests/bash-run-conformance.test.ts -t "auto-backgrounds eligible foreground commands|conformance"
```

Expected:

- PASS for the auto-background focused test.
- Existing conformance cases remain unchanged.

**Phase 4 Pass Criteria**

- Bash handler no longer references `runBackgroundable`.
- Bash handler no longer mutates request persistence for auto-background.
- Focused Bash tests pass.

---

## Phase 5: Keep Bash Notification On Existing Background Pipeline

**Purpose:** keep reusing the existing background notification / wake / runtime command queue, adding no Bash-specific wake mechanism.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Interfaces:**

In `background-tasks.ts`, define a local structural waiter type:

```ts
type BackgroundTaskWaiter = {
  waitForBackgroundTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BackgroundTaskSnapshot | undefined>;
};
```

Add helper:

```ts
function getBackgroundTaskWaiter(
  executionPort: ExecutionPort | undefined,
): BackgroundTaskWaiter | undefined {
  const candidate = executionPort as Partial<BackgroundTaskWaiter> | undefined;
  return typeof candidate?.waitForBackgroundTask === "function"
    ? (candidate as BackgroundTaskWaiter)
    : undefined;
}
```

**Checklist**

- [ ] **Step 5.1: Remove dependency on `ExecutionPort["waitForBackgroundTask"]`**

Change the `BackgroundTaskSnapshot` type so it no longer references `ExecutionPort["waitForBackgroundTask"]`.

Keep this union:

```ts
type BackgroundTaskSnapshot =
  | Awaited<ReturnType<NonNullable<ExecutionPort["getBackgroundTask"]>>>
  | SubagentTaskSnapshot
  | WorkflowTaskSnapshot;
```

- [ ] **Step 5.2: Update Bash direct waiter path**

Replace:

```ts
return toolCall.name === "Bash" && Boolean(this.deps.executionPort?.waitForBackgroundTask);
```

with:

```ts
return toolCall.name === "Bash" && Boolean(getBackgroundTaskWaiter(this.deps.executionPort));
```

Replace the waiter call with:

```ts
return getBackgroundTaskWaiter(this.deps.executionPort)?.waitForBackgroundTask(taskId);
```

- [ ] **Step 5.3: Keep fallback poller only as capability fallback**

Do not remove the existing `getBackgroundTask()` polling fallback in this phase; it remains for execution ports that cannot provide direct waiter. Bash on `NodeExecutionAdapter` should use direct waiter and therefore not poll.

- [ ] **Step 5.4: Verify notification enqueue path**

Keep `maybeEnqueueBackgroundTaskNotification()` unchanged except for type fallout. It must still call:

```ts
this.deps.enqueueBackgroundTaskNotification({ text, traceContext });
```

The text must still come from:

```ts
formatTaskNotification({
  taskType: "local_bash",
  ...
});
```

- [ ] **Step 5.5: Run runtime loop tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/core/tests/runtime-tool-loop.test.ts -t "background Bash|direct execution wait|stale Bash|task-notification|goal|notification"
```

Expected:

- PASS.
- Started emit failure does not keep stale tracker.
- Bash completion notification is enqueued after direct wait.
- Runtime command queue consumes task notification as a normal queued command.

**Phase 5 Pass Criteria**

- Bash direct wait works without public `ExecutionPort.waitForBackgroundTask`.
- Notification path remains unified with existing background mechanism.
- Runtime loop focused tests pass.

---

## Phase 6: Remove Generic References And Update Docs

**Purpose:** clear the conceptual debt left by multiple patch rounds, ensuring the docs describe the final implementation rather than a stale abstraction.

**Files:**

- Modify: `docs/bash-background-parity.md`
- Modify: `docs/superpowers/plans/2026-07-01-bash-background-parity.md` only if it contains now-dangerous implementation guidance
- Keep: `docs/superpowers/plans/2026-07-01-bash-background-refactor.md`

**Checklist**

- [ ] **Step 6.1: Update feature doc wording**

In `docs/bash-background-parity.md`, describe the final architecture as:

```md
Bash timeout auto-background is implemented as a Bash-owned execution path.
It reuses existing background task events, task notification enqueue, runtime wake,
and runtime command queue. It does not expose a generic foreground-promotion method
on ExecutionPort.
```

Use Chinese if the rest of the file is Chinese; keep wording short.

- [ ] **Step 6.2: Remove stale generic guidance**

Run:

```bash
rg -n "runBackgroundable|BackgroundableExecution|autoBackgroundOnTimeout|persistOutput: \"always\"" apps/spark-cli/packages docs/bash-background-parity.md
```

Expected:

- No matches for `runBackgroundable`, `BackgroundableExecution`, `autoBackgroundOnTimeout`.
- `persistOutput: "always"` may still appear in existing explicit background tests or adapter internals for current output persistence semantics, but not in Bash handler auto-background policy.

- [ ] **Step 6.3: Check naming stays local**

Run:

```bash
node opensource/tools/check-competitor-terms.mjs apps/spark-cli/packages/core/src/tool/handlers/bash.ts apps/spark-cli/packages/core/src/tool/handlers/bash-auto-background.ts apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts docs/bash-background-parity.md
```

Expected:

- Reports 0 findings.

**Phase 6 Pass Criteria**

- Docs match final code boundary.
- No generic auto-background API names remain in source packages.
- Touched Bash/background files only use local naming.

---

## Phase 7: Full Verification

**Purpose:** prove this refactor did not break the existing Bash, background, notification, contracts, typecheck, and lint.

**Files:** no intended code changes.

**Checklist**

- [ ] **Step 7.1: Adapter tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/adapters/tests/exec.test.ts
```

Expected:

- PASS with existing skips only.

- [ ] **Step 7.2: Core Bash and tool tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/core/tests/bash-run-conformance.test.ts packages/core/tests/tool-contracts.test.ts
```

Expected:

- PASS with existing skips only.

- [ ] **Step 7.3: Runtime background tests**

Run:

```bash
../../node_modules/.bin/vitest run packages/core/tests/runtime-tool-loop.test.ts -t "background Bash|direct execution wait|stale Bash|task-notification|goal|notification"
```

Expected:

- PASS.

- [ ] **Step 7.4: Package typechecks**

Run:

```bash
cd apps/spark-cli/packages/contracts && ../../../../node_modules/.bin/tsc --noEmit
cd ../adapters && ../../../../node_modules/.bin/tsc --noEmit
cd ../core && ../../../../node_modules/.bin/tsc --noEmit
```

Expected:

- All PASS.

- [ ] **Step 7.5: Repo checks**

Run from repo root:

```bash
pnpm lint
pnpm typecheck
git diff --check
```

Expected:

- `pnpm lint`: exit 0; existing warnings are acceptable if not introduced by this refactor.
- `pnpm typecheck`: exit 0.
- `git diff --check`: no whitespace errors.

- [ ] **Step 7.6: Final source scan**

Run:

```bash
rg -n "runBackgroundable|BackgroundableExecution|autoBackgroundOnTimeout" apps/spark-cli/packages
node opensource/tools/check-competitor-terms.mjs apps/spark-cli/packages/core/src/tool/handlers/bash.ts apps/spark-cli/packages/core/src/tool/handlers/bash-auto-background.ts apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts docs/bash-background-parity.md
```

Expected:

- First command: no matches.
- Second command: reports 0 findings.

**Phase 7 Pass Criteria**

- All focused tests pass.
- Package typechecks pass.
- Repo lint/typecheck pass.
- Generic auto-background API is gone from source packages.

---

## Definition Of Done

- [ ] `ExecutionPort` public contract is back to existing execution/background primitives only.
- [ ] Bash auto-background works through `runBashWithAutoBackground()` narrow structural capability, not generic `runBackgroundable()`.
- [ ] Bash handler does not force `persistOutput: "always"` at call site.
- [ ] Fast foreground Bash completion preserves normal foreground output semantics and does not leak hidden artifacts.
- [ ] Auto-backgrounded Bash completion emits existing background task events and enqueues existing `local_bash` task notification.
- [ ] Runtime wake and continuation are handled by the existing runtime command queue path.
- [ ] Existing explicit `run_in_background` behavior still uses `executionPort.start()`.
- [ ] No new manual background controls, feature flags, fallback wake timers, or separate Bash notification queue were introduced.
- [ ] All Phase 7 verification commands pass.
