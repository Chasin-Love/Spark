import type http from "node:http";
import { Readable } from "node:stream";

/**
 * The only entry through which the adapter hands Node's \`IncomingMessage\` to the upper layer when it sends requests itself (proxy, custom CA, public DNS validation)
 * (docs/design/v2/model/http-proxy.md "Behavior").
 *
 * Reason for the fix (measured on 2026-09-29): two adapters both did, directly inside the callback of \`http.request\`,
 * \`new Response(stream, { status })\`. The WHATWG \`Response\` accepts only 200-599, and 204 / 205 / 304 are not allowed to carry a body either;
 * LinkedIn returns 999 to crawlers, the constructor threw a RangeError inside the callback that nobody could catch, and the agent process exited with uncaughtException,
 * and the sessions and runs of the same workspace were cut off together. So: the status code is read out as is, a no-body status is given no stream, and whether it can become a
 * \`Response\` is judged separately by {@link toWebResponse} and fails as an ordinary reject.
 */

/** The null body status of the Fetch spec: these responses have no body, and \`Response\` is not allowed to attach a body to them.*/
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);
/** The range of status codes that \`Response\` can represent (inclusive of both ends).*/
const MIN_WEB_RESPONSE_STATUS = 200;
const MAX_WEB_RESPONSE_STATUS = 599;
/** When Node gives no status code (in theory it won't) it is treated as a gateway error, consistent with the previous fallback.*/
const MISSING_STATUS = 502;

export const UNSUPPORTED_HTTP_STATUS_CODE = "SPARK_UNSUPPORTED_HTTP_STATUS";

/** A response read out as is: the status code is not clipped in any way, and the body is a stream (\`null\` for no-body statuses).*/
export interface IncomingResponse {
  status: number;
  statusText: string;
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}

/**
 * A status code that \`Response\` cannot represent. The shape follows the network failure of native fetch (\`TypeError\`), and the caller tells them apart by error code rather than text.
 */
export class UnsupportedHttpStatusError extends TypeError {
  readonly code = UNSUPPORTED_HTTP_STATUS_CODE;

  constructor(readonly status: number) {
    super(
      `HTTP response status ${status} is outside ${MIN_WEB_RESPONSE_STATUS}-${MAX_WEB_RESPONSE_STATUS} and cannot be returned as a fetch Response`,
    );
  }
}

export function readIncomingResponse(message: http.IncomingMessage): IncomingResponse {
  const status = message.statusCode ?? MISSING_STATUS;
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else if (value !== undefined) {
      headers.append(name, String(value));
    }
  }
  const nullBody = NULL_BODY_STATUSES.has(status);
  // A no-body status still reads the message to the end, so that the socket can return to the connection pool.
  if (nullBody) message.resume();
  return {
    body: nullBody ? null : (Readable.toWeb(message) as ReadableStream<Uint8Array>),
    headers,
    status,
    statusText: message.statusMessage ?? "",
  };
}

/** Handed to a caller that recognizes only \`Response\` (the proxy-aware fetch); a status code that cannot be represented throws {@link UnsupportedHttpStatusError}.*/
export function toWebResponse(incoming: IncomingResponse): Response {
  if (incoming.status < MIN_WEB_RESPONSE_STATUS || incoming.status > MAX_WEB_RESPONSE_STATUS) {
    throw new UnsupportedHttpStatusError(incoming.status);
  }
  return new Response(incoming.body, {
    headers: incoming.headers,
    status: incoming.status,
    statusText: incoming.statusText,
  });
}
