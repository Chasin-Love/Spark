/* CR-01 -- Directed tests of the official MCP identity-header port constructing protocol parameters (spec section 7.1 / 7.2).
 *
 * Coverage-gap note: officialMcpAuthRemoteRouting.test.ts verifies the service-layer response routing after **receiving** a workspace,
 * not the segment where this port turns OfficialMcpAuthHeadersPort arguments into protocol parameters.
 * Remote workspaces on the same path with different identities: if identity were dropped here, the audit context could not tell them apart.
 */
import { describe, expect, it, vi } from "vitest";
import { zcodeProtocolMethods } from "@spark/shared";
import {
  createOfficialMcpAuthHeadersPort,
  type OfficialMcpAuthRequestContext,
} from "../src/zcode-protocol/official-mcp-auth-port.js";

const OK = { headers: { Authorization: "Bearer jwt" }, ok: true as const };

/** The same construction caliber as zcode-protocol-entrypoint.ts: workspaceKey = session key || identity?.trim() || path. */
function entrypointResolveWorkspace(fallbackCwd: string) {
  return ({
    workspaceIdentity,
    workspacePath,
    workspaceKey,
  }: {
    workspaceIdentity?: string;
    workspacePath?: string;
    workspaceKey?: string;
  }) => {
    const path = workspacePath ?? fallbackCwd;
    if (!path) return undefined;
    const identity = workspaceIdentity?.trim();
    return {
      ...(identity ? { workspaceIdentity: identity } : {}),
      workspaceKey: workspaceKey || identity || path,
      workspacePath: path,
    };
  };
}

function createHarness(
  options: { resolveWorkspace?: ReturnType<typeof entrypointResolveWorkspace> } = {},
) {
  const requestClient = vi.fn(async () => OK);
  const context = { requestClient } as unknown as OfficialMcpAuthRequestContext;
  const port = createOfficialMcpAuthHeadersPort({
    resolveContext: () => context,
    resolveWorkspace: options.resolveWorkspace ?? entrypointResolveWorkspace("/fallback"),
  });
  const sentWorkspace = (call: number) =>
    (requestClient.mock.calls[call]?.[1] as { workspace: Record<string, string> }).workspace;
  return { port, requestClient, sentWorkspace };
}

const BASE_REQUEST = {
  mcpKey: "image-search",
  pluginId: "zcode-tools@zcode-plugins-official",
  targetOrigin: "https://mcp.zcode.example",
};

describe("official mcp auth headers port", () => {
  it("CR-01: keeps same-path workspaces distinguishable by workspaceIdentity", async () => {
    const { port, sentWorkspace } = createHarness();

    await port.resolveHeaders({
      ...BASE_REQUEST,
      workspaceIdentity: "remote:wsl:ubuntu:/workspace/app",
      workspacePath: "/workspace/app",
    });
    await port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/workspace/app" });

    // Same workspacePath, different identity -> the protocol parameters must be distinguishable
    expect(sentWorkspace(0)).toEqual({
      workspaceIdentity: "remote:wsl:ubuntu:/workspace/app",
      workspaceKey: "remote:wsl:ubuntu:/workspace/app",
      workspacePath: "/workspace/app",
    });
    expect(sentWorkspace(1)).toEqual({
      workspaceKey: "/workspace/app",
      workspacePath: "/workspace/app",
    });
  });

  it("routes a managed worktree session by its workspace key, not its working directory", async () => {
    const { port, sentWorkspace } = createHarness();

    await port.resolveHeaders({
      ...BASE_REQUEST,
      workspacePath: "/data/.spark/worktrees/3f2a/repo",
      workspaceKey: "/projects/repo",
    });

    // Host routes by workspaceKey; recomputing by working directory is refused as "did not pass workspace routing" (section 9.3).
    expect(sentWorkspace(0)).toEqual({
      workspaceKey: "/projects/repo",
      workspacePath: "/data/.spark/worktrees/3f2a/repo",
    });
  });

  it("sends the declared plugin identity and target origin unchanged", async () => {
    const { port, requestClient } = createHarness();
    await port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/repo" });
    expect(requestClient).toHaveBeenCalledWith(
      zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders,
      expect.objectContaining({
        mcpKey: "image-search",
        pluginId: "zcode-tools@zcode-plugins-official",
        targetOrigin: "https://mcp.zcode.example",
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("uses a distinct requestId per call", async () => {
    const { port, requestClient } = createHarness();
    await port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/repo" });
    await port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/repo" });
    const ids = requestClient.mock.calls.map(
      (call) => (call[1] as { requestId: string }).requestId,
    );
    expect(new Set(ids).size).toBe(2);
  });

  it("fails closed when the server context is not ready yet", async () => {
    const requestClient = vi.fn(async () => OK);
    const port = createOfficialMcpAuthHeadersPort({
      resolveContext: () => undefined,
      resolveWorkspace: entrypointResolveWorkspace("/fallback"),
    });
    await expect(port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/repo" })).resolves.toEqual(
      { ok: false, reason: "official_auth_unavailable" },
    );
    expect(requestClient).not.toHaveBeenCalled();
  });

  it("fails closed when no workspace can be resolved", async () => {
    const { port, requestClient } = createHarness({
      resolveWorkspace: entrypointResolveWorkspace(""),
    });
    await expect(port.resolveHeaders({ ...BASE_REQUEST })).resolves.toEqual({
      ok: false,
      reason: "official_auth_unavailable",
    });
    expect(requestClient).not.toHaveBeenCalled();
  });

  it("maps a transport failure to official_auth_unavailable without leaking details", async () => {
    const context = {
      requestClient: vi.fn(async () => {
        throw new Error("stdio closed: /secret/path context");
      }),
    } as unknown as OfficialMcpAuthRequestContext;
    const port = createOfficialMcpAuthHeadersPort({
      resolveContext: () => context,
      resolveWorkspace: entrypointResolveWorkspace("/fallback"),
    });
    const result = await port.resolveHeaders({ ...BASE_REQUEST, workspacePath: "/repo" });
    // Never degrade to anonymous, and never leak error details that may carry context
    expect(result).toEqual({ ok: false, reason: "official_auth_unavailable" });
  });
});
