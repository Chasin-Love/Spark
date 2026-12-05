/**
 * driver x seat gate x real governor (docs/dynamic-workflow/concurrency.md "Retuning a live run"):
 * after the ceiling is pressed from 4 to 1, the working subagents park at the **next turn step**, while the one
 * with a tool running still sends its tool-side requests; raising releases by FIFO; cancelling an ask while parked rejects it together with the seat wait,
 * and frees no seat.
 *
 * The ask start and end walk **the production pair**: the start is `driver.startAsk`, the end is `node-settled` recorded by the engine via `driver.emit` -
 * the test calls emit directly to play the engine record().
 */

import { describe, expect, it } from "vitest";
import {
  SessionEventType,
  type ModelRequestAdmission,
  type SessionEvent,
  type SessionEventSink,
} from "@spark/contracts";
import {
  InMemoryJournalStore,
  type ActorRef,
  type InstanceRef,
  type RunEvent,
  type WorkflowReportSink,
} from "@spark/dynamic-workflow";
import { createWorkflowEscalationRegistry } from "../src/app/workflow-escalation-registry.js";
import { createJournalSequenceCapture } from "../src/app/dynamic-workflow-run-sequence-capture.js";
import { createAgentRuntimeWorkflowDriver } from "../src/app/workflow-driver.js";
import { createWorkflowConcurrencyGovernor } from "../src/app/workflow-concurrency-governor.js";
import { createWorkflowRunControl } from "../src/app/workflow-run-control.js";
import { createWorkflowRunSeatGate } from "../src/app/workflow-seat-gate.js";
import { fakeFileSystemPort, unsupportedExecutionPort } from "./workflow-driver.helpers.js";

const RUN = "run-seat";
const MODEL = { providerId: "prov", modelId: "alpha" } as never;
const actorOf = (ordinal: number): ActorRef => ({ siteId: "actor#1", ordinal });
const instanceOf = (ordinal: number): InstanceRef => ({ siteId: "ask#1", ordinal });

const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

/** Minimal actor runtime: captures the turn abortSignal (cancelAsk reaches the seat wait through it), can emit tool events. */
function stubRuntime() {
  const sinks = new Set<SessionEventSink>();
  let sessionId = "";
  let abortSignal: AbortSignal | undefined;
  const emit = (type: string, toolCallId: string): void => {
    const event = {
      id: `evt-${toolCallId}`,
      sessionId,
      type,
      timestamp: new Date(),
      traceId: "trace",
      sequenceNumber: 1,
      payload: { toolCallId, toolName: "WebSearch", startedAt: new Date() },
    } as unknown as SessionEvent;
    for (const sink of sinks) void sink.onSessionEvent(event);
  };
  return {
    executeTurn: (_input: string, _history: unknown, options?: { abortSignal?: AbortSignal }) => {
      abortSignal = options?.abortSignal;
      return new Promise<never>(() => {});
    },
    subscribeEvents(sink: SessionEventSink) {
      sinks.add(sink);
      return () => sinks.delete(sink);
    },
    getModelRef: () => MODEL,
    close: async () => {},
    closeBrowserSession: async () => {},
    signal: (): AbortSignal | undefined => abortSignal,
    toolStarted: (toolCallId: string) => emit(SessionEventType.ToolCallStarted, toolCallId),
    toolFinished: (toolCallId: string) => emit(SessionEventType.ToolCallResult, toolCallId),
    bind: (id: string) => {
      sessionId = id;
    },
  };
}

const silentSink: WorkflowReportSink = {
  askSubmitAttempted: () => {},
  askTurnEnded: () => {},
  askProgress: () => {},
  askStats: () => {},
  askFailed: () => {},
  askWaiting: () => {},
  askExecuting: () => {},
  askMutating: () => {},
  concurrencyChanged: () => {},
  stopRun: () => {},
  runStalled: () => {},
};

/** Assembles a driver with the gate and the real governor, and starts `count` subagents each with one ask in flight. */
async function startRun(count: number, limit: number) {
  const journal = new InMemoryJournalStore();
  journal.createRun({
    runId: RUN,
    caps: { maxConcurrency: limit },
    spentTokens: 0,
    status: "running",
  });
  const seatGate = createWorkflowRunSeatGate({ limit });
  const control = createWorkflowRunControl();
  control.bindSeatGate(seatGate);
  // The engine stand-in: only answers "this really changed" - the real-engine caps / journal / events half is
  // pinned by the dynamic-workflow-side engine-retune-concurrency test.
  const engineCalls: number[] = [];
  control.bind({
    setMaxConcurrency: (next) => {
      engineCalls.push(next);
      return true;
    },
  });

  const runtimes = Array.from({ length: count }, () => stubRuntime());
  const admissions: ModelRequestAdmission[] = [];
  const emitted: RunEvent[] = [];
  const emittedSequences: (number | undefined)[] = [];
  // Verbatim isomorphic to production launch: the driver receives the **intercepted** journal, and the emit hook looks up
  // the just-assigned sequence by event-object reference (dynamic-workflow-run-launch.ts). If the seat-gate wrapper swapped the object,
  // it shows here immediately.
  const sequenceCapture = createJournalSequenceCapture(journal);
  let index = 0;
  const driver = createAgentRuntimeWorkflowDriver({
    journal: sequenceCapture.journal,
    emit: (event) => {
      emitted.push(event);
      emittedSequences.push(sequenceCapture.sequenceOf(event));
    },
    escalationRegistry: createWorkflowEscalationRegistry(),
    executionPort: unsupportedExecutionPort(),
    fileSystemPort: fakeFileSystemPort({}),
    cwd: process.cwd(),
    runId: RUN,
    concurrency: createWorkflowConcurrencyGovernor({ defaultConcurrency: 16 }),
    seatGate,
    runtimeFactory: ({ sessionId, modelRequestAdmission }) => {
      const runtime = runtimes[index++]!;
      runtime.bind(sessionId);
      admissions.push(modelRequestAdmission!);
      return runtime as never;
    },
  })(silentSink);

  for (let ordinal = 1; ordinal <= count; ordinal++) {
    const session = await driver.createActorSession(actorOf(ordinal), {});
    driver.startAsk(session, instanceOf(ordinal), { instructions: "go", typed: false });
  }
  await flush();
  return {
    admissions,
    control,
    driver,
    emitted,
    emittedSequences,
    engineCalls,
    journal,
    runtimes,
    seatGate,
  };
}

describe("driver 侧座位闸门", () => {
  it("压低 4→1：后来的 turn step 逐个停驻，工具在跑的那个子代理照常发请求", async () => {
    const run = await startRun(4, 4);
    expect(run.seatGate.stats()).toEqual({ limit: 4, working: 4, parked: 0 });

    // One subagent holds two parallel tool calls; at the moment the ceiling presses down it is inside a tool.
    run.runtimes[0]!.toolStarted("tc-a");
    run.runtimes[0]!.toolStarted("tc-b");
    expect(run.control.setMaxConcurrency(1)).toBe(true);
    expect(run.engineCalls).toEqual([1]);
    expect(run.seatGate.stats().limit).toBe(1);

    // A tool-side request: the fast path hits, no parking - its owner was already working, already holding a seat.
    expect(run.admissions[0]!.tryAcquire?.({ model: MODEL })).toBeDefined();
    await run.admissions[0]!.acquire({ model: MODEL });
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 4, parked: 0 });

    // The next turn step of the other three: the fast path misses (the runner therefore emits queued -> waiting(slot)), then they park.
    run.admissions.slice(1).map((admission, offset) => {
      expect(admission.tryAcquire?.({ model: MODEL })).toBeUndefined();
      return admission.acquire({
        model: MODEL,
        signal: run.runtimes[offset + 1]!.signal()!,
      });
    });
    await flush();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });

    // After the tool finishes, the same subagent next request is a turn step - but it is the only one working right now,
    // within the ceiling, so it passes as usual (a ceiling of 1 always leaves room for one runner).
    run.runtimes[0]!.toolFinished("tc-a");
    run.runtimes[0]!.toolFinished("tc-b");
    expect(run.admissions[0]!.tryAcquire?.({ model: MODEL })).toBeDefined();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });
  });

  it("引擎记下的 node-settled 腾出座位并按 FIFO 放行一位；事件原样转交给 emit 钩子", async () => {
    const run = await startRun(3, 3);
    run.control.setMaxConcurrency(1);
    const granted: number[] = [];
    run.admissions.slice(0, 2).forEach((admission, offset) => {
      void admission.acquire({ model: MODEL }).then(() => granted.push(offset + 1));
    });
    await flush();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 2 });

    // Playing the engine record(): appendEvent first, then emit **the same object** (the engine.ts order).
    const settled: RunEvent = { type: "node-settled", instance: instanceOf(3), outcome: "ok" };
    const stored = run.journal.appendEvent(RUN, settled);
    run.driver.emit(settled);
    await flush();
    // The gate wrapper must pass down verbatim: the sequence capture is checked by **reference equality**; a swapped object cannot be back-resolved.
    expect(run.emitted.at(-1)).toBe(settled);
    expect(run.emittedSequences.at(-1)).toBe(stored.sequence);
    expect(granted).toEqual([1]);
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });
  });

  it("闸门没见过开始的 node-settled（命中缓存、world 节点）是严格无操作", async () => {
    const run = await startRun(2, 2);
    run.control.setMaxConcurrency(1);
    const granted: number[] = [];
    void run.admissions[0]!.acquire({ model: MODEL }).then(() => granted.push(1));
    await flush();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    // An ask hitting the import cache emits only one `node-settled { cached: true }`, never through startAsk;
    // world-read / world.run nodes live on another site family, likewise never through startAsk.
    run.driver.emit({
      type: "node-settled",
      instance: { siteId: "ask#1", ordinal: 42 },
      outcome: "ok",
      cached: true,
    });
    run.driver.emit({
      type: "node-settled",
      instance: { siteId: "world#1", ordinal: 1 },
      outcome: "ok",
    });
    await flush();
    expect(granted).toEqual([]);
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });
  });

  it("抬高上界按 FIFO 放行", async () => {
    const run = await startRun(4, 4);
    run.control.setMaxConcurrency(1);
    const granted: number[] = [];
    run.admissions.slice(1).forEach((admission, offset) => {
      void admission.acquire({ model: MODEL }).then(() => granted.push(offset + 2));
    });
    await flush();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 3 });

    expect(run.control.setMaxConcurrency(3)).toBe(true);
    await flush();
    expect(granted).toEqual([2, 3]);
    expect(run.seatGate.stats()).toEqual({ limit: 3, working: 3, parked: 1 });
  });

  it("停驻期间取消这个 ask：座位等待随 turn 的 abort 一起拒绝，且不腾座位", async () => {
    const run = await startRun(2, 2);
    run.control.setMaxConcurrency(1);
    const waiting = run.admissions[1]!.acquire({
      model: MODEL,
      signal: run.runtimes[1]!.signal()!,
    });
    await flush();
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 1 });

    // The engine cancelling an ask: abortInFlight calls cancelAsk (abort) first, then records node-settled; same order here.
    run.driver.cancelAsk(instanceOf(2));
    await expect(waiting).rejects.toThrow(/cancelled/);
    run.driver.emit({ type: "node-settled", instance: instanceOf(2), outcome: "cancelled" });
    await flush();
    // The cancelled one already held no seat while parked, so no seat may be freed again here.
    expect(run.seatGate.stats()).toEqual({ limit: 1, working: 1, parked: 0 });
  });

  it("从未被压低过的 run：闸门全程不介入，快路径逐次命中", async () => {
    const run = await startRun(3, 3);
    for (const admission of run.admissions) {
      expect(admission.tryAcquire?.({ model: MODEL })).toBeDefined();
      await admission.acquire({ model: MODEL });
    }
    expect(run.seatGate.stats()).toEqual({ limit: 3, working: 3, parked: 0 });
  });
});
