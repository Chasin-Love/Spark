import { describe, expect, it } from "vitest";
import {
  CoreErrorType,
  SessionEventType,
  createInputPreemptionAbortReason,
  createModelId,
  createModelProviderId,
  createSessionId,
  createTurnId,
  type SessionEvent,
  type SessionEventStorePort,
  type SessionId,
} from "@spark/contracts";
import { InMemoryRuntimeTaskRegistry } from "../src/runtime-task/registry.js";
import { createExploreSubagentPort } from "../src/subagent/runner.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

// A foreground Agent stopped before the child is ready: the parent session's subagent events must come in pairs, and no running subagent without a terminal state may be left behind.
// For the spec see step 11 of the execution flow in apps/spark-cli/docs/design/v2/tool/07-subagent.md.

const STOP_KINDS = [
  {
    label: "Stop",
    reason: () => new Error("v4 session stopped"),
    runtimeStop: { reason: "v4 session stopped" },
  },
  {
    label: "send-now",
    reason: () => createInputPreemptionAbortReason("v4 sendQueuedNow"),
    runtimeStop: { preserveQueueAutoDrainOnCancel: true, reason: "v4 sendQueuedNow" },
  },
] as const;

describe("foreground subagent stopped during startup", () => {
  for (const stopKind of STOP_KINDS) {
    it(`${stopKind.label} before SubagentSpawned writes no subagent events and stops the child`, async () => {
      const parent = new AbortController();
      const childStarted = createDeferred<void>();
      const childPersisted = createDeferred<void>();
      const readyResult = createDeferred<unknown>();
      const harness = createRunnerHarness({
        runExploreAgent: async (request) => {
          childStarted.resolve();
          await childPersisted.promise;
          // onSessionReady is still called after the child's persistence is done; once stopped it should refuse, letting the child wrap up.
          await request.onSessionReady?.().then(
            () => readyResult.resolve("resolved"),
            (error: unknown) => readyResult.resolve(error),
          );
          return { events: [], response: "unreachable", traceId: "trace_child" };
        },
      });

      const run = harness.port.run(harness.request(), { signal: parent.signal });
      await childStarted.promise;
      parent.abort(stopKind.reason());

      await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });
      childPersisted.resolve();
      expect(await readyResult.promise).toBeInstanceOf(Error);
      await harness.port.close?.();
      expect(harness.emitted).toEqual([]);
    });

    it(`${stopKind.label} while SubagentSpawned is written adds SubagentStopped after it`, async () => {
      const parent = new AbortController();
      const spawnedWriteStarted = createDeferred<void>();
      const spawnedWriteMayFinish = createDeferred<void>();
      const readyResult = createDeferred<unknown>();
      const harness = createRunnerHarness({
        emitParentEvent: async (event, log) => {
          log.push(`start:${event.type}`);
          if (event.type === SessionEventType.SubagentSpawned) {
            spawnedWriteStarted.resolve();
            await spawnedWriteMayFinish.promise;
          }
          log.push(`end:${event.type}`);
        },
        runExploreAgent: async (request) => {
          await request.onSessionReady?.().then(
            () => readyResult.resolve("resolved"),
            (error: unknown) => readyResult.resolve(error),
          );
          return { events: [], response: "unreachable", traceId: "trace_child" };
        },
      });

      const run = harness.port.run(harness.request(), { signal: parent.signal });
      await spawnedWriteStarted.promise;
      parent.abort(stopKind.reason());

      // The cancel result does not wait for event writes: SubagentSpawned has not finished writing, and the Agent has already returned cancelled.
      await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });
      expect(harness.log).toEqual([`start:${SessionEventType.SubagentSpawned}`]);

      spawnedWriteMayFinish.resolve();
      // After Spawned is written onSessionReady still refuses: the child wraps up and does not keep running inside a cancelled task.
      expect(await readyResult.promise).toBeInstanceOf(Error);
      await harness.port.close?.();
      expect(harness.log).toEqual([
        `start:${SessionEventType.SubagentSpawned}`,
        `end:${SessionEventType.SubagentSpawned}`,
        `start:${SessionEventType.SubagentStopped}`,
        `end:${SessionEventType.SubagentStopped}`,
      ]);
      expect(harness.emitted.at(-1)?.payload).toMatchObject({
        agentId: harness.agentId,
        parentToolCallId: harness.parentToolCallId,
        status: "failed",
        error:
          "Agent was cancelled before the subagent returned findings or background launch completed",
      });
    });
  }

  it("adds no SubagentStopped when the SubagentSpawned write itself fails", async () => {
    const parent = new AbortController();
    const spawnedWriteStarted = createDeferred<void>();
    const spawnedWriteMayFail = createDeferred<void>();
    const harness = createRunnerHarness({
      emitParentEvent: async (event, log) => {
        log.push(`start:${event.type}`);
        if (event.type === SessionEventType.SubagentSpawned) {
          spawnedWriteStarted.resolve();
          await spawnedWriteMayFail.promise;
          throw new Error("event store unavailable");
        }
      },
      runExploreAgent: async (request) => {
        await request.onSessionReady?.();
        return { events: [], response: "unreachable", traceId: "trace_child" };
      },
    });

    const run = harness.port.run(harness.request(), { signal: parent.signal });
    await spawnedWriteStarted.promise;
    parent.abort(new Error("v4 session stopped"));
    await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });

    spawnedWriteMayFail.resolve();
    await harness.port.close?.();
    expect(harness.log).toEqual([`start:${SessionEventType.SubagentSpawned}`]);
  });

  it("a stop entry that commits first while SubagentSpawned is written leaves only its own terminal", async () => {
    const spawnedWriteStarted = createDeferred<void>();
    const spawnedWriteMayFinish = createDeferred<void>();
    const harness = createRunnerHarness({
      emitParentEvent: async (event) => {
        if (event.type === SessionEventType.SubagentSpawned) {
          spawnedWriteStarted.resolve();
          await spawnedWriteMayFinish.promise;
        }
      },
      enqueueParentTaskNotification: () => {},
      runExploreAgent: async (request, options) => {
        await request.onSessionReady?.();
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw options?.signal?.reason ?? new Error("child aborted");
      },
    });

    // The parent did not cancel: owner close first wraps the task up as killed via stopTask and writes the terminal state, then cancels the child.
    const run = harness.port.run(harness.request(), { signal: new AbortController().signal });
    await spawnedWriteStarted.promise;
    const closing = harness.port.close?.();
    await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });
    spawnedWriteMayFinish.resolve();
    await closing;

    const stopped = harness.emitted.filter(
      (event) => event.type === SessionEventType.SubagentStopped,
    );
    expect(stopped).toHaveLength(1);
    expect(stopped[0]?.payload).toMatchObject({ agentId: harness.agentId, status: "stopped" });
  });

  it("a stop entry that commits before SubagentSpawned starts keeps Spawned from being written", async () => {
    const childStarted = createDeferred<void>();
    const childPersisted = createDeferred<void>();
    const readyResult = createDeferred<unknown>();
    const stoppedWriteStarted = createDeferred<void>();
    const stoppedWriteMayFinish = createDeferred<void>();
    const harness = createRunnerHarness({
      emitParentEvent: async (event, log) => {
        log.push(`start:${event.type}`);
        if (event.type === SessionEventType.SubagentStopped) {
          stoppedWriteStarted.resolve();
          await stoppedWriteMayFinish.promise;
        }
        log.push(`end:${event.type}`);
      },
      enqueueParentTaskNotification: () => {},
      runExploreAgent: async (request) => {
        childStarted.resolve();
        await childPersisted.promise;
        // Like the production child, the refusal of onSessionReady bubbles up directly and ends the child, without waiting any extra microtask.
        try {
          await request.onSessionReady?.();
        } catch (error) {
          readyResult.resolve(error);
          throw error;
        }
        return { events: [], response: "unreachable", traceId: "trace_child" };
      },
    });

    // The parent did not cancel: a single-item stop first wraps the task up as killed. A foreground task waits for SubagentStopped(stopped) to be written before cancelling the child,
    // and during this time the child becomes ready and must not write a SubagentSpawned ordered after the terminal state.
    const run = harness.port.run(harness.request(), { signal: new AbortController().signal });
    const outcome = run.then(
      () => undefined,
      (error: unknown) => error,
    );
    await childStarted.promise;
    const stopping = harness.port.stopTask?.(harness.agentId);
    await stoppedWriteStarted.promise;
    childPersisted.resolve();
    expect(await readyResult.promise).toBeInstanceOf(Error);
    // The result is decided by the registry's killed, regardless of which error arrives first: the same as a single-item stop after ready.
    expect(await outcome).toMatchObject({
      type: CoreErrorType.ToolCancelled,
      message: "Subagent was stopped by user",
    });

    stoppedWriteMayFinish.resolve();
    await stopping;
    await harness.port.close?.();
    expect(harness.log).toEqual([
      `start:${SessionEventType.SubagentStopped}`,
      `end:${SessionEventType.SubagentStopped}`,
    ]);
    expect(harness.emitted.at(-1)?.payload).toMatchObject({
      agentId: harness.agentId,
      status: "stopped",
    });
  });

  it("a parent stop and owner close in the same tick while SubagentSpawned is written still end with the stop terminal", async () => {
    const parent = new AbortController();
    const spawnedWriteStarted = createDeferred<void>();
    const spawnedWriteMayFinish = createDeferred<void>();
    const harness = createRunnerHarness({
      emitParentEvent: async (event) => {
        if (event.type === SessionEventType.SubagentSpawned) {
          spawnedWriteStarted.resolve();
          await spawnedWriteMayFinish.promise;
        }
      },
      enqueueParentTaskNotification: () => {},
      runExploreAgent: async (request) => {
        await request.onSessionReady?.();
        return { events: [], response: "unreachable", traceId: "trace_child" };
      },
    });

    const run = harness.port.run(harness.request(), { signal: parent.signal });
    await spawnedWriteStarted.promise;
    // The same order as production closeOwnedWork: first stop the foreground execution, then close the subagent owner in the same piece of synchronous code.
    parent.abort(new Error("session_closed"));
    const closing = harness.port.close?.();
    await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });
    spawnedWriteMayFinish.resolve();
    await closing;

    expect(
      harness.emitted.map(
        (event) => `${event.type}:${(event.payload as { status?: string }).status}`,
      ),
    ).toEqual([
      `${SessionEventType.SubagentSpawned}:running`,
      `${SessionEventType.SubagentStopped}:stopped`,
    ]);
  });

  it("does not write SubagentSpawned or remove the record when the task belongs to another execution", async () => {
    const registry = new InMemoryRuntimeTaskRegistry();
    const childStarted = createDeferred<void>();
    const childPersisted = createDeferred<void>();
    const harness = createRunnerHarness({
      registry,
      runExploreAgent: async (request) => {
        childStarted.resolve();
        await childPersisted.promise;
        await request.onSessionReady?.();
        return { events: [], response: "unreachable", traceId: "trace_child" };
      },
    });

    const run = harness.port.run(harness.request());
    await childStarted.promise;
    // The record of the same agentId already belongs to another execution: this execution no longer owns it, and can neither write Spawned nor remove it.
    registry.update(harness.agentId, (task) => ({ ...task, executionId: "another-execution" }));
    childPersisted.resolve();
    await expect(run).rejects.toThrow();

    expect(harness.emitted).toEqual([]);
    expect(registry.get(harness.agentId)).toMatchObject({ executionId: "another-execution" });
    await harness.port.close?.();
  });

  it("writes no subagent events when the child fails before it is ready", async () => {
    const harness = createRunnerHarness({
      runExploreAgent: async () => {
        throw new Error("child session store unavailable");
      },
    });

    await expect(harness.port.run(harness.request())).rejects.toThrow(
      "child session store unavailable",
    );
    await harness.port.close?.();
    expect(harness.emitted).toEqual([]);
  });

  it("a stop after ready still writes exactly one SubagentStopped", async () => {
    const parent = new AbortController();
    const childReady = createDeferred<void>();
    const harness = createRunnerHarness({
      runExploreAgent: async (request, options) => {
        await request.onSessionReady?.();
        childReady.resolve();
        await new Promise<void>((resolve) => {
          options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        throw options?.signal?.reason ?? new Error("child aborted");
      },
    });

    const run = harness.port.run(harness.request(), { signal: parent.signal });
    await childReady.promise;
    parent.abort(new Error("v4 session stopped"));
    await expect(run).rejects.toMatchObject({ type: CoreErrorType.ToolCancelled });
    await harness.port.close?.();

    expect(harness.emitted.map((event) => event.type)).toEqual([
      SessionEventType.SubagentSpawned,
      SessionEventType.SubagentStopped,
    ]);
  });

  for (const stopKind of STOP_KINDS) {
    it(`agent runtime: ${stopKind.label} during the SubagentSpawned write leaves no running subagent`, async () => {
      const harness = createRuntimeHarness();
      const pendingTurn = harness.runtime.executeTurn("Launch one foreground agent.");
      await harness.spawnedWriteStarted.promise;

      harness.runtime.stopActiveForegroundExecution(stopKind.runtimeStop);
      await expect(pendingTurn).rejects.toMatchObject({ type: CoreErrorType.TurnCancelled });

      harness.spawnedWriteMayFinish.resolve();
      await waitForCondition(async () =>
        (await harness.eventStore.getEvents(harness.sessionId)).some(
          (event) => event.type === SessionEventType.SubagentStopped,
        ),
      );
      await harness.runtime.executeTurn("next prompt");

      const events = await harness.eventStore.getEvents(harness.sessionId);
      const spawned = events.filter((event) => event.type === SessionEventType.SubagentSpawned);
      const stopped = events.filter((event) => event.type === SessionEventType.SubagentStopped);
      expect(spawned).toHaveLength(1);
      expect(stopped).toHaveLength(1);
      // The sequence numbers come from the same event store: both the desktop and a cold resume see Spawned first and then Stopped.
      expect(stopped[0]!.sequenceNumber).toBeGreaterThan(spawned[0]!.sequenceNumber);
      expect(stopped[0]!.payload).toMatchObject({
        agentId: (spawned[0]!.payload as { agentId: string }).agentId,
        status: "failed",
      });
      // A child stopped during the startup phase no longer runs: no model request was issued.
      expect(harness.childModelCalls()).toBe(0);
      await harness.runtime.close();
    });
  }
});

interface RunnerHarnessOptions {
  emitParentEvent?: (event: SessionEvent, log: string[]) => Promise<void>;
  enqueueParentTaskNotification?: Parameters<
    typeof createExploreSubagentPort
  >[0]["enqueueParentTaskNotification"];
  registry?: InMemoryRuntimeTaskRegistry;
  runExploreAgent: Parameters<typeof createExploreSubagentPort>[0]["runExploreAgent"];
}

let harnessIndex = 0;

function createRunnerHarness(options: RunnerHarnessOptions) {
  harnessIndex += 1;
  const agentId = `agent_startup_stop_${harnessIndex}`;
  const parentToolCallId = `call_startup_stop_${harnessIndex}`;
  const sessionId = createSessionId(`startup-stop-runner-${harnessIndex}`);
  const turnId = createTurnId(`startup-stop-runner-${harnessIndex}-turn`);
  const emitted: SessionEvent[] = [];
  const log: string[] = [];
  const port = createExploreSubagentPort({
    createAgentId: () => agentId,
    emitParentEvent: async (event) => {
      await options.emitParentEvent?.(event, log);
      emitted.push(event);
    },
    ...(options.enqueueParentTaskNotification
      ? { enqueueParentTaskNotification: options.enqueueParentTaskNotification }
      : {}),
    ...(options.registry ? { runtimeTaskRegistry: options.registry } : {}),
    runExploreAgent: options.runExploreAgent,
  });
  const request = () => ({
    agentType: "general-purpose",
    description: "Startup stop test",
    parentToolCallId,
    prompt: "Run slowly",
    sessionId,
    trace: {
      traceId: "trace_startup_stop_parent",
      spanId: "span_startup_stop_parent",
      sessionId,
      turnId,
    },
    turnId,
    workingDirectory: "/tmp/forge-subagent-startup-stop",
    workspaceRoot: "/tmp/forge-subagent-startup-stop",
  });
  return { agentId, emitted, log, parentToolCallId, port, request };
}

function createRuntimeHarness() {
  harnessIndex += 1;
  const sessionId: SessionId = createSessionId(`startup-stop-runtime-${harnessIndex}`);
  const spawnedWriteStarted = createDeferred<void>();
  const spawnedWriteMayFinish = createDeferred<void>();
  const eventStore = createTestSessionEventStore();
  let gated = false;
  // Only the parent session's SubagentSpawned write is stuck, and other events are persisted as usual.
  const gatedEventStore = new Proxy(eventStore, {
    get(target, property, receiver) {
      if (property === "append") {
        return async (event: SessionEvent) => {
          if (!gated && event.type === SessionEventType.SubagentSpawned) {
            gated = true;
            spawnedWriteStarted.resolve();
            await spawnedWriteMayFinish.promise;
          }
          return target.append(event);
        };
      }
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as SessionEventStorePort;
  let parentModelCalls = 0;
  let childModelCalls = 0;
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "yolo",
      modelSelection: {
        providerId: createModelProviderId("provider-test"),
        modelId: createModelId("parent-model"),
      },
      titleGeneration: { enabled: false },
      workingDirectory: "/workspace/project",
      // These cases are written for a foreground Agent, so turn off the "Agent always in the background" switch (07-subagent.md "Spark current implementation").
      subagents: { alwaysBackground: false },
    },
    {
      eventStore: gatedEventStore,
      modelFactory: createTestModelFactory({
        async generateText(request: any) {
          const toolNames = (request.tools ?? []).map((tool: any) => tool.name);
          if (!toolNames.includes("Agent")) {
            childModelCalls += 1;
            return modelText("child result");
          }
          parentModelCalls += 1;
          if (parentModelCalls > 1) return modelText(`parent reply ${parentModelCalls}`);
          return {
            finishReason: "tool-calls",
            providerMetadata: undefined,
            text: "",
            toolCalls: [
              {
                id: "call_startup_stop_agent",
                name: "Agent",
                input: {
                  description: "Startup stop child",
                  prompt: "CHILD: do the work.",
                  subagent_type: "general-purpose",
                },
              },
            ],
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      } as never),
    },
  );
  return {
    childModelCalls: () => childModelCalls,
    eventStore,
    runtime,
    sessionId,
    spawnedWriteMayFinish,
    spawnedWriteStarted,
  };
}

function modelText(text: string) {
  return {
    finishReason: "stop",
    providerMetadata: undefined,
    text,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  };
}

function createDeferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((innerResolve) => {
    resolve = innerResolve;
  });
  return { promise, resolve };
}

async function waitForCondition(predicate: () => boolean | Promise<boolean>): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 2000) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for condition");
}
