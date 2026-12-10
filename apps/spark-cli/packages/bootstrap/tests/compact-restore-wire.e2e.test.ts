// The content backfilled after compaction walks the real runtime, real Read / Bash / Agent and the `anthropic-messages` wire:
// the choice of summary text and the tool calls in the summary reply (compact/README.md "choosing the summary text"), file backfill on the user side,
// background task state (file restore and background task state in rewind-compact.md "context layout after Compact"). Every scenario cold-restores in a new app,
// checking the emitted messages replay byte for byte.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import { createSessionId } from "@spark/contracts";
import {
  ApiKeyAccessConfig,
  ModelConfig,
  ModelOptionSpecsConfig,
  ModelPropertiesConfig,
  ProviderApiConfig,
  ProviderConfig,
  ProviderRegistry,
} from "@spark/provider";
import { createSparkApp } from "../src/app/create-app.js";
import { createRuntimeAiSdkModelExecutionConfig } from "../src/model-config.js";
import { createModelAdapter } from "../src/model-factory.js";

const PROVIDER_ID = "compact-wire";
const MODEL_ID = "compact-wire-model";
const SUMMARY_SENTINEL = "CRITICAL: Respond with TEXT ONLY";

type Block = Record<string, unknown> & { type?: string };
type WireMessage = { role: string; content: string | Block[] };
type WireBody = {
  system?: Block[];
  messages: WireMessage[];
  tools?: Array<{ name: string }>;
  stream?: boolean;
};
type Reply = { content: Block[]; stop: "tool_use" | "end_turn" };
type App = Awaited<ReturnType<typeof createSparkApp>>;

interface Fixture {
  root: string;
  workspace: string;
  bodies: WireBody[];
  /** Reply by request content; reply with a piece of text when undefined is returned. May return a Promise, to hold a subagent. */
  respond: (body: WireBody) => Reply | undefined | Promise<Reply | undefined>;
  /** Open an app, run the action, close; cold-restore from the same archive on resume. */
  withApp(action: (app: App) => Promise<void>, options?: { resume?: boolean }): Promise<void>;
  waitForRequest(predicate: (body: WireBody) => boolean): Promise<WireBody>;
  close(): Promise<void>;
}

let fixture: Fixture | undefined;
let previousStorageDir: string | undefined;

beforeEach(() => {
  previousStorageDir = process.env.SPARK_STORAGE_DIR;
});

afterEach(async () => {
  if (previousStorageDir === undefined) delete process.env.SPARK_STORAGE_DIR;
  else process.env.SPARK_STORAGE_DIR = previousStorageDir;
  if (fixture) {
    await fixture.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
  fixture = undefined;
});

describe.skipIf(process.platform === "win32")("compaction restore over the wire", () => {
  it.each([true, false])(
    "keeps the chosen summary block, restores the read file on the user side and restates the running shell (MCS %s)",
    { timeout: 60_000 },
    async (mcs) => {
      const f = await createFixture({ mcs });
      const notes = join(f.workspace, "notes.txt");
      await writeFile(notes, "WIRE_FILE_LINE\n");
      let mainCalls = 0;
      f.respond = (body) => {
        // The summary reply: multiple text blocks, a tool call at the end. Keep only the last block with <summary>, the tool is not executed.
        if (isSummaryRequest(body)) {
          return {
            content: [
              { type: "text", text: "<summary>WIRE_SUMMARY_DROPPED</summary>" },
              { type: "text", text: "<analysis>a</analysis><summary>WIRE_SUMMARY_KEPT</summary>" },
              { type: "text", text: "WIRE_SUMMARY_TRAILING" },
              {
                type: "tool_use",
                id: "toolu_summary_read",
                name: "Read",
                input: { file_path: notes },
              },
            ],
            stop: "tool_use",
          };
        }
        mainCalls += 1;
        if (mainCalls === 1) return toolCall("toolu_read", "Read", { file_path: notes });
        if (mainCalls === 2) {
          return toolCall("toolu_bg", "Bash", {
            command: "sleep 30",
            description: "wire sleep",
            run_in_background: true,
          });
        }
        return undefined;
      };
      await f.withApp(async (app) => {
        await app.submitPrompt("read the notes");
        await app.submitPrompt("/compact");
        await app.submitPrompt("after compact");
      });

      expect(f.bodies.filter(isSummaryRequest)).toHaveLength(1);
      expect(JSON.stringify(f.bodies)).not.toContain('"tool_use_id":"toolu_summary_read"');
      const live = f.bodies.find((body) => lastUserText(body) === "after compact")!;
      const liveText = JSON.stringify(live.messages);
      expect(liveText).toContain("Summary:\\nWIRE_SUMMARY_KEPT");
      expect(liveText).not.toContain("WIRE_SUMMARY_DROPPED");
      expect(liveText).not.toContain("WIRE_SUMMARY_TRAILING");

      // File backfill is two adjacent user-side reminders; with MCS on they still stay out of system.
      const userTexts = textBlocks(live, "user");
      const called = userTexts.indexOf(
        `<system-reminder>\nCalled the Read tool with the following input: ${JSON.stringify({ file_path: notes })}\n</system-reminder>\n`,
      );
      expect(called).toBeGreaterThan(-1);
      expect(userTexts[called + 1]).toBe(
        `<system-reminder>\nResult of calling the Read tool:\n1\tWIRE_FILE_LINE\n2\t\n</system-reminder>${mcs ? "\n" : ""}`,
      );
      expect(JSON.stringify([live.system, textBlocks(live, "system")])).not.toContain(
        "Result of calling the Read tool",
      );

      // The background command ID and output path come from the pre-compact launch result; the command text comes from the input at registration.
      const launched = toolResultText(
        f.bodies.find((body) => hasToolResult(body, "toolu_bg"))!,
        "toolu_bg",
      ).match(
        /^Command running in background with ID: (\S+)\. Output is being written to: (\S+)\./,
      )!;
      const shellText = `Background shell ${launched[1]} ("wire sleep") is still running (command, shown on one line: \`sleep 30\`). Do not start it again; to restart it, stop it with TaskStop first. You can read its output at ${launched[2]}.`;
      if (mcs) {
        expect(textBlocks(live, "system").filter((text) => text.includes(shellText))).toHaveLength(
          1,
        );
      } else {
        // With MCS off it is a user-side reminder, placed after file backfill.
        expect(userTexts.indexOf(`<system-reminder>\n${shellText}\n</system-reminder>`)).toBe(
          called + 2,
        );
      }

      await f.withApp(
        async (app) => {
          await app.submitPrompt("after resume");
        },
        { resume: true },
      );
      expectColdReplay(live, f.bodies.at(-1)!);
    },
  );

  it(
    "restates a running agent, delivers its result once, then restates it as ended within 30 seconds",
    { timeout: 60_000 },
    async () => {
      const f = await createFixture({ mcs: true });
      const isChild = (body: WireBody) => !(body.tools ?? []).some((tool) => tool.name === "Agent");
      const isParent = (body: WireBody) => !isChild(body) && !isSummaryRequest(body);
      let releaseChild = () => {};
      const childGate = new Promise<void>((resolve) => {
        releaseChild = resolve;
      });
      let parentCalls = 0;
      f.respond = async (body) => {
        if (isSummaryRequest(body)) {
          return {
            content: [{ type: "text", text: "<summary>WIRE_AGENT_SUMMARY</summary>" }],
            stop: "end_turn",
          };
        }
        // The subagent is held until after the first compaction.
        if (isChild(body)) {
          await childGate;
          return { content: [{ type: "text", text: "WIRE_CHILD_RESULT" }], stop: "end_turn" };
        }
        parentCalls += 1;
        if (parentCalls !== 1) return undefined;
        return toolCall("toolu_agent", "Agent", {
          description: "wire child",
          prompt: "Report WIRE_CHILD_RESULT.",
          subagent_type: "general-purpose",
          run_in_background: true,
        });
      };
      const isNotification = (body: WireBody) =>
        isParent(body) && JSON.stringify(body.messages.at(-1)).includes("<task-notification>");
      await f.withApp(async (app) => {
        await app.submitPrompt("launch the child");
        await app.submitPrompt("/compact");
        await app.submitPrompt("after compact");
        releaseChild();
        await f.waitForRequest(isNotification);
        await waitFor(() => app.runtime.getActiveTurnInfo() === undefined);
        await app.submitPrompt("/compact");
        await app.submitPrompt("after second compact");
      });

      const agentId = toolResultText(
        f.bodies.find((body) => isParent(body) && hasToolResult(body, "toolu_agent"))!,
        "toolu_agent",
      ).match(/agentId: (\S+)/)![1]!;
      const running = f.bodies.find((body) => lastUserText(body) === "after compact")!;
      expect(textBlocks(running, "system").join("\n")).toContain(
        `Background agent "wire child" (${agentId}) is still running. Do NOT spawn a duplicate. You will be notified when it completes. Send it a message with SendMessage if you need a progress report before then.`,
      );
      // A running state does not replace the terminal notification: the result is delivered as usual after compaction, and delivered only once.
      const notified = f.bodies.find(isNotification)!;
      expect(JSON.stringify(notified.messages).split("<task-notification>")).toHaveLength(2);
      expect(JSON.stringify(notified.messages)).toContain("WIRE_CHILD_RESULT");

      const ended = f.bodies.find((body) => lastUserText(body) === "after second compact")!;
      const endedText = textBlocks(ended, "system").join("\n");
      expect(endedText).toContain(
        `Task ${agentId} (type: local_agent) (status: completed) (description: wire child) Send it a message with SendMessage to retrieve its result.`,
      );
      expect(endedText).not.toContain("is still running");

      await f.withApp(
        async (app) => {
          await app.submitPrompt("after resume");
        },
        { resume: true },
      );
      expectColdReplay(ended, f.bodies.at(-1)!);
    },
  );
});

async function createFixture(options: { mcs: boolean }): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "zcode-compact-wire-"));
  const workspace = join(root, "workspace");
  const storageDir = join(root, "storage");
  await mkdir(workspace, { recursive: true });
  process.env.SPARK_STORAGE_DIR = storageDir;
  const bodies: WireBody[] = [];
  const waiters: Array<() => void> = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (!req.url?.includes("/messages")) {
      res.writeHead(404).end("{}");
      return;
    }
    const body = JSON.parse(raw) as WireBody & { model: string };
    bodies.push(body);
    const index = bodies.length;
    for (const wake of waiters.splice(0)) wake();
    const reply = (await fixture?.respond(body)) ?? {
      content: [{ type: "text", text: "done" }],
      stop: "end_turn",
    };
    writeReply(res, body, index, reply);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server has no port");
  const registry = providerRegistry(`http://127.0.0.1:${address.port}/v1`, options.mcs);
  const sessionId = createSessionId("compact-wire");
  // The shell uses an isolated HOME and reads no machine shell config; PATH and the rest of the environment follow the test process.
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: home, SPARK_STORAGE_DIR: storageDir };

  const waitForRequest = async (predicate: (body: WireBody) => boolean) => {
    await waitFor(() => bodies.some(predicate), waiters);
    return bodies.find(predicate)!;
  };

  const withApp = async (
    action: (app: App) => Promise<void>,
    appOptions: { resume?: boolean } = {},
  ) => {
    const sessionStore = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
    const app = await createSparkApp({
      env,
      modelAdapter: createModelAdapter({
        env,
        executionConfig: createRuntimeAiSdkModelExecutionConfig(env),
      }),
      providerRegistry: registry,
      pluginStorageRoot: join(root, "plugins"),
      readSubagentRuntimeConfig: async () => ({ kind: "built-in-fallback" }),
      runtimeConfig: {
        mcp: { enabled: false },
        memory: { enabled: false },
        mode: "yolo",
        modelSelection: {
          providerId: PROVIDER_ID,
          modelId: MODEL_ID,
          options: { reasoningLevel: "disabled" },
        },
        modelStreaming: "off",
        storage: { dir: storageDir },
        subagents: { enabled: true },
        titleGeneration: { enabled: false },
        workingDirectory: workspace,
      },
      ...(appOptions.resume ? { resume: true } : {}),
      sessionId,
      sessionStore,
      skipUserConfig: true,
    });
    try {
      await action(app);
      // Close only after the current round ends; closing mid-round leaves an interrupt marker and changes the next request.
      await waitFor(() => app.runtime.getActiveTurnInfo() === undefined);
    } finally {
      await app.close?.();
      sessionStore.close();
    }
  };

  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  fixture = { root, workspace, bodies, respond: () => undefined, withApp, waitForRequest, close };
  return fixture;
}

/** The compaction summary always goes streaming, answered by SSE; other requests get JSON. */
function writeReply(
  res: ServerResponse,
  body: WireBody & { model: string },
  index: number,
  reply: Reply,
) {
  const message = {
    id: `msg_${index}`,
    type: "message",
    role: "assistant",
    model: body.model,
    content: reply.content,
    stop_reason: reply.stop,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 5 },
  };
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(message));
    return;
  }
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const events: Array<Record<string, unknown>> = [
    {
      type: "message_start",
      message: {
        ...message,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    },
  ];
  for (const [blockIndex, block] of reply.content.entries()) {
    const toolUse = block.type === "tool_use";
    events.push(
      {
        type: "content_block_start",
        index: blockIndex,
        content_block: toolUse ? { ...block, input: {} } : { type: "text", text: "" },
      },
      {
        type: "content_block_delta",
        index: blockIndex,
        delta: toolUse
          ? { type: "input_json_delta", partial_json: JSON.stringify(block.input) }
          : { type: "text_delta", text: block.text },
      },
      { type: "content_block_stop", index: blockIndex },
    );
  }
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: reply.stop, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  );
  for (const event of events) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
}

/** The polling condition; re-checked at once when a new request arrives. */
async function waitFor(check: () => boolean, waiters: Array<() => void> = []): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition was not reached");
    await new Promise<void>((resolve) => {
      waiters.push(resolve);
      setTimeout(resolve, 50);
    });
  }
}

function providerRegistry(baseUrl: string, mcs: boolean): ProviderRegistry {
  return new ProviderRegistry([
    {
      providerId: PROVIDER_ID,
      config: new ProviderConfig({
        access: new ApiKeyAccessConfig({ apiKey: "wire-local-fake" }),
        api: new ProviderApiConfig({ type: "anthropic-messages", baseUrl }),
        models: [MODEL_ID],
        enabled: true,
      }),
      models: [
        {
          modelId: MODEL_ID,
          config: new ModelConfig({
            properties: new ModelPropertiesConfig({
              contextWindow: 1_000_000,
              inputFormat: { supportsText: true },
              outputFormat: { supportsText: true },
              supportsToolCall: true,
              supportsJsonSchemaOutput: true,
              supportsNativeWebSearch: false,
              supportsMidConversationSystem: mcs,
            }),
            optionSpecs: new ModelOptionSpecsConfig({
              reasoningLevel: { values: ["disabled"], map: "{}" },
              maxOutputTokens: { max: 10_000, map: '{"max_tokens": maxOutputTokens}' },
            }),
          }),
        },
      ],
    },
  ]);
}

function isSummaryRequest(body: WireBody): boolean {
  return JSON.stringify(body.messages.at(-1)).includes(SUMMARY_SENTINEL);
}

function toolCall(id: string, name: string, input: Record<string, unknown>): Reply {
  return { content: [{ type: "tool_use", id, name, input }], stop: "tool_use" };
}

/** The text across all messages of that role, in appearance order; string content counts as one. */
function textBlocks(body: WireBody, role: string): string[] {
  return body.messages
    .filter((message) => message.role === role)
    .flatMap((message) =>
      typeof message.content === "string"
        ? [message.content]
        : message.content.flatMap((block) => (block.type === "text" ? [String(block.text)] : [])),
    );
}

/** The last text block of the last user message, i.e. this request user input. */
function lastUserText(body: WireBody): string | undefined {
  return textBlocks({ messages: body.messages.filter((m) => m.role === "user") }, "user").at(-1);
}

function hasToolResult(body: WireBody, toolUseId: string): boolean {
  return body.messages.some(
    (message) =>
      Array.isArray(message.content) &&
      message.content.some(
        (block) => block.type === "tool_result" && block.tool_use_id === toolUseId,
      ),
  );
}

function toolResultText(body: WireBody, toolUseId: string): string {
  for (const message of body.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result" || block.tool_use_id !== toolUseId) continue;
      const content = block.content;
      return Array.isArray(content)
        ? (content as Block[]).map((item) => String(item.text ?? "")).join("")
        : String(content ?? "");
    }
  }
  throw new Error(`${toolUseId} has no tool_result`);
}

/**
 * The first request after cold restore: the last pre-restart request system and messages stay verbatim up front, only appended after.
 * The cache breakpoint moves to the newest message and does not count as content.
 */
function expectColdReplay(live: WireBody, resumed: WireBody) {
  expect(withoutCacheControl(resumed.system)).toEqual(withoutCacheControl(live.system));
  expect(withoutCacheControl(resumed.messages.slice(0, live.messages.length))).toEqual(
    withoutCacheControl(live.messages),
  );
}

function withoutCacheControl(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCacheControl);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "cache_control")
      .map(([key, item]) => [key, withoutCacheControl(item)]),
  );
}
