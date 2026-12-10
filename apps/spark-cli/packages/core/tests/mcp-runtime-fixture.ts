import { vi } from "vitest";
// A fixture shared by the MCP tests: a snapshot-style port and a runtime that can record requests.
import {
  createSessionId,
  type McpPort,
  type McpToolCatalogPort,
  type McpConfigurationSource,
  type McpServerStatus,
  type McpServerToolSnapshot,
  type Model,
  type ModelRequest,
  type PermissionBrokerPort,
  type SessionStorePort,
  type ToolSearchMode,
} from "@spark/contracts";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestSessionEventStore } from "./test-event-store.js";
import { createTestModelFactory } from "./test-runtime-model.js";

export function mcpStatus(
  status: McpServerStatus["status"],
  extra: Partial<McpServerStatus> = {},
): McpServerStatus {
  return { status, transport: "stdio", toolCount: 0, updatedAt: "now", ...extra };
}

export function tool(serverName: string, toolName: string) {
  return { serverName, toolName, inputSchema: { type: "object", properties: {} } as const };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function createSnapshotMcpPort(
  snapshot: Record<string, McpServerToolSnapshot>,
  overrides: Partial<McpPort> = {},
): McpPort {
  return {
    connectConfiguredServers: () => new Promise(() => {}),
    connectServer: async () => mcpStatus("connected"),
    disconnectServer: async () => undefined,
    status: async () => ({}),
    listTools: async () => [],
    callTool: async () => ({ content: [{ type: "text", text: "pong" }] }),
    close: async () => {},
    getToolSnapshot: () => snapshot,
    waitForServer: async () => ({ timedOut: false }),
    ...overrides,
  };
}

export function stdioServer(extra: Record<string, unknown> = {}) {
  return { type: "stdio" as const, command: "node", args: ["server.js"], ...extra };
}

export interface RuntimeFixture {
  requests: ModelRequest[];
  runtime: ReturnType<typeof createTestAgentRuntime>;
}

export function createRuntime(input: {
  label: string;
  snapshot: Record<string, McpServerToolSnapshot>;
  servers?: Record<string, ReturnType<typeof stdioServer>>;
  policy?: "background" | "blocking";
  toolSearchMode?: ToolSearchMode;
  toolDisallowlist?: string[];
  toolAllowlist?: string[];
  mcpEnabled?: boolean;
  supportsToolCall?: boolean;
  mcpPort?: Partial<McpPort>;
  mcpToolCatalogPort?: McpToolCatalogPort;
  mcpConfigurationSource?: McpConfigurationSource;
  sessionStore?: SessionStorePort;
  /** Needed when MCP tools are called through the real executor; the default is a broker that rejects everything.*/
  permissionBroker?: PermissionBrokerPort;
  respond?: (
    request: ModelRequest,
    index: number,
  ) => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>;
}): RuntimeFixture & { port: McpPort } {
  const requests: ModelRequest[] = [];
  const modelFactory = createTestModelFactory({
    async generateText(request) {
      requests.push(request);
      return ((await input.respond?.(request, requests.length - 1)) ?? {
        text: "done",
        finishReason: "stop",
        usage: {},
      }) as never;
    },
  });
  // native needs the Anthropic protocol capability; the supportsToolCall override is for models that do not support tool calls.
  const native = input.toolSearchMode === "native";
  const wrap = (model: Model): Model => ({
    ...model,
    ...(native
      ? {
          requestCapabilities: {
            foldRemindersIntoToolResults: true,
            toolSearch: { protocolSupported: true, defaultEnabled: true },
          },
        }
      : {}),
    ...(input.supportsToolCall === undefined
      ? {}
      : { properties: { ...model.properties, supportsToolCall: input.supportsToolCall } }),
    bind: (options) => wrap(model.bind(options)),
  });
  const wrapped = native || input.supportsToolCall !== undefined;
  const port = createSnapshotMcpPort(input.snapshot, input.mcpPort);
  const runtime = createTestAgentRuntime(
    createSessionId(`runtime-mcp-wait-${input.label}`),
    {
      mode: "build",
      modelStreaming: "off",
      titleGeneration: { enabled: false },
      toolSearch: { mode: input.toolSearchMode ?? "off" },
      toolDisallowlist: input.toolDisallowlist,
      toolAllowlist: input.toolAllowlist,
      mcp: {
        enabled: input.mcpEnabled ?? true,
        servers: input.servers ?? { local: stdioServer() },
      },
    },
    {
      ...(input.sessionStore ? { sessionStore: input.sessionStore } : {}),
      ...(input.permissionBroker ? { permissionBroker: input.permissionBroker } : {}),
      eventStore: createTestSessionEventStore(),
      mcpPort: port,
      mcpConfigurationSource: input.mcpConfigurationSource,
      mcpToolCatalogPort: input.mcpToolCatalogPort,
      mcpStartupPolicy: input.policy ?? "background",
      modelFactory: wrapped ? (i) => wrap(modelFactory(i)) : modelFactory,
    },
  );
  return { requests, runtime, port };
}

export function toolNames(request: ModelRequest | undefined): string[] {
  return request?.tools?.map((entry) => entry.name) ?? [];
}

export function messagesText(request: ModelRequest | undefined): string {
  return JSON.stringify(request?.messages ?? []);
}

/** The test adapter publishes connection results itself; a production session only reads the snapshot.*/
export function createMockMcpPort(overrides: Partial<McpPort> = {}): McpPort {
  let snapshot: Record<string, McpServerToolSnapshot> = {};
  return {
    getToolSnapshot: () => snapshot,
    connectServer: vi.fn(async () => mcpStatus("connected")),
    disconnectServer: vi.fn(async () => undefined),
    status: vi.fn(async () =>
      Object.fromEntries(Object.entries(snapshot).map(([name, row]) => [name, row.status])),
    ),
    listTools: vi.fn(async () => Object.values(snapshot).flatMap((row) => row.tools ?? [])),
    callTool: async () => ({ content: [{ type: "text", text: "pong" }] }),
    close: vi.fn(async () => {}),
    ...overrides,
    connectConfiguredServers: vi.fn(async (servers, options) => {
      const result = await (overrides.connectConfiguredServers?.(servers, options) ??
        Promise.resolve({ statuses: {}, tools: [] }));
      snapshot = Object.fromEntries(
        Object.entries(result.statuses).map(([name, status]) => [
          name,
          {
            status,
            tools: result.tools.filter((tool) => tool.serverName === name),
            toolsVersion: "1",
          },
        ]),
      );
      return result;
    }),
  };
}
