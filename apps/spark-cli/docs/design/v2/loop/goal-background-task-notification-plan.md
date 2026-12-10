# Goal Background Task Notification Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not create git commits unless the user explicitly asks in the current task.

**Goal:** Clarify goal / background task semantics: goal completion verification must wait for all running background work in the current session to settle, and every `<task-notification>` must first enter the model as a model-only synthetic user input before goal verification is allowed.

**Architecture:** Keep reusing the current `AgentRuntime` instance-level runtime command queue; do not rewrite the subagent system. `target-continuation` checks running background tasks in the session projection when the command executes; after the `task-notification` command finishes its own model turn, it decides from the queue state whether to trigger the post-notification goal loop.

**Tech Stack:** TypeScript, `AgentRuntime`, runtime command queue, session event projection, Vitest.

## Global Constraints

- Only this plan and the current implementation are authoritative; do not reference other branches.
- Do not introduce new background polling, timers, retries or fake-notified fallbacks.
- Do not rewrite the subagent system; this change only fixes the coordination boundary between goal verification and background notification.
- Do not introduce external product keywords in code identifiers, comments, test names or user-visible copy; use locally meaningful naming.
- Do not commit automatically.
- Each phase must first add tests and see the expected failure, then write the implementation, then pass the standard, before moving to the next phase.

---

## Reference Behavior

- The goal evaluation entry reads the task registry; if there is unfinished local agent / workflow / bash background work, remove this Stop hook evaluation and defer without running the verifier.
- After a background task settles, wake main via `task-notification`; the notification itself enters the model context first.
- When multiple background tasks finish simultaneously or in sequence, main should first consume the queued notifications; goal verification should only start when there is no running background task and no pending task-notification command.

## File Map

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
  - Add the background defer check for goal continuation.
  - Export a small helper for the runtime command queue to reuse, so the queue file does not need to understand projection details.
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
  - After the `task-notification` command finishes its own model turn, trigger the post-notification goal loop.
  - If there are still pending `task-notification` items in the queue, this post check is skipped directly.
- Test: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
  - Cover the running background task defer verifier.
  - Cover multiple pending task-notifications all entering the model first, with goal verification only afterwards.
- Modify: `apps/spark-cli/docs/design/v2/session-target.md`
  - Add a short spec section describing the defer semantics when an active goal meets background work.

## Phase 1: Running Background Task Defers Goal Verification

**Files:**
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/target.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Interfaces:**
- Produces:
  - `hasRunningBackgroundTaskForGoalContinuation(this: AgentRuntimeInternal): Promise<boolean>`
  - `executeTargetContinuationCommand(...)` calls this helper before the verifier.
- Consumes:
  - `this.rebuildProjection()`
  - `projection.backgroundTasks[].status`

**Checklist:**

- [ ] **Step 1: Write failing test for running background defer**

Add this test near existing target continuation tests in `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`:

```ts
  it("defers goal completion verification while background tasks are still running", async () => {
    const sessionId = createSessionId("runtime-target-defers-running-background");
    const eventStore = createTestSessionEventStore();
    const sessionStore = new RecordingSessionStore();
    const requests: any[] = [];

    await eventStore.append(
      createSessionEvent(SessionEventType.BackgroundTaskStarted, sessionId, {
        cancellable: true,
        command: "npm run test",
        startedAt: new Date(0),
        status: "running",
        taskId: "bg_goal_running",
        terminalId: "bg_goal_running",
        toolCallId: "tool_bg_goal_running",
        toolName: "Bash",
      }),
    );

    const runtime = new AgentRuntime(
      sessionId,
      { mode: "build", workingDirectory: "/tmp/forge-runtime-target-bg-defer" },
      {
        eventStore,
        modelAdapter: {
          async generateText(request: any) {
            requests.push(request);
            return {
              finishReason: "stop",
              model: request.model,
              providerMetadata: undefined,
              text: "unexpected verifier request",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
        sessionStore,
      },
    );

    await runtime.ensureSessionPersistedForExternalActivity("/goal Wait for background");
    await sessionStore.setTarget({
      objective: "Wait for background output before verification",
      sessionID: sessionId,
    });

    await expect(
      runtime.continueActiveTargetIfIdle({ verifyBeforeContinue: true }),
    ).resolves.toBeNull();

    expect(requests).toEqual([]);
  });
```

- [ ] **Step 2: Run failing test**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "defers goal completion verification while background tasks are still running"
```

Expected before implementation: fail because one verifier model request is made.

- [ ] **Step 3: Add background defer helper in `target.ts`**

Add below `targetContinuationCandidateForCommand(...)`:

```ts
export async function hasRunningBackgroundTaskForGoalContinuation(
  this: AgentRuntimeInternal,
): Promise<boolean> {
  const projection = await this.rebuildProjection();
  return projection.backgroundTasks.some((task) => task.status === "running");
}
```

- [ ] **Step 4: Call helper before verifier**

In `executeTargetContinuationCommand(...)`, immediately after `if (!target) return null;`, add:

```ts
  if (await hasRunningBackgroundTaskForGoalContinuation.call(this)) {
    this.logger?.info("Goal continuation deferred while background tasks are running", {
      ...traceContextToLogContext(traceContext),
      event: "target.continuation.deferred_background_running",
      module: "core.runtime",
      status: "waiting",
      targetId: target.targetID,
    });
    return null;
  }
```

- [ ] **Step 5: Run Phase 1 tests**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "defers goal completion verification while background tasks are still running"
```

Expected after implementation: pass.

**Phase 1 Pass Standard:**

- [ ] No verifier model request is emitted while any background task is `running`.
- [ ] `continueActiveTargetIfIdle({ verifyBeforeContinue: true })` resolves `null` instead of hanging or requeueing.
- [ ] No timer, polling, retry, or synthetic notification is introduced.

## Phase 2: Task Notification Wakes Goal Verification After Notifications Drain

**Files:**
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/runtime-command-queue.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

**Interfaces:**
- Consumes:
  - `executeTargetContinuationCommand.call(this, { traceContext, verifyBeforeContinue: true })`
  - `this.runtimeCommandQueue.snapshot()`
- Produces:
  - `hasPendingTaskNotificationCommand(this: AgentRuntimeInternal): boolean`
  - `continueTargetAfterTaskNotification(this: AgentRuntimeInternal, command: RuntimeCommand): Promise<void>`

**Checklist:**

- [ ] **Step 1: Write failing test for notification order before verifier**

Add this test near the existing `"queues background notifications behind target completion verification"` test in `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`:

```ts
  it("runs pending background notifications before goal completion verification", async () => {
    const sessionId = createSessionId("runtime-target-notification-before-verifier");
    const eventStore = createTestSessionEventStore();
    const sessionStore = new RecordingSessionStore();
    const requestOrder: string[] = [];
    let verifierCount = 0;

    const runtime = new AgentRuntime(
      sessionId,
      { mode: "build", workingDirectory: "/tmp/forge-runtime-target-notification-order" },
      {
        eventStore,
        modelAdapter: {
          async generateText(request: any) {
            const latestText = providerContentToText(
              request.messages.at(-1)?.content,
            );
            if (latestText.includes("<task-id>bg-notification-1</task-id>")) {
              requestOrder.push("notification-1");
              return {
                finishReason: "stop",
                model: request.model,
                providerMetadata: undefined,
                text: "processed notification 1",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            }
            if (latestText.includes("<task-id>bg-notification-2</task-id>")) {
              requestOrder.push("notification-2");
              return {
                finishReason: "stop",
                model: request.model,
                providerMetadata: undefined,
                text: "processed notification 2",
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            }
            if (latestText.includes("Verify whether the active session goal")) {
              verifierCount++;
              if (verifierCount === 1) {
                requestOrder.push("verifier-fail");
                return {
                  finishReason: "stop",
                  model: request.model,
                  providerMetadata: undefined,
                  text: JSON.stringify({
                    nextAction: "Continue after both background notifications.",
                    passed: false,
                    reason: "The background results are now available.",
                  }),
                  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
                };
              }
              requestOrder.push("verifier-pass");
              return {
                finishReason: "stop",
                model: request.model,
                providerMetadata: undefined,
                text: JSON.stringify({
                  nextAction: "",
                  passed: true,
                  reason: "The goal is complete after the continuation.",
                }),
                usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
              };
            }
            requestOrder.push("continuation");
            return {
              finishReason: "stop",
              model: request.model,
              providerMetadata: undefined,
              text: "continued target after notifications",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        } as never,
        sessionStore,
      },
    );

    await runtime.ensureSessionPersistedForExternalActivity("/goal Wait for notifications");
    await sessionStore.setTarget({
      objective: "Use both background notifications before verification",
      sessionID: sessionId,
    });

    runtime.enqueueBackgroundTaskNotification({
      text: "<task-notification><task-id>bg-notification-1</task-id><status>completed</status></task-notification>",
      traceContext: { sessionId, traceId: "trace_bg_notification_1" },
    });
    runtime.enqueueBackgroundTaskNotification({
      text: "<task-notification><task-id>bg-notification-2</task-id><status>completed</status></task-notification>",
      traceContext: { sessionId, traceId: "trace_bg_notification_2" },
    });

    await waitForCondition(() => requestOrder.includes("continuation"));

    expect(requestOrder).toEqual([
      "notification-1",
      "notification-2",
      "verifier-fail",
      "continuation",
      "verifier-pass",
    ]);
  });
```

- [ ] **Step 2: Run failing test**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "runs pending background notifications before goal completion verification"
```

Expected before implementation: fail because no verifier/continuation runs after notification commands, or verifier order is not guaranteed.

- [ ] **Step 3: Add pending-notification helper in `runtime-command-queue.ts`**

Add below `hasActiveOrQueuedTurnWork(...)`:

```ts
function hasPendingTaskNotificationCommand(this: AgentRuntimeInternal): boolean {
  return this.runtimeCommandQueue
    .snapshot()
    .some((candidate) => candidate.mode === "task-notification");
}
```

- [ ] **Step 4: Add post-notification goal continuation helper**

Add below `hasPendingTaskNotificationCommand(...)`:

```ts
async function continueTargetAfterTaskNotification(
  this: AgentRuntimeInternal,
  command: RuntimeCommand,
): Promise<void> {
  try {
    while (!hasPendingTaskNotificationCommand.call(this)) {
      const result = await executeTargetContinuationCommand.call(this, {
        traceContext: command.traceContext,
        verifyBeforeContinue: true,
      });
      if (!result) return;
    }
  } catch (error) {
    this.logger?.warn("Goal continuation after background notification failed", {
      ...traceContextToLogContext(command.traceContext),
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "target.continuation.after_background_notification_failed",
      module: "core.runtime",
    });
  }
}
```

- [ ] **Step 5: Invoke helper after notification model turn**

In the `command.mode === "task-notification"` branch, after `await this.executeTurnCommand(...)`, add:

```ts
      await continueTargetAfterTaskNotification.call(this, command);
```

The resulting branch should keep this order:

```ts
    if (command.mode === "task-notification") {
      const messageId = await persistBackgroundTaskNotificationCommand.call(
        this,
        command,
      );
      await this.executeTurnCommand(command.text, undefined, {
        inputSource: "background_task",
        inputVisibility: "model-only",
        recordedInputMessageId: messageId,
        skipInputRecord: true,
        skipUserPromptSubmitHooks: true,
        traceContext: command.traceContext,
      });
      await continueTargetAfterTaskNotification.call(this, command);
      return;
    }
```

- [ ] **Step 6: Run Phase 2 test**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "runs pending background notifications before goal completion verification"
```

Expected after implementation: pass.

**Phase 2 Pass Standard:**

- [ ] A task notification is sent to the model as `inputSource: "background_task"` before any goal verifier runs.
- [ ] If another `task-notification` command is already pending, the current notification does not start verifier.
- [ ] Once pending notifications are drained, post-notification goal loop can run verifier/continuation until verification stops it.
- [ ] If a background task is still `running`, Phase 1 helper still defers verifier.

## Phase 3: Document Runtime Semantics

**Files:**
- Modify: `apps/spark-cli/docs/design/v2/session-target.md`

**Interfaces:**
- Consumes:
  - Phase 1 behavior: running background task defers verifier.
  - Phase 2 behavior: notification turn is consumed before verifier.
- Produces:
  - A concise spec paragraph for future maintainers.

**Checklist:**

- [ ] **Step 1: Update session target spec**

Add this paragraph under the goal continuation / completion verification section in `apps/spark-cli/docs/design/v2/session-target.md`:

```md
When an active goal exists and the session has running background tasks, goal completion verification is deferred. Background task completion notifications are model-only synthetic user inputs and must be delivered to the model before the verifier decides whether the goal is complete. If multiple notifications are pending, the runtime drains those notifications first and only starts goal verification after no pending task notification remains and no background task is still running.
```

- [ ] **Step 2: Review doc wording**

Check:

```bash
rg -n "running background tasks|task notification|completion verification" apps/spark-cli/docs/design/v2/session-target.md
```

Expected: the new paragraph is present once and does not mention external product names.

**Phase 3 Pass Standard:**

- [ ] Spec documents exactly the behavior implemented in Phase 1 and Phase 2.
- [ ] No external product keyword is introduced into the spec wording.

## Phase 4: Regression Verification

**Files:**
- Test-only commands; no source edits unless a test failure identifies a real bug.

**Checklist:**

- [ ] **Step 1: Run focused runtime tests**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/runtime-tool-loop.test.ts -t "background Bash|target continuation|target completion verification|background notifications"
```

Expected: all selected tests pass.

- [ ] **Step 2: Run background subagent tests**

Run:

```bash
cd apps/spark-cli/packages/core
./node_modules/.bin/vitest run tests/subagent-background.test.ts tests/runtime-command-queue.test.ts
```

Expected: all tests pass.

- [ ] **Step 3: Run typecheck**

Run:

```bash
cd apps/spark-cli/packages/core
../../../../node_modules/.bin/tsc --noEmit
```

Expected: command exits 0.

- [ ] **Step 4: Run whitespace check**

Run from repo root:

```bash
git diff --check
```

Expected: command exits 0.

**Phase 4 Pass Standard:**

- [ ] Focused tests pass.
- [ ] Background subagent and command queue tests pass.
- [ ] Typecheck passes.
- [ ] `git diff --check` passes.

## Final Review Checklist

- [ ] No commit was created.
- [ ] `task-notification` still persists as model-only synthetic user input with `source: "background_task"`.
- [ ] `task-notification` still skips user prompt submit hooks.
- [ ] Goal verifier does not run while any projected background task is `running`.
- [ ] Goal verifier does not run before already queued task notifications are consumed.
- [ ] No new timer, polling loop, retry, or fallback queue was added.
- [ ] No code/test/doc naming uses external product keywords.
- [ ] The only runtime behavior change is goal continuation timing after background work.
