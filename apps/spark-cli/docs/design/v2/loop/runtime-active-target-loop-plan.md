# Goal Continue Loop Runtime convergence plan

> This plan is a small-scope refactoring plan, not a rewrite of the background/subagent mechanism. Execute phase by phase; re-review this file and the current workspace diff before each phase starts; each phase must first add tests, confirm failure, implement, confirm pass, then move to the next phase. Do not create git commits unless the user explicitly asks in the current task.

**Goal:** Pull the goal continue loop, which already exists but is scattered in two places, back into `AgentRuntime`: `bootstrap/input-facade.ts` no longer maintains the `continueActiveTargetTurns()` while loop after ordinary prompts, and `core/runtime-command-queue.ts` no longer maintains the `continueTargetAfterTaskNotification()` while loop after task-notifications.

**Architecture:** The runtime owns a single unified active target continuation driver. Ordinary user prompts, background `task-notification`s, and the first continuation after `/goal` creates a target all only trigger this driver; the driver reads the active target, runtime command queue, running background projection and verifier config from current facts, without adding persistent deferred state.

**Tech Stack:** TypeScript, `AgentRuntime`, `RuntimeCommandQueue`, bootstrap input facade, session target, Vitest.

---

## Global constraints

- Only this plan and the current implementation are authoritative; do not reference other branches.
- This is a small-scope refactor: only migrate ownership of existing loops, no new background/subagent capability.
- Do not change subagent creation, execution, auto-backgrounding or completion-notification writing.
- Do not change background task output display and reading.
- Do not change the judgment semantics of active target completion verification.
- Do not change steer semantics; steer still only serves input inside the active turn and does not trigger the post-turn goal loop.
- Do not add global `deferredGoalVerification`, timers, polling, retries or fake-notified state.
- Do not fold the desktop/mobile external command queue semantics into this refactor.
- Do not add provider-visible copy.
- Do not introduce external-product-specific keywords in new code identifiers, comments, test names or user-visible copy.
- Do not commit automatically.

---

## Current problem

The same "whether to continue the active goal after a turn completes" policy is now written in two places:

1. Ordinary user prompt:
   - File: `apps/spark-cli/packages/bootstrap/src/app/input-facade.ts`
   - Current logic: after `runPromptTurn()` calls `deps.runtime.executeTurn(...)`, the bootstrap-local `continueActiveTargetTurns()` while loop keeps running the active target.

2. background task notification：
   - File: `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
   - Current logic: after the `task-notification` command finishes the notification turn, a handwritten `continueTargetAfterTaskNotification()` while loop keeps running the active target.

These two loops are essentially the same responsibility: after a turn completes, judge from current facts whether a verifier or continuation is needed. They are split across the bootstrap and core runtime layers, making task-notification a special path and letting later rules such as queue-aware yielding, verifier disabled and running background defer get duplicated or diverge.

---

## Target shape

The runtime provides a unified driver internally:

```ts
continueActiveTargetLoop({
  abortSignal,
  inputId,
  traceContext,
  trigger,
  verifyBeforeFirstContinue,
})
```

Call entries:

- After an ordinary user prompt command completes, the runtime command execution side calls the driver.
- After a background `task-notification` command completes, the runtime command execution side calls the same driver.
- For the first continuation after `/goal` creates a target, bootstrap's `continueActiveTarget` API asks the runtime to enqueue it; when the queue consumes that command it calls the same driver.

Key semantics:

- After an ordinary prompt: `trigger: "user-prompt"`, `verifyBeforeFirstContinue: true`.
- After a task-notification: `trigger: "task-notification"`, `verifyBeforeFirstContinue: true`.
- `/goal` first continuation: `trigger: "manual"`, `verifyBeforeFirstContinue: false`, keeping the old semantics of starting right after target creation, but it must first enter the runtime command queue.
- The automatic post-command driver checks `runtimeCommandQueue.hasPending()` before each continuation round; when there is a pending command it immediately stops this loop round and lets the queue drain.
- After consuming its own queue slot, the queued manual driver can start the first continuation round; after the first round, if there is a pending command, it stops this loop round and lets the queue drain.
- The driver keeps no global "previously deferred" state; the background completion notification itself is the next trigger source.
- When it is a task-notification and the verifier is disabled, do not interpret the notification as "unconditionally continue the active goal".

Implementation boundaries:

- `input-facade.ts` only owns the user input boundary: input history, attachments, custom command prompt, event subscription.
- The goal continue while loop no longer exists in the bootstrap layer.
- `runtime-command-queue.ts` no longer has a task-notification-specific goal while loop.
- `continueActiveTargetIfIdle(...)` stays as the existing single-shot runtime API; the new manual loop public API enqueues the `target-continuation-loop` command, and command drain internally reuses `executeTargetContinuationCommand(...)`, so the post-command driver does not re-queue itself.

---

## File scope

### Files that must change

- `apps/spark-cli/packages/core/src/runtime/types.ts`
- `apps/spark-cli/packages/core/src/runtime/command-queue.ts`
- `apps/spark-cli/packages/core/src/runtime/internal-methods.ts`
- `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/index.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/target-continuation-loop.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
- `apps/spark-cli/packages/bootstrap/src/app/input-facade.ts`
- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
- `apps/spark-cli/docs/design/v2/session-target.md`

### Files that must not change

- `apps/spark-cli/packages/core/src/subagent/runner.ts`
- `apps/spark-cli/packages/core/src/subagent/completion-notification.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/background-notifications.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/agent.ts`

---

## Phase 0: Baseline check

**Goal:** No code changes; confirm the current workspace and current implementation.

**Checklist:**

- [x] Inspect workspace status.

```bash
git status --short
git diff --name-status
git diff --cached --name-status
```

Pass criteria:

- Staged, unstaged and untracked file boundaries are clear.
- No commit was created.

- [x] Verify the two current loops.

```bash
rg -n "continueActiveTargetTurns|continueTargetAfterTaskNotification|hasPendingTaskNotificationCommand|executeTargetContinuationCommand|continueActiveTargetIfIdle|runtimeCommandQueue" \
  apps/spark-cli/packages/core/src \
  apps/spark-cli/packages/bootstrap/src
```

Pass criteria:

- `continueActiveTargetTurns` is in `input-facade.ts`.
- `continueTargetAfterTaskNotification` and `hasPendingTaskNotificationCommand` are in `runtime-command-queue.ts`.
- `executeTargetContinuationCommand` is in `target.ts`.
- `continueActiveTargetIfIdle` still exists as a single-shot API.

- [x] Confirm the existing background-running defer fix is still in place.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "continues active goals without verification while background tasks are running|defers goal completion verification while background tasks are still running"
```

Pass criteria:

- Both tests pass.
- In `target.ts`, running background defer only triggers when `verifyBeforeContinue === true`.

---

## Phase 1: Extract the Runtime-Owned Driver

**Goal:** Extract the unified active target loop inside the runtime; do not migrate callers yet.

**Files to change:**

- `apps/spark-cli/packages/core/src/runtime/types.ts`
- `apps/spark-cli/packages/core/src/runtime/command-queue.ts`
- `apps/spark-cli/packages/core/src/runtime/internal-methods.ts`
- `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/index.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/target-continuation-loop.ts`
- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**New types:**

```ts
export type ActiveTargetLoopTrigger =
  | "manual"
  | "user-prompt"
  | "task-notification";

export interface ContinueActiveTargetLoopOptions {
  abortSignal?: AbortSignal;
  inputId?: string;
  traceContext?: TraceContext;
  trigger: ActiveTargetLoopTrigger;
  verifyBeforeFirstContinue?: boolean;
}
```

**New runtime method:**

```ts
continueActiveTargetLoop(
  options: ContinueActiveTargetLoopOptions,
): Promise<TurnResult | null>;
```

**Implementation requirements:**

- The public method implementation goes in `apps/spark-cli/packages/core/src/runtime/methods/target-continuation-loop.ts`, responsible for enqueuing the `target-continuation-loop` command.
- The internal driver `runActiveTargetContinuationLoop(...)` goes in the same file, called when the queue consumes the command or from the post-command hook.
- The automatic post-command driver checks `this.runtimeCommandQueue.hasPending()` before each round starts.
- The queued manual driver does not yield to queue pending on the first round; after the first round it yields per the pending queue.
- Use `executeTargetContinuationCommand.call(this, ...)` to execute each verifier/continuation round.
- Do not call `continueActiveTargetIfIdle(...)`.
- The first round's `verifyBeforeContinue` comes from `verifyBeforeFirstContinue === true`.
- After each successful continuation, the next round sets `verifyBeforeContinue = true`.
- When `trigger === "task-notification"` and the verifier is disabled, return directly without direct continuation.

**Checklist:**

- [x] Add test: `runs the runtime-owned active target loop until verification stops it`.

Test points:

- Create an active target.
- The first verifier returns `passed: false` and a non-empty `nextAction`.
- The driver executes one continuation turn.
- The second verifier returns `passed: true`.
- The request order is `["verifier-fail", "continuation", "verifier-pass"]`.
- The return value is the continuation turn's `TurnResult`.

- [x] Run the new test, confirm it fails.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "runs the runtime-owned active target loop until verification stops it"
```

Failure criteria:

- `continueActiveTargetLoop` does not exist or is not exposed.

- [x] Add `ActiveTargetLoopTrigger` and `ContinueActiveTargetLoopOptions` in `types.ts`.
- [x] Add the `target-continuation-loop` runtime command in `command-queue.ts`.
- [x] Add `continueActiveTargetLoop(...)` in `internal-methods.ts`.
- [x] Add the public method declaration in `agent-runtime.ts`.
- [x] Implement `continueActiveTargetLoop(...)` in `target-continuation-loop.ts`.
- [x] Install `continueActiveTargetLoop(...)` in `methods/index.ts`.
- [x] Run the Phase 1 tests.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "runs the runtime-owned active target loop until verification stops it"
```

Pass criteria:

- Tests pass.
- `continueActiveTargetLoop(...)` does not call `continueActiveTargetIfIdle(...)`.
- `continueActiveTargetIfIdle(...)` is still kept.

---

## Phase 2: Wire the Prompt Command into the Driver, Remove the Bootstrap Loop

**Goal:** After an ordinary user prompt command completes, the runtime command execution side calls the driver; `input-facade.ts` no longer runs its own while loop.

**Files to change:**

- `apps/spark-cli/packages/core/src/runtime/types.ts`
- `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
- `apps/spark-cli/packages/bootstrap/src/app/input-facade.ts`
- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Interface adjustments:**

Add a post-turn driver option to the prompt command, so not every bare `runtime.executeTurn(...)` call gets widened into automatic goal continuation:

```ts
export interface ExecuteTurnOptions {
  ...
  continueActiveTargetAfterTurn?: boolean;
}
```

Runtime command execution side semantics:

```ts
const result = await this.executeTurnCommand(
  command.input,
  command.attachments,
  command.options,
);
const continuationResult =
  command.options?.continueActiveTargetAfterTurn === true
    ? await this.continueActiveTargetLoop({
        abortSignal: command.options.abortSignal,
        inputId: command.options.inputId,
        traceContext: command.options.traceContext ?? command.traceContext,
        trigger: "user-prompt",
        verifyBeforeFirstContinue: true,
      })
    : null;
command.resolve(continuationResult ?? result);
```

bootstrap semantics:

- `runPromptTurn()` only calls `deps.runtime.executeTurn(...)`.
- `runPromptTurn()` passes `continueActiveTargetAfterTurn: true` to `executeTurn(...)`.
- `input-facade.ts` deletes `continueActiveTargetTurns(...)`.
- The `continueActiveTarget` API changes to call `runtime.continueActiveTargetLoop(...)` with `verifyBeforeFirstContinue: false`.

**Checklist:**

- [x] Add core test: `prompt command can run post-turn active target loop when requested`.

Test points:

- Create an active target.
- Call `runtime.executeTurn("finish target", undefined, { continueActiveTargetAfterTurn: true })`.
- The first request is the user prompt.
- The verifier returns `passed: false` and a non-empty `nextAction`.
- The continuation request executes once.
- The second verifier returns `passed: true`.
- `executeTurn(...)` resolves to the continuation result.

- [x] Add core test: `plain executeTurn does not run post-turn active target loop without opt-in`.

Test points:

- Create an active target.
- Call `runtime.executeTurn("plain prompt")` without `continueActiveTargetAfterTurn`.
- Assert there is only the prompt request, no verifier or continuation request.

- [x] Add core test: `prompt post-turn active target loop propagates continuation errors`.

Test points:

- Create an active target.
- The prompt turn completes successfully.
- The verifier returns `passed: false` and a non-empty `nextAction`.
- The continuation request throws.
- `executeTurn(...)` does not swallow the error and ultimately rejects with the existing `Turn execution failed` wrapper, keeping the continuation error as the underlying cause.

- [x] Add core test: `manual active target loop starts without first verification`.

Test points:

- Create an active target.
- Call `runtime.continueActiveTargetLoop({ trigger: "manual", verifyBeforeFirstContinue: false })`.
- Assert the first request is a continuation, without running the verifier first.
- After the continuation, the next round runs the verifier per the existing policy.

- [x] Add core test: `manual active target loop queues behind an active prompt turn`.

Test points:

- Create an active target.
- Start a blocked ordinary prompt turn.
- Call `runtime.continueActiveTargetLoop({ trigger: "manual", verifyBeforeFirstContinue: false })`.
- Assert the manual loop does not settle early during the active prompt.
- After the prompt completes, the queue consumes the manual continuation command and starts the first continuation round.

- [x] Run the new Phase 2 core tests, confirm the first two fail.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "prompt command can run post-turn active target loop when requested|plain executeTurn does not run post-turn active target loop without opt-in|manual active target loop starts without first verification|manual active target loop queues behind an active prompt turn"
```

Failure criteria:

- `continueActiveTargetAfterTurn` is not in effect yet.
- The `runRuntimeCommand` prompt branch does not call the driver yet.

- [x] Add `continueActiveTargetAfterTurn?: boolean` to `ExecuteTurnOptions`.
- [x] Confirm `PromptRuntimeCommand` keeps reusing `ExecuteTurnOptions` without duplicating fields.
- [x] Change the `continueActiveTargetLoop(...)` public API: it only enqueues the `target-continuation-loop` command.
- [x] Change `runtime-command-queue.ts`: call the internal driver when consuming the `target-continuation-loop` command.
- [x] Change the prompt branch of `runtime-command-queue.ts`: after `executeTurnCommand(...)` call the driver per `continueActiveTargetAfterTurn`, and resolve with `continuationResult ?? result`.
- [x] Change `input-facade.ts`: delete `continueActiveTargetTurns(...)`.
- [x] Change `input-facade.ts`: `runPromptTurn()` passes `continueActiveTargetAfterTurn: true` to `executeTurn(...)`.
- [x] Change `input-facade.ts`: `continueActiveTarget` calls `runtime.continueActiveTargetLoop({ trigger: "manual", verifyBeforeFirstContinue: false })`.
- [x] Confirm the steer path does not pass `continueActiveTargetAfterTurn` and does not call `continueActiveTargetLoop(...)`.

```bash
rg -n "continueActiveTargetTurns|continueActiveTargetAfterTurn|continueActiveTargetLoop|steerTurn" apps/spark-cli/packages/bootstrap/src/app/input-facade.ts
```

Pass criteria:

- No results for `continueActiveTargetTurns`.
- `continueActiveTargetAfterTurn` appears only in the `executeTurn(...)` options of `runPromptTurn()`.
- `continueActiveTargetLoop` appears only in the `continueActiveTarget` API.
- The steer branch has no post-turn driver call.

- [x] Run the Phase 2 tests.

```bash
cd apps/spark-cli
./node_modules/.bin/vitest run packages/core/tests/runtime-tool-loop.test.ts -t "prompt command can run post-turn active target loop when requested|plain executeTurn does not run post-turn active target loop without opt-in|manual active target loop starts without first verification|manual active target loop queues behind an active prompt turn|continues an active target when idle and accounts usage"
./node_modules/.bin/vitest run packages/bootstrap/tests/session-persistence.test.ts -t "submitPrompt|routes sendInput\\(auto\\) into the active turn queue"
```

Pass criteria:

- The runtime prompt command runs the post-turn driver after opt-in.
- Bare `runtime.executeTurn(...)` behavior is not widened.
- `/goal` manual continuation still starts directly without running the verifier first.
- input-facade no longer holds a while loop.
- The steer path does not trigger the post-turn driver.

---

## Phase 3: Wire the Task Notification Command into the Same Driver

**Goal:** After the task-notification command finishes the notification turn, call the same runtime driver; delete the dedicated while loop.

**Files to change:**

- `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Implementation requirements:**

In the task-notification branch:

```ts
await this.executeTurnCommand(command.text, undefined, {
  inputSource: "background_task",
  inputVisibility: "model-only",
  recordedInputMessageId: messageId,
  skipInputRecord: true,
  skipUserPromptSubmitHooks: true,
  traceContext: command.traceContext,
});
await this.continueActiveTargetLoop({
  traceContext: command.traceContext,
  trigger: "task-notification",
  verifyBeforeFirstContinue: true,
});
```

Delete:

- `hasPendingTaskNotificationCommand(...)`
- `continueTargetAfterTaskNotification(...)`
- The `runtime-command-queue.ts` import of `executeTargetContinuationCommand`

**Checklist:**

- [x] Add test: `task notification trigger yields to queued runtime commands before another target iteration`.

Test points:

- Create an active target.
- enqueue background `task-notification`。
- After the notification turn, the verifier returns `passed: false`.
- The continuation turn starts and blocks.
- While the continuation is blocked, enqueue an ordinary user prompt.
- After the continuation completes, the driver sees `runtimeCommandQueue.hasPending()` and stops the second verifier round.
- The request order is `["notification", "verifier-fail", "continuation", "prompt"]`.

- [x] Add test: `task notification trigger does not continue active target when verification is disabled`.

Test points:

- Runtime config sets `targetCompletionVerification: { enabled: false }`.
- Create an active target.
- enqueue background `task-notification`。
- Assert only the notification request appears.
- Assert there is no verifier request.
- Assert there is no continuation request.

- [x] Run the new tests, confirm they fail.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "task notification trigger yields to queued runtime commands before another target iteration|task notification trigger does not continue active target when verification is disabled"
```

Failure criteria:

- The current task-notification-specific loop has no overall queue-aware yielding.
- When the verifier is disabled, a direct continuation appears after the notification.

- [x] Change `runtime-command-queue.ts`, deleting the dedicated task-notification goal loop.
- [x] Change the task-notification branch to call `this.continueActiveTargetLoop(...)` after the notification turn.
- [x] Run the Phase 3 tests.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "task notification trigger yields to queued runtime commands before another target iteration|task notification trigger does not continue active target when verification is disabled|runs pending background notifications before goal completion verification|continues the post-notification goal loop until verification stops it"
```

Pass criteria:

- `runtime-command-queue.ts` no longer has a task-notification-specific while loop.
- task-notification and user prompt reuse the same runtime-owned driver.
- A queued prompt is not overtaken by the notification follow-up.
- When the verifier is disabled, the notification does not start a direct continuation.

---

## Phase 4: Fill boundary tests

**Goal:** Cover the boundaries of no active target, running background defer, and queue-aware prompt opt-in.

**Files to change:**

- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Checklist:**

- [x] Add test: `task notification without active target only sends the notification turn`.

Test points:

- Do not set an active target.
- enqueue background `task-notification`。
- Assert there is only one model request.
- Assert the request content contains the notification.

- [x] Add test: `task notification target loop defers verification while another background task is running`.

Test points:

- First append a running `BackgroundTaskStarted` event.
- Create an active target.
- enqueue completed `task-notification`。
- Assert there is only the notification request.
- Assert there is no verifier request.
- Assert there is no continuation request.

- [x] Add test: `post-turn active target loop yields when a prompt is already queued`.

Test points:

- The first prompt command opts in to the post-turn driver.
- While the first prompt executes, enqueue a second prompt.
- After the first prompt completes, the driver sees queue pending and does not start the verifier.
- The second prompt executes first.

- [x] Run the Phase 4 tests.

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "task notification without active target only sends the notification turn|task notification target loop defers verification while another background task is running|post-turn active target loop yields when a prompt is already queued|defers goal completion verification while background tasks are still running"
```

Pass criteria:

- No active target means no extra model requests.
- Running background defer still only affects the verifier.
- The prompt post-turn driver respects queue pending.
- No new deferred state was added.

---

## Phase 5: Docs, cleanup, overall verification

**Goal:** Update the spec, clean up old names, run focused verification.

**Files to change:**

- `apps/spark-cli/docs/design/v2/session-target.md`
- The implementation and test files listed in this plan.

**Checklist:**

- [x] Update `apps/spark-cli/docs/design/v2/session-target.md` to add the following semantics:

```md
Active target post-turn continuation is owned by the runtime.
Bootstrap can request the runtime to run the post-turn active target loop for accepted user prompts, but bootstrap does not own the loop.
Background task notifications reuse the same runtime-owned active target loop after their model-only notification turn completes.
The loop reads current runtime/session facts each iteration and stops before continuation when the runtime command queue already has pending work.
```

- [x] Search for old loop names.

```bash
rg -n "continueActiveTargetTurns|continueTargetAfterTaskNotification|hasPendingTaskNotificationCommand|backgroundEnabled" \
  apps/spark-cli/packages/core \
  apps/spark-cli/packages/bootstrap \
  apps/spark-cli/docs
```

Pass criteria:

- No results for `continueActiveTargetTurns`.
- No results for `continueTargetAfterTaskNotification`.
- No results for `hasPendingTaskNotificationCommand`.
- No results for `backgroundEnabled`.

- [x] Search whether this diff adds plaintext external-product-specific keywords.

```bash
git diff -- apps/spark-cli/packages/core/src apps/spark-cli/packages/bootstrap/src apps/spark-cli/packages/core/tests apps/spark-cli/packages/bootstrap/tests apps/spark-cli/docs/design/v2/loop/runtime-active-target-loop-plan.md \
  | perl -ne 'BEGIN { @blocked = map { pack("H*", $_) } ("434c41554445", "436c61756465", "636c61756465") } for $word (@blocked) { if (index($_, $word) >= 0) { print; $found = 1 } } END { exit($found ? 1 : 0) }'
```

Pass criteria:

- The command has no output.
- Exit code is 0.

- [x] Run focused tests.

```bash
cd apps/spark-cli
./node_modules/.bin/vitest run packages/core/tests/runtime-tool-loop.test.ts
./node_modules/.bin/vitest run packages/core/tests/runtime-command-queue.test.ts packages/core/tests/runtime-cancel.test.ts packages/core/tests/runtime-compact.test.ts
./node_modules/.bin/vitest run packages/bootstrap/tests/session-persistence.test.ts -t "submitPrompt|routes sendInput\(auto\) into the active turn queue"
```

Pass criteria:

- All the focused tests above pass.
- A full run of `packages/bootstrap/tests/session-persistence.test.ts` currently still has pre-existing provider-visible prompt fixture failures; those are not a pass criterion for this runtime-owned loop change.

- [x] Run typecheck and lint.

```bash
cd apps/spark-cli
pnpm --filter @spark/core typecheck
pnpm --filter @spark/bootstrap typecheck
pnpm --filter @spark/core lint
pnpm --filter @spark/bootstrap lint
```

Pass criteria:

- `@spark/core` / `@spark/bootstrap` typecheck passes.
- Full lint is currently still blocked by the repo's pre-existing `max-lines` rule; the focused lint of files changed here has no new issues besides `max-lines`.

- [x] Run diff hygiene.

```bash
git diff --check
git status --short
```

Pass criteria:

- `git diff --check` passes.
- The workspace contains only expected files.
- No commit was created.

---

## Final acceptance checklist

- [x] The runtime owns the single active target continue while loop.
- [x] `input-facade.ts` no longer contains `continueActiveTargetTurns(...)`.
- [x] `runtime-command-queue.ts` no longer contains `continueTargetAfterTaskNotification(...)`.
- [x] Ordinary user prompts trigger the post-turn driver through runtime command opt-in.
- [x] Bare `runtime.executeTurn(...)` without opt-in does not automatically trigger the goal loop.
- [x] The first continuation after `/goal` creates a target goes through `continueActiveTargetLoop(...)` enqueue; after the queue consumes it, the first round does not run the verifier.
- [x] task-notification reuses the same `continueActiveTargetLoop(...)`.
- [x] The driver respects `runtimeCommandQueue.hasPending()` before each continuation round.
- [x] task-notification with the verifier disabled does not do direct continuation.
- [x] A running background task still defers the verifier and does not block a verifier-disabled manual continuation.
- [x] The steer active turn path does not trigger the post-turn driver.
- [x] No new global deferred state, timers, polling, retries or fake-notified fallbacks were added.
- [x] focused tests, typecheck, lint and diff check are done.
- [x] No commit was created.
