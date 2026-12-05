# Runtime Command Queue prerequisite implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before `executeTurn` / `runRegularTurnLoop`, build an `AgentRuntime` instance-level command queue and a single drain gate, so every entry that starts a model loop enqueues first and executes serially, laying the groundwork for background subagent, Bash/monitor notification, target continuation and later command queue capabilities.

**Architecture:** `executeTurn(...)` stays the public API but changes to submit a `prompt` command; the existing turn body sinks into the internal `executeTurnCommand(...)`. Add `RuntimeCommandQueue` and `drainRuntimeCommandQueue(...)`; the drain entry sets busy synchronously before any await. The first phase only implements `prompt` and `task-notification`, but the command envelope, priority policy, executor switch and runtime busy helper leave room for later capabilities.

**Tech Stack:** TypeScript, Vitest, `@spark/core`, existing `AgentRuntime`, existing `TurnMachine`, existing session event store.

---

## Global constraints

- Only this plan and the current workspace implementation are authoritative; do not reference other branches.
- This plan is the prerequisite runtime groundwork for background subagent, not part of the subagent tool plan itself.
- The queue is `AgentRuntime` instance-level state and must not be a global singleton.
- The queue and drain gate of the main runtime, child runtimes and different child runtimes are fully isolated.
- The first phase does not merge `steerTurn(...)` into the outer queue; appending input inside the active turn keeps using `activeTurn.pendingInputs`.
- The first phase does not implement prompt merge, cancel/remove, orphaned permission, deferred tool resume, cron/control or background sweep, only keeping clear extension points.
- Do not add external product-name keywords; new naming uses runtime/command/task-notification semantics, not competitor names.
- Do not commit automatically. Each phase only produces a diff and verification results.
- Re-review this plan before each phase starts; if reality disagrees with the plan, update the plan first.
- Each phase must first add failing unit tests, then implement; the next phase starts only after focused tests pass.

---

## Scheduling policy baseline

Before starting Phase 1, Phase 2 and Phase 3 each time, re-confirm that the following policies are still the target behavior; if they disagree with the current state, update this plan first instead of writing code on the old judgment.

Confirmed policies:

- The command queue supports `now / next / later` priority.
- Ordinary enqueue defaults to `next`, pending notification defaults to `later`, and task completion is explicitly `priority: "next"`.
- The main drain entry sets the busy flag synchronously, before any await.
- The queue subscriber starts drain only when drain is not busy and the queue has a command.
- After drain's finally clears busy, it re-checks the queue and keeps draining when a pending command remains.

---

## Current implementation facts

- `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
  - `executeTurn(...)` is currently both the public submit API and the real turn executor.
  - It calls `reserveTurnStart(...)` before async startup, then `beginActiveTurn(...)`.
- `apps/spark-cli/packages/core/src/runtime/methods/background-notifications.ts`
  - Background notification currently has independent pending/wake state and can call `executeTurn(...)` directly.
- `apps/spark-cli/packages/core/src/runtime/methods/steering.ts`
  - `steerTurn(...)` is currently the pending queue inside the active turn.
- `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
  - `targetContinuationCandidate(...)` currently judges idle only from `activeTurn`.
- `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
  - A child runtime calls its own `executeTurn(...)`; after the queue lands it should enter the child runtime's own queue.
- `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts`
  - Bash background completion already has a notification producer; it should later connect to the same runtime queue API.

---

## Target structure

```mermaid
flowchart TD
  A["user prompt"] --> Q["AgentRuntime.runtimeCommandQueue"]
  B["target continuation"] --> Q
  C["background task notification"] --> Q
  D["future cron/control/deferred"] --> Q

  Q --> R["requestRuntimeCommandDrain"]
  R --> G{"runtimeCommandDrainActive?"}
  G -- yes --> X["return; keep queued"]
  G -- no --> S["set drainActive = true synchronously"]
  S --> P["selectNextRuntimeCommand"]
  P --> E["executeRuntimeCommand"]
  E --> T["executeTurnCommand"]
  T --> L["runRegularTurnLoop"]
  L --> F["finally clear drainActive"]
  F --> H{"queue still has command?"}
  H -- yes --> R
  H -- no --> I["idle"]
```

Instance isolation:

```text
main AgentRuntime
  runtimeCommandQueue
  runtimeCommandDrainActive
  activeTurn

child AgentRuntime A
  runtimeCommandQueue
  runtimeCommandDrainActive
  activeTurn

child AgentRuntime B
  runtimeCommandQueue
  runtimeCommandDrainActive
  activeTurn
```

---

## Core interface draft

New file `apps/spark-cli/packages/core/src/runtime/command-queue.ts`:

```ts
import type { TraceContext, TurnState } from "./deps.js";
import type { ExecuteTurnOptions, TurnResult } from "./types.js";

export type RuntimeCommandPriority = "now" | "next" | "later";
export type RuntimeCommandMode = "prompt" | "task-notification";
export type RuntimeCommandId = string & { readonly __runtimeCommandId: unique symbol };

export interface RuntimeCommandBase {
  readonly id: RuntimeCommandId;
  readonly mode: RuntimeCommandMode;
  readonly priority: RuntimeCommandPriority;
  readonly createdAt: Date;
  readonly traceContext: TraceContext;
}

export interface PromptRuntimeCommand extends RuntimeCommandBase {
  readonly mode: "prompt";
  readonly input: string;
  readonly attachments?: TurnState["attachments"];
  readonly options?: ExecuteTurnOptions;
  readonly resolve: (result: TurnResult) => void;
  readonly reject: (error: unknown) => void;
}

export interface TaskNotificationRuntimeCommand extends RuntimeCommandBase {
  readonly mode: "task-notification";
  readonly text: string;
  readonly source: "background_task";
  readonly taskId?: string;
  readonly toolUseId?: string;
}

export type RuntimeCommand =
  | PromptRuntimeCommand
  | TaskNotificationRuntimeCommand;
```

New file `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`:

```ts
import type { RuntimeCommand, TaskNotificationRuntimeCommand } from "../command-queue.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { TurnResult } from "../types.js";

export function enqueueRuntimeCommand(this: AgentRuntimeInternal, command: RuntimeCommand): void;
export function requestRuntimeCommandDrain(this: AgentRuntimeInternal): void;
export function hasActiveOrQueuedTurnWork(this: AgentRuntimeInternal): boolean;
export async function drainRuntimeCommandQueue(this: AgentRuntimeInternal): Promise<void>;
export async function executeRuntimeCommand(
  this: AgentRuntimeInternal,
  command: RuntimeCommand,
): Promise<TurnResult | void>;
export async function executeTaskNotificationCommand(
  this: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
): Promise<void>;
```

`executeTurn(...)` keeps its public signature; the old body migrates to the internal `executeTurnCommand(...)`.

---

## Phase general execution procedure

At the start of each phase:

- [ ] Read the current version of this plan: `sed -n '1,260p' apps/spark-cli/docs/design/v2/loop/runtime-command-queue-plan.md`
- [ ] Check the workspace: `git status --short`
- [ ] Review only the existing diff relevant to this phase.
- [ ] If file paths or interface names have changed, update this plan first.
- [ ] Write failing unit tests.
- [ ] Run the focused test, confirming the failure reason matches the target behavior.
- [ ] Implement the minimal code.
- [ ] Run the focused tests again.
- [ ] Run `git diff --check`.
- [ ] Do not commit.

---

## Phase 0: Plan Placement And Guard

**Goal:** Confirm the runtime queue prerequisite plan is independent of the subagent plan.

**Files:**

- Create: `apps/spark-cli/docs/design/v2/loop/runtime-command-queue-plan.md`
- Do not modify for this phase: `apps/spark-cli/docs/design/v2/tool/07-subagent-background-plan.md`

**Checklist:**

- [ ] This plan lives in `design/v2/loop`.
- [ ] The subagent plan does not carry runtime queue phases.
- [ ] This plan makes clear the queue is runtime instance scoped.
- [ ] This plan makes clear the child runtime queue is isolated from the main runtime queue.
- [ ] This plan makes clear `steerTurn(...)` is not merged into the outer queue in phase one.

**Verification:**

```bash
test -f apps/spark-cli/docs/design/v2/loop/runtime-command-queue-plan.md
git diff -- apps/spark-cli/docs/design/v2/tool/07-subagent-background-plan.md
git diff --check -- apps/spark-cli/docs/design/v2/loop/runtime-command-queue-plan.md apps/spark-cli/docs/design/v2/tool/07-subagent-background-plan.md
```

**Pass criteria:**

- The new plan file exists.
- The subagent plan has no runtime queue plan diff.
- The keyword scan has no output.
- `git diff --check` has no output.

---

## Phase 1: RuntimeCommandQueue Pure Foundation

**Goal:** Only add pure queue types and the priority dequeue policy, without changing runtime behavior.

**Files:**

- Create: `apps/spark-cli/packages/core/src/runtime/command-queue.ts`
- Create: `apps/spark-cli/packages/core/tests/runtime-command-queue.test.ts`

**Interface outputs:**

- `RuntimeCommandPriority`
- `RuntimeCommandMode`
- `RuntimeCommand`
- `createRuntimeCommandQueue()`
- queue methods: `enqueue`, `dequeue`, `peek`, `hasPending`, `size`, `snapshot`

**Checklist:**

- [ ] Write priority tests: `now` before `next`, `next` before `later`.
- [ ] Write same-priority FIFO tests.
- [ ] Write snapshot immutability tests.
- [ ] Implement the queue.
- [ ] Do not add prompt merge, cancel/remove, or orphaned permission handler.

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-command-queue.test.ts
```

**Pass criteria:**

- Pure queue tests pass.
- Runtime behavior is unchanged.
- `git diff --check` passes.

---

## Phase 2: Prompt Command Drain Gate

**Goal:** Make public `executeTurn(...)` submit a `prompt` command; the single drain gate is the only path into the turn body.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/internal.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/internal-methods.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/index.ts`
- Create: `apps/spark-cli/packages/core/src/runtime/methods/command-drain.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Interface outputs:**

- `executeTurnCommand(...)`: the old `executeTurn(...)` body.
- `enqueueRuntimeCommand(...)`
- `requestRuntimeCommandDrain(...)`
- `drainRuntimeCommandQueue(...)`
- `hasActiveOrQueuedTurnWork(...)`

**Checklist:**

- [ ] Migrate the current `executeTurn(...)` body to `executeTurnCommand(...)`.
- [ ] Keep the public `executeTurn(...)` signature unchanged.
- [ ] Initialize the instance-level queue and drain state in `AgentRuntime`.
- [ ] The drain entry sets busy synchronously before any await.
- [ ] `targetContinuationCandidate(...)` switches to `hasActiveOrQueuedTurnWork()`.
- [ ] Confirm no external path calls `executeTurnCommand(...)` directly.
- [ ] Keep the `steerTurn(...)` tests unchanged.

**Required tests:**

- [ ] `executeTurn serializes concurrent prompt commands on the same runtime`
- [ ] `executeTurn queues are isolated per runtime instance`
- [ ] `steerTurn still queues active-turn input`
- [ ] `target continuation does not start while runtime command drain is active`

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-command-queue.test.ts tests/runtime-tool-loop.test.ts
```

**Pass criteria:**

- Concurrent prompts on the same runtime serialize.
- Prompts on different runtimes do not block each other.
- Steering behavior is unchanged.
- Target continuation does not bypass drain busy.

---

## Phase 3: Task-Notification Command Mode

**Goal:** Replace the background notification's independent wake path with a `task-notification` command.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/background-notifications.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/internal.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/internal-methods.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-background.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-hooks.test.ts`

**Behavior:**

- `enqueueBackgroundTaskNotification(...)` only enqueues a `task-notification` command.
- An idle runtime is started into a model-only turn by the drain gate.
- A busy runtime only enqueues, continuing drain after the current command completes.
- The `task-notification` command skips the `UserPromptSubmit` hook.
- The provider-visible content is user-role XML, not a generic system wrapper.

**Checklist:**

- [ ] Delete or stop using `backgroundTaskNotificationWakeScheduled`.
- [ ] Delete or stop using the private pending notification array.
- [ ] The `task-notification` command uses `inputSource: "background_task"`.
- [ ] The `task-notification` command uses `inputVisibility: "model-only"`.
- [ ] The `task-notification` command uses `skipInputRecord: true`.
- [ ] The `task-notification` command uses `skipUserPromptSubmitHooks: true`.

**Required tests:**

- [ ] `idle task-notification command wakes main agent`
- [ ] `task-notification waits behind active prompt command`
- [ ] `task-notification skips UserPromptSubmit hook`
- [ ] `task-notification command is provider-visible user XML`

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/subagent-background.test.ts tests/runtime-hooks.test.ts
```

**Pass criteria:**

- No private wake state.
- Notifications wake through the command queue.
- Focused tests pass.

---

## Phase 4: Local-Agent Completion Producer Integration

**Goal:** local_agent completion connects to the runtime queue only as a `task-notification` producer; fix fake-notified.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/subagent/runner.ts`
- Create or Modify: `apps/spark-cli/packages/core/src/subagent/completion-notification.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime-task/notification.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-background.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-profile.test.ts`

**Behavior:**

- completion/failure/stopped share one local_agent notification helper.
- A task is marked notified only after the parent enqueue succeeds.
- `notified: true` is not written when enqueue throws.
- Duplicate finalize does not enqueue twice.
- Generic lifecycle does not depend on Explore-specific copy.

**Required tests:**

- [ ] `completed background local agent enqueues one task-notification`
- [ ] `failed background local agent enqueues failed task-notification`
- [ ] `stopped background local agent enqueues stopped task-notification`
- [ ] `enqueue failure does not mark task notified`
- [ ] `duplicate finalize does not enqueue duplicate task-notification`
- [ ] `general-purpose and custom background agents use the same lifecycle`

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/subagent-background.test.ts tests/subagent-explore.test.ts tests/subagent-profile.test.ts
```

**Pass criteria:**

- fake-notified is unreachable in tests.
- local_agent completion is delivered only through the runtime queue API.
- Focused tests pass.

---

## Phase 5: Foreground Local-Agent Auto-Background

**Goal:** A foreground local_agent converts to background after the configured timeout, keeping the same task/child runtime running.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/subagent/runner.ts`
- Create or Modify: `apps/spark-cli/packages/core/src/subagent/lifecycle.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime-task/registry.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/app/runtime-config.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-background.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

**Behavior:**

- Explicit `run_in_background: true` goes background directly.
- Foreground local_agent stays foreground by default.
- With `autoBackgroundMs > 0`, set a normal ref'd timeout.
- After the timeout the same task is marked background and the tool result returns `async_launched`.
- The child runtime keeps running.
- If the child finishes first, clear the timer and return the foreground final result.

**Required tests:**

- [ ] `foreground local agent completes before timeout and returns final result`
- [ ] `foreground local agent becomes background after timeout`
- [ ] `auto-background reuses same task id and output file`
- [ ] `auto-background timer is cleared when child finishes first`
- [ ] `auto-background completion wakes parent through task-notification command`

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/subagent-background.test.ts tests/subagent-explore.test.ts
```

**Pass criteria:**

- Foreground-to-background is the same task.
- The timer is not unref'd.
- Completion reuses the Phase 4 producer.

---

## Phase 6: Bash / Monitor Notification Producers

**Goal:** Bash/monitor completion connects last to the same runtime queue notification producer, without changing Bash execution semantics.

**Files:**

- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts`
- Modify: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/bash-run-conformance.test.ts`

**Behavior:**

- Bash/monitor completion enqueue `task-notification` command，priority `next`。
- The notification does not create a user-visible prompt.
- When busy, wait for the queue drain.
- Agent async_launched is not double-notified by the Bash tracker.

**Required tests:**

- [ ] `background Bash completion enqueues task-notification command`
- [ ] `background monitor completion enqueues task-notification command`
- [ ] `Bash notification wakes idle runtime`
- [ ] `Bash notification waits behind active prompt command`
- [ ] `Agent async_launched is not double-notified by Bash tracker`

**Focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-tool-loop.test.ts tests/bash-run-conformance.test.ts tests/subagent-background.test.ts
```

**Pass criteria:**

- Bash/monitor/local_agent share the same notification queue API.
- No double notification.

---

## Phase 7: Final Regression And Cleanup

**Goal:** Clean up patch-on-patch artifacts; confirm the queue groundwork is maintainable.

**Checklist:**

- [ ] Search for and delete duplicate busy flags.
- [ ] Search for and delete private notification wake/timer.
- [ ] Search for and delete catch-and-ignore enqueue failures.
- [ ] Confirm queue state exists only on the `AgentRuntime` instance.
- [ ] Confirm future slots have only type/module boundaries, no empty handlers.
- [ ] Confirm `steerTurn(...)` behavior was not accidentally changed.
- [ ] Confirm the child runtime queue is isolated from the parent queue.

**Verification:**

```bash
git diff --check
pnpm --filter @spark/core exec vitest run tests/runtime-command-queue.test.ts tests/subagent-background.test.ts tests/subagent-explore.test.ts tests/subagent-profile.test.ts tests/runtime-hooks.test.ts tests/runtime-tool-loop.test.ts tests/bash-run-conformance.test.ts
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core lint
pnpm typecheck
pnpm lint
```

**Pass criteria:**

- The unified queue/drain entry is done.
- Background subagent completion can wake the parent.
- Bash/monitor notification goes through the same producer.
- no fake running / no fake notified。
- typecheck/lint pass.

---

## Future Expansion Slots

These are not in current scope; they only define where future capabilities should go.

### Future A: Prompt Merge

Entry: `RuntimeCommandQueue` dequeue policy.

When continuous prompt merge is implemented in the future, only change the policy and prompt command metadata, not `executeTurnCommand(...)`.

### Future B: Cancel / Remove / Queue Snapshot

Entry: `RuntimeCommandQueue`.

Add `removeById`, `removeByFilter` and cancel pending id only when a real caller exists; do not add empty APIs now.

### Future C: Orphaned Permission Command

Entry: `RuntimeCommandMode` and the `executeRuntimeCommand(...)` switch.

Add priority selection when implementing; it must not be mixed into prompt merge.

### Future D: Deferred Tool Resume

Entry: command producer + meta prompt command.

When implemented in the future it is still driven by the drain gate, adding no parallel wake.

### Future E: Cron / Control Command

Entry: command producer.

cron/control only enqueues commands; busy judgment uniformly uses `hasActiveOrQueuedTurnWork()`.

### Future F: Background Sweep / Waiting Policy

Entry: drain loop post-command policy.

If future work waits for background tasks or does a sweep, only add a post-command policy; do not stuff polling into the producer.

---

## Phase overview

- [ ] Phase 0: Plan placement and guard.
- [ ] Phase 1: RuntimeCommandQueue pure foundation.
- [ ] Phase 2: Prompt command drain gate.
- [ ] Phase 3: Task-notification command mode.
- [ ] Phase 4: Local-agent completion producer integration.
- [ ] Phase 5: Foreground local-agent auto-background.
- [ ] Phase 6: Bash / monitor notification producers.
- [ ] Phase 7: Final regression and cleanup.

Enter the next phase only after the current phase's focused tests pass.
