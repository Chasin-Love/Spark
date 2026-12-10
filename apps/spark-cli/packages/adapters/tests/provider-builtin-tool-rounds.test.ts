// Server-side built-in tool (analyze_image) multi-round replay: a real GLM stream (desensitized fixture) goes through compat -> AI SDK -> Runtime,
// verifying the next request, persistence order and cold-recovery replay. Background: docs/design/v2/model/anthropic-stream-compat.md.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  CompactTrigger,
  InMemorySessionEventStore,
  SessionEventType,
  createModelId,
  createModelProviderId,
  createRootTraceContext,
  createSessionId,
  type SessionId,
} from "@spark/contracts";
import {
  createRegistryModelConfig,
  createRegistryProviderConfig,
  parseModelConfig,
  parseProviderConfig,
} from "@spark/provider";
import { createSqliteSessionStore } from "../src/storage/session-store/sqlite-session-store.js";
import { AiSdkModelAdapter } from "../src/model/runner.js";
import { createTestModelProperties } from "./test-model-format.js";
import { AgentRuntime } from "../../core/src/runtime.js";
import { OUTPUT_TOKEN_CONTINUE_PROMPT } from "../../core/src/runtime/methods/turn-output-token-continuation.js";
import { PROVIDER_TOOL_INTERRUPTED_RESULT } from "../../core/src/runtime/provider-tool-rounds/contract.js";
import { MessageHistoryImpl } from "../../core/src/agent/message-history.js";
import { hydrateMessageHistoryFromSession } from "../../core/src/agent/session-history-hydrator.js";
import { compactActiveConversation } from "../../core/src/runtime/methods/compact-active.js";
import { buildProviderRequestMessages } from "../../core/src/runtime/helpers/provider-request-messages.js";
import { findLatestCommittedAssistantUsage } from "../../core/src/runtime/methods/turn-model-step-usage.js";

const MODEL_ID = createModelId("GLM-5.3");
const FIXTURE = join(import.meta.dirname, "fixtures", "provider-builtin-analyze-image.sse");
// New server format (mcp_tool_use / mcp_tool_result delivered directly): the FIXTURE is adapted per the server documentation; other frames are the same.
const MCP_FIXTURE = join(import.meta.dirname, "fixtures", "provider-builtin-analyze-image-mcp.sse");
const TOOL_CALL_ID = "call_93e9e7ad911f4b1799a6c543";

const asIs = (fixture: string) => fixture;
/** The 2026-11-05 production shape missing server_name: other frames are the same as MCP_FIXTURE. */
function withoutServerName(fixture: string): string {
  const edited = fixture.replace('"server_name": "4_5v_mcp", ', "");
  if (edited === fixture) throw new Error("MCP fixture has no server_name to drop");
  return edited;
}

type WireMessage = { role: string; content: unknown };
type WireBody = { messages: WireMessage[] };

function sse(events: Array<Record<string, unknown>>): Response {
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function plainReply(text: string): Response {
  return sse([
    {
      type: "message_start",
      message: {
        id: "msg_reply",
        type: "message",
        role: "assistant",
        model: "glm-5.3",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]);
}

function createRuntime(
  root: string,
  sessionID: SessionId,
  store: Awaited<ReturnType<typeof createSqliteSessionStore>>,
  events: InMemorySessionEventStore,
) {
  const provider = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "fixture-key" },
      api: { type: "anthropic-messages", baseUrl: "https://builtin.invalid/v1" },
    }),
  );
  const model = createRegistryModelConfig(
    parseModelConfig({
      enabled: true,
      properties: createTestModelProperties(),
      optionSpecs: {
        reasoningLevel: { values: ["disabled"], map: "{}" },
        maxOutputTokens: { max: 32_000, map: '{"max_tokens": maxOutputTokens}' },
      },
    }),
  );
  if (!provider.ok || !model.ok) throw new Error("Invalid model fixture config");
  const adapter = new AiSdkModelAdapter({ env: {}, retry: { maxAttempts: 1 } });
  return new AgentRuntime(
    sessionID,
    {
      mode: "build",
      modelStreaming: "on",
      workingDirectory: root,
      modelSelection: {
        providerId: createModelProviderId("account:zai-individual-coding-plan"),
        modelId: MODEL_ID,
        options: { reasoningLevel: "disabled" },
      },
      memory: { enabled: false },
      compact: { enabled: false },
    },
    {
      sessionStore: store,
      eventStore: events,
      modelFactory: ({ selection }) =>
        adapter.createModel({
          providerId: selection.providerId,
          modelId: selection.modelId,
          providerConfig: provider.config,
          modelConfig: model.config,
          options: { maxOutputTokens: 32_000, ...selection.options },
        }),
    },
  );
}

function conversation(body: WireBody | undefined): WireMessage[] {
  // Removes the system and cache_control markers, comparing only the conversation itself.
  return JSON.parse(
    JSON.stringify((body?.messages ?? []).filter((message) => message.role !== "system")),
    (key, value) => (key === "cache_control" ? undefined : value),
  );
}

describe("provider built-in tool rounds", () => {
  it.each([
    ["server_tool_use", FIXTURE, asIs],
    ["mcp_tool_use", MCP_FIXTURE, asIs],
    // The AI SDK schema requires server_name; when missing, the whole round errors; after the compat layer fills it, this round must complete as usual.
    ["mcp_tool_use without server_name", MCP_FIXTURE, withoutServerName],
  ])(
    "replays a server-executed analyze_image (%s) as its own round, live and after cold resume",
    async (_format, fixturePath, edit) => {
      const root = await mkdtemp(join(tmpdir(), "forge-provider-builtin-"));
      const sessionID = createSessionId("provider-builtin");
      const fixture = edit(await readFile(fixturePath, "utf8"));
      const bodies: WireBody[] = [];
      let store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
      const events = new InMemorySessionEventStore({ retention: "unbounded" });
      let runtime: AgentRuntime | undefined;
      try {
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          bodies.push(await new Request(input, init).json());
          return bodies.length === 1
            ? new Response(fixture, { headers: { "content-type": "text/event-stream" } })
            : plainReply(`reply ${bodies.length}`);
        });

        runtime = createRuntime(root, sessionID, store, events);
        await runtime.executeTurn("识别 shot.png 里的文字");
        await runtime.executeTurn("再说一遍");

        // Next request: the server-side tool becomes its own round (option A); markdown rendering no longer appears.
        const live = conversation(bodies[1]);
        expect(live.map((message) => message.role)).toEqual([
          "user",
          "assistant",
          "user",
          "assistant",
          "user",
        ]);
        expect(live[1]!.content).toEqual([
          expect.objectContaining({ type: "thinking" }),
          { type: "text", text: "图片已上传为远程 URL，现在用视觉分析工具识别其中文字。" },
          expect.objectContaining({ type: "tool_use", id: TOOL_CALL_ID, name: "analyze_image" }),
        ]);
        expect(live[2]!.content).toEqual([
          expect.objectContaining({
            type: "tool_result",
            tool_use_id: TOOL_CALL_ID,
            content: expect.stringContaining("Error 1302: request rate limit exceeded"),
          }),
        ]);
        expect(live[3]!.content).toEqual([
          { type: "text", text: expect.stringMatching(/^图片中的文字为/) },
        ]);
        expect(JSON.stringify(bodies[1])).not.toContain("**🌐");
        expect(JSON.stringify(bodies[1])).not.toContain("analyze_image_result_summary");

        // Persistence follows stream order: the body of this round -> server-side tool card -> the body of the next round.
        const assistant = (await store.messages({ sessionID })).find(
          (message) => message.info.role === "assistant",
        );
        const parts = assistant!.parts.filter(
          (part) => part.type !== "step-start" && part.type !== "step-finish",
        );
        expect(parts.map((part) => part.type)).toEqual(["reasoning", "text", "tool", "text"]);
        expect(parts[2]).toMatchObject({
          type: "tool",
          callID: TOOL_CALL_ID,
          tool: "analyze_image",
          metadata: { providerExecuted: true },
          state: { status: "completed", output: expect.stringContaining("Order Console") },
        });

        // Live card: Scheduled -> Started -> Result, where the result is the recognition text returned by the server.
        const toolEvents = (await events.getEvents(sessionID)).filter(
          (event) =>
            (event.payload as { toolCallId?: string } | undefined)?.toolCallId === TOOL_CALL_ID &&
            event.type !== SessionEventType.ModelStreaming,
        );
        expect(toolEvents.map((event) => event.type)).toEqual([
          SessionEventType.ToolCallScheduled,
          SessionEventType.ToolCallStarted,
          SessionEventType.ToolCallResult,
        ]);

        // After cold recovery, the replay is the exact same conversation.
        runtime.beginShutdown();
        store.close();
        store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
        runtime = createRuntime(
          root,
          sessionID,
          store,
          new InMemorySessionEventStore({ retention: "unbounded" }),
        );
        await runtime.resumeFromStore();
        await runtime.executeTurn("第三句");
        const cold = conversation(bodies[2]);
        expect(cold.slice(0, live.length + 1)).toEqual([
          ...live,
          { role: "assistant", content: [{ type: "text", text: "reply 2" }] },
        ]);
      } finally {
        runtime?.beginShutdown();
        vi.unstubAllGlobals();
        store.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );
});

// ─── Review regression: terminal-state judgment, broken-stream invalidation, missing result ────────────────────────────────────

function fixtureFrames(fixture: string): string[] {
  return fixture.split("\n\n").filter((frame) => frame.trim().length > 0);
}

function frameData(frame: string): Record<string, unknown> | undefined {
  const line = frame.split("\n").find((candidate) => candidate.startsWith("data:"));
  return line ? (JSON.parse(line.slice("data:".length)) as Record<string, unknown>) : undefined;
}

function sseBody(frames: string[]): string {
  return frames.map((frame) => `${frame}\n\n`).join("");
}

function eventStream(body: string): Response {
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

async function openScenario(
  respond: (index: number, fixture: string, body: WireBody) => Response,
  fixturePath = FIXTURE,
) {
  const root = await mkdtemp(join(tmpdir(), "forge-provider-builtin-"));
  const sessionID = createSessionId("provider-builtin-regression");
  const fixture = await readFile(fixturePath, "utf8");
  const bodies: WireBody[] = [];
  const dbPath = join(root, "session.sqlite");
  let store = await createSqliteSessionStore({ dbPath });
  const events = new InMemorySessionEventStore({ retention: "unbounded" });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = (await new Request(input, init).json()) as WireBody;
    bodies.push(body);
    return respond(bodies.length - 1, fixture, body);
  });
  let runtime = createRuntime(root, sessionID, store, events);
  return {
    bodies,
    events,
    sessionID,
    get store() {
      return store;
    },
    get runtime() {
      return runtime;
    },
    async coldResume() {
      runtime.beginShutdown();
      store.close();
      store = await createSqliteSessionStore({ dbPath });
      runtime = createRuntime(
        root,
        sessionID,
        store,
        new InMemorySessionEventStore({ retention: "unbounded" }),
      );
      await runtime.resumeFromStore();
    },
    async close() {
      runtime.beginShutdown();
      vi.unstubAllGlobals();
      store.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

/** Sends another message for live history, then another after cold recovery for cold-recovery history; the two must be identical. */
async function expectColdResumeMatchesLive(scenario: Awaited<ReturnType<typeof openScenario>>) {
  await scenario.runtime.executeTurn("再说一遍");
  const live = conversation(scenario.bodies.at(-1));
  await scenario.coldResume();
  await scenario.runtime.executeTurn("第三句");
  const cold = conversation(scenario.bodies.at(-1));
  expect(cold.slice(0, live.length)).toEqual(live);
  return live;
}

describe("provider built-in tool rounds (review regressions)", () => {
  const formats = [
    ["server_tool_use", FIXTURE],
    ["mcp_tool_use", MCP_FIXTURE],
  ];

  it.each(formats)(
    "still continues a truncated answer after a server-executed tool round (%s)",
    async (_format, fixturePath) => {
      const scenario = await openScenario(
        (index, fixture) =>
          index === 0
            ? eventStream(
                fixture.replace(/"stop_reason": "end_turn"/u, '"stop_reason": "max_tokens"'),
              )
            : plainReply(`reply ${index}`),
        fixturePath,
      );
      try {
        await scenario.runtime.executeTurn("识别 shot.png 里的文字");
        // Server-side tools do not count as pending calls: max_tokens must trigger a continuation request.
        expect(scenario.bodies).toHaveLength(2);
        const continuation = conversation(scenario.bodies[1]);
        expect(JSON.stringify(continuation.at(-1))).toContain(OUTPUT_TOKEN_CONTINUE_PROMPT);
        expect(continuation.some((message) => JSON.stringify(message).includes(TOOL_CALL_ID))).toBe(
          true,
        );
      } finally {
        await scenario.close();
      }
    },
  );

  it.each(formats)(
    "keeps a discarded stream attempt out of both live and cold-resumed history (%s)",
    async (_format, fixturePath) => {
      const scenario = await openScenario((index, fixture) => {
        if (index !== 0) return plainReply(`reply ${index}`);
        // The server-side tool and result have been delivered; the stream breaks (retryable) halfway through the last round of body.
        const frames = fixtureFrames(fixture);
        const cut = frames.findIndex((frame) => {
          const data = frameData(frame);
          return data?.type === "content_block_delta" && data.index === 6;
        });
        const encoder = new TextEncoder();
        let delivered = false;
        return new Response(
          new ReadableStream<Uint8Array>({
            // Delivers the received frames first, then breaks the stream after the downstream consumes: when the source errors, unread data in the downstream TransformStream is discarded.
            async pull(controller) {
              if (!delivered) {
                delivered = true;
                controller.enqueue(encoder.encode(sseBody(frames.slice(0, cut + 1))));
                return;
              }
              await new Promise((resolve) => setTimeout(resolve, 50));
              // Consistent with a real Node socket error carrying code, so the adapter classifies it as a network stream break.
              controller.error(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }, fixturePath);
      try {
        await scenario.runtime.executeTurn("识别 shot.png 里的文字");
        const live = await expectColdResumeMatchesLive(scenario);
        // The invalidated attempt enters no history: only the retried answer remains.
        expect(JSON.stringify(live)).not.toContain(TOOL_CALL_ID);
        expect(live.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
      } finally {
        await scenario.close();
      }
    },
  );

  it("drops an MCP result that no call paired and settles the call as interrupted, live and cold", async () => {
    // The AI SDK throws TypeError on an unpaired mcp_tool_result, failing the whole round; after the compat layer drops it, the call settles as interrupted.
    const scenario = await openScenario(
      (index, fixture) =>
        index === 0
          ? eventStream(
              fixture.replace(`"tool_use_id": "${TOOL_CALL_ID}"`, '"tool_use_id": "call_unpaired"'),
            )
          : plainReply(`reply ${index}`),
      MCP_FIXTURE,
    );
    try {
      await scenario.runtime.executeTurn("识别 shot.png 里的文字");
      const live = await expectColdResumeMatchesLive(scenario);
      expect(live[2]!.content).toEqual([
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: TOOL_CALL_ID,
          is_error: true,
          content: PROVIDER_TOOL_INTERRUPTED_RESULT,
        }),
      ]);
    } finally {
      await scenario.close();
    }
  });

  // New-format synthetic stream: calls, results and text blocks are constructed per the server documentation.
  const textEvents = (index: number, value: string) => [
    { type: "content_block_start", index, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index, delta: { type: "text_delta", text: value } },
    { type: "content_block_stop", index },
  ];
  const mcpCallEvents = (index: number, id: string, name: string) => [
    {
      type: "content_block_start",
      index,
      content_block: { type: "mcp_tool_use", id, name, server_name: "4_5v_mcp", input: { name } },
    },
    { type: "content_block_stop", index },
  ];
  const mcpResultEvents = (index: number, id: string, value: string, isError: boolean) => [
    {
      type: "content_block_start",
      index,
      content_block: {
        type: "mcp_tool_result",
        tool_use_id: id,
        content: [{ type: "text", text: value }],
        is_error: isError,
      },
    },
    { type: "content_block_stop", index },
  ];
  const mcpReply = (blocks: Array<Record<string, unknown>>) =>
    sse([
      {
        type: "message_start",
        message: {
          id: "msg_mcp",
          type: "message",
          role: "assistant",
          model: "glm-5.3",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      ...blocks,
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]);

  it("keeps a model answer labelled **Output:** when the server sends no summary, live and cold", async () => {
    // Review CR-01: there is no server-side summary after the result; the model answer starts with **Output:**; the compat layer must not delete the whole answer.
    const answer = "**Output:** 正常最终回答";
    const scenario = await openScenario((index) =>
      index === 0
        ? mcpReply([
            ...mcpCallEvents(0, "call_a", "analyze_image"),
            ...mcpResultEvents(1, "call_a", "图片结果", false),
            ...textEvents(2, answer),
          ])
        : plainReply(`reply ${index}`),
    );
    try {
      await scenario.runtime.executeTurn("看图");
      const assistant = (await scenario.store.messages({ sessionID: scenario.sessionID })).find(
        (message) => message.info.role === "assistant",
      );
      expect(assistant!.parts).toContainEqual(
        expect.objectContaining({ type: "text", text: answer }),
      );
      const live = await expectColdResumeMatchesLive(scenario);
      expect(live[3]!.content).toEqual([{ type: "text", text: answer }]);
    } finally {
      await scenario.close();
    }
  });

  it("replays parallel MCP calls, including an error result, as rounds in call order, live and cold", async () => {
    // New format parallel: calls all come first, results all come after, paired back to their rounds by id; option A replays them as two sequential rounds.
    const scenario = await openScenario((index) =>
      index === 0
        ? mcpReply([
            ...textEvents(0, "**🌐 Built-in Tool: analyze_image**"),
            ...mcpCallEvents(1, "call_a", "analyze_image"),
            ...textEvents(2, "**🌐 Built-in Tool: webReader**"),
            ...mcpCallEvents(3, "call_b", "webReader"),
            ...mcpResultEvents(4, "call_a", "图片结果", false),
            ...textEvents(5, "**Output:**\n**analyze_image_result_summary:** 图片结果"),
            ...mcpResultEvents(6, "call_b", "MCP error 400", true),
            ...textEvents(7, "**Output:**\n**webReader_result_summary:** MCP error 400"),
            ...textEvents(8, "最终回答"),
          ])
        : plainReply(`reply ${index}`),
    );
    try {
      await scenario.runtime.executeTurn("看图并读网页");
      const toolEvents = (await scenario.events.getEvents(scenario.sessionID)).filter(
        (event) =>
          ["call_a", "call_b"].includes(
            (event.payload as { toolCallId?: string } | undefined)?.toolCallId ?? "",
          ) && event.type !== SessionEventType.ModelStreaming,
      );
      expect(
        toolEvents.map((event) => [
          event.type,
          (event.payload as { toolCallId: string }).toolCallId,
        ]),
      ).toEqual([
        [SessionEventType.ToolCallScheduled, "call_a"],
        [SessionEventType.ToolCallStarted, "call_a"],
        [SessionEventType.ToolCallScheduled, "call_b"],
        [SessionEventType.ToolCallStarted, "call_b"],
        [SessionEventType.ToolCallResult, "call_a"],
        [SessionEventType.ToolCallResult, "call_b"],
      ]);
      expect(toolEvents.at(-1)!.payload).toMatchObject({ result: { success: false } });

      const live = await expectColdResumeMatchesLive(scenario);
      const wire = JSON.stringify(live);
      expect(wire).not.toContain("**🌐");
      expect(wire).not.toContain("**Output:**");
      expect(live.map((message) => message.role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
        "assistant",
        "user",
      ]);
      expect(live[1]!.content).toEqual([
        expect.objectContaining({ type: "tool_use", id: "call_a", name: "analyze_image" }),
      ]);
      expect(live[2]!.content).toEqual([
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call_a",
          content: "图片结果",
        }),
      ]);
      expect(live[3]!.content).toEqual([
        expect.objectContaining({ type: "tool_use", id: "call_b", name: "webReader" }),
      ]);
      expect(live[4]!.content).toEqual([
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: "call_b",
          is_error: true,
          content: "MCP error 400",
        }),
      ]);
      expect(live[5]!.content).toEqual([{ type: "text", text: "最终回答" }]);
    } finally {
      await scenario.close();
    }
  });

  it("settles a server tool whose result never arrives as interrupted, live and cold", async () => {
    const scenario = await openScenario((index, fixture) => {
      if (index !== 0) return plainReply(`reply ${index}`);
      const frames = fixtureFrames(fixture).filter((frame) => {
        const data = frameData(frame);
        const block = data?.content_block as { type?: string } | undefined;
        return !(
          (data?.type === "content_block_start" && block?.type === "tool_result") ||
          (data?.type === "content_block_stop" && data.index === 5)
        );
      });
      return eventStream(sseBody(frames));
    });
    try {
      await scenario.runtime.executeTurn("识别 shot.png 里的文字");
      const toolEvents = (await scenario.events.getEvents(scenario.sessionID)).filter(
        (event) =>
          (event.payload as { toolCallId?: string } | undefined)?.toolCallId === TOOL_CALL_ID &&
          event.type !== SessionEventType.ModelStreaming,
      );
      expect(toolEvents.map((event) => event.type)).toEqual([
        SessionEventType.ToolCallScheduled,
        SessionEventType.ToolCallStarted,
        SessionEventType.ToolCallResult,
      ]);
      expect(toolEvents[2]!.payload).toMatchObject({ result: { success: false } });

      const live = await expectColdResumeMatchesLive(scenario);
      expect(live[2]!.content).toEqual([
        expect.objectContaining({
          type: "tool_result",
          tool_use_id: TOOL_CALL_ID,
          is_error: true,
          content: PROVIDER_TOOL_INTERRUPTED_RESULT,
        }),
      ]);
    } finally {
      await scenario.close();
    }
  });

  it("keeps one compact group per stored response, live and after cold resume", async () => {
    const scenario = await openScenario((_index, fixture, body) => {
      const text = JSON.stringify(body.messages);
      if (text.includes("create a detailed summary")) {
        return plainReply("<summary>older work summary</summary>");
      }
      return text.includes("识别 shot.png") && !text.includes(TOOL_CALL_ID)
        ? eventStream(fixture)
        : plainReply("earlier reply");
    });
    try {
      await scenario.runtime.executeTurn("old setup");
      await scenario.runtime.executeTurn("识别 shot.png 里的文字");
      // One persisted assistant was split into round + final round; when compact keeps the most recent group, it must keep or summarize the whole thing.
      await compactActiveConversation.call(
        scenario.runtime as never,
        undefined,
        createRootTraceContext({ sessionId: scenario.sessionID }),
        [],
        { trigger: CompactTrigger.Auto },
      );
      const project = (entries: ReturnType<MessageHistoryImpl["toRuntimeEntries"]>) =>
        buildProviderRequestMessages({
          entries,
          useMidConversationSystem: false,
          applyCacheControl: false,
        }).messages.filter((message) => message.toolCalls?.length || message.role === "tool");
      const live = project(
        (
          scenario.runtime as unknown as { messageHistory: MessageHistoryImpl }
        ).messageHistory.toRuntimeEntries(),
      );
      const restored = new MessageHistoryImpl();
      await hydrateMessageHistoryFromSession({
        history: restored,
        messages: await scenario.store.messages({ sessionID: scenario.sessionID }),
      });
      expect(project(restored.toRuntimeEntries())).toEqual(live);
      // The most recent group is the entire server-side tool response: the call and result are kept together with the last round.
      expect(JSON.stringify(live)).toContain(TOOL_CALL_ID);
    } finally {
      await scenario.close();
    }
  });

  it("keeps two responses that reuse a server tool call id in separate compact groups", async () => {
    // Tool-call ids only guarantee pairing within a single response: when two responses use the same id, compact grouping must still separate them by persisted message.
    const scenario = await openScenario((_index, fixture, body) => {
      if (JSON.stringify(body.messages).includes("create a detailed summary")) {
        return plainReply("<summary>older work summary</summary>");
      }
      return JSON.stringify(body.messages.at(-1)).includes("识别")
        ? eventStream(fixture)
        : plainReply("earlier reply");
    });
    try {
      await scenario.runtime.executeTurn("old setup");
      await scenario.runtime.executeTurn("识别 shot.png 里的文字");
      await scenario.runtime.executeTurn("再识别一次 shot.png");
      await compactActiveConversation.call(
        scenario.runtime as never,
        undefined,
        createRootTraceContext({ sessionId: scenario.sessionID }),
        [],
        { trigger: CompactTrigger.Auto },
      );
      const project = (entries: ReturnType<MessageHistoryImpl["toRuntimeEntries"]>) =>
        buildProviderRequestMessages({
          entries,
          useMidConversationSystem: false,
          applyCacheControl: false,
        }).messages.filter((message) => message.toolCalls?.length || message.role === "tool");
      const live = project(
        (
          scenario.runtime as unknown as { messageHistory: MessageHistoryImpl }
        ).messageHistory.toRuntimeEntries(),
      );
      const restored = new MessageHistoryImpl();
      await hydrateMessageHistoryFromSession({
        history: restored,
        messages: await scenario.store.messages({ sessionID: scenario.sessionID }),
      });
      expect(project(restored.toRuntimeEntries())).toEqual(live);
      // Keeps only the most recent response: one server-side call plus its result, not a group merging two responses.
      expect(live.map((message) => message.role)).toEqual(["assistant", "tool"]);
    } finally {
      await scenario.close();
    }
  });

  it.each(["with", "without"] as const)(
    "does not anchor context usage on a server tool response %s trailing text, live and cold",
    async (trailing) => {
      // The usage of a server-side multi-round request is a sum (fixture ~37k, a single context about half); it cannot be an estimation anchor.
      const fixtureFor = (fixture: string) =>
        trailing === "with"
          ? fixture
          : sseBody(fixtureFrames(fixture).filter((frame) => frameData(frame)?.index !== 6));
      const scenario = await openScenario((_index, fixture, body) => {
        const text = JSON.stringify(body.messages);
        return text.includes("识别 shot.png") && !text.includes(TOOL_CALL_ID)
          ? eventStream(fixtureFor(fixture))
          : plainReply("earlier reply");
      });
      try {
        await scenario.runtime.executeTurn("old setup");
        await scenario.runtime.executeTurn("识别 shot.png 里的文字");
        const anchorOf = (entries: ReturnType<MessageHistoryImpl["toRuntimeEntries"]>) => {
          const anchor = findLatestCommittedAssistantUsage(entries);
          const entry = anchor ? entries[anchor.messageIndex] : undefined;
          return {
            baseline: anchor?.baseline,
            message: entry && "message" in entry ? entry.message.content : undefined,
          };
        };
        const live = anchorOf(
          (
            scenario.runtime as unknown as { messageHistory: MessageHistoryImpl }
          ).messageHistory.toRuntimeEntries(),
        );
        const restored = new MessageHistoryImpl();
        await hydrateMessageHistoryFromSession({
          history: restored,
          messages: await scenario.store.messages({ sessionID: scenario.sessionID }),
        });
        expect(anchorOf(restored.toRuntimeEntries())).toEqual(live);
        // The anchor is still the real usage of the previous round, not the server-side sum.
        expect(JSON.stringify(live.message)).toContain("earlier reply");
        await expectColdResumeMatchesLive(scenario);
      } finally {
        await scenario.close();
      }
    },
  );
});
