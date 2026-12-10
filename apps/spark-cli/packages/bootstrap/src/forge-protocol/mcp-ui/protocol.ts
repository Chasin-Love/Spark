import { SessionEventType, createEventId } from "@spark/contracts";
import {
  sparkMcpReadResourceParamsSchema,
  sparkMcpUiCallToolParamsSchema,
  sparkMcpUiCancelCallParamsSchema,
  sparkMcpUiCloseInstanceParamsSchema,
  sparkMcpUiListResourcesParamsSchema,
  sparkMcpUiOpenInstanceParamsSchema,
  sparkMcpUiReadResourceParamsSchema,
  sparkMcpUiResourceSubscriptionParamsSchema,
  type SparkMcpReadResourceResult,
  type SparkMcpUiCallToolResult,
  type SparkMcpUiCancelCallResult,
  type SparkMcpUiListResourceTemplatesResult,
  type SparkMcpUiListResourcesResult,
  type SparkMcpUiReadResourceResult,
} from "@spark/shared";
import {
  ProtocolRequestError,
  parseParams,
  requireSession,
  type ForgeProtocolAgentServerContext,
} from "../server-types.js";
import { getSessionLifecycle } from "../session-residency.js";
import { getMcpUiAppToolRegistry } from "./appToolsProtocol.js";
import {
  McpUiNotSupportedError,
  McpUiResourceRejectedError,
  McpUiServerScopeError,
  McpUiToolAccessError,
} from "./contract.js";
import { clearMcpUiInstanceCalls, createMcpUiHandlers } from "./handlers.js";
import { mcpUiInstances } from "./instances.js";
import { createMcpUiSessionAccess } from "./sessionAccess.js";

/** `mcp/readResource`: plugin UI `ui://` resource reads, through the session own mcpPort. */
export async function readMcpUiResource(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkMcpReadResourceResult> {
  const params = parseParams(sparkMcpReadResourceParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/readResource" });
  const active = mcpUiInstances.validate(
    params.instance,
    params,
    record.app.getMcpAppConnectionSnapshot(params.serverName),
  );
  if (active.binding.resourceUri !== params.uri)
    throw new ProtocolRequestError(-32602, "MCP App resource binding mismatch");
  return translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).readResource(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
}

/** `mcp/uiCallTool`: plugin UI calling back this plugin tools; reuses the tool authorization path, producing no transcript row. */
export async function callMcpUiTool(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkMcpUiCallToolResult> {
  const params = parseParams(sparkMcpUiCallToolParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiCallTool" });
  return translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).callTool(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
}

/** `mcp/uiCancelCall` (): cancel an in-flight `mcp/uiCallTool` call carrying a callId; same fail-closed attribution validation. */
export async function cancelMcpUiToolCall(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkMcpUiCancelCallResult> {
  const params = parseParams(sparkMcpUiCancelCallParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiCancelCall" });
  return translateScopeError(async () =>
    createMcpUiHandlers({ logger: context.logger }).cancelToolCall(
      createMcpUiSessionAccess(record, params),
      params,
    ),
  );
}

/** `mcp/uiListResources` / `mcp/uiListResourceTemplates` (same plugin server, paging cursor passed through). */
export async function listMcpUiResources(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkMcpUiListResourcesResult> {
  const params = parseParams(sparkMcpUiListResourcesParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiListResources" });
  return translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).listResources(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
}

export async function listMcpUiResourceTemplates(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkMcpUiListResourceTemplatesResult> {
  const params = parseParams(sparkMcpUiListResourcesParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, {
    operation: "mcp/uiListResourceTemplates",
  });
  return translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).listResourceTemplates(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
}

/** `mcp/uiSubscribeResource` / `mcp/uiUnsubscribeResource`; subscriber = sessionId + scopeId + generation. */
export async function subscribeMcpUiResource(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<Record<string, never>> {
  const params = parseParams(sparkMcpUiResourceSubscriptionParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, {
    operation: "mcp/uiSubscribeResource",
  });
  await translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).subscribeResource(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
  return {};
}

export async function unsubscribeMcpUiResource(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<Record<string, never>> {
  const params = parseParams(sparkMcpUiResourceSubscriptionParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, {
    operation: "mcp/uiUnsubscribeResource",
  });
  await translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).unsubscribeResource(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
  return {};
}

/** `mcp/uiReadResource`: page-initiated resources/read (A7); limited to the same plugin server, 8 MiB, mimeType whitelist. */
export async function readMcpUiResourceForUi(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkMcpUiReadResourceResult> {
  const params = parseParams(sparkMcpUiReadResourceParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiReadResource" });
  return translateScopeError(() =>
    createMcpUiHandlers({ logger: context.logger }).readResourceForUi(
      createMcpUiSessionAccess(record, params),
      params,
      { signal },
    ),
  );
}

async function translateScopeError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof McpUiServerScopeError) {
      throw new ProtocolRequestError(error.code, error.message, {
        serverName: error.serverName,
      });
    }
    if (error instanceof McpUiToolAccessError) {
      throw new ProtocolRequestError(error.code, error.message, {
        reason: error.reason,
        serverName: error.serverName,
        toolName: error.toolName,
      });
    }
    if (error instanceof McpUiNotSupportedError) {
      throw new ProtocolRequestError(error.code, error.message, {
        reason: error.reason,
        serverName: error.serverName,
        operation: error.operation,
      });
    }
    if (error instanceof McpUiResourceRejectedError) {
      throw new ProtocolRequestError(error.code, error.message, {
        reason: error.reason,
        uri: error.uri,
        ...error.detail,
      });
    }
    throw error;
  }
}

export async function openMcpUiInstance(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkMcpUiOpenInstanceParamsSchema, rawParams);
  // On a cold open, historical subscriptions are already established but the session may still be restoring; a direct requireSession would stick the panel on the error page.
  // Reuse the lifecycle owner restore Promise, issuing the instance after ready, with no delays or repeated init.
  await getSessionLifecycle(context).ensureReady(params.sessionId);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiOpenInstance" });
  // session ready does not mean the target MCP is ready; the first issue waits for the connection, while existing-credential validation still refuses invalid sources synchronously.
  let source = await record.app.waitForMcpAppConnection(params.serverName);
  if (!source && context.sessions.get(params.sessionId) === record) {
    // Subscription recovery is the host job: close the instance at generation change, reopen on user retry. A connection after a stdio crash stays failed
    // and does not recover by itself; after waiting for an existing connection, reconnect once if still unavailable, and error only when still unavailable within budget. An open request has no cancel channel (no protocol
    // operationId); waiting is bounded only by the reconnect budget.
    await record.app.reconnectMcpAppConnection(params.serverName);
    source = record.app.getMcpAppConnectionSnapshot(params.serverName);
  }
  const current = record.app.getMcpAppConnectionSnapshot(params.serverName);
  if (
    context.sessions.get(params.sessionId) !== record ||
    !source ||
    current?.identity !== source.identity ||
    current.generation !== source.generation
  )
    throw new ProtocolRequestError(-32001, "MCP App connection is unavailable");
  const lease = mcpUiInstances.open(
    {
      workspace: params.workspace.workspaceIdentity?.trim() || params.workspace.workspacePath,
      accountContext: params.accountContext,
      sessionId: params.sessionId,
      pluginId: params.pluginId,
      serverName: params.serverName,
      scopeId: params.scopeId,
      resourceUri: params.resourceUri,
      ownerWebContentsId: params.ownerWebContentsId,
    },
    source,
  );
  const active = mcpUiInstances.validate(lease, params, source);
  if (active.watched) return lease;
  active.watched = true;
  active.onActivity = (callId, activity) =>
    context.v4Gateway?.ingest(params.sessionId, {
      id: createEventId(),
      sessionId: params.sessionId as never,
      type: SessionEventType.PluginUiAppToolCallRequested,
      timestamp: new Date(),
      traceId: String(record.traceContext.traceId) as never,
      sequenceNumber: 0,
      payload: {
        pluginId: params.pluginId,
        serverName: params.serverName,
        subscribers: [{ scopeId: lease.token, generation: lease.generation, instance: lease }],
        callId,
        toolName: "",
        arguments: {},
        activity,
      },
    });
  const off = record.app.onMcpAppConnectionInvalidated(params.serverName, () =>
    mcpUiInstances.close(lease),
  );
  active.cancel.signal.addEventListener(
    "abort",
    () => {
      off();
      clearMcpUiInstanceCalls(params.sessionId, lease.token);
      getMcpUiAppToolRegistry(context).unregister(params.sessionId, {
        scopeId: lease.token,
        generation: lease.generation,
      });
      void record.app
        .unsubscribeMcpResourcesForUi(`${params.sessionId}|${lease.token}|`)
        .catch(() => undefined);
      context.v4Gateway?.ingest(params.sessionId, {
        id: createEventId(),
        sessionId: params.sessionId as never,
        type: SessionEventType.PluginUiInstanceClosed,
        timestamp: new Date(),
        traceId: String(record.traceContext.traceId) as never,
        sequenceNumber: 0,
        payload: {
          pluginId: params.pluginId,
          serverName: params.serverName,
          subscribers: [{ scopeId: lease.token, generation: lease.generation, instance: lease }],
        },
      });
    },
    { once: true },
  );
  return lease;
}
export async function closeMcpUiInstance(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkMcpUiCloseInstanceParamsSchema, rawParams);
  const active = mcpUiInstances.find(params.instance.token);
  // Cleanup tolerates an already-dropped connection, but a credential from another source or session must not revoke the current instance.
  if (active) mcpUiInstances.validate(params.instance, params, active.source);
  if (params.onlyIfIdle && mcpUiInstances.isBusy(params.instance)) return { closed: false };
  if (mcpUiInstances.close(params.instance)) {
    getMcpUiAppToolRegistry(context).unregister(params.sessionId, {
      scopeId: params.instance.token,
      generation: params.instance.generation,
    });
    await context.sessions
      .get(params.sessionId)
      ?.app.unsubscribeMcpResourcesForUi(`${params.sessionId}|${params.instance.token}|`);
  }
  return { closed: true };
}

export async function validateMcpUiInstance(
  context: ForgeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkMcpUiCloseInstanceParamsSchema, rawParams);
  const record = requireSession(context, params.sessionId, { operation: "mcp/uiValidateInstance" });
  mcpUiInstances.validate(
    params.instance,
    params,
    record.app.getMcpAppConnectionSnapshot(params.serverName),
  );
  return {};
}
