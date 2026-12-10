// First-subscription hydration of a detached live child (dwf workflow actor / subagent child).
//
// Bug root cause (the reason this file exists): this kind of child session has no bootstrap record of its own - events route
// through ingestDetachedLiveSession via the parent record sink. The old loadPersistedEvents used
// context.sessions.get(childSessionId) directly, and on a miss returned synthesized:false,
// so performHydration took the "keep the healthy live publisher" early-exit branch, and the durable transcript three-source merge
// never ran: only this live event entered the projection; every persisted body **not appearing as a live event** was lost.
// amend-resume is exactly that shape - it copies the predecessor actor transcript prefix directly into the session store
// to seed the new actor session (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md), so the sidebar keeps only this-round increments.
//
// Coverage:
//   1. child has no record + persisted parentID points at a live parent record -> the seeded prefix and live increments both in the projection
//   2. child has neither a record nor any record reachable via parentID -> keep pre-fix behavior (empty, non-synthesized)
//   3. a session with its own record still takes the direct record read, never rewritten by the parentID fallback
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInMemorySessionEventStore, createSqliteSessionStore } from "@spark/adapters/storage";
import { conversationTopic } from "@spark/shared/forge-protocol-v4";
import type {
  EventId,
  MessageId,
  MessagePart,
  ModelId,
  ModelProviderId,
  ProjectId,
  SessionEvent,
  SessionEventType as SessionEventTypeUnion,
  SessionEventStorePort,
  SessionId,
  TraceId,
  TurnId,
} from "@spark/contracts";
import { SessionEventType } from "@spark/contracts";
import { createConversationV4Gateway } from "../src/forge-protocol/v4-bridge.js";
import type {
  ForgeProtocolAgentServerContext,
  ForgeProtocolSessionRecord,
} from "../src/forge-protocol/server-types.js";

type TestSessionStore = Awaited<ReturnType<typeof createSqliteSessionStore>>;

const WORKSPACE_PATH = "/tmp/forge-detached-child";
const PARENT_SESSION_ID = "sess_parent_chat" as SessionId;
const CHILD_SESSION_ID = "sess_actor_child" as SessionId;

class EventLog {
  private seq = 0;

  constructor(private readonly sessionId: string) {}

  push(
    type: SessionEventTypeUnion,
    payload: unknown,
    opts: { turnId?: string } = {},
  ): SessionEvent {
    this.seq += 1;
    return {
      id: `${this.sessionId}-event-${this.seq}` as EventId,
      sessionId: this.sessionId as SessionId,
      turnId: opts.turnId as TurnId | undefined,
      type,
      timestamp: new Date(1_700_000_000_000 + this.seq * 1000),
      traceId: "trace-detached" as TraceId,
      sequenceNumber: this.seq,
      payload,
    } as SessionEvent;
  }
}

async function saveUserTextMessage(
  store: TestSessionStore,
  sessionId: SessionId,
  messageId: MessageId,
  text: string,
  created: number,
): Promise<void> {
  await store.saveMessage({
    id: messageId,
    sessionID: sessionId,
    role: "user",
    time: { created },
    agent: "spark-agent",
    model: { providerID: "glm" as ModelProviderId, modelID: "glm-4-air" as ModelId },
    tools: {},
  });
  await store.savePart({
    id: `${messageId}_text` as MessagePart["id"],
    sessionID: sessionId,
    messageID: messageId,
    type: "text",
    text,
    time: { start: created, end: created },
  });
}

async function saveAssistantTextMessage(
  store: TestSessionStore,
  sessionId: SessionId,
  messageId: MessageId,
  parentMessageId: MessageId,
  text: string,
  created: number,
): Promise<void> {
  await store.saveMessage({
    id: messageId,
    sessionID: sessionId,
    role: "assistant",
    time: { created, completed: created },
    parentID: parentMessageId,
    providerID: "glm" as ModelProviderId,
    modelID: "glm-4-air" as ModelId,
    mode: "build",
    agent: "spark-agent",
    path: { cwd: WORKSPACE_PATH, root: WORKSPACE_PATH },
    cost: 0,
    tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
  });
  await store.savePart({
    id: `${messageId}_text` as MessagePart["id"],
    sessionID: sessionId,
    messageID: messageId,
    type: "text",
    text,
    time: { start: created, end: created },
  });
}

/** The amend-resume seed shape: the predecessor transcript prefix copied directly into the new actor session store. */
async function seedActorTranscriptPrefix(
  store: TestSessionStore,
  sessionId: SessionId,
  label: string,
): Promise<void> {
  await saveUserTextMessage(
    store,
    sessionId,
    `${sessionId}-seed-0` as MessageId,
    `${label} 播种提问`,
    1,
  );
  await saveAssistantTextMessage(
    store,
    sessionId,
    `${sessionId}-seed-1` as MessageId,
    `${sessionId}-seed-0` as MessageId,
    `${label} 播种回答`,
    2,
  );
}

/**
 * Only the fields loadPersistedEvents truly touches: shared event store, artifact reader,
 * the runtime model selection for contextWindow resolution (getSessionModelSelection), and workspace. The rest may stay empty;
 * when missing, the gateway seed hook returns null for a child anyway (a child never has a record).
 */
function makeBackingRecord(eventStore: SessionEventStorePort): ForgeProtocolSessionRecord {
  return {
    app: {
      readToolResultArtifact: async () => ({ content: "" }),
      runtime: {
        getSessionModelSelection: () => ({ providerId: "glm", modelId: "glm-4-air" }),
        // listSessionSubagents reads only when the session **itself** has a record (the live supplement of the subagent projection);
        // there is no subagent here, so returning an empty projection suffices.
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
    workspace: {
      workspaceKey: `local:${WORKSPACE_PATH}`,
      workspacePath: WORKSPACE_PATH,
    },
  } as unknown as ForgeProtocolSessionRecord;
}

function makeContext(input: {
  sessions: Map<string, ForgeProtocolSessionRecord>;
  store: TestSessionStore;
}): ForgeProtocolAgentServerContext {
  const context = {
    appRuntimePreferences: {
      askUserQuestionAutoResolutionEnabled: false,
      modelIoFullRetentionEnabled: false,
    },
    deps: { sessionStore: input.store },
    notify: () => {},
    requestClient: async () => {
      throw new Error("detached-child hydration test does not issue reverse requests");
    },
    sessions: input.sessions,
    v4Interactions: { resolve: () => false },
    workspaceModelCatalogs: new Map(),
  } as unknown as ForgeProtocolAgentServerContext;
  return context;
}

/** The child live in-flight turn: TurnStarted with no terminating event -> cold merge treats it as the memory-authoritative round. */
async function ingestLiveTurn(
  gateway: ReturnType<typeof createConversationV4Gateway>,
  eventStore: SessionEventStorePort,
  sessionId: string,
  liveText: string,
): Promise<void> {
  const log = new EventLog(sessionId);
  const events = [
    log.push(SessionEventType.SessionCreated, { mode: "build", contextWindow: 200_000 }),
    log.push(
      SessionEventType.TurnStarted,
      { turnNumber: 1, input: `${liveText} 提问` },
      { turnId: `${sessionId}-turn-live` },
    ),
    log.push(
      SessionEventType.ModelStreaming,
      { kind: "text_delta", delta: `${liveText} 增量`, done: false },
      { turnId: `${sessionId}-turn-live` },
    ),
  ];
  for (const event of events) {
    // Production shape: the child runtime and parent runtime share the event store (archived by child sessionId),
    // and the same events additionally route via the parent record external sink into the gateway detached-live channel.
    await eventStore.append(event);
    gateway.ingestDetachedLiveSession(sessionId, event);
  }
}

async function snapshotRowTexts(
  gateway: ReturnType<typeof createConversationV4Gateway>,
  sessionId: string,
): Promise<string[]> {
  const result = await gateway.subscribe({
    topic: conversationTopic(sessionId),
    connectionId: `conn-${sessionId}`,
    clientMode: "desktop-continuous",
  });
  const payload = result.initialFrame?.payload;
  if (payload?.kind !== "snapshot") throw new Error("Expected snapshot initial frame");
  return payload.snapshot.rows.window.flatMap((row) =>
    "text" in row && typeof row.text === "string" && row.text.length > 0 ? [row.text] : [],
  );
}

describe("v4 detached live child 的首次订阅 hydration", () => {
  let tempRoot: string;
  let store: TestSessionStore;

  beforeEach(async () => {
    tempRoot = await mkdtemp(join(tmpdir(), "forge-detached-child-"));
    store = await createSqliteSessionStore({ dbPath: join(tempRoot, "sessions.db") });
  });

  afterEach(async () => {
    store.close();
    await rm(tempRoot, { force: true, recursive: true });
  });

  async function createSessionRow(sessionId: SessionId, parentId?: SessionId): Promise<void> {
    await store.createSession({
      id: sessionId,
      ...(parentId ? { parentID: parentId } : {}),
      projectID: "project_detached_child" as ProjectId,
      slug: `slug-${sessionId}`,
      directory: WORKSPACE_PATH,
      path: WORKSPACE_PATH,
      title: `session ${sessionId}`,
      version: "test-version",
      time: { created: 1, updated: 4 },
    });
  }

  it("child 无 record：经持久 parentID 落到父 record，播种前缀与 live 增量同时可见", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    await createSessionRow(CHILD_SESSION_ID, PARENT_SESSION_ID);
    await seedActorTranscriptPrefix(store, CHILD_SESSION_ID, "actor");

    const eventStore = createInMemorySessionEventStore();
    const sessions = new Map<string, ForgeProtocolSessionRecord>([
      [PARENT_SESSION_ID, makeBackingRecord(eventStore)],
    ]);
    const context = makeContext({ sessions, store });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    await ingestLiveTurn(gateway, eventStore, CHILD_SESSION_ID, "live");
    const texts = await snapshotRowTexts(gateway, CHILD_SESSION_ID);

    // Before the fix only the two live rows appeared here: the seeded prefix never entered the projection.
    expect(texts).toContain("actor 播种提问");
    expect(texts).toContain("actor 播种回答");
    expect(texts).toContain("live 提问");
    expect(texts).toContain("live 增量");
    // The order must also be "seeded prefix first, live rounds after".
    expect(texts.indexOf("actor 播种回答")).toBeLessThan(texts.indexOf("live 增量"));
  });

  it("child 既无 record、parentID 也落不到任何 record：维持修复前的空非合成 hydration", async () => {
    const orphanParentId = "sess_parent_not_resident" as SessionId;
    await createSessionRow(orphanParentId);
    await createSessionRow(CHILD_SESSION_ID, orphanParentId);
    await seedActorTranscriptPrefix(store, CHILD_SESSION_ID, "orphan");

    const eventStore = createInMemorySessionEventStore();
    // The registry holds only a session unrelated to this child: parentID finds no resident record.
    const sessions = new Map<string, ForgeProtocolSessionRecord>([
      [PARENT_SESSION_ID, makeBackingRecord(eventStore)],
    ]);
    const context = makeContext({ sessions, store });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    await ingestLiveTurn(gateway, eventStore, CHILD_SESSION_ID, "live");
    const texts = await snapshotRowTexts(gateway, CHILD_SESSION_ID);

    expect(texts).toEqual(["live 提问", "live 增量"]);
  });

  it("自身有 record 的会话仍直取自己的 record，不被 parentID 回退改写", async () => {
    await createSessionRow(PARENT_SESSION_ID);
    // The session both has its own record and has parentID recorded in the persistence layer; the direct read must win.
    await createSessionRow(CHILD_SESSION_ID, PARENT_SESSION_ID);
    await seedActorTranscriptPrefix(store, CHILD_SESSION_ID, "self");

    const ownEventStore = createInMemorySessionEventStore();
    const parentEventStore = createInMemorySessionEventStore();
    const sessions = new Map<string, ForgeProtocolSessionRecord>([
      [PARENT_SESSION_ID, makeBackingRecord(parentEventStore)],
      [CHILD_SESSION_ID, makeBackingRecord(ownEventStore)],
    ]);
    const context = makeContext({ sessions, store });
    const gateway = createConversationV4Gateway(context);
    context.v4Gateway = gateway;

    // The discriminator: put a forged event in the parent record store that is readable **only via the parentID fallback**.
    // When the direct read works, it must not appear in the projection.
    await ingestLiveTurn(gateway, ownEventStore, CHILD_SESSION_ID, "live");
    const decoy = new EventLog(`${CHILD_SESSION_ID}-decoy`);
    await parentEventStore.append({
      ...decoy.push(
        SessionEventType.ModelStreaming,
        { kind: "text_delta", delta: "父 record 污染", done: false },
        { turnId: `${CHILD_SESSION_ID}-turn-live` },
      ),
      sessionId: CHILD_SESSION_ID,
    });

    const texts = await snapshotRowTexts(gateway, CHILD_SESSION_ID);
    expect(texts).toContain("self 播种提问");
    expect(texts).toContain("live 增量");
    expect(texts.join("")).not.toContain("父 record 污染");
  });
});
