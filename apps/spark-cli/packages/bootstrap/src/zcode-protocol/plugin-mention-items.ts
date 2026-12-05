// `plugins/mentionItems`: the candidates of the `tool` target in the input box `@` panel.
// Spec: docs/design/v2/plugin-compat.md "Composer Mention Items"; overall design extension-host.md section 16.6.
// Runs only on sessions in memory: does not start or restore sessions, and opens no MCP connections. No cancellation designed (the App only takes the latest seq).
// Tool calls walk the same authorization chain as the MCP App page (mcp/uiCallTool), callMcpToolForUi: schema validation ->
// PreToolUse hook -> permission rules / approval -> connection-generation re-verification. No host call path bypassing approval was opened.
import { CoreErrorType, isCoreError } from "@spark/contracts";
import { findPluginReferenceCatalogEntry } from "@spark/core";
import {
  SPARK_PLUGIN_MENTION_ERROR_CODES,
  sparkPluginMentionItemsSchema,
  sparkPluginsMentionItemsParamsSchema,
  type SparkPluginMentionErrorCode,
  type SparkPluginsMentionItemsResult,
} from "@spark/shared";
import {
  ProtocolRequestError,
  parseParams,
  requireSession,
  type ZCodeProtocolAgentServerContext,
  type ZCodeProtocolSessionRecord,
} from "./server-types.js";

const OPERATION = "plugins/mentionItems";
const LOG_EVENT = "plugins.mention_items";
const LOG_MODULE = "bootstrap.plugins.mention";
const APP_VISIBILITY = "app";
const INVALID_PARAMS_CODE = -32602;
const SERVER_ERROR_CODE = -32000;
/** A result_invalid error message lists at most this many schema paths (paths only, no content). */
const MAX_REPORTED_ISSUE_PATHS = 5;

export async function getPluginMentionItems(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsMentionItemsResult> {
  const params = parseParams(sparkPluginsMentionItemsParamsSchema, rawParams);
  // Session not in memory -> -32004 (sessionUnavailable); no session is cold-restored for candidates.
  const record = requireSession(context, params.sessionId, { operation: OPERATION });
  const startedAt = Date.now();
  const logBase = {
    event: LOG_EVENT,
    module: LOG_MODULE,
    pluginId: params.pluginId,
    tool: params.tool,
  };
  let serverName: string | undefined;
  try {
    serverName = await resolveMentionToolServer(record, params.pluginId, params.tool);
    const items = await callMentionTool(record, serverName, params.tool, params.query);
    // Key-level frequency, debug only; neither query nor result content is logged.
    context.logger?.debug("Plugin mention items resolved", {
      ...logBase,
      serverName,
      durationMs: Date.now() - startedAt,
      itemCount: items.length,
    });
    return { items };
  } catch (error) {
    context.logger?.debug("Plugin mention items failed", {
      ...logBase,
      ...(serverName ? { serverName } : {}),
      durationMs: Date.now() - startedAt,
      code: readMentionErrorCode(error),
    });
    throw error;
  }
}

/** Find the plugin by the session-frozen catalog, then the first server providing that tool by sorted server name. */
async function resolveMentionToolServer(
  record: ZCodeProtocolSessionRecord,
  pluginId: string,
  tool: string,
): Promise<string> {
  const entry = findPluginReferenceCatalogEntry(record.app.getPluginReferenceCatalog(), pluginId);
  // On a same-name plugin conflict the MCP server namespace (plugin:<name>:...) is ambiguous, treated as unavailable.
  if (!entry || !entry.enabled || entry.conflictingPluginIds.length > 0) {
    throw mentionError(
      INVALID_PARAMS_CODE,
      SPARK_PLUGIN_MENTION_ERROR_CODES.pluginUnavailable,
      `Plugin is not available in this session: ${pluginId}`,
    );
  }
  for (const serverName of [...entry.mcpServerNames].sort()) {
    const visibility = await record.app.getMcpToolVisibility(serverName, tool);
    if (!visibility) continue;
    // A model-only tool is not given to the host to call (consistent with the mcp/uiCallTool app visibility rule).
    if (!visibility.includes(APP_VISIBILITY)) {
      throw mentionError(
        INVALID_PARAMS_CODE,
        SPARK_PLUGIN_MENTION_ERROR_CODES.toolNotAppVisible,
        `Plugin tool is not visible to the app: ${serverName}/${tool}`,
      );
    }
    return serverName;
  }
  throw mentionError(
    INVALID_PARAMS_CODE,
    SPARK_PLUGIN_MENTION_ERROR_CODES.toolNotFound,
    `Plugin tool not found: ${pluginId}/${tool}`,
  );
}

async function callMentionTool(
  record: ZCodeProtocolSessionRecord,
  serverName: string,
  tool: string,
  query: string,
): Promise<SparkPluginsMentionItemsResult["items"]> {
  let result: Awaited<ReturnType<ZCodeProtocolSessionRecord["app"]["callMcpToolForUi"]>>;
  try {
    // The arguments are fixed to { query }. While approval waits, the request keeps waiting; after the user picks "always allow", later calls no longer ask.
    result = await record.app.callMcpToolForUi(serverName, tool, { query });
  } catch (error) {
    // Authorization-chain refusals carry stable types (authorizeAppTool throws CoreError, see 00-tool-change-chain.md);
    // the refusal reason may be user feedback or hook text and is not carried into the error message.
    if (isAuthorizationDenied(error)) {
      throw mentionError(
        SERVER_ERROR_CODE,
        SPARK_PLUGIN_MENTION_ERROR_CODES.toolDenied,
        `Plugin tool call was denied: ${serverName}/${tool}`,
        error,
      );
    }
    throw mentionError(
      SERVER_ERROR_CODE,
      SPARK_PLUGIN_MENTION_ERROR_CODES.toolFailed,
      `Plugin tool call failed: ${serverName}/${tool}`,
      error,
    );
  }
  // Error text returned by the tool may carry user content and is not carried into the error message.
  if (result.isError === true) {
    throw mentionError(
      SERVER_ERROR_CODE,
      SPARK_PLUGIN_MENTION_ERROR_CODES.toolFailed,
      `Plugin tool returned an error: ${serverName}/${tool}`,
    );
  }
  const structured = result.structuredContent;
  const parsed = sparkPluginMentionItemsSchema.safeParse(
    typeof structured === "object" && structured !== null && "items" in structured
      ? (structured as { items: unknown }).items
      : undefined,
  );
  if (!parsed.success) {
    // Only schema paths are reported, not values: values come from the tool result and may be user content.
    const paths = parsed.error.issues
      .slice(0, MAX_REPORTED_ISSUE_PATHS)
      .map((issue) => ["items", ...issue.path].join("."));
    throw mentionError(
      SERVER_ERROR_CODE,
      SPARK_PLUGIN_MENTION_ERROR_CODES.resultInvalid,
      `Plugin tool returned invalid mention items: ${serverName}/${tool} (${paths.join(", ")})`,
    );
  }
  return parsed.data;
}

function mentionError(
  jsonRpcCode: number,
  code: SparkPluginMentionErrorCode,
  message: string,
  cause?: unknown,
): ProtocolRequestError {
  const error = new ProtocolRequestError(jsonRpcCode, message, { code });
  if (cause !== undefined) error.cause = cause;
  return error;
}

function isAuthorizationDenied(error: unknown): boolean {
  return (
    isCoreError(error) &&
    (error.type === CoreErrorType.PermissionDenied ||
      error.type === CoreErrorType.PermissionEscalation)
  );
}

function readMentionErrorCode(error: unknown): string | number | undefined {
  if (!(error instanceof ProtocolRequestError)) return undefined;
  const data = error.data;
  if (typeof data === "object" && data !== null && "code" in data) {
    const code = (data as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return error.code;
}
