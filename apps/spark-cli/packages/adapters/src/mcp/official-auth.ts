/* Per-request dynamic identity header injection and failure classification for official Server MCP.
 *
 * This is the only credential outlet: it wraps the fetch from createMcpTransportFetch, injecting after the SDK has assembled
 * _commonHeaders() and requestInit and before the request actually goes out. So the existing HTTP proxy,
 * custom CA, and No Proxy policy are all preserved: this wrapper only wraps that fetch, never bypasses it.
 */
import {
  findOfficialMcpReservedHeaders,
  isOfficialMcpReservedHeaderName,
  summarizeOfficialMcpIdentityHeaders,
  type McpServerFailureKind,
  type OfficialMcpAuthFailureKind,
} from "@spark/shared";
import type {
  Logger,
  McpOfficialProvenance,
  OfficialMcpAuthHeadersPort,
  OfficialMcpTrustedOriginRegistry,
} from "@spark/contracts";

/** The official auth error with a stable classification, thrown by the adapter. Callers are forbidden from branching on message text.*/
export class OfficialMcpAuthError extends Error {
  constructor(
    readonly kind: OfficialMcpAuthFailureKind,
    message: string,
  ) {
    super(message);
    this.name = "OfficialMcpAuthError";
  }
}

/**
 * The header names of the correlation ids.
 *
 * Two uses, neither of them sending:
 * 1. Strip them from request headers, so a plugin's static config cannot inject these two observability channels into the official endpoint;
 * 2. Read the server-generated request id from the **response headers** and log it for end-to-end reconciliation.
 *
 * The client does not send these two headers: the server always generates its own request id and never reads inbound values, so sending them reaches no one.
 */
const REQUEST_ID_HEADER = "x-request-id";
const TRACE_ID_HEADER = "x-trace-id";

export interface CreateOfficialMcpAuthFetchInput {
  authHeadersPort?: OfficialMcpAuthHeadersPort;
  baseFetch: typeof globalThis.fetch;
  logger?: Logger;
  /**
   * The classification reporting hook. The SDK's version negotiation re-wraps this module's OfficialMcpAuthError
   * into a plain Error (message kept, object identity lost), so instanceof is unreliable above.
   * The classification must be reported at the throw site; the upper layer must not parse error text (project rules forbid branching on error text).
   */
  onAuthFailure?: (kind: OfficialMcpAuthFailureKind) => void;
  /**
   * The reporting hook for the server request id, used to correlate it back to a specific \`tools/call\`.
   *
   * Only this layer can see the response headers: above the wrapper sits the MCP SDK, which hands only the JSON-RPC result to the adapter.
   * So for an in-band failure (HTTP 200 + \`isError: true\`, such as quota exhausted) to carry the request id,
   * this layer must send it out, and the adapter correlates it by span.
   */
  onServerResponse?: (response: OfficialMcpServerResponseInfo) => void;
  official: McpOfficialProvenance;
  serverName: string;
  trustedOrigins: OfficialMcpTrustedOriginRegistry;
  /** MCP endpoint URL; Origin validation uses each request's actual URL, not a one-time check at connect.*/
  url: string;
  workspaceIdentity?: string;
  workspacePath?: string;
  workspaceKey?: string;
}

/** Non-sensitive facts from one official MCP response that may be used for correlation. No body, no header values.*/
export interface OfficialMcpServerResponseInfo {
  failureKind?: McpServerFailureKind;
  httpStatus: number;
  rpcMethod?: string;
  rpcToolName?: string;
  /** The server-generated \`x-request-id\`; missing when there is no HTTP response, and never fabricated.*/
  serverRequestId?: string;
  /** The tool call span that issued the request. The adapter uses it to correlate the request id back to a specific call.*/
  spanId?: string;
  traceId?: string;
}

/**
 * Identity headers are re-resolved and injected before every trusted-Origin request; only a resolution failure degrades to anonymous.
 *
 * Key semantics:
 * - Origin validated per request. The SDK may send several kinds of requests on one transport within a session,
 *   and validating only once at connect would leave later URL changes unguarded;
 * - Preserved headers use set (overwrite) semantics. append would produce a comma-joined multi-value Authorization,
 *   and "fill only when missing" would let an unexpected existing value survive (such as an OAuth token written by an authProvider);
 * - redirect: "manual", so a 3xx fails directly and the Bearer token cannot be carried away by a cross-Origin redirect;
 * - Only a request that actually had credentials injected retries once after a 401; 403/3xx never retries.
 */
export function createOfficialMcpAuthFetch(
  input: CreateOfficialMcpAuthFetchInput,
): typeof globalThis.fetch {
  const expectedOrigin = safeOrigin(input.url);

  /**
   * Reports the classification and builds the error; the call site does the \`throw\`.
   * It does not throw here directly: an arrow function returning never does not trigger TS control-flow narrowing
   * (that needs an explicit type annotation on the call target), and origin / resolved after the throw would stay union types.
   */
  const failWith = (kind: OfficialMcpAuthFailureKind, message: string): OfficialMcpAuthError => {
    input.onAuthFailure?.(kind);
    return new OfficialMcpAuthError(kind, message);
  };

  const authFetch = async (
    resource: Parameters<typeof globalThis.fetch>[0],
    init?: Parameters<typeof globalThis.fetch>[1],
  ): Promise<Response> => {
    const requestUrl = resolveRequestUrl(resource);
    const origin = safeOrigin(requestUrl);
    if (!origin || !expectedOrigin || origin !== expectedOrigin) {
      throw failWith(
        "official_mcp_origin_untrusted",
        `official MCP request origin does not match the configured endpoint: ${input.serverName}`,
      );
    }
    const trust = await input.trustedOrigins.isTrusted({
      mcpKey: input.official.mcpKey,
      origin,
      pluginId: input.official.pluginId,
    });
    if (!trust.trusted) {
      // Fail closed: the number of network requests must be 0, and no credential is resolved either.
      // The message carries origin and pluginId: with only serverName reported, seeing the detail still cannot tell
      // what the judgment input actually was (a pluginId suffix problem was once misdiagnosed as a url config problem because of this).
      throw failWith(
        "official_mcp_origin_untrusted",
        `official MCP origin is not trusted (${trust.detail ?? "unknown"}): ` +
          `${input.serverName} origin=${origin} pluginId=${input.official.pluginId}`,
      );
    }

    // Request-level debug context. Deliberately non-sensitive only: rpc method name, request body byte count, path.
    // No body content (which holds the user query), no header values.
    const rpc = describeJsonRpc(init?.body);
    const logBase = {
      event: "mcp.official_auth.request",
      mcpKey: input.official.mcpKey,
      mcpServerName: input.serverName,
      module: "adapters.mcp.official_auth",
      requestBodyBytes: byteLength(init?.body),
      urlPath: safePath(requestUrl),
      ...(rpc.method ? { rpcMethod: rpc.method } : {}),
      ...(rpc.id !== undefined ? { rpcId: rpc.id } : {}),
      ...(rpc.toolName ? { rpcToolName: rpc.toolName } : {}),
      ...(rpc.traceId ? { mcpTraceId: rpc.traceId } : {}),
    };

    const send = async (attempt: number): Promise<{ authApplied: boolean; response: Response }> => {
      let authHeaders: Record<string, string> = {};
      let resolveDurationMs: number | undefined;
      if (input.authHeadersPort) {
        const resolveStartedAt = Date.now();
        const resolved = await input.authHeadersPort.resolveHeaders({
          mcpKey: input.official.mcpKey,
          pluginId: input.official.pluginId,
          targetOrigin: origin,
          ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
          ...(input.workspacePath ? { workspacePath: input.workspacePath } : {}),
          ...(input.workspaceKey ? { workspaceKey: input.workspaceKey } : {}),
          ...(init?.signal ? { signal: init.signal } : {}),
        });
        resolveDurationMs = Date.now() - resolveStartedAt;
        if (resolved.ok) {
          authHeaders = resolved.headers;
        } else {
          // When identity cannot be resolved, the identity-less request still goes to the server for the authoritative call; the adapter neither caches old credentials
          // nor passes a local resolution failure off as a network failure.
          input.logger?.warn("Official MCP auth headers unavailable for request", {
            ...logBase,
            attempt,
            event: "mcp.official_auth.resolve",
            fallback: "anonymous",
            reason: resolved.reason,
            resolveDurationMs,
            status: "failed",
          });
        }
      } else {
        input.logger?.warn("Official MCP auth port unavailable for request", {
          ...logBase,
          attempt,
          event: "mcp.official_auth.resolve",
          fallback: "anonymous",
          reason: "official_auth_unavailable",
          status: "failed",
        });
      }
      // Only header names and plan dimensions are logged, never header values. targetType is a low-sensitivity enum like PERSONAL/TEAM,
      // but it matters most for "why did the server rule me out of entitlement", so its original value is kept.
      const identity = summarizeOfficialMcpIdentityHeaders(authHeaders);
      const headers = mergeOfficialAuthHeaders(init?.headers, authHeaders);

      // Correlation ids are **never sent out**, only stripped.
      //
      // The server never adopts a client-passed request id; it always generates its own and never reads inbound headers.
      // So the client sending
      // X-Request-Id / X-Trace-Id reaches no one; it is dead code and would mislead later readers.
      //
      // End-to-end reconciliation goes the other way: read the x-request-id from the server **response headers** and log it
      // (see serverRequestId below), and use it to query the server-side logs.
      //
      // Still an explicit delete rather than letting them through: these two headers semantically belong to correlation/observability channels and should not be
      // injected into the official endpoint by a plugin's static config: a plugin-set value would appear verbatim in server and intermediary logs.
      headers.delete(REQUEST_ID_HEADER);
      headers.delete(TRACE_ID_HEADER);

      input.logger?.debug("Official MCP request sending", {
        ...logBase,
        attempt,
        resolveDurationMs,
        status: "started",
        timeoutHint: describeAbortSignal(init?.signal),
        ...identity,
      });

      const sendStartedAt = Date.now();
      try {
        const response = await input.baseFetch(resource, {
          ...init,
          headers,
          // No redirect is followed at this stage; the production endpoint should be configured as the canonical URL.
          redirect: "manual",
        });
        // The server-generated request id, read back from the response headers. This is the **only** key that reconciles client logs with
        // server logs: the client does not send the header, and the server does not adopt inbound values.
        const serverRequestId = readServerRequestId(response);
        // Settings only consumes connect, initialize, and tools/list diagnostics. tools/call may return large media,
        // and its request id is already projected into the tool result by span; never clone/read the response body again for the settings page.
        const failureKind =
          rpc.method === "tools/call" ? undefined : await classifyOfficialMcpResponse(response);
        if (serverRequestId || failureKind) {
          // Reported to the adapter for correlation. Placed before the logging: even if the log level filters both records out,
          // an in-band failure still gets this id.
          input.onServerResponse?.({
            httpStatus: response.status,
            ...(failureKind ? { failureKind } : {}),
            ...(serverRequestId ? { serverRequestId } : {}),
            ...(rpc.method ? { rpcMethod: rpc.method } : {}),
            ...(rpc.toolName ? { rpcToolName: rpc.toolName } : {}),
            ...(rpc.spanId ? { spanId: rpc.spanId } : {}),
            ...(rpc.traceId ? { traceId: rpc.traceId } : {}),
          });
        }
        const outcome = {
          ...logBase,
          attempt,
          httpStatus: response.status,
          responseBodyBytes: numericHeader(response.headers.get("content-length")),
          sendDurationMs: Date.now() - sendStartedAt,
          ...(serverRequestId ? { serverRequestId } : {}),
        };
        if (response.ok) {
          input.logger?.debug("Official MCP response received", {
            ...outcome,
            status: "completed",
          });
        } else {
          // A non-2xx must be recorded at warn, not only in the debug line above.
          //
          // The production build's logger minimum level is Info (see
          // getDefaultMinLevel in logging/index.ts), so debug is dropped outright. The result: exactly when things go wrong, the only moment reconciliation is needed,
          // the server request id does not exist in the logs at all and can only be reverse-inferred from the code (the 3001
          // "parameter error" investigation went exactly like that).
          //
          // The response is deliberately not swallowed here: 4xx/5xx still go back to the SDK as-is, which reports them per protocol; this wrapper only
          // adds one greppable record. 401/403/3xx classification failures are thrown separately below.
          input.logger?.warn("Official MCP response failed", {
            ...outcome,
            status: "failed",
          });
        }
        return { authApplied: Object.keys(authHeaders).length > 0, response };
      } catch (error) {
        // Timeout and cancellation both surface here as AbortError. Telling them apart is key to locating "who cut it off":
        // both an upper-layer tool timeout budget expiring and a user-initiated cancel go through abort, but elapsed relates to the budget differently.
        const sendDurationMs = Date.now() - sendStartedAt;
        input.logger?.warn("Official MCP request did not complete", {
          ...logBase,
          aborted: isAbortError(error),
          attempt,
          error: error instanceof Error ? error.message : String(error),
          errorName: error instanceof Error ? error.name : "unknown",
          sendDurationMs,
          status: "failed",
        });
        throw error;
      }
    };

    let sent = await send(1);
    let response = sent.response;
    if (response.status === 401 && sent.authApplied) {
      // At most one retry, unconditional. The only race a retry can heal is "the credential happened to be refreshed right after the request went out";
      // capped at 1, no spin is possible.
      input.logger?.info("Official MCP retrying once after 401", {
        ...logBase,
        attempt: 2,
        status: "started",
      });
      await discardBody(response);
      sent = await send(2);
      response = sent.response;
    }

    if (response.status === 401) {
      const baseMessage = "official MCP rejected the current credential";
      const message =
        rpc.method === "tools/call" ? withServerRequestId(baseMessage, response) : baseMessage;
      await discardBody(response);
      throw failWith("official_auth_rejected", message);
    }
    if (response.status === 403) {
      // The identity is valid but permissions/subscription are insufficient; refetching the same credential changes nothing.
      const baseMessage = "official MCP denied access for the current plan";
      const message =
        rpc.method === "tools/call" ? withServerRequestId(baseMessage, response) : baseMessage;
      await discardBody(response);
      throw failWith("official_auth_forbidden", message);
    }
    if (isRedirect(response.status)) {
      const baseMessage = `official MCP responded with a blocked redirect (${response.status})`;
      const message =
        rpc.method === "tools/call" ? withServerRequestId(baseMessage, response) : baseMessage;
      await discardBody(response);
      throw failWith("official_auth_redirect_blocked", message);
    }
    return response;
  };

  return authFetch as typeof globalThis.fetch;
}

const MAX_DIAGNOSTIC_RESPONSE_BYTES = 64 * 1024;

async function classifyOfficialMcpResponse(
  response: Response,
): Promise<McpServerFailureKind | undefined> {
  if (response.status === 429) return "rate_limited";
  if (response.status >= 500) return "server_internal_error";

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("json")) {
    return response.ok ? undefined : "connection_failed";
  }
  const text = await readBoundedResponseText(response, MAX_DIAGNOSTIC_RESPONSE_BYTES);
  if (!text) return response.ok ? undefined : "connection_failed";
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return response.ok ? undefined : "connection_failed";
    }
    const record = parsed as Record<string, unknown>;
    if (record["code"] === 3001) return "server_not_found";
    if (record["code"] === 1000) return "server_unavailable";
    if (record["jsonrpc"] === "2.0" && record["error"] !== undefined) {
      const rpcError = record["error"];
      if (rpcError && typeof rpcError === "object" && !Array.isArray(rpcError)) {
        const code = (rpcError as Record<string, unknown>)["code"];
        if (code === 1006) return "not_authenticated";
        if (code === 3101) return "coding_plan_required";
      }
      return "protocol_error";
    }
  } catch {
    return response.ok ? undefined : "connection_failed";
  }
  return response.ok ? undefined : "connection_failed";
}

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string | undefined> {
  const declaredLength = numericHeader(response.headers.get("content-length"));
  if (declaredLength !== undefined && declaredLength > maxBytes) return undefined;
  const body = response.clone().body;
  if (!body) return undefined;
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Merges static headers with identity headers. Identity headers always overwrite (set), and reserved headers left over on the source side are removed:
 * static reserved headers are already blocked at parse time, and this is the second enforcement at the merge point.
 * mcp-session-id / mcp-protocol-version / accept / content-type are not touched.
 */
export function mergeOfficialAuthHeaders(
  incoming: HeadersInit | undefined,
  authHeaders: Record<string, string>,
): Headers {
  const merged = new Headers();
  const authHeaderNames = new Set(Object.keys(authHeaders).map((name) => name.toLowerCase()));
  new Headers(incoming ?? {}).forEach((value, name) => {
    const normalized = name.toLowerCase();
    // Identity headers are written uniformly later; other reserved headers (such as an Authorization written by an authProvider) are dropped outright.
    if (authHeaderNames.has(normalized)) return;
    if (
      isOfficialMcpReservedHeaderName(normalized) &&
      normalized !== "mcp-session-id" &&
      normalized !== "mcp-protocol-version"
    ) {
      return;
    }
    merged.set(name, value);
  });
  for (const [name, value] of Object.entries(authHeaders)) {
    merged.set(name, value);
  }
  return merged;
}

/** Reused by the adapter when resolving config, so the blacklist has the same source at parse and at merge.*/
export { findOfficialMcpReservedHeaders };

function resolveRequestUrl(resource: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof resource === "string") return resource;
  if (resource instanceof URL) return resource.toString();
  return resource.url;
}

function safeOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    // A credentialed URL and its origin are not the same trust surface; judge it untrusted directly.
    if (url.username !== "" || url.password !== "") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

function isRedirect(status: number): boolean {
  return status >= 300 && status < 400;
}

/** The request id the server echoes in the response headers. undefined when missing.*/
function readServerRequestId(response: Response): string | undefined {
  const value = response.headers.get(REQUEST_ID_HEADER)?.trim();
  return value ? value : undefined;
}

/**
 * Attaches the server request id to a classified error's message.
 *
 * Tool call classification errors are shown upward directly, in the compact \`message - requestId\` form. Connect-time request ids
 * are assembled by the adapter's structured status diagnostic, avoiding duplication around the SDK's re-wrapping.
 */
function withServerRequestId(message: string, response: Response): string {
  const requestId = readServerRequestId(response);
  return requestId ? `${message} - ${requestId}` : message;
}

/** Request path (without query). The query may carry user content, so it is dropped.*/
function safePath(value: string): string {
  try {
    return new URL(value).pathname;
  } catch {
    return "(unparsable)";
  }
}

function byteLength(body: unknown): number | undefined {
  if (typeof body === "string") return Buffer.byteLength(body, "utf8");
  if (body instanceof Uint8Array) return body.byteLength;
  return undefined;
}

function numericHeader(value: string | null): number | undefined {
  if (!value) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Extracts **structural** fields from the JSON-RPC request body for correlation logs: method / id / the tool name of tools/call /
 * the trace_id in \`_meta\`.
 * Deliberately skips \`params.arguments\`: that is user input (such as search terms), not in the "less sensitive" category.
 *
 * trace_id exists only on \`tools/call\`: \`initialize\` / \`tools/list\` are sent by the SDK during connect,
 * with no \`_meta\`, so those two requests have a request id but no trace id. This is expected, not a defect.
 */
function describeJsonRpc(body: unknown): {
  id?: number | string;
  method?: string;
  spanId?: string;
  toolName?: string;
  traceId?: string;
} {
  if (typeof body !== "string" || body.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const method = typeof record.method === "string" ? record.method : undefined;
    const id =
      typeof record.id === "number" || typeof record.id === "string" ? record.id : undefined;
    const params = isPlainRecord(record.params) ? record.params : undefined;
    const toolName = params && typeof params.name === "string" ? params.name : undefined;
    // mcpRequestMeta writes the trace on params._meta (both a flat key and a com.forge/ namespaced key).
    const meta = params && isPlainRecord(params._meta) ? params._meta : undefined;
    const traceId = meta && typeof meta.trace_id === "string" ? meta.trace_id : undefined;
    // A span is the granularity of "one tool call": a traceId spans the whole top-level session, and multiple calls
    // in the same session share it, so correlating by it would cross wires.
    const spanId = meta && typeof meta.span_id === "string" ? meta.span_id : undefined;
    return {
      ...(id !== undefined ? { id } : {}),
      ...(method ? { method } : {}),
      ...(spanId ? { spanId } : {}),
      ...(toolName ? { toolName } : {}),
      ...(traceId ? { traceId } : {}),
    };
  } catch {
    return {};
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A **non-sensitive digest** of the identity headers: only names, whether they come in pairs, and the targetType enum value.
 * Never outputs the Authorization or api-key value, not even truncated: log retention periods are not controllable.
 */
function describeAbortSignal(signal: AbortSignal | null | undefined): string {
  if (!signal) return "none";
  return signal.aborted ? "already-aborted" : "armed";
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Dropping the body does not affect the classification outcome.
  }
}
