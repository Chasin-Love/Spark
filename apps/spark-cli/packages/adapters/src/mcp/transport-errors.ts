import { ProtocolError, SdkError, SdkErrorCode, SdkHttpError } from "@modelcontextprotocol/client";
import type { McpServerConfig } from "@spark/contracts";
import { getErrorCode, isNetworkFailure } from "../model/failure-inspection.js";

/** How many consecutive network-layer failures count as the server being unreachable; any HTTP response resets the count.*/
export const MCP_TERMINAL_NETWORK_FAILURE_LIMIT = 3;

const HTTP_NOT_FOUND = 404;
const HTTP_BAD_REQUEST = 400;
const JSON_RPC_CONNECTION_CLOSED_CODE = -32000;
/**
 * The server only says "session does not exist" in the body (400). This is an exception to the "no flow decisions by error text" rule:
 * no structured field is available, and the match is limited to the three known phrasings of session invalidation.
 */
const SESSION_EXPIRED_BODY =
  /Server not initialized|No valid session ID|Mcp-Session-Id header is required/i;
const CONNECTION_CLOSED_MESSAGE = /Connection closed/i;

export type McpTransportErrorKind = "session_expired" | "stream_open_failed" | "other";

/**
 * onerror classification: an expired session requires reconnecting; a failed GET event-stream open only means the server offers no push stream
 * (common on stateful POST-only servers returning 404/405), and the connection itself is still usable.
 */
export function classifyTransportError(
  error: unknown,
  input: { sessionId: string | undefined },
): McpTransportErrorKind {
  if (!(error instanceof SdkHttpError)) return "other";
  if (error.code === SdkErrorCode.ClientHttpFailedToOpenStream) return "stream_open_failed";
  return isSessionExpiredHttpError(error, input.sessionId !== undefined)
    ? "session_expired"
    : "other";
}

/**
 * Whether a tool call may retry once after a reconnect (Streamable HTTP only):
 * - session expired: a POST 404 for a call that had a session ID at start, or a 400 body saying the session does not exist;
 * - connection closed: a local ConnectionClosed, or JSON-RPC -32000 with a connection-closed message.
 * Server JSON-RPC errors (including \`-32000 Not connected\`), lost responses, HTTP 500, and timeouts are never retried.
 */
export function isRetryableCallError(
  error: unknown,
  input: { type: McpServerConfig["type"]; hadSessionId: boolean },
): boolean {
  if (input.type !== "http") return false;
  if (error instanceof SdkHttpError) return isSessionExpiredHttpError(error, input.hadSessionId);
  if (error instanceof SdkError) return error.code === SdkErrorCode.ConnectionClosed;
  // Some servers / proxies turn a connection close into JSON-RPC -32000; treat it the same as a local connection close.
  // This is an exception to the "no flow decisions by error text" rule: -32000 is a generic server error code and only the message text distinguishes a connection close.
  return (
    error instanceof ProtocolError &&
    error.code === JSON_RPC_CONNECTION_CLOSED_CODE &&
    CONNECTION_CLOSED_MESSAGE.test(error.message)
  );
}

function isSessionExpiredHttpError(error: SdkHttpError, hadSessionId: boolean): boolean {
  if (error.code !== SdkErrorCode.ClientHttpNotImplemented) return false;
  if (error.status === HTTP_NOT_FOUND) return hadSessionId;
  const text = (error.data as { text?: unknown } | undefined)?.text;
  return (
    error.status === HTTP_BAD_REQUEST && typeof text === "string" && SESSION_EXPIRED_BODY.test(text)
  );
}

/**
 * Counts network failures at the fetch layer: a failed request or an event-stream error each counts once, and any HTTP response resets it.
 * When an HTTP/SSE server is stopped the SDK dispatches no onclose; only this can detect it. Aborts from an intentional close are not counted.
 */
export function countNetworkFailures(
  send: typeof globalThis.fetch,
  onExhausted: () => void,
): typeof globalThis.fetch {
  let failures = 0;
  const fail = (error: unknown) => {
    if (!isNetworkFailure(getErrorCode(error))) return;
    if (++failures < MCP_TERMINAL_NETWORK_FAILURE_LIMIT) return;
    failures = 0;
    onExhausted();
  };
  return (async (input, init) => {
    let response: Response;
    try {
      response = await send(input, init);
    } catch (error) {
      fail(error);
      throw error;
    }
    failures = 0;
    if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream"))
      return response;
    return new Response(observeStreamErrors(response.body, fail), {
      headers: response.headers,
      status: response.status,
      statusText: response.statusText,
    });
  }) as typeof globalThis.fetch;
}

function observeStreamErrors(
  body: ReadableStream<Uint8Array>,
  onError: (error: unknown) => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        onError(error);
        controller.error(error);
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
