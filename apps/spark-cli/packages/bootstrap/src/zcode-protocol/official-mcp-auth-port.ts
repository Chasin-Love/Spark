/* The Agent-side official MCP identity-header port.
   The Agent process is not the identity authority: it reverse-requests the host via interaction/requestOfficialMcpAuthHeaders,
   and the host resolves the current Coding Plan credential and returns the identity headers of this request. Credentials never land in runtime config,
   are never persisted, never logged. */
import {
  sparkOfficialMcpAuthHeadersResponseSchema,
  zcodeProtocolMethods,
  type SparkWorkspaceRef,
} from "@spark/shared";
import type {
  Logger,
  OfficialMcpAuthHeadersPort,
  OfficialMcpAuthHeadersResult,
} from "@spark/contracts";
import type { ZCodeProtocolAgentServerContext } from "./server-types.js";

let requestSequence = 0;

/** The port needs only the ability to fire reverse requests, not the whole server context. */
export type OfficialMcpAuthRequestContext = Pick<ZCodeProtocolAgentServerContext, "requestClient">;

/**
 * Construct the port that fetches identity headers through protocol reverse requests.
 *
 * `resolveContext` is lazy: the MCP connection pool is constructed before ZCodeProtocolAgentServer,
 * and returns undefined before the server is ready, treated as unavailable then (not degraded into an anonymous request).
 *
 * Failures all walk return values (ok:false + enumerable reason), never throwing:
 * transport-layer exceptions are uniformly classed official_auth_unavailable, and the MCP adapter marks that server failed.
 *
 * The uses of workspace and the known gap:
 * - The host side does **not** route responses by it - a response returns via `client.respond(request.id, ...)` to the
 *   stdio connection that fired the request; routing is decided by the connection itself. This field serves only as request context/audit;
 * - But it must still follow the repo convention `workspaceKey = workspaceIdentity?.trim() || workspacePath`,
 *   or remote workspaces with the same path and different identities could not be told apart in audit context;
 * - **Remaining gap**: the CLI agent process currently has no workspaceIdentity source
 *   (`RunZCodeProtocolAgentOptions` has only cwd/env/..., and no corresponding environment variable), so the field effectively
 *   degenerates to workspacePath. What is guaranteed here is "pass identity through correctly once obtained", not "identity always exists".
 *   If a future audit needs the real remote identity, identity must be passed to the agent at spawn or in the protocol layer; out of scope for this stage.
 */
export function createOfficialMcpAuthHeadersPort(input: {
  resolveContext: () => OfficialMcpAuthRequestContext | undefined;
  resolveWorkspace: (input: {
    workspaceIdentity?: string;
    workspacePath?: string;
    workspaceKey?: string;
  }) => SparkWorkspaceRef | undefined;
}): OfficialMcpAuthHeadersPort {
  return {
    async resolveHeaders(request) {
      const context = input.resolveContext();
      const workspace = input.resolveWorkspace({
        ...(request.workspaceIdentity ? { workspaceIdentity: request.workspaceIdentity } : {}),
        ...(request.workspacePath ? { workspacePath: request.workspacePath } : {}),
        ...(request.workspaceKey ? { workspaceKey: request.workspaceKey } : {}),
      });
      if (!context || !workspace) {
        return { ok: false, reason: "official_auth_unavailable" };
      }
      requestSequence += 1;
      try {
        return await context.requestClient(
          zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders,
          {
            mcpKey: request.mcpKey,
            pluginId: request.pluginId,
            requestId: `official-mcp-auth:${requestSequence}`,
            targetOrigin: request.targetOrigin,
            workspace,
          },
          sparkOfficialMcpAuthHeadersResponseSchema,
          request.signal ? { signal: request.signal } : {},
        );
      } catch {
        // Host unreachable/protocol error: treated as unavailable. Error details are not carried out (they may hold request context);
        // the host side already logged a classified log with no secrets.
        return { ok: false, reason: "official_auth_unavailable" };
      }
    },
  };
}

/**
 * The identity-header port of the official plugin command process (tech plan 5.8): for the agent-side proxy endpoint,
 * the request carries consumer=plugin-command and no mcpKey; the host resolves it as plan-optional.
 * workspace is the workspace of the session that fired the command (the endpoint records it per session), not the agent process cwd.
 * Like the MCP port, failures all walk return values; a host refusal or transport exception is additionally warn-logged, so it is not misread as logged-out.
 */
export function createOfficialCommandAuthHeadersPort(input: {
  resolveContext: () => OfficialMcpAuthRequestContext | undefined;
  logger?: Pick<Logger, "warn">;
}): {
  resolveHeaders(request: {
    pluginId: string;
    targetOrigin: string;
    workspace: { workspacePath: string; workspaceIdentity?: string };
    signal?: AbortSignal;
  }): Promise<OfficialMcpAuthHeadersResult>;
} {
  return {
    async resolveHeaders(request) {
      const context = input.resolveContext();
      if (!context) {
        return { ok: false, reason: "official_auth_unavailable" };
      }
      const identity = request.workspace.workspaceIdentity?.trim();
      const workspace: SparkWorkspaceRef = {
        ...(identity ? { workspaceIdentity: identity } : {}),
        workspaceKey: identity || request.workspace.workspacePath,
        workspacePath: request.workspace.workspacePath,
      };
      requestSequence += 1;
      try {
        return await context.requestClient(
          zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders,
          {
            consumer: "plugin-command",
            pluginId: request.pluginId,
            requestId: `official-command-auth:${requestSequence}`,
            targetOrigin: request.targetOrigin,
            workspace,
          },
          sparkOfficialMcpAuthHeadersResponseSchema,
          request.signal ? { signal: request.signal } : {},
        );
      } catch (error: unknown) {
        input.logger?.warn("Official command auth request failed", {
          error: error instanceof Error ? error.message : String(error),
          event: "zcode_protocol.official_command_endpoint.auth_request_failed",
          pluginId: request.pluginId,
          workspaceKey: workspace.workspaceKey,
        });
        return { ok: false, reason: "official_auth_unavailable" };
      }
    },
  };
}
