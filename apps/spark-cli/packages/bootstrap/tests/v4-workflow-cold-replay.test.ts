// The cold-replay seam of a dwf run (docs/dynamic-workflow/presentation.md):
// at parent-session cold materialization, the progress payload `app.replayDynamicWorkflowRuns` hands over is cast into DynamicWorkflowRunProgress
// session events, placed before the in-memory events, landing via the existing cold merge (memory-only authority) and the same reducer into
// `workflowRuns` - the snapshot a post-restart subscription gets shows the runs identical to before the restart.
//
// Coverage:
//   1. the parent session hits a record directly: the replay payload enters the projection, and the runId already in memory is handed to the CLI for exclusion;
//   2. a child session falls back via parentID to the parent record: **no** reseeding (the journal keys by parent session);
//   3. a replay throw: only logged, the cold open completes as usual.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySessionEventStore, createSqliteSessionStore } from "@spark/adapters/storage";
import { conversationTopic, type WorkflowRunsState } from "@spark/shared/zcode-protocol-v4";
import type {
  DynamicWorkflowRunProgressPayload,
  EventId,
  MessageId,
  ModelId,
  ModelProviderId,
  MessagePart,
  ProjectId,
  SessionEvent,
  SessionEventStorePort,
  SessionId,
  TraceId,
} from "@spark/contracts";
import { SessionEventType } from "@spark/contracts";
import { createConversationV4Gateway } from "../src/zcode-protocol/v4-bridge.js";
import type {
  ZCodeProtocolAgentServerContext,
  ZCodeProtocolSessionRecord,
} from "../src/zcode-protocol/server-types.js";

type TestSessionStore = Awaited<ReturnType<typeof createSqliteSessionStore>>;

const WORKSPACE_PATH = "/tmp/zcode-workflow-cold-replay";
const PARENT_SESSION_ID = "sess_parent_replay" as SessionId;
const CHILD_SESSION_ID = "sess_actor_replay" as SessionId;

function progress(
  runId: string,
  sequence: number,
  eventType: string,
  payload: Record<string, unknown> = {},
): DynamicWorkflowRunProgressPayload {
  return { runId, toolCallId: `call-${runId}`, sequence, eventType, payload };
}

/** A run payload replayed from the journal: started -> one ask settlement -> usage -> settle. */
function replayedRun(
  runId: string,
  status: "completed" | "stopped",
): DynamicWorkflowRunProgressPayload[] {
  return [
    progress(runId, 0, "run-started", { caps: { maxConcurrency: 4 } }),
    progress(runId, 1, "actor-created", {
      actor: { siteId: "actor#1", ordinal: 1 },
      name: "worker",
    }),
    progress(runId, 2, "node-queued", {
      instance: { siteId: "ask#1", ordinal: 1 },
      kind: "ask",
      actor: { siteId: "actor#1", ordinal: 1 },
    }),
    progress(runId, 3, "node-settled", {
      instance: { siteId: "ask#1", ordinal: 1 },
      outcome: "ok",
    }),
    progress(runId, 4, "usage-updated", { spentTokens: 4200 }),
    progress(runId, 5, "run-settled", {
      status,
      ...(status === "stopped" ? { stopReason: "user", resumable: true } : {}),
    }),
  ];
}

function memoryProgressEvent(
  sessionId: SessionId,
  seq: number,
  payload: DynamicWorkflowRunProgressPayload,
): SessionEvent {
  return {
    id: `${sessionId}-event-${seq}` as EventId,
    sessionId,
    type: SessionEventType.DynamicWorkflowRunProgress,
    timestamp: new Date(1_700_000_000_000 + seq * 1000),
    traceId: "trace-replay" as TraceId,
    sequenceNumber: seq,
    payload,
  } as SessionEvent;
}

function makeRecord(
  eventStore: SessionEventStorePort,
  replay?: (input: {
    excludeRunIds: ReadonlySet<string>;
  }) => Promise<DynamicWorkflowRunProgressPayload[]>,
): ZCodeProtocolSessionRecord {
  return {
    app: {
      readToolResultArtifact: async () => ({ content: "" }),
      ...(replay === undefined ? {} : { replayDynamicWorkflowRuns: replay }),
      runtime: {
        getSessionModelSelection: () => ({ providerId: "glm", modelId: "glm-4-air" }),
        // readSessionContextUsage (read synchronously in loadPersistedEvents since staging 6d4c3cc571 for the capacity seed) reads
        // projection.contextWindow / contextUsed; a minimal projection suffices, since the subagent projection is empty anyway.
        getProjection: async () => ({ contextUsed: 0, contextWindow: 200_000 }) as never,
      },
      sessionId: PARENT_SESSION_ID,
    },
    createdAt: 0,
    eventStore,
    persistence: "immediate",
    stateRevision: 1,
    updatedAt: 0,
    workspace: { workspaceKey: `local:${WORKSPACE_PATH}`, workspacePath: WORKSPACE_PATH },
  } as unknown as ZCodeProtocolSessionRecord;
}

function makeContext(input: {
  sessions: Map<string, ZCodeProtocolSessionRecord>;
  store: TestSessionStore;
  warnings: string[];
}): ZCodeProtocolAgentServerContext {
  return {
    appRuntimePreferences: {
      askUserQuestionAutoResolutionEnabled: false,
      modelIoFullRetentionEnabled: false,
    },
    deps: { sessionStore: input.store },
    logger: {
      debug: () => {},
      error: () => {},
      info: () => {},
      warn: (message: string, context?: Record<string, unknown>) => {
        input.warnings.push(`${message} ${JSON.stringify(context ?? {})}`);
      },
    },
    notify: () => {},
    requestClient: async () => {
      throw new Error("cold replay test does not issue reverse requests");
    },
    sessions: input.sessions,
    v4Interactions: { resolve: () => false },
    workspaceModelCatalogs: new Map(),
  } as unknown as ZCodeProtocolAgentServerContext;
}

async function subscribeWorkflowRuns(
  gateway: ReturnType<typeof createConversationV4Gateway>,
  sessionId: string,
): Promise<WorkflowRunsState | undefined> {
  const result = await gateway.subscribe({
    topic: conversationTopic(sessionId),
    connectionId: `conn-${sessionId}`,
    clientMode: "desktop-continuous",
  });
  const payload = result.initialFrame?.payload;
  if (payload?.kind !== "snapshot") throw new Error("Expected snapshot initial frame");
  return payload.snapshot.workflowRuns;
}

describe("v4 冷物化 · dwf run 的冷回放", () => {
  let tempRoot: string;
  let store: TestSessionStore;
  let warnings: string[];

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "zcode-workflow-cold-replay-"));
    store = await createSqliteSessionStore({ dbPath: join(tempRoot, "sessions.db") });
    warnings = [];
  });

  afterEach(async () => {
    store.close();
    await rm(tempRoot, { force: true, recursive: true });
  });

  async function createSessionRow(sessionId: SessionId, parentId?: SessionId): Promise<void> {
    await store.createSession({
      id: sessionId,
      ...(parentId ? { parentID: parentId } : {}),
      projectID: "project_cold_replay" as ProjectId,
      slug: `slug-${sessionId}`,
      directory: WORKSPACE_PATH,
      path: WORKSPACE_PATH,
      title: `session ${sessionId}`,
      version: "test-version",
      time: { created: 1, updated: 4 },
    });
  }

  it("父会话：回放载荷经同一个 reducer 落进 workflowRuns；内存里已有的 runId 交给 CLI 排除", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    const eventStore = createInMemorySessionEventStore();
    // This process already received dwfrun-live events (warm materialization): it must appear in the exclusion set and never be overwritten by replay.
    const liveEvents = replayedRun("dwfrun-live", "completed").slice(0, 2);
    let seq = 0;
    for (const payload of liveEvents) {
      seq += 1;
      await eventStore.append(memoryProgressEvent(PARENT_SESSION_ID, seq, payload));
    }
    const excludeSeen: string[][] = [];
    const record = makeRecord(eventStore, async ({ excludeRunIds }) => {
      excludeSeen.push([...excludeRunIds]);
      return [...replayedRun("dwfrun-old", "stopped"), ...replayedRun("dwfrun-done", "completed")];
    });
    const sessions = new Map<string, ZCodeProtocolSessionRecord>([[PARENT_SESSION_ID, record]]);
    const context = makeContext({ sessions, store, warnings });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    const workflowRuns = await subscribeWorkflowRuns(gateway, PARENT_SESSION_ID);

    expect(excludeSeen).toEqual([["dwfrun-live"]]);
    const byId = new Map(workflowRuns?.runs.map((run) => [run.runId, run]));
    // The replayed run is the same shape as the live reduction: status, step count, usage, resumable bit, none missing.
    expect(byId.get("dwfrun-old")).toMatchObject({
      status: "stopped",
      stopReason: "user",
      resumable: true,
      toolCallId: "call-dwfrun-old",
      usage: { spentTokens: 4200, nodesUsed: 0 },
    });
    expect(byId.get("dwfrun-old")?.nodes).toHaveLength(1);
    expect(byId.get("dwfrun-old")?.actors).toHaveLength(1);
    expect(byId.get("dwfrun-done")).toMatchObject({ status: "completed" });
    expect(byId.get("dwfrun-done")?.resumable).toBeUndefined();
    // Replay first, memory events after: the live run stays in the shape reduced from memory events (running, only the actor).
    expect(byId.get("dwfrun-live")).toMatchObject({ status: "running" });
    expect([...byId.keys()]).toEqual(["dwfrun-old", "dwfrun-done", "dwfrun-live"]);
    expect(warnings.some((line) => line.includes("dynamic workflow replay failed"))).toBe(false);
  });

  it("完整历史种子不受八条预览限制，保留更新的 live run 状态", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    const eventStore = createInMemorySessionEventStore();
    const record = makeRecord(eventStore, async () => replayedRun("recent", "completed"));
    record.app.getWorkflowActivityHistory = async () => ({
      runs: Array.from({ length: 10 }, (_, i) => ({
        runId: `old-${i}`,
        status: "completed",
        sequence: 20,
      })),
      childSessionIds: [],
    });
    const context = makeContext({
      sessions: new Map([[PARENT_SESSION_ID, record]]),
      store,
      warnings,
    });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;
    const result = await gateway.subscribe({
      topic: conversationTopic(PARENT_SESSION_ID),
      connectionId: "complete-history",
      clientMode: "desktop-continuous",
    });
    const payload = result.initialFrame?.payload;
    if (payload?.kind !== "snapshot") throw new Error("Expected snapshot");
    expect(payload.snapshot.workflowRuns?.runs).toHaveLength(1);
    expect(payload.snapshot.completedActivityCount).toBe(11);
  });

  it.each(["desktop-continuous", "web-remote-replayable"] as const)(
    "完整计数读取失败保留可用历史、实时事件及未知计数，并记录告警 (%s)",
    async (clientMode) => {
      await createSessionRow(PARENT_SESSION_ID);
      const eventStore = createInMemorySessionEventStore();
      const messageId = "persisted-user" as MessageId;
      await store.saveMessage({
        id: messageId,
        sessionID: PARENT_SESSION_ID,
        role: "user",
        time: { created: 1 },
        agent: "spark-agent",
        tools: {},
        model: { providerID: "glm" as ModelProviderId, modelID: "glm-4-air" as ModelId },
      });
      await store.savePart({
        id: "persisted-text" as MessagePart["id"],
        sessionID: PARENT_SESSION_ID,
        messageID: messageId,
        type: "text",
        text: "retained history message",
        time: { start: 1, end: 1 },
      });
      const record = makeRecord(eventStore, async () => replayedRun("history", "completed"));
      record.app.getWorkflowActivityHistory = async () => {
        for (const [index, payload] of replayedRun("live-tail", "completed").entries()) {
          const event = memoryProgressEvent(PARENT_SESSION_ID, index + 1, payload);
          await eventStore.append(event);
          gateway.ingest(PARENT_SESSION_ID, event);
        }
        throw new Error("injected activity summary failure");
      };
      const context = makeContext({
        sessions: new Map([[PARENT_SESSION_ID, record]]),
        store,
        warnings,
      });
      const gateway = createConversationV4Gateway(context);
      context.v4Gateway = gateway;
      const result = await gateway.subscribe({
        topic: conversationTopic(PARENT_SESSION_ID),
        connectionId: "summary-failure",
        clientMode,
        historyFirst: true,
      });
      const payload = result.initialFrame?.payload;
      if (payload?.kind !== "snapshot") throw new Error("Expected snapshot");
      expect(payload.snapshot.workflowRuns?.runs.map((run) => run.runId)).toEqual([
        "history",
        "live-tail",
      ]);
      expect(payload.snapshot.completedActivityCount).toBeNull();
      expect(JSON.stringify(payload.snapshot.rows)).toContain("retained history message");
      expect(
        warnings.some(
          (line) =>
            line.includes("activity history read failed") && line.includes(PARENT_SESSION_ID),
        ),
      ).toBe(true);
    },
  );

  it("子会话经 parentID 回落到父 record：不补种", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    await createSessionRow(CHILD_SESSION_ID, PARENT_SESSION_ID);
    const eventStore = createInMemorySessionEventStore();
    let replayCalls = 0;
    const record = makeRecord(eventStore, async () => {
      replayCalls += 1;
      return replayedRun("dwfrun-old", "completed");
    });
    const sessions = new Map<string, ZCodeProtocolSessionRecord>([[PARENT_SESSION_ID, record]]);
    const context = makeContext({ sessions, store, warnings });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    // Production shape (same as v4-detached-child-hydration): the child session has no record of its own; events archive by child sessionId
    // into the parent event store, and additionally route via the parent record sink into the gateway detached-live channel.
    let seq = 0;
    for (const [type, payload, turnId] of [
      [SessionEventType.SessionCreated, { mode: "build", contextWindow: 200_000 }, undefined],
      [SessionEventType.TurnStarted, { turnNumber: 1, input: "actor 提问" }, "actor-turn-live"],
    ] as const) {
      seq += 1;
      const event = {
        id: `${CHILD_SESSION_ID}-event-${seq}` as EventId,
        sessionId: CHILD_SESSION_ID,
        ...(turnId === undefined ? {} : { turnId }),
        type,
        timestamp: new Date(1_700_000_000_000 + seq * 1000),
        traceId: "trace-replay" as TraceId,
        sequenceNumber: seq,
        payload,
      } as SessionEvent;
      await eventStore.append(event);
      gateway.ingestDetachedLiveSession(CHILD_SESSION_ID, event);
    }

    const workflowRuns = await subscribeWorkflowRuns(gateway, CHILD_SESSION_ID);

    expect(replayCalls).toBe(0);
    expect(workflowRuns?.runs ?? []).toEqual([]);
  });

  it("回放抛错：记 warn、冷开照常完成、投影为空而不是失败", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    const eventStore = createInMemorySessionEventStore();
    const record = makeRecord(eventStore, async () => {
      throw new Error("journal exploded");
    });
    const sessions = new Map<string, ZCodeProtocolSessionRecord>([[PARENT_SESSION_ID, record]]);
    const context = makeContext({ sessions, store, warnings });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    const workflowRuns = await subscribeWorkflowRuns(gateway, PARENT_SESSION_ID);

    expect(workflowRuns?.runs ?? []).toEqual([]);
    expect(
      warnings.some((line) => line.includes("v4 hydrate dynamic workflow replay failed")),
    ).toBe(true);
  });
});
