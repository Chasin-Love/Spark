// The tracking re-arm of a resumed dwf run (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md).
//
// The tracking of the submit path is done automatically by the tool executor when CreateWorkflow returns backgrounded; resume
// is a v4 command with no in-flight tool call, so the runtime needs a public method to synthesize a tool descriptor and go through the same
// trackBackgroundTask. Two testable consequences of missing it: the resumed run is not in the runtime-task registry
// (hasRunningBackgroundTasks is false -> the session is treated as idle and reclaimed, and the completion notification is lost), and there is no entry on the
// backgroundWorks panel (cancellable is unreachable -> it cannot be cancelled again after resume).
import { describe, expect, it, vi } from "vitest";
import {
  CREATE_WORKFLOW_TOOL_NAME,
  RESUME_WORKFLOW_RUN_TOOL_NAME,
  SessionEventType,
  createRootTraceContext,
  createSessionId,
  type DynamicWorkflowRunSnapshot,
  type SessionEvent,
} from "@spark/contracts";
import { workflowNotificationMetaSchema } from "@spark/shared/forge-protocol-v4";
import { AgentRuntime } from "../src/index.js";
import { InMemoryRuntimeTaskRegistry } from "../src/runtime-task/registry.js";
import { BackgroundTaskTracker } from "../src/tool/executor/background-tasks.js";
import type { ToolExecutorDeps } from "../src/tool/executor/types.js";
import type { ExecutableToolCall } from "../src/tool/types.js";
import { createTestSessionEventStore } from "./test-event-store.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function defer<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * A queue-style waitForTask stub that can settle a second time: each call hangs a new deferred, and settle consumes the oldest one in call
 * order. A single deferred in the scenario "cancel terminal state -> resume without restart" can only feed the first-round waiter, and the promise hung by the second-round re-arm
 * stays pending forever - and that is exactly the shape the full regression path of the terminal-state residue defect needs.
 */
interface TerminalQueue {
  resolve(value: DynamicWorkflowRunSnapshot): void;
}

function makeTerminalQueue(): TerminalQueue & {
  waitForTask(): Promise<DynamicWorkflowRunSnapshot>;
} {
  const pending: Deferred<DynamicWorkflowRunSnapshot>[] = [];
  return {
    waitForTask() {
      const deferred = defer<DynamicWorkflowRunSnapshot>();
      pending.push(deferred);
      return deferred.promise;
    },
    resolve(value) {
      pending.shift()?.resolve(value);
    },
  };
}

function makeRuntime(name: string): {
  runtime: AgentRuntime;
  events: SessionEvent[];
  terminal: TerminalQueue;
} {
  const terminal = makeTerminalQueue();
  const runtime = new AgentRuntime(
    createSessionId(name),
    { agentName: "dwf-track-test", workingDirectory: "/tmp/forge-dwf-track" },
    {
      eventStore: createTestSessionEventStore(),
      modelAdapter: {} as never,
      dynamicWorkflowRunPort: {
        async submit() {
          throw new Error("resume 重臂不应触发 submit");
        },
        async getTask() {
          return {
            runId: "dwfrun-1",
            taskId: "dwfrun-1",
            startedAt: new Date(),
            status: "running",
          };
        },
        waitForTask: () => terminal.waitForTask(),
        async cancel() {
          return true;
        },
        async listEvents() {
          return [];
        },
      } as never,
    },
  );
  const events: SessionEvent[] = [];
  runtime.subscribeEvents({ onSessionEvent: (event) => events.push(event) });
  return { runtime, events, terminal };
}

describe("trackResumedDynamicWorkflowRun", () => {
  it("登记 registry（回收护栏）并发出可取消的 workflow started 事件", async () => {
    const { runtime, events } = makeRuntime("dwf-track-started");

    await runtime.trackResumedDynamicWorkflowRun({
      runId: "dwfrun-1",
      toolCallId: "call-origin",
      name: "Nightly audit",
    });

    // Reclaim guardrail: while a resumed run is in flight, the session must never look idle.
    expect(runtime.hasRunningBackgroundTasks()).toBe(true);

    const started = events.find((event) => event.type === SessionEventType.BackgroundTaskStarted);
    expect(started?.payload).toMatchObject({
      cancellable: true,
      description: "Nightly audit",
      status: "running",
      taskId: "dwfrun-1",
      taskKind: "workflow",
      // The synthetic descriptor's id is the original toolCallId: the correlation key from tool card to detail page is kept across resume.
      toolCallId: "call-origin",
      toolName: "CreateWorkflow",
    });
    // Initiated by a command, not belonging to any model turn.
    expect(started?.turnId).toBeUndefined();
  });

  it("终态经 waiter 收口：resolve 后发出 completed 事件并退出 registry", async () => {
    const { runtime, events, terminal } = makeRuntime("dwf-track-settle");
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1" });

    terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "completed",
      output: "revived artifact",
    });
    await vi.waitFor(() => {
      expect(events.some((event) => event.type === SessionEventType.BackgroundTaskCompleted)).toBe(
        true,
      );
    });
    expect(runtime.hasRunningBackgroundTasks()).toBe(false);
  });

  it("同 runId 重复重臂是幂等的（poller 去重，不发第二个 started）", async () => {
    const { runtime, events } = makeRuntime("dwf-track-dedupe");
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-1" });
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-1" });

    const started = events.filter((event) => event.type === SessionEventType.BackgroundTaskStarted);
    expect(started).toHaveLength(1);
  });

  it("老 run 缺 toolCallId 时合成可观测的 resume 前缀 id，不冒充真实工具行", async () => {
    const { runtime, events } = makeRuntime("dwf-track-no-anchor");
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-old" });

    const started = events.find((event) => event.type === SessionEventType.BackgroundTaskStarted);
    expect((started?.payload as { toolCallId?: string }).toolCallId).toBe("resume-dwfrun-old");
    // Display name absent -> the fallback chain goes to taskId (the same semantics as the submit path; the UI handles it by fallbackName).
    expect((started?.payload as { description?: string }).description).toBe("dwfrun-old");
  });
});

// ————————————————————————————————————————————————
// Terminal residue reset (fix tier, apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Cancel and resume").
//
// Root cause: in the same process, cancel terminal state -> resume without restart, the existing registry entry carries the previous round's claim's
// notified:true, the {...existing} rebuild of registerRuntimeBackgroundTask does not reset it, and
// claimRuntimeBackgroundTaskNotification rejects on that basis - the terminal model notification of the resumed run is swallowed.
// The defect is independent of the tool name (today it is reached via the v4 command path under the CreateWorkflow name), so a CreateWorkflow descriptor is used here too;
// at the fix commit point lifecycleProvider does not yet recognize ResumeWorkflowRun.
// ————————————————————————————————————————————————
/** A unit-level fixture that constructs executor deps directly: registry + notification spy + event array + dwf port stub.*/
function makeUnitFixture(runId = "dwfrun-relive"): {
  deps: ToolExecutorDeps;
  events: SessionEvent[];
  notifications: { text: string; taskId?: string; originMeta?: unknown }[];
  registry: InMemoryRuntimeTaskRegistry;
  settleTerminal(value: DynamicWorkflowRunSnapshot): void;
} {
  const registry = new InMemoryRuntimeTaskRegistry();
  const events: SessionEvent[] = [];
  const notifications: { text: string; taskId?: string; originMeta?: unknown }[] = [];
  const terminal = makeTerminalQueue();
  const deps = {
    emitEvent: async (event: SessionEvent) => {
      events.push(event);
    },
    enqueueBackgroundTaskNotification: (notification: {
      text: string;
      taskId?: string;
      originMeta?: unknown;
    }) => {
      notifications.push(notification);
    },
    runtimeTaskRegistry: registry,
    dynamicWorkflowRunPort: {
      async getTask() {
        return { runId, taskId: runId, startedAt: new Date(), status: "running" };
      },
      waitForTask: () => terminal.waitForTask(),
      async cancel() {
        return true;
      },
    },
    sessionId: createSessionId("dwf-relive-unit"),
  } as unknown as ToolExecutorDeps;
  return {
    deps,
    events,
    notifications,
    registry,
    settleTerminal: (value) => terminal.resolve(value),
  };
}

describe("trackBackgroundTask 终态残留复位（单元级）", () => {
  it("重臂终态条目按新生命重盖 branchGeneration（cancel → rewind → resume 不被 stale-branch fencing 拦下）", async () => {
    const { deps, registry } = makeUnitFixture();
    // The previous lifecycle was registered at branch generation 3 and cancelled; then the user rewound, and the active branch generation advanced to 7.
    registry.setActiveBranchGeneration(3);
    registry.register({
      taskId: "dwfrun-relive",
      agentId: "dwfrun-relive",
      agentType: "local_dynamic_workflow",
      description: "nightly audit",
      startedAt: new Date(0),
      status: "killed",
      type: "local_dynamic_workflow",
      isBackgrounded: true,
      notified: true,
    });
    expect(registry.get("dwfrun-relive")?.branchGeneration).toBe(3);
    registry.setActiveBranchGeneration(7);

    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-resume-new", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-relive" },
      createRootTraceContext({ sessionId: createSessionId("dwf-relive-unit") }),
      undefined,
    );
    // Before the fix: update's {...existing} carries 3 into the new life, and runtime-command-generation would discard the new life's
    // task events as old-branch residue. The new life must be stamped with the current active branch generation.
    expect(registry.get("dwfrun-relive")?.branchGeneration).toBe(7);
    expect(registry.get("dwfrun-relive")?.status).toBe("running");
  });

  it("仍在 running 的既有条目重臂保持自己的 branchGeneration（不是新生命）", async () => {
    const { deps, registry } = makeUnitFixture();
    registry.setActiveBranchGeneration(3);
    registry.register({
      taskId: "dwfrun-relive",
      agentId: "dwfrun-relive",
      agentType: "local_dynamic_workflow",
      description: "nightly audit",
      startedAt: new Date(0),
      status: "running",
      type: "local_dynamic_workflow",
      isBackgrounded: true,
    });
    registry.setActiveBranchGeneration(7);
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-resume-new", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-relive" },
      createRootTraceContext({ sessionId: createSessionId("dwf-relive-unit") }),
      undefined,
    );
    expect(registry.get("dwfrun-relive")?.branchGeneration).toBe(3);
  });

  it("重臂既有终态条目：结算面复位、身份面保留，二次结算通知不被旧 claim 吞掉", async () => {
    const { deps, notifications, registry, settleTerminal } = makeUnitFixture();
    const startedAt = new Date(Date.UTC(2026, 7, 1, 8, 0, 0));
    // Preset the previous round's terminal residue: cancelled already settled, claim already consumed (notified:true), still hanging on the old failure
    // and old artifacts. The identity surface (parentToolCallId/startedAt) is the anchor of "the chain from tool card to detail page is kept across resume";
    // if the fix were mistakenly written as a whole rebuild that loses identity, the identity-surface assertion below must go red.
    registry.register({
      taskId: "dwfrun-relive",
      agentId: "dwfrun-relive",
      agentType: "local_dynamic_workflow",
      description: "nightly audit",
      startedAt,
      status: "killed",
      type: "local_dynamic_workflow",
      isBackgrounded: true,
      notified: true,
      error: "cancelled by user",
      completedAt: new Date(Date.UTC(2026, 7, 1, 9, 0, 0)),
      resultText: "旧产物",
      parentToolCallId: "call-create-origin",
    });

    const tracker = new BackgroundTaskTracker(deps);
    const toolCall: ExecutableToolCall = {
      id: "call-resume-new",
      name: CREATE_WORKFLOW_TOOL_NAME,
      input: {},
    };
    await tracker.trackBackgroundTask(
      toolCall,
      { status: "backgrounded", backgroundTaskId: "dwfrun-relive" },
      createRootTraceContext({ sessionId: createSessionId("dwf-relive-unit") }),
      undefined,
    );

    // Settlement surface reset: an entry in the running period must no longer hang on the previous round's notified/error/completedAt/resultText
    // (residual error/completedAt/resultText would make a running-period entry hang the old failure via update's ?? chain).
    const rearmed = registry.get("dwfrun-relive");
    expect(rearmed?.status).toBe("running");
    expect(rearmed?.notified).toBe(false);
    expect(rearmed?.error).toBeUndefined();
    expect(rearmed?.completedAt).toBeUndefined();
    expect(rearmed?.resultText).toBeUndefined();
    // Identity surface kept: parentToolCallId/startedAt stay as existing, and are not replaced by the descriptor of this re-arm.
    expect(rearmed?.parentToolCallId).toBe("call-create-origin");
    expect(rearmed?.startedAt).toBe(startedAt);

    // The terminal notification of the second settlement must be delivered: before the fix the residual notified:true made claim reject it and the notification was swallowed.
    settleTerminal({
      runId: "dwfrun-relive",
      taskId: "dwfrun-relive",
      startedAt: new Date(),
      status: "completed",
      output: "revived artifact",
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    expect(notifications[0]!.text).toContain("revived artifact");
  });
});

// ————————————————————————————————————————————————
// The manifest payload of the terminal notification (the emission point of docs/dynamic-workflow/transcript-and-notifications.md "Where the payload is minted").
// The payload is minted on the emission side, bounded, and goes through the whole pipeline with originMeta; the GUI renders manifest entries from it. A missing snapshot (lost)
// or a non-terminal state never carries it - an absent payload falls back to a bare title row.
// ————————————————————————————————————————————————
interface TerminalNotificationMeta {
  kind: "terminal";
  status: "completed" | "failed" | "cancelled";
  summary: string;
  result?: string;
  resultForm?: "prose" | "json";
  resultTruncated?: true;
  error?: string;
  reports?: { count: number; shown: number; preview: string[] };
  artifacts?: { id: string; kind: string; title?: string; version: number; contentType?: string }[];
  artifactsTruncated?: true;
  durationMs?: number;
}

/** Take notifications[0]'s workflowNotification (terminal branch), or undefined if none.*/
function terminalMetaOf(
  notification: { originMeta?: unknown } | undefined,
): TerminalNotificationMeta | undefined {
  const originMeta = notification?.originMeta as
    | { workflowNotification?: TerminalNotificationMeta }
    | undefined;
  const meta = originMeta?.workflowNotification;
  return meta?.kind === "terminal" ? meta : undefined;
}

describe("终态通知的 manifest 载荷", () => {
  it("completed：status/summary/result(prose)/reports/durationMs 齐备", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-manifest");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-m1", name: CREATE_WORKFLOW_TOOL_NAME, input: { name: "nightly audit" } },
      { status: "backgrounded", backgroundTaskId: "dwfrun-manifest" },
      createRootTraceContext({ sessionId: createSessionId("dwf-manifest") }),
      undefined,
    );
    const startedAt = new Date(Date.UTC(2026, 8, 1, 8, 0, 0));
    const completedAt = new Date(Date.UTC(2026, 8, 1, 8, 0, 5));
    settleTerminal({
      runId: "dwfrun-manifest",
      taskId: "dwfrun-manifest",
      startedAt,
      completedAt,
      status: "completed",
      output: "final prose artifact",
      reports: [{ title: "第一步" }, "第二步"],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    // summary comes from the same source as the title of the background result header (workflowTaskSubject -> input.name).
    expect(notifications[0]!.originMeta).toMatchObject({ title: "nightly audit" });
    expect(meta).toMatchObject({
      kind: "terminal",
      status: "completed",
      summary: "nightly audit",
      result: "final prose artifact",
      resultForm: "prose",
      durationMs: 5_000,
    });
    // A string artifact -> prose, never a truncation flag.
    expect(meta?.resultTruncated).toBeUndefined();
    // reports: count is the real total, and preview serializes each entry (the second is a plain string, as is).
    expect(meta?.reports).toEqual({
      count: 2,
      shown: 2,
      preview: [JSON.stringify({ title: "第一步" }, null, 2), "第二步"],
    });
  });

  it("reports.count 读快照的 reportCount（快照只带前 256 条 item）", async () => {
    const meta = await terminalMetaAfterSettle("dwfrun-manifest-count", {
      startedAt: new Date(Date.UTC(2026, 8, 1, 8, 0, 0)),
      completedAt: new Date(Date.UTC(2026, 8, 1, 8, 0, 5)),
      status: "completed",
      output: "done",
      reports: Array.from({ length: 256 }, (_, index) => `f${index + 1}`),
      reportCount: 65_536,
    });
    expect(meta?.reports?.count).toBe(65_536);
    expect(meta?.reports?.shown).toBe(8);
    expect(meta?.reports?.preview[0]).toBe("f1");
  });

  // ————————————————————————————————————————————————
  // The basis for duration (docs/dynamic-workflow/transcript-and-notifications.md "How long it took").
  // The regressed defect: it reported only "the life that this process itself settled", so the life produced by revision/resume (mostly cache
  // replay, seconds) became the duration of the whole lineage - four hours of work reported 12 seconds, while the tokens on the same card were the lineage total.
  // ————————————————————————————————————————————————

  /** Track a run and hand back its terminal payload.*/
  async function terminalMetaAfterSettle(
    runId: string,
    snapshot: Omit<DynamicWorkflowRunSnapshot, "runId" | "taskId">,
  ): Promise<TerminalNotificationMeta | undefined> {
    const { deps, notifications, settleTerminal } = makeUnitFixture(runId);
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: `call-${runId}`, name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: runId },
      createRootTraceContext({ sessionId: createSessionId(runId) }),
      undefined,
    );
    settleTerminal({ runId, taskId: runId, ...snapshot } as DynamicWorkflowRunSnapshot);
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    return terminalMetaOf(notifications[0]);
  }

  /** This life 12 seconds (the life produced by revision/resume), the lineage four hours.*/
  const AMENDED_LIFE = {
    startedAt: new Date(Date.UTC(2026, 8, 1, 12, 0, 0)),
    completedAt: new Date(Date.UTC(2026, 8, 1, 12, 0, 12)),
    status: "completed" as const,
  };

  it("lineage 的活动时长在场时报它，而不是本进程那一世", async () => {
    const meta = await terminalMetaAfterSettle("dwfrun-lineage", {
      ...AMENDED_LIFE,
      activeDurationMs: 4 * 3_600_000,
    });

    expect(meta?.durationMs).toBe(4 * 3_600_000);
    // The gate across the boundary: a payload rejected by the shared schema would keep the whole row from being stored (and the notification would be permanently lost),
    // and the number under this basis is several orders of magnitude larger than before - the upper bound must really be absent.
    expect(workflowNotificationMetaSchema.safeParse(meta).success).toBe(true);
  });

  it("端口不带 activeDurationMs（老端口 / 内存 journal）：退回本世，行为逐字不变", async () => {
    const meta = await terminalMetaAfterSettle("dwfrun-own-life", AMENDED_LIFE);

    expect(meta?.durationMs).toBe(12_000);
  });

  it("取大：lineage 值小于本世（老 run 的事件不全）时不少报本进程亲眼所见的那一段", async () => {
    const meta = await terminalMetaAfterSettle("dwfrun-floor", {
      ...AMENDED_LIFE,
      activeDurationMs: 3_000,
    });

    expect(meta?.durationMs).toBe(12_000);
  });

  it("只有 lineage 值、没有 completedAt 时也报得出", async () => {
    const meta = await terminalMetaAfterSettle("dwfrun-no-completed", {
      startedAt: new Date(Date.UTC(2026, 8, 1, 12, 0, 0)),
      status: "completed",
      activeDurationMs: 90_000,
    });

    expect(meta?.durationMs).toBe(90_000);
  });

  it("脏的 lineage 值（负数 / 非有限）读作说不出，不污染时长", async () => {
    const negative = await terminalMetaAfterSettle("dwfrun-negative", {
      ...AMENDED_LIFE,
      activeDurationMs: -1,
    });
    expect(negative?.durationMs).toBe(12_000);

    const notFinite = await terminalMetaAfterSettle("dwfrun-nan", {
      ...AMENDED_LIFE,
      activeDurationMs: Number.NaN,
    });
    expect(notFinite?.durationMs).toBe(12_000);

    // If neither source can say -> the whole field is absent (`—` on the card), and 0 is not written.
    const neither = await terminalMetaAfterSettle("dwfrun-neither", {
      startedAt: new Date(Date.UTC(2026, 8, 1, 12, 0, 0)),
      status: "completed",
      activeDurationMs: Number.POSITIVE_INFINITY,
    });
    expect(neither?.durationMs).toBeUndefined();
  });

  it("非字符串产物 → resultForm=json；>4000 产物截断且置 resultTruncated", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-json");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-m2", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-json" },
      createRootTraceContext({ sessionId: createSessionId("dwf-json") }),
      undefined,
    );
    // An object artifact that is >4000 characters when serialized.
    const big = "x".repeat(5_000);
    settleTerminal({
      runId: "dwfrun-json",
      taskId: "dwfrun-json",
      startedAt: new Date(),
      status: "completed",
      output: { blob: big },
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    expect(meta?.resultForm).toBe("json");
    expect(meta?.resultTruncated).toBe(true);
    expect(meta?.result?.length).toBe(4_000);
  });

  it("failed：error 落载荷；无产物则无 result/resultForm", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-failed");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-m3", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-failed" },
      createRootTraceContext({ sessionId: createSessionId("dwf-failed") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-failed",
      taskId: "dwfrun-failed",
      startedAt: new Date(),
      status: "failed",
      runStatus: "errored",
      error: "ask #12 exhausted budget",
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    // The tracker's `failed` is the three-terminal-state word `errored` on the manifest (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md).
    expect(meta).toMatchObject({
      kind: "terminal",
      status: "errored",
      error: "ask #12 exhausted budget",
    });
    expect(meta?.result).toBeUndefined();
    expect(meta?.resultForm).toBeUndefined();
  });

  it("lost（快照缺失）→ 无 manifest 载荷，仅保留三基字段", async () => {
    // When the dwf port is present lost is never recorded; when the port is entirely absent there is no snapshot source and no waiter, and tracking goes straight to lost.
    const notifications: { text: string; originMeta?: unknown }[] = [];
    const deps = {
      emitEvent: async () => {},
      enqueueBackgroundTaskNotification: (n: { text: string; originMeta?: unknown }) => {
        notifications.push(n);
      },
      runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
      sessionId: createSessionId("dwf-lost-unit"),
    } as unknown as ToolExecutorDeps;
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-m4", name: CREATE_WORKFLOW_TOOL_NAME, input: { name: "orphan" } },
      { status: "backgrounded", backgroundTaskId: "dwfrun-lost" },
      createRootTraceContext({ sessionId: createSessionId("dwf-lost") }),
      undefined,
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.originMeta).toEqual({
      backgroundSource: "workflow",
      title: "orphan",
      workId: "dwfrun-lost",
    });
  });

  // The chips payload of user-facing artifacts (docs/dynamic-workflow/authoring.md "How the user sees them"). This is the only data source of the notification row's chips;
  // cold restore reads it back as is through shared's zod, so the shape must align word for word with that schema.
  //
  // Warning on terminology: the artifacts here are what the script publishes for the user to see through `artifact.*`, and are two different things from `result`
  // on the same payload (the script's top-level return value, which the engine also calls an artifact internally).
  it("artifacts：只带 chip 画得下的字段，与 result 并列且互不影响", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-artifacts");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-a1", name: CREATE_WORKFLOW_TOOL_NAME, input: { name: "audit" } },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-artifacts",
      taskId: "dwfrun-artifacts",
      startedAt: new Date(),
      status: "completed",
      output: "the script's return value",
      artifacts: [
        {
          id: "report",
          kind: "file",
          title: "审计报告",
          contentType: "application/pdf",
          sourcePath: "out/report.pdf",
          version: 2,
          itemCount: 0,
          versions: [
            { version: 1, publishedAt: 1, bytes: 10 },
            { version: 2, publishedAt: 2, bytes: 4096 },
          ],
        },
        {
          id: "perf",
          kind: "chart",
          version: 1,
          itemCount: 7,
          versions: [{ version: 1, publishedAt: 3 }],
        },
      ],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    // Bytes / entries / provenance / spec deliberately do not enter the payload - they do not fit on a chip, and opening the side panel shows them.
    expect(meta?.artifacts).toEqual([
      { id: "report", kind: "file", title: "审计报告", version: 2, contentType: "application/pdf" },
      { id: "perf", kind: "chart", version: 1 },
    ]);
    expect(meta?.artifactsTruncated).toBeUndefined();
    // The top-level return value is still independently present: the two artifacts do not interfere with each other.
    expect(meta?.result).toBe("the script's return value");
  });

  // Deliverable (docs/dynamic-workflow/transcript-and-notifications.md "Artifact tiles"):
  // It is sorted to the front of the list - the cap of 8 can never cut it; only it carries description (the line the completion card reads out).
  it("artifacts：primary 带头进清单（第 9 件发布也不会被 8 的上界砍掉），description 只在它身上", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-artifacts-primary");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-a5", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts-primary" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts-primary") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-artifacts-primary",
      taskId: "dwfrun-artifacts-primary",
      startedAt: new Date(),
      status: "completed",
      artifacts: [
        ...Array.from({ length: 8 }, (_, index) => ({
          id: `a${index + 1}`,
          kind: "markdown",
          version: 1,
          itemCount: 0,
          description: "intermediate note",
          versions: [{ version: 1, publishedAt: 1, bytes: 8 }],
        })),
        {
          id: "report",
          kind: "markdown",
          title: "审计报告",
          description: "结论与修复建议",
          version: 2,
          itemCount: 0,
          primary: true,
          versions: [
            { version: 1, publishedAt: 9, bytes: 8, primary: true },
            { version: 2, publishedAt: 10, bytes: 9, primary: true },
          ],
        },
      ],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    expect(meta?.artifacts).toHaveLength(8);
    expect(meta?.artifacts?.[0]).toEqual({
      id: "report",
      kind: "markdown",
      title: "审计报告",
      version: 2,
      primary: true,
      description: "结论与修复建议",
    });
    expect(meta?.artifacts?.slice(1).map((artifact) => artifact.id)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
      "a5",
      "a6",
      "a7",
    ]);
    // The description of a non-deliverable does not enter the payload (it does not fit on a chip and is not needed).
    expect(meta?.artifacts?.slice(1).some((artifact) => "description" in artifact)).toBe(false);
    expect(meta?.artifactsTruncated).toBe(true);
    // The model-facing list likewise leads with the deliverable, and marks primary after the kind.
    const text = notifications[0]!.text;
    const primaryLine = text.indexOf("- report (markdown, primary, v2");
    expect(primaryLine).toBeGreaterThan(-1);
    expect(primaryLine).toBeLessThan(text.indexOf("- a1 (markdown, v1"));
    expect(text).toContain("The one marked primary is the deliverable");
  });

  it("artifacts：超过 8 件截断并置 artifactsTruncated；零件时两个键一起缺席", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-artifacts-many");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-a2", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts-many" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts-many") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-artifacts-many",
      taskId: "dwfrun-artifacts-many",
      startedAt: new Date(),
      status: "completed",
      artifacts: Array.from({ length: 10 }, (_, index) => ({
        id: `a${index + 1}`,
        kind: "markdown",
        version: 1,
        itemCount: 0,
        versions: [{ version: 1, publishedAt: 1, bytes: 8 }],
      })),
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    expect(meta?.artifacts).toHaveLength(8);
    expect(meta?.artifacts?.[7]?.id).toBe("a8");
    expect(meta?.artifactsTruncated).toBe(true);

    // Parts (the snapshot has no such key): the two fields are absent together, and not an empty array.
    const empty = makeUnitFixture("dwfrun-artifacts-none");
    const emptyTracker = new BackgroundTaskTracker(empty.deps);
    await emptyTracker.trackBackgroundTask(
      { id: "call-a3", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts-none" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts-none") }),
      undefined,
    );
    empty.settleTerminal({
      runId: "dwfrun-artifacts-none",
      taskId: "dwfrun-artifacts-none",
      startedAt: new Date(),
      status: "completed",
    });
    await vi.waitFor(() => {
      expect(empty.notifications).toHaveLength(1);
    });
    const emptyMeta = terminalMetaOf(empty.notifications[0]);
    expect(emptyMeta?.artifacts).toBeUndefined();
    expect(emptyMeta?.artifactsTruncated).toBeUndefined();
  });

  it("artifacts：未知 kind 的条目整条丢弃，其余 chip 不受牵连", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-artifacts-kind");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-a4", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts-kind" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts-kind") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-artifacts-kind",
      taskId: "dwfrun-artifacts-kind",
      startedAt: new Date(),
      status: "completed",
      artifacts: [
        // A new kind from a future version: letting it through would make the whole payload rejected by zod, and the other chips would vanish with it.
        {
          id: "future",
          kind: "hologram",
          version: 1,
          itemCount: 0,
          versions: [{ version: 1, publishedAt: 1 }],
        },
        {
          id: "notes",
          kind: "markdown",
          version: 1,
          itemCount: 0,
          versions: [{ version: 1, publishedAt: 2 }],
        },
      ],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    expect(meta?.artifacts).toEqual([{ id: "notes", kind: "markdown", version: 1 }]);
    // One was dropped => the list is partial.
    expect(meta?.artifactsTruncated).toBe(true);
  });

  // The payload travels the protocol with the turnHeader row, and exceeding a bound would make zod reject the row when it is stored - so every bound must be honored
  // **before construction**. This feeds the emission side's artifacts directly into that schema, and is the only hard evidence that the two sides do not drift.
  it("artifacts：越界的 id / version / contentType 整条或整键丢弃，产物恒可被 shared 的 zod 接受", async () => {
    const { deps, notifications, settleTerminal } = makeUnitFixture("dwfrun-artifacts-bounds");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-a5", name: CREATE_WORKFLOW_TOOL_NAME, input: {} },
      { status: "backgrounded", backgroundTaskId: "dwfrun-artifacts-bounds" },
      createRootTraceContext({ sessionId: createSessionId("dwf-artifacts-bounds") }),
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-artifacts-bounds",
      taskId: "dwfrun-artifacts-bounds",
      startedAt: new Date(),
      status: "completed",
      artifacts: [
        // id over 64: truncating would be fabricating an artifact that does not exist => the whole entry is dropped.
        { id: "x".repeat(65), kind: "file", version: 1, itemCount: 0, versions: [] },
        // A non-positive-integer version number => the whole entry is dropped.
        { id: "half", kind: "file", version: 1.5, itemCount: 0, versions: [] },
        // contentType over 255 => only this one decorative key is dropped, and the entry stays.
        {
          id: "ok",
          kind: "file",
          version: 1,
          contentType: "a/".repeat(200),
          itemCount: 0,
          versions: [],
        },
        // title over 120 => truncated (title is display text, and truncating it still makes sense).
        {
          id: "long",
          kind: "markdown",
          version: 1,
          title: "标".repeat(200),
          itemCount: 0,
          versions: [],
        },
      ],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    const meta = terminalMetaOf(notifications[0]);
    expect(meta?.artifacts?.map((artifact) => artifact.id)).toEqual(["ok", "long"]);
    expect(meta?.artifacts?.[0]).not.toHaveProperty("contentType");
    expect(meta?.artifacts?.[1]?.title).toHaveLength(120);
    expect(meta?.artifactsTruncated).toBe(true);
    // Emission-side artifacts -> shared's zod: the bounds on the two sides do not drift.
    expect(workflowNotificationMetaSchema.safeParse(meta).success).toBe(true);
  });

  it("Bash 后台通知不带 manifest 载荷（v1 只改 workflow 源）", async () => {
    const notifications: { text: string; originMeta?: unknown }[] = [];
    let resolveTerminal!: (snapshot: { status: string; result?: { exitCode?: number } }) => void;
    const terminalPromise = new Promise<{ status: string; result?: { exitCode?: number } }>(
      (resolve) => {
        resolveTerminal = resolve;
      },
    );
    const deps = {
      emitEvent: async () => {},
      enqueueBackgroundTaskNotification: (n: { text: string; originMeta?: unknown }) => {
        notifications.push(n);
      },
      runtimeTaskRegistry: new InMemoryRuntimeTaskRegistry(),
      executionPort: {
        waitForBackgroundTask: () => terminalPromise,
      },
      sessionId: createSessionId("dwf-bash-unit"),
    } as unknown as ToolExecutorDeps;
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      { id: "call-bash", name: "Bash", input: { command: "sleep 1", description: "wait" } },
      { status: "backgrounded", backgroundTaskId: "bash-bg" },
      createRootTraceContext({ sessionId: createSessionId("dwf-bash") }),
      undefined,
    );
    resolveTerminal({ status: "completed", result: { exitCode: 0 } });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    expect(notifications[0]!.originMeta).toEqual({
      backgroundSource: "bash",
      title: "wait",
      workId: "bash-bg",
    });
  });
});

// The full regression of the v4 path: cancel terminal state -> resume without restart -> second settlement. The main assertion is the spy
// runtime.enqueueBackgroundTaskNotification (reachable through the default wiring of runtime-tools.ts);
// the BackgroundTaskCompleted event is emitted whether claimed or not, and cannot pin the behavior of "swallowing the notification".
describe("trackResumedDynamicWorkflowRun 终态残留复位（v4 路径回归）", () => {
  it("cancel 结算后再重臂同 runId：两轮终态各送达一次通知且内容可分辨", async () => {
    const { runtime, events, terminal } = makeRuntime("dwf-track-relive");
    const recorded: string[] = [];
    vi.spyOn(runtime, "enqueueBackgroundTaskNotification").mockImplementation(
      (notification: { text: string }) => {
        // Only record, do not really enqueue: enqueueing would start a model turn through the runtime command queue (task-notification ->
        // executeTurnCommand), and the test has no model; this case pins "whether the notification is swallowed by claim".
        recorded.push(notification.text);
      },
    );

    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-origin" });
    terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(recorded).toHaveLength(1);
    });
    expect(recorded[0]).toMatch(/stopped/i);

    // In the same process cancel terminal state -> resume without restart: re-arm the same runId and settle a second time.
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-origin" });
    terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "completed",
      output: "second life",
    });
    await vi.waitFor(() => {
      expect(recorded).toHaveLength(2);
    });
    // The two rounds' contents are distinguishable: cancelled vs completed (carrying new artifacts).
    expect(recorded[1]).toMatch(/completed/i);
    expect(recorded[1]).toContain("second life");

    // Auxiliary assertion: each of the two rounds emits BackgroundTaskCompleted once (it is emitted whether claimed or not, so it cannot pin swallowing the notification,
    // and only proves that both rounds' settlements ran to the end).
    const completions = events.filter(
      (event) => event.type === SessionEventType.BackgroundTaskCompleted,
    );
    expect(completions).toHaveLength(2);
  });
});

// ————————————————————————————————————————————————
// feat tier (2026-08-29): the name ResumeWorkflowRun itself must be claimed by the tracking pipeline -
// after isDynamicWorkflowRunDispatchToolName expanded its names, the resume entry and the new start entry are isomorphic to the tracker
// (taskType, panel taskKind, cancellable, notification format and registry re-arm semantics are all consistent).
// ————————————————————————————————————————————————
describe("ResumeWorkflowRun 的追踪分派", () => {
  /** The real output shape of the ResumeWorkflowRun tool (the executor triggers tracking from the backgrounded in it).*/
  function resumeOutput(runId: string): Record<string, unknown> {
    return {
      ok: true,
      runId,
      response: "resumed in the background",
      status: "backgrounded",
      backgroundTaskId: runId,
    };
  }

  it("走 dwf 生命周期：registry 在册、workflow 面板条目可取消、终态通知携产物与 reports", async () => {
    const { deps, events, notifications, registry, settleTerminal } =
      makeUnitFixture("dwfrun-feat");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      {
        id: "call-resume-1",
        name: RESUME_WORKFLOW_RUN_TOOL_NAME,
        input: { run_id: "dwfrun-feat" },
      },
      resumeOutput("dwfrun-feat"),
      createRootTraceContext({ sessionId: createSessionId("dwf-feat") }),
      undefined,
    );

    // The reclaim guardrail is in the registry + taskType belongs to dwf (if absent, registerRuntimeBackgroundTask returns directly,
    // and the session reclaim guardrail and TaskOutput visibility are both lost).
    expect(registry.get("dwfrun-feat")).toMatchObject({
      taskType: "local_dynamic_workflow",
      type: "local_dynamic_workflow",
      status: "running",
      parentToolCallId: "call-resume-1",
    });
    // Panel entry: taskKind "workflow" + cancellable (port present -> cancel is reachable).
    const started = events.find((event) => event.type === SessionEventType.BackgroundTaskStarted);
    expect(started?.payload).toMatchObject({
      cancellable: true,
      status: "running",
      taskId: "dwfrun-feat",
      taskKind: "workflow",
      toolCallId: "call-resume-1",
      toolName: RESUME_WORKFLOW_RUN_TOOL_NAME,
    });
    // Port present -> there is a snapshot provider -> never lands on lost.
    expect(
      events.some(
        (event) =>
          event.type === SessionEventType.BackgroundTaskCompleted &&
          (event.payload as { status?: string }).status === "lost",
      ),
    ).toBe(false);

    settleTerminal({
      runId: "dwfrun-feat",
      taskId: "dwfrun-feat",
      startedAt: new Date(),
      status: "completed",
      output: "resumed artifact",
      reports: [{ title: "中途产物" }],
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });
    // formatWorkflowTaskNotification: serializeWorkflowArtifact output + the reports section +
    // workflow originMeta (the background result header, workId ≡ runId).
    expect(notifications[0]!.text).toContain("resumed artifact");
    expect(notifications[0]!.text).toContain("中途产物");
    expect(notifications[0]!.originMeta).toMatchObject({
      backgroundSource: "workflow",
      workId: "dwfrun-feat",
    });
  });

  it("parentToolCallId 首次登记为 resume 工具行 id，二次重臂按 existing 合并语义保持", async () => {
    const { deps, notifications, registry, settleTerminal } = makeUnitFixture("dwfrun-again");
    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      {
        id: "call-resume-a",
        name: RESUME_WORKFLOW_RUN_TOOL_NAME,
        input: { run_id: "dwfrun-again" },
      },
      resumeOutput("dwfrun-again"),
      createRootTraceContext({ sessionId: createSessionId("dwf-again") }),
      undefined,
    );
    expect(registry.get("dwfrun-again")?.parentToolCallId).toBe("call-resume-a");

    // The second re-arm in the cancel->resume loop: it must happen **after** the first round's terminal settlement
    // (settlement removes the poller, and only then does the re-arm really rebuild the entry - while the poller is still there the second call is blocked by dedup, which is the existing idempotent semantics).
    settleTerminal({
      runId: "dwfrun-again",
      taskId: "dwfrun-again",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });

    // The existing merge semantics keep the **first** resume tool row id and do not replace it with the new descriptor - the join key is stable,
    // and no assertion of "replaced with a new row" is made.
    await tracker.trackBackgroundTask(
      {
        id: "call-resume-b",
        name: RESUME_WORKFLOW_RUN_TOOL_NAME,
        input: { run_id: "dwfrun-again" },
      },
      resumeOutput("dwfrun-again"),
      createRootTraceContext({ sessionId: createSessionId("dwf-again") }),
      undefined,
    );
    expect(registry.get("dwfrun-again")?.parentToolCallId).toBe("call-resume-a");
    expect(registry.get("dwfrun-again")?.status).toBe("running");
  });

  // The production first chain: CreateWorkflow starts -> terminal state -> ResumeWorkflowRun resumes. The registry entry, through the
  // existing merge semantics, keeps the original CreateWorkflow tool row's parentToolCallId - the detail page join
  // does not break across resume (reaching the same result by a different road from the v4 path's synthesis of the original toolCallId).
  it("混合场景：CreateWorkflow 首链条目被 ResumeWorkflowRun 重臂后 join 键不断链", async () => {
    const { deps, registry } = makeUnitFixture("dwfrun-mixed");
    registry.register({
      taskId: "dwfrun-mixed",
      agentId: "dwfrun-mixed",
      agentType: "local_dynamic_workflow",
      description: "first life",
      startedAt: new Date(),
      status: "killed",
      type: "local_dynamic_workflow",
      isBackgrounded: true,
      notified: true,
      parentToolCallId: "call-create-origin",
    });

    const tracker = new BackgroundTaskTracker(deps);
    await tracker.trackBackgroundTask(
      {
        id: "call-resume-mixed",
        name: RESUME_WORKFLOW_RUN_TOOL_NAME,
        input: { run_id: "dwfrun-mixed" },
      },
      resumeOutput("dwfrun-mixed"),
      createRootTraceContext({ sessionId: createSessionId("dwf-mixed") }),
      undefined,
    );

    expect(registry.get("dwfrun-mixed")?.parentToolCallId).toBe("call-create-origin");
  });

  // Name-surface recheck of the fix-tier behavior: after the ResumeWorkflowRun descriptor re-arms a terminal-residue entry, the second settlement's notification
  // is not swallowed by the old claim.
  it("终态结算后再经 ResumeWorkflowRun 重臂同 runId：通知不被吞（fix 档行为的名字面）", async () => {
    const { deps, notifications, registry, settleTerminal } = makeUnitFixture("dwfrun-cycle");
    const tracker = new BackgroundTaskTracker(deps);
    const toolCall = {
      id: "call-resume-cycle",
      name: RESUME_WORKFLOW_RUN_TOOL_NAME,
      input: { run_id: "dwfrun-cycle" },
    };
    const traceContext = createRootTraceContext({ sessionId: createSessionId("dwf-cycle") });

    await tracker.trackBackgroundTask(
      toolCall,
      resumeOutput("dwfrun-cycle"),
      traceContext,
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-cycle",
      taskId: "dwfrun-cycle",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(1);
    });

    await tracker.trackBackgroundTask(
      toolCall,
      resumeOutput("dwfrun-cycle"),
      traceContext,
      undefined,
    );
    settleTerminal({
      runId: "dwfrun-cycle",
      taskId: "dwfrun-cycle",
      startedAt: new Date(),
      status: "completed",
      output: "third life",
    });
    await vi.waitFor(() => {
      expect(notifications).toHaveLength(2);
    });
    expect(notifications[1]!.text).toContain("third life");
    expect(registry.get("dwfrun-cycle")?.status).toBe("completed");
  });
});

// ————————————————————————————————————————————————
// feat tier (2026-09-03, docs/dynamic-workflow/launch.md): the CreateWorkflow descriptor synthesized by the hub's direct start
// (input = { name, saved: {...} }, id = launch-<uuid>) goes through the same trackBackgroundTask, and
// the terminal notification subject / originMeta it produces is field-by-field isomorphic to the model tool path (input = { name }) - invariant 1:
// the runs of the two paths are indistinguishable to the notification (distinguishable only by the toolCallId prefix).
// ————————————————————————————————————————————————
describe("直接启动合成 toolCall 的通知同形", () => {
  it("launch- 描述子（含 saved 袋）与工具路径产出同一 subject / originMeta", async () => {
    // Tool path: input.name determines the subject.
    const tool = makeUnitFixture("dwfrun-parity");
    const toolTracker = new BackgroundTaskTracker(tool.deps);
    await toolTracker.trackBackgroundTask(
      { id: "tool_abc", name: CREATE_WORKFLOW_TOOL_NAME, input: { name: "reporter" } },
      { status: "backgrounded", backgroundTaskId: "dwfrun-parity" },
      createRootTraceContext({ sessionId: createSessionId("dwf-parity-tool") }),
      undefined,
    );
    tool.settleTerminal({
      runId: "dwfrun-parity",
      taskId: "dwfrun-parity",
      startedAt: new Date(),
      status: "completed",
      output: "same artifact",
    });
    await vi.waitFor(() => {
      expect(tool.notifications).toHaveLength(1);
    });

    // Direct start path: a synthetic CreateWorkflow descriptor, whose input carries a saved bag and whose id has the launch- prefix.
    const launch = makeUnitFixture("dwfrun-parity-2");
    const launchTracker = new BackgroundTaskTracker(launch.deps);
    const launchCall: ExecutableToolCall = {
      id: "launch-uuid-1",
      name: CREATE_WORKFLOW_TOOL_NAME,
      input: {
        name: "reporter",
        saved: { name: "reporter", scope: "project", args: { pr: "42" } },
      },
    };
    await launchTracker.trackBackgroundTask(
      launchCall,
      { status: "backgrounded", backgroundTaskId: "dwfrun-parity-2" },
      createRootTraceContext({ sessionId: createSessionId("dwf-parity-launch") }),
      undefined,
    );
    launch.settleTerminal({
      runId: "dwfrun-parity-2",
      taskId: "dwfrun-parity-2",
      startedAt: new Date(),
      status: "completed",
      output: "same artifact",
    });
    await vi.waitFor(() => {
      expect(launch.notifications).toHaveLength(1);
    });

    // subject (title) has the same source: both paths take it from input.name, independent of the saved bag.
    const toolMeta = tool.notifications[0]!.originMeta as {
      title?: string;
      backgroundSource?: string;
    };
    const launchMeta = launch.notifications[0]!.originMeta as {
      title?: string;
      backgroundSource?: string;
    };
    expect(launchMeta.title).toBe("reporter");
    expect(launchMeta.title).toBe(toolMeta.title);
    expect(launchMeta.backgroundSource).toBe("workflow");
    expect(launchMeta.backgroundSource).toBe(toolMeta.backgroundSource);
    // The terminal manifest payload is isomorphic: summary has the same source, and both are completed.
    expect(terminalMetaOf(launch.notifications[0])).toMatchObject({
      kind: "terminal",
      status: "completed",
      summary: "reporter",
    });
    expect(terminalMetaOf(tool.notifications[0])?.summary).toBe(
      terminalMetaOf(launch.notifications[0])?.summary,
    );
  });
});

// After a user cancel the main agent must not resume on its own (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Cancel and resume" 2026-09-09):
// the stop branch writes "who stopped it" into the registry, and the terminal notification words itself accordingly and gives the guidance "do not resume".
describe("用户取消的 run：终态通知说清是谁停的", () => {
  function recordNotifications(runtime: AgentRuntime): string[] {
    const recorded: string[] = [];
    vi.spyOn(runtime, "enqueueBackgroundTaskNotification").mockImplementation(
      (notification: { text: string }) => {
        recorded.push(notification.text);
      },
    );
    return recorded;
  }

  it("GUI 取消（cancelBackgroundTask）→ summary「stopped by the user」+ <stop-reason>user</stop-reason> + 不要恢复的指引", async () => {
    const { runtime, terminal } = makeRuntime("dwf-track-user-cancel");
    const recorded = recordNotifications(runtime);
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-origin" });

    // The only entry the GUI / background panel goes through: runtime.cancelBackgroundTask (v4 cancelBackgroundWork).
    await runtime.cancelBackgroundTask("dwfrun-1");
    terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "cancelled",
      runStatus: "stopped",
      stopReason: "user",
    });
    await vi.waitFor(() => {
      expect(recorded).toHaveLength(1);
    });
    const text = recorded[0]!;
    expect(text).toContain("was stopped by the user.");
    expect(text).toContain("<status>stopped</status>");
    expect(text).toContain("<stop-reason>user</stop-reason>");
    expect(text).toContain("The user stopped this workflow on purpose.");
    expect(text).toMatch(/Do not resume it with ResumeWorkflowRun/);
    // The old guidance sentence "resumable as-is" must never appear again in a user-cancelled notification.
    expect(text).not.toContain("resumable as-is");
  });

  it("模型 TaskStop（initiator model）→「stopped by you」；无 initiator 的停止保持中性措辞", async () => {
    const stoppedByModel = makeRuntime("dwf-track-model-stop");
    const recordedModel = recordNotifications(stoppedByModel.runtime);
    await stoppedByModel.runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1" });
    await stoppedByModel.runtime.stopBackgroundTask("dwfrun-1", { initiator: "model" });
    // The snapshot carries no stopReason (an old port): the registry's stopInitiator is still the fallback.
    stoppedByModel.terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(recordedModel).toHaveLength(1);
    });
    expect(recordedModel[0]).toContain("was stopped by you (TaskStop).");
    expect(recordedModel[0]).toContain("<stop-reason>model</stop-reason>");
    // A run stopped in order to change the script must be revised on the spot (amend-resume addendum 2026-09-14), and the first sentence of the guidance must say that first.
    expect(recordedModel[0]).toContain("If you stopped it to fix the script");
    expect(recordedModel[0]).not.toContain("resumable as-is");

    const neutral = makeRuntime("dwf-track-neutral-stop");
    const recordedNeutral = recordNotifications(neutral.runtime);
    await neutral.runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1" });
    neutral.terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(recordedNeutral).toHaveLength(1);
    });
    expect(recordedNeutral[0]).toContain("was stopped.");
    expect(recordedNeutral[0]).not.toContain("<stop-reason>");
  });

  it("重臂（resume 新生命）复位 stopInitiator：上一轮是谁停的与新生命无关", async () => {
    const { runtime, terminal } = makeRuntime("dwf-track-rearm-initiator");
    recordNotifications(runtime);
    const registry = (runtime as unknown as { runtimeTaskRegistry: InMemoryRuntimeTaskRegistry })
      .runtimeTaskRegistry;
    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-origin" });
    await runtime.cancelBackgroundTask("dwfrun-1");
    expect(registry.get("dwfrun-1")?.stopInitiator).toBe("user");
    terminal.resolve({
      runId: "dwfrun-1",
      taskId: "dwfrun-1",
      startedAt: new Date(),
      status: "cancelled",
    });
    await vi.waitFor(() => {
      expect(registry.get("dwfrun-1")?.status).toBe("killed");
    });

    await runtime.trackResumedDynamicWorkflowRun({ runId: "dwfrun-1", toolCallId: "call-origin" });
    expect(registry.get("dwfrun-1")?.status).toBe("running");
    expect(registry.get("dwfrun-1")?.stopInitiator).toBeUndefined();
  });
});
