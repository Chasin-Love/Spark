/* OMCP-S01~S06: for stdio official MCP, the identity header is delivered with the _meta of all outbound requests and notifications
   （phase-2 spec §6：docs/coding-plan/forge-official-server-mcp-stdio-meta-phase-2-spec.md）。

   Here we verify the injector behavior: the shape of _meta in the five forms: hit / failure / untrusted / no port / non-official server.
   Credential resolution itself is tested on the services side; config parsing in plugin-official-mcp-auth.test.ts. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OFFICIAL_MCP_AUTH_META_KEY } from "@spark/shared";
import type { McpServerConfig } from "@spark/contracts";

const {
  clientCallToolMock,
  clientConnectMock,
  clientListToolsMock,
  clientCloseMock,
  transportSendMock,
  transportCloseMock,
} = vi.hoisted(() => ({
  clientCallToolMock: vi.fn(async () => ({ content: [{ type: "text", text: "ok" }] })),
  clientConnectMock: vi.fn(async () => {}),
  clientListToolsMock: vi.fn(async () => ({ tools: [] })),
  clientCloseMock: vi.fn(async () => {}),
  transportSendMock: vi.fn(async () => {}),
  transportCloseMock: vi.fn(async () => {}),
}));

vi.mock("@modelcontextprotocol/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@modelcontextprotocol/client")>();
  return {
    ...actual,
    Client: class {
      private transport?: { send(message: unknown): Promise<void> };
      readonly close = clientCloseMock;
      readonly ping = vi.fn(async () => ({}));
      onclose?: () => void;

      async connect(transport: { send(message: unknown): Promise<void> }) {
        this.transport = transport;
        await clientConnectMock(transport);
        await transport.send({ jsonrpc: "2.0", id: 0, method: "server/discover", params: {} });
        await transport.send({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { capabilities: {}, clientInfo: { name: "test", version: "1" } },
        });
        await transport.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
      }

      async listTools() {
        await this.transport?.send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
        return await clientListToolsMock();
      }

      async callTool(params: Record<string, unknown>) {
        await this.transport?.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params });
        return await clientCallToolMock(params);
      }

      getProtocolEra() {
        return "modern";
      }

      getNegotiatedProtocolVersion() {
        return "2026-07-28";
      }
    },
  };
});

vi.mock("@modelcontextprotocol/client/stdio", () => ({
  StdioClientTransport: class {
    readonly close = transportCloseMock;
    readonly pid = 4242;
    readonly stderr = { on: vi.fn() };

    async send(message: unknown) {
      await transportSendMock(message);
    }
  },
}));

import { createMcpAdapter } from "../src/mcp/index.js";

const SPARK_ORIGIN = "https://forge.example";
const PLUGIN_ID = "video-agent-kit@spark-plugins-official";
const MCP_KEY = "video-edit";

const IDENTITY_HEADERS = {
  Authorization: "Bearer jwt-1",
  "Bigmodel-Organization": "org-1",
  "Bigmodel-Project": "project-1",
  "Bigmodel-Target-Type": "TEAM",
  "X-Bigmodel-Authorization": "Bearer maas-jwt-1",
};

function officialStdioConfig(): McpServerConfig {
  return {
    auth: { provider: "jwt_token", type: "forge_official" },
    command: "python3",
    official: { mcpKey: MCP_KEY, pluginId: PLUGIN_ID, source: "plugin" },
    type: "stdio",
  };
}

/** Takes the _meta of the last actual write to stdio for the specified protocol method (undefined if none). */
function lastWireMeta(method = "tools/call"): Record<string, unknown> | undefined {
  const sent = transportSendMock.mock.calls
    .map(
      ([message]) => message as { method?: string; params?: { _meta?: Record<string, unknown> } },
    )
    .filter((message) => message.method === method)
    .at(-1);
  return sent?.params?._meta;
}

describe("official stdio MCP auth via tools/call _meta", () => {
  beforeEach(() => {
    clientCallToolMock.mockClear();
    clientConnectMock.mockClear();
    clientListToolsMock.mockClear();
    transportSendMock.mockClear();
    clientCallToolMock.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });
    clientListToolsMock.mockResolvedValue({ tools: [] });
  });

  it("OMCP-S01: attaches the resolved identity headers for an official stdio server", async () => {
    const resolveHeaders = vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const }));
    const isTrusted = vi.fn(async () => ({ trusted: true }));
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: { resolveHeaders },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: { isTrusted },
      },
      workingDirectory: "/repo",
    });
    await adapter.connectServer("plugin:video-agent-kit:video-edit", officialStdioConfig());

    await adapter.callTool({
      arguments: { text: "你好" },
      serverName: "plugin:video-agent-kit:video-edit",
      toolName: "tts_generate",
    });

    for (const method of ["server/discover", "initialize", "notifications/initialized"]) {
      expect(lastWireMeta(method)?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
        headers: IDENTITY_HEADERS,
        ok: true,
      });
    }
    expect(lastWireMeta("tools/list")?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      headers: IDENTITY_HEADERS,
      ok: true,
    });
    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      headers: IDENTITY_HEADERS,
      ok: true,
    });
    // targetOrigin is given by the host, not from any plugin config (phase-2 spec §5)
    expect(resolveHeaders).toHaveBeenCalledWith(
      expect.objectContaining({
        mcpKey: MCP_KEY,
        pluginId: PLUGIN_ID,
        targetOrigin: SPARK_ORIGIN,
        workspacePath: "/repo",
      }),
    );
  });

  it("OMCP-S02: keeps trace context and identity headers side by side", async () => {
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: {
          resolveHeaders: vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const })),
        },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: { isTrusted: vi.fn(async () => ({ trusted: true })) },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    await adapter.callTool({
      arguments: {},
      serverName: "official-stdio",
      toolName: "transcribe",
      trace: { sessionId: "session-1" as never, traceId: "trace-1" as never },
    });

    const meta = lastWireMeta();
    expect(meta?.[OFFICIAL_MCP_AUTH_META_KEY]).toMatchObject({ ok: true });
    expect(meta?.["com.forge/request-context"]).toEqual({
      session_id: "session-1",
      trace_id: "trace-1",
    });
  });

  it("OMCP-S03: forwards the port failure reason instead of failing closed", async () => {
    // The http path fails closed; stdio delivers reason, because the plugin cannot reach the official endpoint without the header anyway,
    // and reason is its only basis for telling not-logged-in from no-plan (phase-2 spec §6.3).
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: {
          resolveHeaders: vi.fn(async () => ({
            ok: false as const,
            reason: "official_auth_plan_required" as const,
          })),
        },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: { isTrusted: vi.fn(async () => ({ trusted: true })) },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    const result = await adapter.callTool({
      arguments: {},
      serverName: "official-stdio",
      toolName: "transcribe",
    });

    // The call is still made: this server still hosts many tools unrelated to the official MCP
    expect(result).toBeDefined();
    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      ok: false,
      reason: "official_auth_plan_required",
    });
  });

  it("OMCP-S04: refuses to resolve credentials when the origin is not trusted", async () => {
    const resolveHeaders = vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const }));
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: { resolveHeaders },
        resolveSparkApiOrigin: () => "http://forge.example",
        trustedOrigins: {
          isTrusted: vi.fn(async () => ({ detail: "origin must be https", trusted: false })),
        },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    await adapter.callTool({ arguments: {}, serverName: "official-stdio", toolName: "transcribe" });

    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      ok: false,
      reason: "official_mcp_origin_untrusted",
    });
    // fail closed here means zero credential reads, not do-not-deliver-the-key
    expect(resolveHeaders).not.toHaveBeenCalled();
  });

  it("CR-02: maps a throwing origin resolver to official_auth_unavailable", async () => {
    // The failure classification is a contract across adapter / host / UI (it decides the hint copy and whether to retry). Origin resolution depends on
    // settings and the runtime environment; if an exception bubbled up bare, the plugin would get no reason and the whole contract breaks.
    const resolveHeaders = vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const }));
    const isTrusted = vi.fn(async () => ({ trusted: true }));
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: { resolveHeaders },
        resolveSparkApiOrigin: () => {
          throw new Error("settings unavailable");
        },
        trustedOrigins: { isTrusted },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    await adapter.callTool({ arguments: {}, serverName: "official-stdio", toolName: "transcribe" });

    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      ok: false,
      reason: "official_auth_unavailable",
    });
    // When no trusted origin can be resolved, credentials are read zero times and the trust registry is not consulted either
    expect(isTrusted).not.toHaveBeenCalled();
    expect(resolveHeaders).not.toHaveBeenCalled();
  });

  it("CR-02: maps a throwing trust registry to official_auth_unavailable", async () => {
    const resolveHeaders = vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const }));
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: { resolveHeaders },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: {
          isTrusted: vi.fn(async () => {
            throw new Error("registry exploded");
          }),
        },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    await adapter.callTool({ arguments: {}, serverName: "official-stdio", toolName: "transcribe" });

    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      ok: false,
      reason: "official_auth_unavailable",
    });
    expect(resolveHeaders).not.toHaveBeenCalled();
  });

  it("OMCP-S05: reports official_auth_unavailable when the runtime has no auth port", async () => {
    const adapter = createMcpAdapter();
    await adapter.connectServer("official-stdio", officialStdioConfig());

    await adapter.callTool({ arguments: {}, serverName: "official-stdio", toolName: "transcribe" });

    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toEqual({
      ok: false,
      reason: "official_auth_unavailable",
    });
  });

  it("SG-02: does not mark stdio official tools as display-trusted", async () => {
    // The purpose of this flag is a structured identifier in the trust result (quota exhausted / no plan). stdio results are produced
    // by the plugin process itself and can be forged arbitrarily as an error_code payload, popping a misleading hint above the input box.
    // Therefore stdio does not set the flag even when it declares official auth - credential injection still happens (see the cases above); it just does not vouch for the result.
    clientListToolsMock.mockResolvedValueOnce({
      tools: [{ name: "transcribe", inputSchema: { properties: {}, type: "object" } }],
    });
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: {
          resolveHeaders: vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const })),
        },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: { isTrusted: vi.fn(async () => ({ trusted: true })) },
      },
    });
    await adapter.connectServer("official-stdio", officialStdioConfig());

    const tools = await adapter.listTools();
    expect(tools.map((tool) => tool.toolName)).toContain("transcribe");
    expect(tools[0]?.official).toBeUndefined();
  });

  it("OMCP-S06: never attaches the key for a server without official provenance", async () => {
    const resolveHeaders = vi.fn(async () => ({ headers: IDENTITY_HEADERS, ok: true as const }));
    const adapter = createMcpAdapter({
      officialMcpAuth: {
        authHeadersPort: { resolveHeaders },
        resolveSparkApiOrigin: () => SPARK_ORIGIN,
        trustedOrigins: { isTrusted: vi.fn(async () => ({ trusted: true })) },
      },
    });
    // Only an auth field with no host-generated provenance: not output of the Plugin loader; never inject
    await adapter.connectServer("forged", {
      auth: { provider: "jwt_token", type: "forge_official" },
      command: "python3",
      type: "stdio",
    });
    await adapter.connectServer("plain", { command: "node", type: "stdio" });

    await adapter.callTool({ arguments: {}, serverName: "forged", toolName: "x" });
    expect(lastWireMeta()?.[OFFICIAL_MCP_AUTH_META_KEY]).toBeUndefined();

    await adapter.callTool({ arguments: {}, serverName: "plain", toolName: "x" });
    expect(lastWireMeta()).toBeUndefined();
    expect(resolveHeaders).not.toHaveBeenCalled();
  });
});
