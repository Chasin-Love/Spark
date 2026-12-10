import type { Logger } from "@spark/contracts";
import { McpResourceSubscribeUnsupportedError } from "@spark/contracts";
import {
  MCP_APPS_UI_READ_RESOURCE_MAX_BYTES,
  isMcpAppsUiReadResourceMimeAllowed,
} from "@spark/shared/mcp-apps";
import type {
  McpUiCallToolParams,
  McpUiCallToolResult,
  McpUiCancelCallParams,
  McpUiCancelCallResult,
  McpUiHandlers,
  McpUiListResourceTemplatesResult,
  McpUiListResourcesParams,
  McpUiListResourcesResult,
  McpUiPluginScope,
  McpUiReadResourceForUiResult,
  McpUiReadResourceParams,
  McpUiReadResourceResult,
  McpUiResourceContent,
  McpUiResourceSubscriptionParams,
  McpUiSessionAccess,
} from "./contract.js";
import {
  McpUiNotSupportedError,
  McpUiResourceRejectedError,
  McpUiServerScopeError,
  McpUiToolAccessError,
  buildMcpUiSubscriberKey,
} from "./contract.js";

/**
 * In-flight UI tool calls, keyed = sessionId + callId. Sole owner; deleted when the call ends.
 * Module-level rather than handlers-instance-level: protocol.ts builds fresh handlers per request, and a cancel must find calls other requests registered.
 */
const activeUiToolCalls = new Map<string, AbortController>();
const finishedUiToolCalls = new Set<string>();
const uiToolCallKey = (sessionId: string, callId: string) => `${sessionId}\u0000${callId}`;

/** For session-close cleanup: abort all in-flight UI calls of that session. */
export function abortMcpUiToolCallsForSession(sessionId: string): number {
  for (const key of finishedUiToolCalls)
    if (key.startsWith(`${sessionId}\u0000`)) finishedUiToolCalls.delete(key);
  let count = 0;
  for (const [key, controller] of activeUiToolCalls) {
    if (!key.startsWith(`${sessionId}\u0000`)) continue;
    controller.abort();
    activeUiToolCalls.delete(key);
    count += 1;
  }
  return count;
}

export interface CreateMcpUiHandlersOptions {
  logger?: Logger;
}

/** Attribution validation fail closed: serverName not in this session MCP server table is always -32602; pluginId plays no part. */
export async function assertMcpUiServerScope(
  access: McpUiSessionAccess,
  scope: McpUiPluginScope,
): Promise<void> {
  if (!(await access.hasMcpServer(scope.serverName))) {
    throw new McpUiServerScopeError(scope.serverName);
  }
}

export function createMcpUiHandlers(options: CreateMcpUiHandlersOptions = {}): McpUiHandlers {
  const logger = options.logger?.child?.({ module: "bootstrap.mcp-ui" }) ?? options.logger;
  return {
    async readResource(
      access: McpUiSessionAccess,
      params: McpUiReadResourceParams,
      callOptions,
    ): Promise<McpUiReadResourceResult> {
      await assertMcpUiServerScope(access, params);
      return access.readResource(params.serverName, params.uri, callOptions);
    },
    async callTool(
      access: McpUiSessionAccess,
      params: McpUiCallToolParams,
      callOptions,
    ): Promise<McpUiCallToolResult> {
      const startedAt = Date.now();
      // H08-a: a call with callId registers an AbortController; when the host unloads a card it aborts to the MCP client via mcp/uiCancelCall.
      const cancel = new AbortController();
      const key = uiToolCallKey(params.sessionId, `${params.instance.token}:${params.callId}`);
      if (activeUiToolCalls.has(key) || finishedUiToolCalls.has(key))
        throw new Error("Duplicate MCP App callId");
      activeUiToolCalls.set(key, cancel);
      const signal = callOptions?.signal
        ? AbortSignal.any([callOptions.signal, cancel.signal])
        : cancel.signal;
      try {
        await assertMcpUiServerScope(access, params);
        // H03: beyond attribution, caller qualification is checked too - model-only tools are not callable by pages; permission stays with the existing host policy.
        const visibility = await access.getToolVisibility(params.serverName, params.toolName);
        if (!visibility) {
          throw new McpUiToolAccessError("tool_not_found", params.serverName, params.toolName);
        }
        if (!visibility.includes("app")) {
          throw new McpUiToolAccessError(
            "tool_not_app_visible",
            params.serverName,
            params.toolName,
          );
        }
        signal?.throwIfAborted();
        const result = await access.callTool(params.serverName, params.toolName, params.arguments, {
          signal,
        });
        signal?.throwIfAborted();
        // UI calls reuse the host permission chain, results keep the original MCP shape, and no conversation round is produced.
        logger?.info("MCP UI tool call completed", {
          event: "mcp.ui.tool.call",
          pluginId: params.pluginId,
          mcpServerName: params.serverName,
          mcpToolName: params.toolName,
          durationMs: Date.now() - startedAt,
          isError: result.isError === true,
          status: "completed",
        });
        return result;
      } catch (error) {
        logger?.warn("MCP UI tool call failed", {
          event: "mcp.ui.tool.call",
          pluginId: params.pluginId,
          mcpServerName: params.serverName,
          mcpToolName: params.toolName,
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
          status: cancel?.signal.aborted ? "cancelled" : "failed",
        });
        throw error;
      } finally {
        if (activeUiToolCalls.get(key) === cancel) {
          activeUiToolCalls.delete(key);
          finishedUiToolCalls.add(key);
        }
      }
    },
    async cancelToolCall(
      access: McpUiSessionAccess,
      params: McpUiCancelCallParams,
    ): Promise<McpUiCancelCallResult> {
      await assertMcpUiServerScope(access, params);
      const key = uiToolCallKey(params.sessionId, `${params.instance.token}:${params.callId}`);
      const controller = activeUiToolCalls.get(key);
      if (!controller) {
        finishedUiToolCalls.add(key);
        return { cancelled: false };
      }
      controller.abort();
      finishedUiToolCalls.add(key);
      logger?.info("MCP UI tool call cancelled", {
        event: "mcp.ui.tool.cancel",
        pluginId: params.pluginId,
        mcpServerName: params.serverName,
        callId: params.callId,
      });
      return { cancelled: true };
    },
    async listResources(
      access: McpUiSessionAccess,
      params: McpUiListResourcesParams,
      callOptions,
    ): Promise<McpUiListResourcesResult> {
      await assertMcpUiServerScope(access, params);
      const result = await translateUnsupported(params.serverName, "resources/list", () =>
        access.listResourcesForUi(params.serverName, params.cursor, callOptions),
      );
      // Pages get only standard descriptors; `_meta` is a standard MCP Resource field and is kept (the host also falls back to it for resource-level csp).
      return {
        resources: result.resources.map(({ uri, name, title, description, mimeType, _meta }) => ({
          uri,
          ...(name !== undefined ? { name } : {}),
          ...(title !== undefined ? { title } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(mimeType !== undefined ? { mimeType } : {}),
          ...(_meta !== undefined ? { _meta } : {}),
        })),
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      };
    },
    async listResourceTemplates(
      access: McpUiSessionAccess,
      params: McpUiListResourcesParams,
      callOptions,
    ): Promise<McpUiListResourceTemplatesResult> {
      await assertMcpUiServerScope(access, params);
      const result = await translateUnsupported(params.serverName, "resources/templates/list", () =>
        access.listResourceTemplatesForUi(params.serverName, params.cursor, callOptions),
      );
      return {
        resourceTemplates: result.resourceTemplates.map(
          ({ uriTemplate, name, title, description, mimeType }) => ({
            uriTemplate,
            ...(name !== undefined ? { name } : {}),
            ...(title !== undefined ? { title } : {}),
            ...(description !== undefined ? { description } : {}),
            ...(mimeType !== undefined ? { mimeType } : {}),
          }),
        ),
        ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
      };
    },
    async subscribeResource(
      access: McpUiSessionAccess,
      params: McpUiResourceSubscriptionParams,
      callOptions,
    ): Promise<void> {
      await assertMcpUiServerScope(access, params);
      if (
        params.scopeId !== params.instance.token ||
        params.generation !== params.instance.generation
      )
        throw new Error("Invalid MCP App subscription binding");
      const key = buildMcpUiSubscriberKey(params.sessionId, params.scopeId, params.generation);
      await translateUnsupported(params.serverName, "resources/subscribe", () =>
        access.subscribeResourceForUi(params.serverName, params.uri, key, callOptions),
      );
      logger?.info("MCP UI resource subscribed", {
        event: "mcp.ui.resource.subscribe",
        pluginId: params.pluginId,
        mcpServerName: params.serverName,
        uri: params.uri,
        scopeId: params.scopeId,
        generation: params.generation,
      });
    },
    async unsubscribeResource(
      access: McpUiSessionAccess,
      params: McpUiResourceSubscriptionParams,
      callOptions,
    ): Promise<void> {
      await assertMcpUiServerScope(access, params);
      if (
        params.scopeId !== params.instance.token ||
        params.generation !== params.instance.generation
      )
        throw new Error("Invalid MCP App subscription binding");
      const key = buildMcpUiSubscriberKey(params.sessionId, params.scopeId, params.generation);
      await access.unsubscribeResourceForUi(params.serverName, params.uri, key, callOptions);
    },
    async readResourceForUi(
      access: McpUiSessionAccess,
      params: McpUiReadResourceParams,
      callOptions,
    ): Promise<McpUiReadResourceForUiResult> {
      await assertMcpUiServerScope(access, params);
      const startedAt = Date.now();
      const raw = await access.readResourceForUi(params.serverName, params.uri, callOptions);
      const result = boundUiResourceContents(params.uri, raw.contents);
      logger?.info("MCP UI resource read completed", {
        event: "mcp.ui.resource.read",
        pluginId: params.pluginId,
        mcpServerName: params.serverName,
        uri: params.uri,
        durationMs: Date.now() - startedAt,
        bytes: result.bytes,
        status: "completed",
      });
      return { contents: result.contents };
    },
  };
}

async function translateUnsupported<T>(
  serverName: string,
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof McpResourceSubscribeUnsupportedError) {
      throw new McpUiNotSupportedError(serverName, operation);
    }
    throw error;
  }
}

/**
 * The boundary of a page reading a resource: total size (text as UTF-8, blob after base64 decode) <= 8 MiB, mimeType must be whitelisted;
 * a blob without mimeType is undecidable and always refused; `_meta` is dropped. Over-limit is not truncated - half a GLB / image is meaningless.
 */
function boundUiResourceContents(
  uri: string,
  contents: readonly McpUiResourceContent[],
): { contents: McpUiReadResourceForUiResult["contents"]; bytes: number } {
  let bytes = 0;
  const bounded: McpUiReadResourceForUiResult["contents"] = [];
  for (const content of contents) {
    const mimeType = content.mimeType;
    if (mimeType !== undefined && !isMcpAppsUiReadResourceMimeAllowed(mimeType)) {
      throw new McpUiResourceRejectedError("mime_not_allowed", content.uri || uri, { mimeType });
    }
    if (content.blob !== undefined && mimeType === undefined) {
      throw new McpUiResourceRejectedError("mime_not_allowed", content.uri || uri, {
        mimeType: "(missing)",
      });
    }
    if (content.text !== undefined) bytes += Buffer.byteLength(content.text, "utf8");
    if (content.blob !== undefined) bytes += Buffer.byteLength(content.blob, "base64");
    if (bytes > MCP_APPS_UI_READ_RESOURCE_MAX_BYTES) {
      throw new McpUiResourceRejectedError("too_large", uri, {
        bytes,
        maxBytes: MCP_APPS_UI_READ_RESOURCE_MAX_BYTES,
      });
    }
    bounded.push({
      uri: content.uri,
      ...(mimeType !== undefined ? { mimeType } : {}),
      ...(content.text !== undefined ? { text: content.text } : {}),
      ...(content.blob !== undefined ? { blob: content.blob } : {}),
    });
  }
  return { contents: bounded, bytes };
}

/** Release the idempotency ledger when a page credential terminates; the old credential can no longer execute. */
export function clearMcpUiInstanceCalls(sessionId: string, token: string): void {
  const prefix = `${sessionId}\u0000${token}:`;
  for (const [key, controller] of activeUiToolCalls)
    if (key.startsWith(prefix)) {
      activeUiToolCalls.delete(key);
      controller.abort();
    }
  for (const key of finishedUiToolCalls)
    if (key.startsWith(prefix)) finishedUiToolCalls.delete(key);
}
