/* eslint-disable max-lines -- the worker, CUA bridge and lifecycle of the shared node_repl host must keep the same boundary. */
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { INVALID_PARAMS, Server, type Tool } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { JsInputJsonSchema } from "@spark/contracts/tools/node-repl";
// The value import must take the deep path @spark/core/repl: the barrel drags the whole core graph into the bundle
// (tool handlers -> @spark/dynamic-workflow -> typescript, measured 21.7MB and crashing on evaluation with
// ERR_AMBIGUOUS_MODULE_SYNTAX). The host only needs the REPL session itself.
// Types come from /repl as well: the top-level side effects of the main entry would pack the Agent, Bash registries and the workflow compiler
// into every REPL Worker, making each Worker pay this cost again.
import {
  NodeReplSession,
  type NodeReplRequestMeta,
  type NodeReplRunResult,
} from "@spark/core/repl";
import { createComputerUseRuntime, type ComputerUseRuntime } from "@spark/cua";
import {
  startInProcessComputerUseBroker,
  type InProcessComputerUseBroker,
} from "@spark/cua/broker/in-process";
import {
  BROKER_SOCKET_ENV,
  IN_PROCESS_BROKER_SOCKET,
  mintBrokerSocketPath,
} from "@spark/cua/broker/socketPath";
// Only loads the broker protocol constants; the shared main entry would initialize unrelated domain schemas.
import {
  NODE_REPL_BROWSER_BROKER_SOCKET_ENV,
  NODE_REPL_BROWSER_BROKER_TOKEN_ENV,
} from "@spark/shared/node-repl-browser-broker";
import { z } from "zod";
import {
  createBrowserBridgeGlobals,
  type ActiveNodeReplCall,
  type NodeReplBrowserBrokerConnection,
} from "./browser-bridge.js";
import {
  createNodeReplBrowserBrokerProxy,
  createNodeReplCallLedger,
  type NodeReplBrowserBrokerUpstream,
} from "./call-ledger/contract.js";
import {
  createComputerUseBridgeGlobals,
  type ActiveCuaNodeReplCall,
  type NodeReplCuaBrokerConnection,
} from "./cua-bridge.js";
import { createNodeReplCuaBroker, type NodeReplCuaBroker } from "./cua-broker.js";
import {
  isDirectMcpEntrypoint,
  installNodeReplProcessGuards,
  installNodeReplShutdownTriggers,
} from "./process-lifecycle.js";
import { toMcpRunResult } from "./result.js";
import {
  JS_TOOL_DESCRIPTION,
  NODE_REPL_DEFAULT_TIMEOUT_MS,
  NODE_REPL_SERVER_INSTRUCTIONS,
  NODE_REPL_SERVER_VERSION,
} from "./tool-contract.js";

const MAX_SYNC_TIMEOUT_MS = 120_000;
const UNTRUSTED_SESSION_KEY = "__unscoped__";
const WORKER_KIND = "forge-node-repl-call";
export const NODE_REPL_MCP_PROCESS_TITLE = "forge-node-repl-mcp";
const pluginRoot = process.env.SPARK_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT ?? process.cwd();
// CUA and Browser Use share the node_repl host, but docs and native dependencies must be isolated by domain;
// otherwise the CUA skill would again gain an implicit dependency because the host root happens to come from Browser Use.
const browserDocumentationRoot = resolve(pluginRoot, "docs");
const cuaDocumentationRoot = resolve(
  process.env.SPARK_CUA_PLUGIN_ROOT ?? pluginRoot,
  "docs",
);
const jsInputSchema = z
  .object({
    code: z.string(),
    timeout_ms: z.number().int().min(1).max(MAX_SYNC_TIMEOUT_MS).optional(),
    // tools/list forces title on new calls, but the execution layer must keep accepting code-only input from old providers and historical replays.
    title: z.string().min(1).max(120).optional(),
  })
  .strict();
const requestContextSchema = z
  .object({
    parent_span_id: z.string().optional(),
    runtime_scope: z.enum(["main", "subagent"]).default("main"),
    session_id: z.string().trim().min(1).optional(),
    span_id: z.string().optional(),
    trace_id: z.string().optional(),
    turn_id: z.string().optional(),
    workspace_identity: z.string().optional(),
    workspace_key: z.string().optional(),
    workspace_path: z.string().optional(),
    remote_session_id: z.string().optional(),
    client_mode: z.string().optional(),
    delivery_kind: z.string().optional(),
  })
  .passthrough();

const tools: Tool[] = [
  {
    name: "js",
    description: JS_TOOL_DESCRIPTION,
    // The host MCP once hand-wrote a title-optional model contract; after diverging from the built-in contract, the UI could only show a fixed completion copy.
    inputSchema: JsInputJsonSchema as Tool["inputSchema"],
  },
];

export interface NodeReplExecuteInput {
  code: string;
  requestMeta: NodeReplRequestMeta;
  signal: AbortSignal;
  syncTimeoutMs: number;
  cuaBroker?: NodeReplCuaBrokerConnection;
  browserBroker?: NodeReplBrowserBrokerConnection;
}

export type NodeReplExecutor = (input: NodeReplExecuteInput) => Promise<NodeReplRunResult>;

export interface NodeReplMcpRuntime {
  dispose(): void;
  server: Server;
}

interface WorkerCallData {
  code: string;
  kind: typeof WORKER_KIND;
  requestMeta: NodeReplRequestMeta;
  syncTimeoutMs: number;
  cuaBroker?: NodeReplCuaBrokerConnection;
  browserBroker?: NodeReplBrowserBrokerConnection;
}

export function setNodeReplMcpProcessTitle(target: { title: string } = process): void {
  target.title = NODE_REPL_MCP_PROCESS_TITLE;
}

/**
 * Tests and the in-process embedding entry use the same execution logic; production stdio invokes it in a one-shot Worker by default,
 * so even the Node module cache is destroyed with the call.
 */
export function createInProcessNodeReplExecutor(): NodeReplExecutor {
  return async (input) => {
    let activeCall: ActiveNodeReplCall | undefined;
    let activeCuaCall: ActiveCuaNodeReplCall | undefined;
    let session: NodeReplSession;
    const generation = 1;
    session = new NodeReplSession({
      injectedGlobals: () =>
        ({
          ...createBrowserBridgeGlobals({
            broker: input.browserBroker,
            documentationRoot: browserDocumentationRoot,
            generation,
            getActiveCall: () => activeCall,
            session: () => session,
          }),
          ...createComputerUseBridgeGlobals({
            broker: input.cuaBroker,
            generation,
            getActiveCall: () => activeCuaCall,
            session: () => session,
            documentationRoot: cuaDocumentationRoot,
          }),
        }),
      protectProtocolStdio: true,
    });
    activeCall = {
      generation,
      requestMeta: input.requestMeta,
      signal: input.signal,
    };
    activeCuaCall = {
      generation,
      requestMeta: input.requestMeta,
      signal: input.signal,
    };
    try {
      return await session.run(input.code, {
        requestMeta: input.requestMeta,
        signal: input.signal,
        syncTimeoutMs: input.syncTimeoutMs,
      });
    } finally {
      activeCall = undefined;
      activeCuaCall = undefined;
      session.dispose();
    }
  };
}

export function createNodeReplMcpRuntime(
  input: {
    executeJs?: NodeReplExecutor;
    cuaRuntime?: ComputerUseRuntime;
    /** Address and token of the Spark main-process browser broker; read from environment variables by default (tests inject a fake broker). */
    browserBrokerUpstream?: NodeReplBrowserBrokerUpstream;
  } = {},
): NodeReplMcpRuntime {
  const executeJs = input.executeJs ?? executeJsInWorker;
  const cuaRuntime =
    input.cuaRuntime ?? captureComputerUseRuntimeFromEnvironment();
  // Trusted facts of this call are recorded into the ledger only by the two main-thread brokers (20-node-repl-call-ledger.md).
  const ledger = createNodeReplCallLedger();
  const cuaBroker = cuaRuntime
    ? createNodeReplCuaBroker({ runtime: cuaRuntime, ledger, platform: process.platform })
    : undefined;
  const browserBrokerUpstream =
    input.browserBrokerUpstream ?? browserBrokerUpstreamFromEnvironment(process.env);
  const browserBrokerProxy = browserBrokerUpstream
    ? createNodeReplBrowserBrokerProxy({
        ledger,
        upstream: browserBrokerUpstream,
        platform: process.platform,
      })
    : undefined;
  const queues = new Map<string, Promise<void>>();
  const activeCalls = new Set<AbortController>();
  let disposed = false;

  const serialized = async <T>(key: string, run: () => Promise<T>): Promise<T> => {
    const previous = queues.get(key) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const next = new Promise<void>((resolveQueue) => {
      release = resolveQueue;
    });
    queues.set(key, next);
    await previous;
    try {
      return await run();
    } finally {
      release();
      if (queues.get(key) === next) queues.delete(key);
    }
  };

  const server = new Server(
    { name: "node_repl", version: NODE_REPL_SERVER_VERSION },
    { capabilities: { tools: {} }, instructions: NODE_REPL_SERVER_INSTRUCTIONS },
  );

  server.setRequestHandler("tools/list", async () => ({ tools }));
  server.setRequestHandler("tools/call", async (request, extra) => {
    if (disposed) throw new Error("node_repl runtime is disposed");
    const name = request.params.name;
    const requestMeta = buildRequestMeta(extra.mcpReq._meta);
    const sessionKey = requestSessionKey(requestMeta);
    if (name === "js") {
      const args = parseToolInput(jsInputSchema, request.params.arguments, name);
      return await serialized(sessionKey, async () => {
        if (!args.code) {
          return {
            content: [{ type: "text" as const, text: "js expects non-empty JavaScript source" }],
            isError: true,
          };
        }
        const callController = new AbortController();
        activeCalls.add(callController);
        const timeoutMs = args.timeout_ms ?? NODE_REPL_DEFAULT_TIMEOUT_MS;
        const callMeta = { ...requestMeta, ...(args.title ? { title: args.title } : {}) };
        const call = ledger.open(callMeta);
        try {
          const signal = AbortSignal.any([
            extra.mcpReq.signal,
            callController.signal,
            AbortSignal.timeout(timeoutMs),
          ]);
          const run = await executeJs({
            code: args.code,
            requestMeta: callMeta,
            signal,
            syncTimeoutMs: Math.min(timeoutMs, MAX_SYNC_TIMEOUT_MS),
            ...(cuaBroker
              ? { cuaBroker: { socketPath: cuaBroker.connection.socketPath, token: call.token } }
              : {}),
            ...(browserBrokerProxy
              ? {
                  browserBroker: {
                    socketPath: browserBrokerProxy.connection.socketPath,
                    token: call.token,
                  },
                }
              : {}),
          });
          return toMcpRunResult(run, call.facts);
        } finally {
          call.close();
          activeCalls.delete(callController);
        }
      });
    }
    invalidParams(`Tool ${name} not found`);
  });

  return {
    server,
    dispose: () => {
      disposed = true;
      for (const controller of activeCalls) controller.abort();
      activeCalls.clear();
      queues.clear();
      void cuaBroker?.close();
      void browserBrokerProxy?.close();
      void cuaRuntime?.dispose();
    },
  };
}

async function executeJsInWorker(input: NodeReplExecuteInput): Promise<NodeReplRunResult> {
  if (input.signal.aborted) throw input.signal.reason;
  const data: WorkerCallData = {
    code: input.code,
    kind: WORKER_KIND,
    requestMeta: input.requestMeta,
    syncTimeoutMs: input.syncTimeoutMs,
    cuaBroker: input.cuaBroker,
    browserBroker: input.browserBroker,
  };
  const worker = new Worker(new URL(import.meta.url), { workerData: data, env: workerEnvironment() });
  return await new Promise<NodeReplRunResult>((resolveRun, rejectRun) => {
    let settled = false;
    const cleanup = () => {
      input.signal.removeEventListener("abort", onAbort);
      worker.removeAllListeners();
    };
    const finish = (error?: unknown, result?: NodeReplRunResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      void worker.terminate().catch(() => undefined);
      if (error !== undefined) rejectRun(error);
      else if (result) resolveRun(result);
      else rejectRun(new Error("node_repl worker returned no result"));
    };
    const onAbort = () => finish(input.signal.reason ?? new DOMException("aborted", "AbortError"));
    input.signal.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (message: unknown) => finish(undefined, message as NodeReplRunResult));
    worker.once("error", finish);
    worker.once("exit", (code) => {
      if (!settled)
        finish(new Error(`node_repl worker exited before returning a result (${code})`));
    });
    if (input.signal.aborted) onAbort();
  });
}

function browserBrokerUpstreamFromEnvironment(
  env: NodeJS.ProcessEnv,
): NodeReplBrowserBrokerUpstream | undefined {
  const socketPath = env[NODE_REPL_BROWSER_BROKER_SOCKET_ENV]?.trim();
  const token = env[NODE_REPL_BROWSER_BROKER_TOKEN_ENV]?.trim();
  return socketPath && token ? { socketPath, token } : undefined;
}

/**
 * The Worker environment strips the address and token of the upstream browser broker: only the main-thread proxy needs them; the Worker only gets the this-call
 * token. This only shrinks the exposure surface, not a trust boundary - a cell may still read them from the initial process environment; calls bypassing the proxy
 * would then be under-recorded, never over-recorded (20-node-repl-call-ledger.md, the trust boundary).
 */
function workerEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env[NODE_REPL_BROWSER_BROKER_SOCKET_ENV];
  delete env[NODE_REPL_BROWSER_BROKER_TOKEN_ENV];
  return env;
}

function parseToolInput<T>(schema: z.ZodType<T>, input: unknown, toolName: string): T {
  const parsed = schema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  invalidParams(`${toolName}: ${issue?.message ?? "invalid arguments"}`);
}

function invalidParams(message: string): never {
  throw Object.assign(new Error(message), { code: INVALID_PARAMS });
}

function buildRequestMeta(meta: Record<string, unknown> | undefined): NodeReplRequestMeta {
  const parsed = requestContextSchema.safeParse(meta?.["com.forge/request-context"]);
  // Security boundary: the top-level MCP _meta is a third-party extensible field and cannot become the Spark session routing credential.
  // Only namespaces written by the host client enter the Browser bridge; plain JS from old clients still executes.
  return parsed.success ? parsed.data : {};
}

function requestSessionKey(meta: NodeReplRequestMeta): string {
  const sessionId = meta.session_id;
  return typeof sessionId === "string" && sessionId.trim() ? sessionId : UNTRUSTED_SESSION_KEY;
}

export { installNodeReplProcessGuards, installNodeReplShutdownTriggers };

export async function main(): Promise<void> {
  setNodeReplMcpProcessTitle();
  const runtimes = new Set<NodeReplMcpRuntime>();
  // The official plugin host clears the briefly restored Helper credentials after main() returns, while
  // the server factory of serveStdio only runs at MCP initialize. Reading
  // process.env inside the factory always got empty values, making node_repl permanently judge Computer Use unavailable.
  // Here the runtime is captured within the main() lifecycle; Workers only receive the second-hop bridge token
  // and never touch the raw Helper socket/token.
  const computerUseRuntime = captureComputerUseRuntimeFromEnvironment();
  const handle = serveStdio(
    () => {
      const runtime = createNodeReplMcpRuntime({ cuaRuntime: computerUseRuntime });
      runtimes.add(runtime);
      return runtime.server;
    },
    { legacy: "reject" },
  );
  let shutdownStarted = false;
  const shutdown = () => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    for (const runtime of runtimes) runtime.dispose();
    void handle
      .close()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  };
  installNodeReplProcessGuards({
    onOutputClosed: shutdown,
    process,
    writeStderr: (text) => process.stderr.write(text),
  });
  installNodeReplShutdownTriggers({ process, shutdown, stdin: process.stdin });
}

if (!isMainThread && isWorkerCallData(workerData)) {
  const execute = createInProcessNodeReplExecutor();
  const controller = new AbortController();
  void execute({
    code: workerData.code,
    requestMeta: workerData.requestMeta,
    signal: controller.signal,
    syncTimeoutMs: workerData.syncTimeoutMs,
    cuaBroker: workerData.cuaBroker,
    browserBroker: workerData.browserBroker,
  })
    .then((result) => parentPort?.postMessage(result))
    .catch((error) => {
      parentPort?.postMessage({
        logs: "",
        error: {
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
        },
      } satisfies NodeReplRunResult);
    });
}

export function captureComputerUseRuntimeFromEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): ComputerUseRuntime | undefined {
  const socketPath = env[BROKER_SOCKET_ENV]?.trim();
  if (!socketPath) return undefined;
  if (socketPath === IN_PROCESS_BROKER_SOCKET) {
    return createInProcessComputerUseRuntime(env);
  }
  return createComputerUseRuntime({
    brokerSocketPath: socketPath,
    refreshMarkerPath: env.SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER?.trim(),
  });
}

/**
 * Standalone CLI form: the broker runs in this process, loading the native addon and listening only on the first CUA call.
 * A startup failure is thrown directly to this call (the model sees the real reason), not cached; the next call retries.
 * ensureBrokerAvailable is nulled out, avoiding the SDK default standalone lazy start that opens an external Helper.
 */
export function createInProcessComputerUseRuntime(
  env: NodeJS.ProcessEnv,
  start: (socketPath: string, env: NodeJS.ProcessEnv) => Promise<InProcessComputerUseBroker> = async (
    socketPath,
    brokerEnv,
  ) =>
    startInProcessComputerUseBroker({
      socketPath,
      env: brokerEnv,
      addonPath: await findSeededCuaAddon(brokerEnv.SPARK_CUA_PLUGIN_ROOT),
    }),
): ComputerUseRuntime {
  const brokerEnv = { ...env };
  delete brokerEnv[BROKER_SOCKET_ENV];
  const socketPath = mintBrokerSocketPath({ env: brokerEnv });
  let broker: Promise<InProcessComputerUseBroker> | undefined;
  const ensureBroker = (): Promise<InProcessComputerUseBroker> => {
    if (broker) return broker;
    const starting = start(socketPath, brokerEnv);
    broker = starting;
    starting.catch(() => {
      if (broker === starting) broker = undefined;
    });
    return starting;
  };
  const runtime = createComputerUseRuntime({
    brokerSocketPath: socketPath,
    ensureBrokerAvailable: async () => {},
    env: brokerEnv,
  });
  return {
    execute: async (input) => {
      await ensureBroker();
      return runtime.execute(input);
    },
    closeSession: (context) => runtime.closeSession(context),
    dispose: async () => {
      await runtime.dispose();
      const running = broker;
      broker = undefined;
      const started = await running?.catch(() => undefined);
      await started?.stop();
    },
  };
}

const SEEDED_CUA_ADDON_PATH = ["native", "ax_native.node"] as const;

/** The SEA release seeds the addon to the plugin root. Source runs lack this file; specify it with SPARK_CUA_HELPER_ADDON. */
export async function findSeededCuaAddon(pluginRoot: string | undefined): Promise<string | undefined> {
  if (!pluginRoot) return undefined;
  const candidate = join(pluginRoot, ...SEEDED_CUA_ADDON_PATH);
  try {
    await access(candidate);
    return candidate;
  } catch {
    return undefined;
  }
}

function isWorkerCallData(value: unknown): value is WorkerCallData {
  if (!value || typeof value !== "object") return false;
  return (value as { kind?: unknown }).kind === WORKER_KIND;
}

if (isMainThread && (await isDirectMcpEntrypoint(import.meta.url, process.argv[1]))) {
  void main().catch((error) => {
    process.stderr.write(
      `node_repl MCP server failed: ${error instanceof Error ? error.stack : String(error)}\n`,
    );
    process.exitCode = 1;
  });
}
