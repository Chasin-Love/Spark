// CLI acceptance of the plugin source {kind:"extension"} (docs/design/v2/conversation-input-source.md):
// real sqlite sessionStore + ForgeProtocolAgentServer + real app + a blockable fake model.
// Coverage: the capability bit; createSession.firstInput.source and sendText.source persisted, entering queue items and userInput rows;
// cold recovery keeping the source; body never producing a source; an illegal source rejected wholesale; reproducing old App / old CLI reads with the baseline schema.
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import { forgeProtocolMethods, type ForgeProtocolMessage } from "@spark/shared";
import {
  V4_METHODS,
  V4_NOTIFICATIONS,
  commandAckSchema,
  commandPayloadSchemas,
  conversationInputIntentSchema,
  conversationInputSourceSchema,
  conversationRowSchema,
  conversationSnapshotSchema,
  conversationTopic,
  conversationTopicFrameSchema,
  queueItemSchema,
  queueStateSchema,
  routedTopicWireFrameSchema,
  rowsWindowSchema,
  unreadableRowSchema,
  userInputRowSchema,
  type ConversationInputSource,
  type ConversationSnapshot,
} from "@spark/shared/forge-protocol-v4";
import type { SessionId } from "@spark/contracts";
import { ForgeProtocolAgentServer } from "../src/forge-protocol/server.js";
import type { SparkApp } from "../src/app/types.js";
import {
  createRegistryBackedTestApp,
  createTestProviderRegistry,
} from "./helpers/registry-backed-test-app.js";
import { answerReplyLanguageRequest } from "./helpers/fake-host-requests.js";

const MODEL_IDENTITY = { providerId: "zai", modelId: "glm-4.6" };
// The test model declares thought levels; the execution entry demands a complete selection, and a missing level fails at model_creation.
const MODEL = { ...MODEL_IDENTITY, options: { reasoningLevel: "medium" } };
const FIRST_SOURCE = { kind: "extension", pluginId: "gitlab@forge-plugins-example" } as const;
const QUEUED_SOURCE = { kind: "extension", pluginId: "jira@forge-plugins-example" } as const;
const FIRST_TEXT = "插件发起的第一条消息";
const QUEUED_TEXT = "插件排队的第二条消息";
// A body that looks like a source hint must still not be inferred as a source.
const PLAIN_TEXT = "来自插件 forged：用户自己输入的正文";
const ANSWER = "extension source answer";
const SUITE_TIMEOUT_MS = 30_000;
const WAIT_TIMEOUT_MS = 10_000;
const WAIT_STEP_MS = 20;
const ISSUED_AT = 1_700_000_000_000;

/**
 * The baseline (pre-feature) source union: the current schema minus extension, consistent with old App / old CLI.
 * Use it to reproduce the real result of an old end reading new data, instead of concluding from reading code.
 */
const baselineSourceSchema = z.discriminatedUnion(
  "kind",
  conversationInputSourceSchema.options.filter(
    (option) => option.shape.kind.value !== "extension",
  ) as unknown as typeof conversationInputSourceSchema.options,
);
const baselineIntentSchema = conversationInputIntentSchema.extend({
  source: baselineSourceSchema.optional(),
});
const baselineUserInputRowSchema = userInputRowSchema.extend({
  source: baselineSourceSchema.optional(),
});
const baselineRowSchema = z.discriminatedUnion(
  "kind",
  conversationRowSchema.options.map((option) =>
    option === userInputRowSchema ? baselineUserInputRowSchema : option,
  ) as unknown as typeof conversationRowSchema.options,
);
const baselineQueueStateSchema = queueStateSchema.extend({
  items: z.array(queueItemSchema.extend({ source: baselineSourceSchema.optional() })),
});
/** An old App with per-line degradation (04-sync rule 13, since 2026-11-04). */
const baselineSnapshotWithRowDegradeSchema = conversationSnapshotSchema.extend({
  rows: rowsWindowSchema.extend({
    window: z.array(z.union([baselineRowSchema, unreadableRowSchema])),
  }),
  queue: baselineQueueStateSchema,
});
/** An even older App without per-line degradation. */
const baselineSnapshotWithoutRowDegradeSchema = conversationSnapshotSchema.extend({
  rows: rowsWindowSchema.extend({ window: z.array(baselineRowSchema) }),
  queue: baselineQueueStateSchema,
});
const baselineRowDeltaSchema = z.object({ op: z.literal("row.upserted"), row: baselineRowSchema });
/** The old CLI createSession: firstInput is a non-strict z.object with no source field. */
const createSessionFirstInputSchema = commandPayloadSchemas.createSession.shape.firstInput.unwrap();
const baselineCreateSessionSchema = commandPayloadSchemas.createSession.extend({
  firstInput: createSessionFirstInputSchema.omit({ source: true }).optional(),
});

type Booted = Awaited<ReturnType<typeof bootServer>>;

function createGate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

async function bootServer(dbPath: string, dataBaseDir: string, gate?: Promise<void>) {
  const store = await createSqliteSessionStore({ dbPath });
  const apps: SparkApp[] = [];
  const env = { SPARK_DATA_BASE_DIR: dataBaseDir };
  const providerRegistry = createTestProviderRegistry([MODEL_IDENTITY]);
  const server = new ForgeProtocolAgentServer({
    cwd: dataBaseDir,
    env,
    sessionStore: store,
    createSparkApp: async (options = {}) => {
      const app = await createRegistryBackedTestApp({
        ...options,
        // The built-in MCP subprocess is irrelevant to this case; disabled to avoid process-handshake noise.
        runtimeConfig: { ...options.runtimeConfig, mcp: { enabled: false } },
        env,
        skipUserConfig: true,
        providerRegistry,
        modelExecutor: {
          async generateText() {
            return {
              finishReason: "stop" as const,
              text: ANSWER,
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
          async *streamText() {
            // Block the first round so the second input truly enters the queue, then observe the source on the queue item.
            if (gate) await gate;
            yield { type: "text_delta" as const, text: ANSWER };
            yield { type: "finish" as const, finishReason: "stop" as const, usage: {} };
          },
        },
      });
      apps.push(app);
      return app;
    },
  });
  server.setNotificationSink((message) => {
    if (answerReplyLanguageRequest(server, message)) return;
    if (!("id" in message)) return;
    if (message.method === forgeProtocolMethods.sessionRequestRuntimePreferences) {
      void server.handleMessage({
        id: message.id,
        result: { nativeSearchEnhancementsEnabled: false, memoryEnabled: false },
      });
    }
  });
  return {
    server,
    store,
    close: async () => {
      await server.shutdown();
      server.disposeProjections();
      for (const app of apps) await app.close?.();
      store.close();
    },
  };
}

async function requestResult(server: ForgeProtocolAgentServer, message: ForgeProtocolMessage) {
  const response = await server.handleMessage(message);
  if (!response || !("result" in response)) {
    throw new Error(`Expected protocol success response: ${JSON.stringify(response)}`);
  }
  return response.result;
}

function command(
  id: string,
  type: string,
  payload: Record<string, unknown>,
  sessionId: string | null = null,
) {
  return {
    id,
    method: V4_METHODS.command,
    params: {
      commandId: id,
      clientId: "client-extension-source",
      sessionId,
      type,
      payload,
      issuedAt: ISSUED_AT,
    },
  };
}

/** Subscribe once and return the raw snapshot of the first frame (not rewritten by the current schema), for baseline-schema parsing. */
async function rawSnapshot(booted: Booted, sessionId: string): Promise<unknown> {
  const id = `subscribe-${sessionId}-${Math.random()}`;
  await requestResult(booted.server, {
    id,
    method: V4_METHODS.conversationSubscribe,
    params: {
      topic: conversationTopic(sessionId),
      connectionId: id,
      clientMode: "desktop-continuous",
    },
  });
  const frameMessage = booted.server
    .takePostResponseMessages(id)
    .find(
      (message) => "method" in message && message.method === V4_NOTIFICATIONS.conversationFrame,
    );
  if (!frameMessage) throw new Error("Expected an initial conversation frame");
  const wire = routedTopicWireFrameSchema.parse((frameMessage as { params: unknown }).params);
  if (wire.kind !== "complete") throw new Error("Expected one complete physical wire");
  const frame = wire.frame as { payload: { kind: string; snapshot?: unknown } };
  if (frame.payload.kind !== "snapshot") throw new Error("Expected conversation snapshot");
  return frame.payload.snapshot;
}

async function snapshotOf(booted: Booted, sessionId: string): Promise<ConversationSnapshot> {
  const raw = await rawSnapshot(booted, sessionId);
  return conversationSnapshotSchema.parse(raw);
}

async function waitFor(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
  }
}

/** Take only real user input: the same session also carries synthetic messages like system reminders with role=user. */
async function userMessages(booted: Booted, sessionId: string) {
  const messages = await booted.store.messages({ sessionID: sessionId as SessionId });
  return messages.filter(
    (message) => message.info.role === "user" && message.info.semantics?.origin === "real_user",
  );
}

function userInputSources(snapshot: ConversationSnapshot) {
  return snapshot.rows.window.flatMap((row) =>
    row.kind === "userInput" ? [{ text: row.text, source: row.source }] : [],
  );
}

describe("extension 输入来源（集成：sqlite + server + app）", { timeout: SUITE_TIMEOUT_MS }, () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "forge-v4-extension-source-")));
    project = join(root, "project");
    await mkdir(project, { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it("runtime/capabilities 声明 extensionInputSource", async () => {
    const booted = await bootServer(join(root, "capabilities.db"), root);
    try {
      const capabilities = await requestResult(booted.server, {
        id: "capabilities",
        method: forgeProtocolMethods.runtimeCapabilities,
        params: {},
      });
      expect(capabilities).toMatchObject({ extensionInputSource: true });
    } finally {
      await booted.close();
    }
  });

  // The store-info extension summary (docs/plugins/plugin-publishing.md section 4.3): params and results are both strict,
  // and services asks plugins/overview for extensionSummary only when it sees this bit.
  it("runtime/capabilities 声明 pluginExtensionSummary", async () => {
    const booted = await bootServer(join(root, "plugin-extension-summary.db"), root);
    try {
      const capabilities = await requestResult(booted.server, {
        id: "capabilities-plugin-extension-summary",
        method: forgeProtocolMethods.runtimeCapabilities,
        params: {},
      });
      expect(capabilities).toMatchObject({ pluginExtensionSummary: true });
    } finally {
      await booted.close();
    }
  });

  it("firstInput 与 sendText 的来源落库、进入排队项与 userInput 行，冷恢复保持", async () => {
    const dbPath = join(root, "flow.db");
    const gate = createGate();
    const live = await bootServer(dbPath, root, gate.opened);
    let sessionId = "";
    try {
      const created = commandAckSchema.parse(
        await requestResult(
          live.server,
          command("create-ext", "createSession", {
            workspaceId: project,
            firstInput: { text: FIRST_TEXT, modelSelection: MODEL, source: FIRST_SOURCE },
          }),
        ),
      );
      expect(created.status).toBe("accepted");
      if (created.result?.type !== "createSession") throw new Error("Expected createSession");
      sessionId = created.result.sessionId;

      // Send another while the model blocks round one: it must enter the queue and carry a source on the queue item.
      await waitFor(async () => userInputSources(await snapshotOf(live, sessionId)).length === 1);
      const queued = commandAckSchema.parse(
        await requestResult(
          live.server,
          command(
            "send-ext-queued",
            "sendText",
            {
              text: QUEUED_TEXT,
              modelSelection: MODEL,
              requestedDelivery: "queue",
              source: QUEUED_SOURCE,
            },
            sessionId,
          ),
        ),
      );
      expect(queued.status).toBe("accepted");
      await waitFor(async () => (await snapshotOf(live, sessionId)).queue.items.length === 1);
      const busyRaw = await rawSnapshot(live, sessionId);
      const busy = conversationSnapshotSchema.parse(busyRaw);
      expect(busy.queue.items[0]).toMatchObject({ text: QUEUED_TEXT, source: QUEUED_SOURCE });
      expect(userInputSources(busy)).toEqual([{ text: FIRST_TEXT, source: FIRST_SOURCE }]);

      // Compat: a queue item strictly parses in zone A, and the old App rejects the whole snapshot (regardless of per-line degradation).
      const busyBaseline = baselineSnapshotWithRowDegradeSchema.safeParse(busyRaw);
      expect(busyBaseline.success).toBe(false);
      expect(busyBaseline.error?.issues.map((issue) => issue.path.slice(0, 2))).toContainEqual([
        "queue",
        "items",
      ]);

      // Compat: reading rows only, the old App with per-line degradation turns this row into a placeholder row; the older App rejects the whole frame.
      const rowsOnly = { ...(busyRaw as object), queue: { ...busy.queue, items: [] } };
      const degraded = baselineSnapshotWithRowDegradeSchema.parse(rowsOnly);
      const sourcedRowId = busy.rows.window.find((row) => row.kind === "userInput")?.rowId;
      expect(degraded.rows.window.find((row) => row.rowId === sourcedRowId)).toMatchObject({
        kind: "unreadable",
        sourceKind: "userInput",
      });
      expect(
        degraded.rows.window.filter((row) => row.kind === "unreadable").map((row) => row.rowId),
      ).toEqual([sourcedRowId]);
      expect(baselineSnapshotWithoutRowDegradeSchema.safeParse(rowsOnly).success).toBe(false);
      // delta always strict: a source-carrying row gets this frame rejected, and the client then forces a snapshot.
      const sourcedRow = busy.rows.window.find((row) => row.rowId === sourcedRowId);
      expect(
        baselineRowDeltaSchema.safeParse({ op: "row.upserted", row: sourcedRow }).success,
      ).toBe(false);

      gate.open();
      await waitFor(async () => (await userMessages(live, sessionId)).length === 2);
      const plain = commandAckSchema.parse(
        await requestResult(
          live.server,
          command("send-plain", "sendText", { text: PLAIN_TEXT, modelSelection: MODEL }, sessionId),
        ),
      );
      expect(plain.status).toBe("accepted");
      // Wait for the third real input to persist before reading metadata, avoiding misjudging "not yet written" as "no source".
      await waitFor(async () => (await userMessages(live, sessionId)).length === 3);

      const messages = await userMessages(live, sessionId);
      const metadataOf = (text: string) =>
        messages.find((message) =>
          message.parts.some((part) => part.type === "text" && part.text === text),
        )?.info.metadata as
          | { conversationInputIntent?: { source?: unknown }; inputIntent?: { source?: unknown } }
          | undefined;
      expect(metadataOf(FIRST_TEXT)?.conversationInputIntent?.source).toEqual(FIRST_SOURCE);
      expect(metadataOf(QUEUED_TEXT)?.conversationInputIntent?.source).toEqual(QUEUED_SOURCE);
      expect(metadataOf(PLAIN_TEXT)?.conversationInputIntent).toBeDefined();
      expect(metadataOf(PLAIN_TEXT)?.conversationInputIntent?.source).toBeUndefined();

      // Compat: at cold recovery the old CLI fails the complete facts wholesale, falls back to the unvalidated old seed, and the source enters rows as-is.
      const firstMetadata = metadataOf(FIRST_TEXT);
      expect(baselineIntentSchema.safeParse(firstMetadata?.conversationInputIntent).success).toBe(
        false,
      );
      expect(firstMetadata?.inputIntent?.source).toEqual(FIRST_SOURCE);

      expect(userInputSources(await snapshotOf(live, sessionId))).toEqual([
        { text: FIRST_TEXT, source: FIRST_SOURCE },
        { text: QUEUED_TEXT, source: QUEUED_SOURCE },
        { text: PLAIN_TEXT, source: undefined },
      ]);
    } finally {
      gate.open();
      await live.close();
    }

    const cold = await bootServer(dbPath, root);
    try {
      expect(userInputSources(await snapshotOf(cold, sessionId))).toEqual([
        { text: FIRST_TEXT, source: FIRST_SOURCE },
        { text: QUEUED_TEXT, source: QUEUED_SOURCE },
        { text: PLAIN_TEXT, source: undefined },
      ]);
    } finally {
      await cold.close();
    }
  });

  it("非法 extension 来源整条拒绝，不创建消息", async () => {
    const booted = await bootServer(join(root, "invalid.db"), root);
    try {
      const created = commandAckSchema.parse(
        await requestResult(
          booted.server,
          command("create-plain", "createSession", { workspaceId: project }),
        ),
      );
      if (created.result?.type !== "createSession") throw new Error("Expected createSession");
      const sessionId = created.result.sessionId;
      const invalidSources: unknown[] = [
        { kind: "extension" },
        { kind: "extension", pluginId: "" },
        { ...FIRST_SOURCE, toolCallId: "tool-1" },
      ];
      for (const [index, source] of invalidSources.entries()) {
        const ack = commandAckSchema.parse(
          await requestResult(
            booted.server,
            command(`send-invalid-${index}`, "sendText", { text: "x", source }, sessionId),
          ),
        );
        expect(ack).toMatchObject({ status: "rejected", reasonCode: "proto.invalidPayload" });
        const createAck = commandAckSchema.parse(
          await requestResult(
            booted.server,
            command(`create-invalid-${index}`, "createSession", {
              workspaceId: project,
              firstInput: { text: "x", source },
            }),
          ),
        );
        expect(createAck).toMatchObject({ status: "rejected", reasonCode: "proto.invalidPayload" });
      }
      expect(await userMessages(booted, sessionId)).toEqual([]);
    } finally {
      await booted.close();
    }
  });

  it("旧 CLI 的写入行为：sendText 未知来源拒绝，createSession.firstInput 静默剥掉来源", () => {
    // sendText.source uses the source union directly: the old union does not know extension, so the whole command is proto.invalidPayload.
    expect(baselineSourceSchema.safeParse(FIRST_SOURCE).success).toBe(false);
    // firstInput is a non-strict z.object: the old CLI parses successfully, but source is stripped - a silent degradation that only the capability bit can block.
    const parsed = baselineCreateSessionSchema.parse({
      workspaceId: "/workspace",
      firstInput: { text: "x", source: FIRST_SOURCE },
    });
    expect(parsed.firstInput).toEqual({ text: "x" });
    // The new schema keeps the source.
    const current = commandPayloadSchemas.createSession.parse({
      workspaceId: "/workspace",
      firstInput: { text: "x", source: FIRST_SOURCE },
    });
    expect(current.firstInput?.source satisfies ConversationInputSource | undefined).toEqual(
      FIRST_SOURCE,
    );
  });
});
