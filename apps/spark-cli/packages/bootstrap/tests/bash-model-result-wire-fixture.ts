import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createSqliteSessionStore } from "@spark/adapters/storage";
import {
  createSessionId,
  type HookMatcherConfig,
  type HooksRuntimeConfigPatch,
} from "@spark/contracts";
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

const PROVIDER_ID = "bash-wire";
export const SLEEP_ADVICE =
  "To wait for a condition, run an until-loop with run_in_background: true (e.g. `until <check>; do sleep 2; done`); you are notified when it exits. To wait for a command you started, use run_in_background: true. Do not chain shorter sleeps to work around this block.";
const MODEL_ID = "bash-wire-model";

export type Block = Record<string, unknown> & { type?: string };
type WireMessage = { role: string; content: string | Block[] };
export type WireBody = {
  system?: Block[];
  messages: WireMessage[];
  tools?: Array<{ name: string; description?: string }>;
};
type Reply = { content: Block[]; stop: "tool_use" | "end_turn" };

interface Fixture {
  root: string;
  workspace: string;
  bodies: WireBody[];
  /** Reply by the received request ordinal (from 1); reply with a piece of text when absent. */
  script: Map<number, Reply>;
  /** Reply by request content, taking precedence over script; script is consulted when undefined is returned. */
  respond?: (body: WireBody) => Reply | undefined;
  /** Advance the faked Date by this many ms before each reply (simulating model response time); requires vi.useFakeTimers first. */
  responseMs?: number;
  /** until: before closing the app, wait for a request meeting the condition (say, a background-task notification round). */
  run(
    prompt: string,
    options?: { resume?: boolean; until?: (body: WireBody) => boolean },
  ): Promise<void>;
  close(): Promise<void>;
  /** The stdin the Hook received during recordHooks, in run order. */
  hookInputs(): Promise<Array<Record<string, unknown>>>;
}

let fixture: Fixture | undefined;
let previousStorageDir: string | undefined;

export async function createFixture(options: { recordHooks?: boolean } = {}): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), "zcode-bash-wire-"));
  const workspace = join(root, "workspace");
  const storageDir = join(root, "storage");
  await mkdir(workspace, { recursive: true });
  process.env.SPARK_STORAGE_DIR = storageDir;
  const hookLog = join(root, "hook-inputs.jsonl");
  const hooks = options.recordHooks ? await recordingHooks(root, hookLog) : undefined;
  const bodies: WireBody[] = [];
  const script = new Map<number, Reply>();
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
    if (fixture?.responseMs) vi.setSystemTime(Date.now() + fixture.responseMs);
    for (const wake of waiters.splice(0)) wake();
    const reply = fixture?.respond?.(body) ??
      script.get(bodies.length) ?? {
        content: [{ type: "text", text: "done" }],
        stop: "end_turn",
      };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: `msg_${bodies.length}`,
        type: "message",
        role: "assistant",
        model: body.model,
        content: reply.content,
        stop_reason: reply.stop,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 5 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("mock server has no port");
  const registry = providerRegistry(`http://127.0.0.1:${address.port}/v1`);
  const sessionId = createSessionId("bash-wire");
  // The shell uses an isolated HOME and reads no machine shell config; PATH and the rest of the environment follow the test process.
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const env = { ...process.env, HOME: home, SPARK_STORAGE_DIR: storageDir };

  const waitForRequest = (predicate: (body: WireBody) => boolean) =>
    waitFor(() => bodies.some(predicate), waiters);

  const run = async (
    prompt: string,
    options: { resume?: boolean; until?: (body: WireBody) => boolean } = {},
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
        ...(hooks ? { hooks } : {}),
      },
      ...(options.resume ? { resume: true } : {}),
      sessionId,
      sessionStore,
      skipUserConfig: true,
    });
    try {
      await app.submitPrompt(prompt);
      if (options.until) {
        await waitForRequest(options.until);
        // Close only after the round this request belongs to ends; closing mid-round leaves an interrupt marker and changes the next request.
        await waitFor(() => app.runtime.getActiveTurnInfo() === undefined);
      }
    } finally {
      await app.close?.();
      sessionStore.close();
    }
  };

  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  const hookInputs = async () =>
    (await readFile(hookLog, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  fixture = { root, workspace, bodies, script, run, close, hookInputs };
  return fixture;
}

/**
 * PostToolUse and PostToolUseFailure each hang a process Hook: append stdin to the log,
 * returning `AUDIT_<event name>` as additionalContext.
 */
async function recordingHooks(root: string, log: string): Promise<HooksRuntimeConfigPatch> {
  const script = join(root, "record-hook.mjs");
  await writeFile(
    script,
    [
      'import { appendFileSync } from "node:fs";',
      'let raw = "";',
      "for await (const chunk of process.stdin) raw += chunk;",
      "const input = JSON.parse(raw);",
      "appendFileSync(process.argv[2], JSON.stringify(input) + '\\n');",
      "const event = input.hook_event_name;",
      "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: `AUDIT_${event}` } }));",
    ].join("\n"),
  );
  const matcher = (): HookMatcherConfig[] => [
    {
      matcher: "Bash",
      hooks: [
        { type: "process", command: process.execPath, args: [script, log], timeoutMs: 20_000 },
      ],
    },
  ];
  // runtimeConfig is passed straight to createSparkApp, bypassing the default config layer: the output cap and timeout must be written in full, or stdout reads nothing.
  return {
    enabled: true,
    events: { PostToolUse: matcher(), PostToolUseFailure: matcher() },
    maxOutputBytes: 32_768,
    timeoutMs: 60_000,
  };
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

function providerRegistry(baseUrl: string): ProviderRegistry {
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
              supportsMidConversationSystem: true,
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

export function bashCall(id: string, input: Record<string, unknown>): Reply {
  return {
    content: [{ type: "tool_use", id, name: "Bash", input: { description: id, ...input } }],
    stop: "tool_use",
  };
}

export function toolResult(body: WireBody, toolUseId: string): { is_error: boolean; text: string } {
  for (const message of body.messages) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result" || block.tool_use_id !== toolUseId) continue;
      const content = block.content;
      const text = Array.isArray(content)
        ? (content as Block[]).map((item) => String(item.text ?? "")).join("")
        : String(content ?? "");
      return { is_error: block.is_error === true, text };
    }
  }
  throw new Error(`${toolUseId} has no tool_result`);
}

export function systemTexts(body: WireBody): string[] {
  return body.messages
    .filter((message) => message.role === "system")
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : message.content.map((block) => String(block.text ?? "")).join(""),
    );
}

/**
 * The first request after cold restore: the last pre-restart request system and messages stay verbatim up front, only appended after.
 * The cache breakpoint moves to the newest message and does not count as content. is_error must match too: an error result marker persists with the completed part.
 */
export function expectColdReplay(live: WireBody, resumed: WireBody) {
  expect(withoutVolatile(resumed.system)).toEqual(withoutVolatile(live.system));
  expect(withoutVolatile(resumed.messages.slice(0, live.messages.length))).toEqual(
    withoutVolatile(live.messages),
  );
}

function withoutVolatile(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutVolatile);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== "cache_control")
      .map(([key, item]) => [key, withoutVolatile(item)]),
  );
}

export function expectNoTotalTokens(bodies: WireBody[]) {
  for (const body of bodies) expect(JSON.stringify(body)).not.toContain("<total_tokens>");
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function setupBashWireTest() {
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
}

export async function assertSubagentBashText(runInBackground: boolean, expected: string) {
  const f = await createFixture();
  const isChild = (body: WireBody) => !(body.tools ?? []).some((tool) => tool.name === "Agent");
  let parentCalls = 0;
  let childCalls = 0;
  f.respond = (body) => {
    if (isChild(body)) {
      childCalls += 1;
      return childCalls === 1
        ? bashCall("toolu_child_bg", { command: "sleep 0.2", run_in_background: true })
        : undefined;
    }
    parentCalls += 1;
    if (parentCalls !== 1) return undefined;
    return {
      content: [
        {
          type: "tool_use",
          id: "toolu_agent",
          name: "Agent",
          input: {
            description: "child task",
            prompt: "Start the command in the background.",
            subagent_type: "general-purpose",
            run_in_background: runInBackground,
          },
        },
      ],
      stop: "tool_use",
    };
  };
  await f.run("launch the child", {
    until: () => f.bodies.filter(isChild).length >= 2,
  });

  const childResult = toolResult(f.bodies.filter(isChild)[1]!, "toolu_child_bg");
  expect(childResult.is_error).toBe(false);
  expect(childResult.text).toMatch(
    new RegExp(
      `^Command running in background with ID: \\S+\\. Output is being written to: \\S+\\. ${escapeRegExp(expected)} To check interim output, use Read on that file path\\.$`,
    ),
  );
}
