/* End-to-end verification with a fake official Plugin and a fake Streamable HTTP MCP.
 *
 * Covers the real path: Plugin resolution -> provenance -> trusted Origin validation -> dynamic identity header injection on tools/call ->
 * the actual request headers of anonymous initialize / tools/list and protected tools/call, and verifies the official auth path does **not** create
 * OAuth session（spec §6.3.1）。
 *
 * The fake fixture lives only in the test directory; it never enters OFFICIAL_PLUGIN_DEFINITIONS / SEA asset /
 * desktop bundle / remote prebuild manifests.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  McpServerConfig,
  OfficialMcpAuthHeadersPort,
  OfficialMcpTrustedOriginRegistry,
} from "@spark/contracts";
import { createMcpAdapter } from "../src/mcp/index.js";
import { createNodePluginAdapter } from "../src/plugins/index.js";

const PLUGIN_NAME = "zcode-official-http-mcp";
const MCP_KEY = "fake-official-search";
const TOOL_NAME = "fake_search";

const IDENTITY_HEADERS = {
  Authorization: "Bearer fake-jwt",
  "Bigmodel-Organization": "org-1",
  "Bigmodel-Project": "project-1",
  "Bigmodel-Target-Type": "TEAM",
  "X-Bigmodel-Authorization": "Bearer fake-maas-jwt",
};

interface ReceivedRequest {
  headers: Record<string, string | string[] | undefined>;
  method: string;
  rpcMethod?: string;
}

let server: Server;
let origin: string;
let requests: ReceivedRequest[];
let tempDir: string;
/** The x-request-id returned by the server on every response, recorded per rpc method for assertion comparison. */
let emittedRequestIds: Array<{ requestId: string; rpcMethod?: string }>;
/** When set to true, tools/call returns an in-band failure (HTTP 200 + isError), simulating quota exhaustion. */
let toolCallReturnsInBandError: boolean;

/** Minimal Streamable HTTP MCP server: implements only the four protocol actions this test needs. */
function createFakeMcpServer(): Server {
  return createServer((request, response) => {
    if (request.method === "GET") {
      // Official MCP phase 1 does not enable server streaming: GET returns 405, which the SDK treats as streaming not supported and continues normally.
      requests.push({ headers: request.headers, method: "GET" });
      response.writeHead(405).end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const message = raw ? (JSON.parse(raw) as { id?: unknown; method?: string }) : {};
      requests.push({
        headers: request.headers,
        method: "POST",
        ...(message.method ? { rpcMethod: message.method } : {}),
      });

      if (message.method === "notifications/initialized") {
        // Returning 202 is MCP convention and exactly what triggers the SDK to attempt GET streaming.
        response.writeHead(202).end();
        return;
      }

      const result =
        message.method === "initialize"
          ? {
              capabilities: { tools: {} },
              protocolVersion: "2025-06-18",
              serverInfo: { name: "fake-official-mcp", version: "0.0.1" },
            }
          : message.method === "tools/list"
            ? {
                tools: [
                  {
                    description: "fake official search",
                    inputSchema: { properties: {}, type: "object" },
                    name: TOOL_NAME,
                  },
                ],
              }
            : message.method === "tools/call"
              ? request.headers.authorization === undefined
                ? {
                    content: [
                      {
                        text: '{"error_code":"coding_plan_required","message":"coding plan required"}',
                        type: "text",
                      },
                    ],
                    isError: true,
                  }
                : toolCallReturnsInBandError
                  ? {
                      content: [
                        {
                          text: '{"error_code":"quota_exceeded","message":"daily quota exceeded"}',
                          type: "text",
                        },
                      ],
                      isError: true,
                    }
                  : { content: [{ text: "fake result", type: "text" }] }
              : {};

      // A real server generates and returns the id via logx.RequestID(); the client can only read it from the response header.
      const requestId = `req-${emittedRequestIds.length + 1}`;
      emittedRequestIds.push({
        requestId,
        ...(message.method ? { rpcMethod: message.method } : {}),
      });
      response.writeHead(200, { "content-type": "application/json", "x-request-id": requestId });
      response.end(JSON.stringify({ id: message.id ?? null, jsonrpc: "2.0", result }));
    });
  });
}

beforeEach(async () => {
  requests = [];
  emittedRequestIds = [];
  toolCallReturnsInBandError = false;
  server = createFakeMcpServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tempDir = await mkdtemp(join(tmpdir(), "zcode-official-mcp-e2e-"));
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(tempDir, { force: true, recursive: true });
});

/** Writes out the fake official Plugin fixture, with the URL injecting the loopback endpoint via template variable. */
async function discoverFakeOfficialPlugin(): Promise<{
  config: McpServerConfig;
  runtimeName: string;
}> {
  const pluginRoot = join(tempDir, PLUGIN_NAME);
  await mkdir(join(pluginRoot, ".zcode-plugin"), { recursive: true });
  await writeFile(
    join(pluginRoot, ".zcode-plugin", "plugin.json"),
    JSON.stringify({ name: PLUGIN_NAME }),
  );
  await writeFile(
    join(pluginRoot, ".mcp.json"),
    JSON.stringify({
      mcpServers: {
        [MCP_KEY]: {
          auth: { provider: "jwt_token", type: "zcode_official" },
          timeoutMs: 30_000,
          type: "http",
          // URL fields by design do not expand environment variables (#41); the fixture writes the loopback address directly.
          url: `${origin}/mcp`,
        },
      },
    }),
  );

  const outcome = await createNodePluginAdapter({
    storageRoot: join(tempDir, "plugins"),
  }).discoverPlugins({
    config: { dirs: [pluginRoot], enabled: true, enabledPlugins: {}, options: {} },
    env: {},
    storageRoot: join(tempDir, "plugins"),
    workingDirectory: tempDir,
  });

  const runtimeName = `plugin:${PLUGIN_NAME}:${MCP_KEY}`;
  const config = outcome.mcpServers[runtimeName];
  if (!config) {
    throw new Error(
      `fixture plugin did not produce an MCP config; diagnostics: ${JSON.stringify(outcome.diagnostics)}`,
    );
  }
  return { config, runtimeName };
}

function authPort(): OfficialMcpAuthHeadersPort & { calls: number } {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    resolveHeaders: async () => {
      calls += 1;
      return { headers: IDENTITY_HEADERS, ok: true };
    },
  };
}

function loopbackRegistry(pluginId: string): OfficialMcpTrustedOriginRegistry {
  // The loopback exception is provided in tests only via dependency injection; it is never written into official manifests.
  return {
    isTrusted: async (input) => ({
      trusted: input.pluginId === pluginId && input.mcpKey === MCP_KEY && input.origin === origin,
    }),
  };
}

describe("official mcp end-to-end over a fake plugin and fake HTTP MCP", () => {
  it("OMCP-CALL-001: carries identity on discovery, listing, probes, and tools/call", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    const port = authPort();
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: port,
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      const status = await adapter.connectServer(runtimeName, config);
      expect(status.status).toBe("connected");

      const tools = await adapter.listTools();
      expect(tools.map((tool) => tool.toolName)).toContain(TOOL_NAME);
      // SG-02: the result of an http official MCP comes from a Spark backend with a verified origin, so it can vouch for the result
      // (the UI uses this to show quota-exhausted / no-plan hints). stdio does not set the flag; see the stdio-meta cases.
      expect(tools[0]?.official).toBe(true);

      const result = await adapter.callTool({ serverName: runtimeName, toolName: TOOL_NAME });
      expect(result.isError).not.toBe(true);

      const posts = requests.filter((entry) => entry.method === "POST");
      expect(posts.length).toBeGreaterThanOrEqual(3);
      const rpcMethods = posts.map((entry) => entry.rpcMethod);
      expect(rpcMethods).toContain("initialize");
      expect(rpcMethods).toContain("tools/call");

      expect(requests.filter((entry) => entry.rpcMethod === "tools/call")).toHaveLength(1);
      for (const entry of requests) {
        expect(entry.headers["authorization"]).toBe("Bearer fake-jwt");
        expect(entry.headers["x-bigmodel-authorization"]).toBe("Bearer fake-maas-jwt");
        expect(entry.headers["x-coding-plan-api-key"]).toBeUndefined();
        expect(entry.headers["bigmodel-target-type"]).toBe("TEAM");
        expect(entry.headers["bigmodel-organization"]).toBe("org-1");
        expect(entry.headers["bigmodel-project"]).toBe("project-1");
      }
      expect(port.calls).toBe(requests.length);

      // Fact check for §6.3.4: after receiving 202 on initialized, the SDK indeed attempts GET streaming;
      // the server 405 lets it give up safely without affecting the connection (connected asserted above).
      // Fact pinned for §6.3.4: after receiving 202 on initialized, the SDK attempts GET streaming exactly once;
      // the server 405 lets it give up safely without retrying (connected asserted above); this is how not enabling streaming lands.
      expect(requests.filter((entry) => entry.method === "GET").length).toBe(1);
    } finally {
      await adapter.close();
    }
  });

  it("OMCP-013: creates no OAuth session and reports no authorization prompt", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    let authorizationRequired = 0;
    let openedAuthorizationUrl = 0;
    const adapter = createMcpAdapter({
      mcpOAuth: {
        onAuthorizationRequired: () => {
          authorizationRequired += 1;
        },
        openAuthorizationUrl: async () => {
          openedAuthorizationUrl += 1;
        },
      },
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      const status = await adapter.connectServer(runtimeName, config);
      expect(status.status).toBe("connected");
      // The official auth path must bypass OAuth entirely: no authorization callback, no authorizationUrl
      expect(status.authorization).toBeUndefined();
      expect(authorizationRequired).toBe(0);
      expect(openedAuthorizationUrl).toBe(0);
    } finally {
      await adapter.close();
    }
  });

  it("OMCP-014: fails closed on 401 without falling back to an OAuth prompt", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    // Makes the fake server return 401 for all POSTs
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((request, response) => {
      requests.push({ headers: request.headers, method: request.method ?? "" });
      response.writeHead(401, { "x-request-id": "req-auth-rejected" }).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(Number(new URL(origin).port), "127.0.0.1", resolve),
    );

    let authorizationRequired = 0;
    const adapter = createMcpAdapter({
      mcpOAuth: {
        onAuthorizationRequired: () => {
          authorizationRequired += 1;
        },
      },
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      const status = await adapter.connectServer(runtimeName, config);
      expect(status.status).toBe("failed");
      expect(status.error).toBe(
        "Version negotiation probe failed: official MCP rejected the current credential - req-auth-rejected",
      );
      expect(status.authorization).toBeUndefined();
      expect(authorizationRequired).toBe(0);
      // Retry a 401 at most once: no spinning
      expect(requests.filter((entry) => entry.method === "POST").length).toBeLessThanOrEqual(2);
    } finally {
      await adapter.close();
    }
  });

  it("OMCP-003: fails closed when the endpoint origin is not in the trusted registry", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: { isTrusted: async () => ({ trusted: false }) },
      },
      workingDirectory: tempDir,
    });

    try {
      const status = await adapter.connectServer(runtimeName, config);
      expect(status.status).toBe("failed");
      expect(requests).toHaveLength(0);
    } finally {
      await adapter.close();
    }
  });

  it("projects connection-stage server diagnostics into the failed status", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((request, response) => {
      requests.push({ headers: request.headers, method: request.method ?? "" });
      response
        .writeHead(400, {
          "content-type": "application/json",
          "x-request-id": "req-settings-3001",
        })
        .end(JSON.stringify({ code: 3001, msg: "parameter error" }));
    });
    await new Promise<void>((resolve) =>
      server.listen(Number(new URL(origin).port), "127.0.0.1", resolve),
    );
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      await expect(adapter.connectServer(runtimeName, config)).resolves.toMatchObject({
        failureKind: "server_not_found",
        serverRequestId: "req-settings-3001",
        status: "failed",
      });
    } finally {
      await adapter.close();
    }
  });

  it("records the stable failure kind in the failure log, not only the message", async () => {
    // The classification in spec §6.3.3 must be greppable: most classifications do not appear in the message text.
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const logs: Array<{ context?: Record<string, unknown>; message: string }> = [];
    const logger = {
      child: () => logger,
      debug: () => {},
      error: () => {},
      info: () => {},
      warn: (message: string, context?: Record<string, unknown>) => {
        logs.push({ ...(context ? { context } : {}), message });
      },
    };
    const adapter = createMcpAdapter({
      logger: logger as unknown as Parameters<typeof createMcpAdapter>[0]["logger"],
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: { isTrusted: async () => ({ trusted: false }) },
      },
      workingDirectory: tempDir,
    });
    try {
      await adapter.connectServer(runtimeName, config);
      const failure = logs.find((entry) => entry.context?.["event"] === "mcp.server.failed");
      // The message is wrapped by the SDK as a probe-failed message; the classification must still be greppable
      expect(failure?.context?.["officialAuthKind"]).toBe("official_mcp_origin_untrusted");
    } finally {
      await adapter.close();
    }
  });

  it("records official_auth_rejected when the backend keeps returning 401", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    server = createServer((request, response) => {
      requests.push({ headers: request.headers, method: request.method ?? "" });
      response.writeHead(401).end();
    });
    await new Promise<void>((resolve) =>
      server.listen(Number(new URL(origin).port), "127.0.0.1", resolve),
    );

    const logs: Array<{ context?: Record<string, unknown>; message: string }> = [];
    const logger = {
      child: () => logger,
      debug: () => {},
      error: () => {},
      info: () => {},
      warn: (message: string, context?: Record<string, unknown>) => {
        logs.push({ ...(context ? { context } : {}), message });
      },
    };
    const adapter = createMcpAdapter({
      logger: logger as unknown as Parameters<typeof createMcpAdapter>[0]["logger"],
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });
    try {
      await adapter.connectServer(runtimeName, config);
      const failure = logs.find((entry) => entry.context?.["event"] === "mcp.server.failed");
      expect(failure?.context?.["officialAuthKind"]).toBe("official_auth_rejected");
    } finally {
      await adapter.close();
    }
  });

  it("carries the server request id into an in-band tool failure result and log", async () => {
    // The span-correlated _meta is sent to the remote server only when SPARK_SEND_ATTRIBUTION_HEADERS=1 (off by default).
    process.env.SPARK_SEND_ATTRIBUTION_HEADERS = "1";
    // An in-band failure (quota exhausted, no plan) is HTTP 200 + isError: the non-2xx warn of the wrapper cannot cover it,
    // and only the wrapper can see the request id, so it must be correlated back to the tool result by span.
    toolCallReturnsInBandError = true;
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    const logs: Array<{ context?: Record<string, unknown>; message: string }> = [];
    const logger = {
      child: () => logger,
      debug: () => {},
      error: () => {},
      info: () => {},
      warn: (message: string, context?: Record<string, unknown>) => {
        logs.push({ ...(context ? { context } : {}), message });
      },
    };
    const adapter = createMcpAdapter({
      logger: logger as unknown as Parameters<typeof createMcpAdapter>[0]["logger"],
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      expect((await adapter.connectServer(runtimeName, config)).status).toBe("connected");
      const result = await adapter.callTool({
        serverName: runtimeName,
        toolName: TOOL_NAME,
        trace: { spanId: "span-quota-1", traceId: "trace-session-1" },
      });

      expect(result.isError).toBe(true);
      const expected = emittedRequestIds.find((entry) => entry.rpcMethod === "tools/call");
      expect(expected?.requestId).toBeTruthy();
      expect(result._meta?.["zcode/officialMcpServerRequestId"]).toBe(expected?.requestId);

      // The production log level is Info, so this must be warn, not only debug.
      const failure = logs.find((entry) => entry.context?.["event"] === "mcp.tool.call");
      expect(failure?.context).toMatchObject({
        isError: true,
        serverRequestId: expected?.requestId,
        status: "failed",
      });
    } finally {
      delete process.env.SPARK_SEND_ATTRIBUTION_HEADERS;
      await adapter.close();
    }
  });

  it("omits the request id when the call succeeds or cannot be correlated", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: authPort(),
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      await adapter.connectServer(runtimeName, config);

      // Success path: the id stays out of the result, avoiding stuffing troubleshooting fields into _meta on every call.
      const ok = await adapter.callTool({
        serverName: runtimeName,
        toolName: TOOL_NAME,
        trace: { spanId: "span-ok", traceId: "trace-session-1" },
      });
      expect(ok._meta?.["zcode/officialMcpServerRequestId"]).toBeUndefined();

      // When no span can be correlated, prefer nothing over guessing: never attach the id of the most recent response.
      toolCallReturnsInBandError = true;
      const failed = await adapter.callTool({ serverName: runtimeName, toolName: TOOL_NAME });
      expect(failed.isError).toBe(true);
      expect(failed._meta?.["zcode/officialMcpServerRequestId"]).toBeUndefined();
    } finally {
      await adapter.close();
    }
  });

  it("OMCP-CALL-002: connects and lists tools when no official auth port is injected", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });
    try {
      const status = await adapter.connectServer(runtimeName, config);
      expect(status.status).toBe("connected");
      expect((await adapter.listTools()).map((tool) => tool.toolName)).toContain(TOOL_NAME);

      const result = await adapter.callTool({ serverName: runtimeName, toolName: TOOL_NAME });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([
        expect.objectContaining({ text: expect.stringContaining("coding_plan_required") }),
      ]);
      expect((await adapter.status())[runtimeName]?.status).toBe("connected");
    } finally {
      await adapter.close();
    }
  });

  it("re-resolves credentials after login without reconnecting", async () => {
    const { config, runtimeName } = await discoverFakeOfficialPlugin();
    const official = (config as { official: { pluginId: string } }).official;
    let loggedIn = false;
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: {
          resolveHeaders: async () =>
            loggedIn
              ? { headers: IDENTITY_HEADERS, ok: true as const }
              : { ok: false as const, reason: "official_auth_unavailable" as const },
        },
        trustedOrigins: loopbackRegistry(official.pluginId),
      },
      workingDirectory: tempDir,
    });

    try {
      expect((await adapter.connectServer(runtimeName, config)).status).toBe("connected");
      const denied = await adapter.callTool({ serverName: runtimeName, toolName: TOOL_NAME });
      expect(denied.isError).toBe(true);

      loggedIn = true;
      const allowed = await adapter.callTool({ serverName: runtimeName, toolName: TOOL_NAME });
      expect(allowed.isError).not.toBe(true);
      expect((await adapter.status())[runtimeName]?.status).toBe("connected");
    } finally {
      await adapter.close();
    }
  });
});
