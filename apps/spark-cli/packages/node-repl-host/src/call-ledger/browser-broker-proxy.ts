// ============================================================
// The browser proxy broker (apps/spark-cli/docs/design/v2/tool/20-node-repl-call-ledger.md, the browser proxy broker)
// ============================================================
// The browser bridge in the Worker used to connect directly to the browser broker of the Spark main process; the main thread could not see these requests and screenshot indices
// could only be self-reported by the Worker. Here one forwarding hop is added on the main thread: find the ledger entry by the this-call token, rewrite the request with the
// session info from core in the entry, swap in the upstream token, and record successful screenshots into the ledger.

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Logger } from "@spark/contracts";
import type { NodeReplRequestMeta } from "@spark/core/repl";
import type { NodeReplCallLedger, NodeReplCallLedgerEntry } from "./ledger.js";

const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;
// The copy matches the errors of the original Worker-side bridge and the upstream broker; the errors a cell sees are unchanged.
const UNAUTHORIZED_MESSAGE = "Node REPL browser broker request is not authorized";
const UNAVAILABLE_MESSAGE = "Browser control is unavailable for this node_repl session";
const UPSTREAM_CLOSED_MESSAGE = "Browser broker closed before returning a response";
// The over-limit copy follows the original wording by direction: request over-limit used to be reported by the upstream broker, response over-limit by the Worker-side bridge (MR !3219 review SG-03).
const REQUEST_TOO_LARGE_MESSAGE = "Node REPL browser broker request exceeded 1 MiB";
const RESPONSE_TOO_LARGE_MESSAGE = "Browser broker response exceeded the 32 MiB limit";
/** Session info is filled only by the proxy from the ledger entry; same-named fields self-reported by the Worker are all dropped. */
const SESSION_CONTEXT_FIELDS = ["token", "runtimeScope", "sessionId", "turnId", "trace"] as const;

export interface NodeReplBrowserBrokerUpstream {
  socketPath: string;
  token: string;
}

export interface NodeReplBrowserBrokerProxy {
  connection: { socketPath: string };
  ready: Promise<void>;
  close(): Promise<void>;
}

export function createNodeReplBrowserBrokerProxy(input: {
  ledger: NodeReplCallLedger;
  upstream?: NodeReplBrowserBrokerUpstream;
  logger?: Logger;
  platform?: NodeJS.Platform | string;
}): NodeReplBrowserBrokerProxy {
  const socketPath =
    input.platform === "win32"
      ? `\\\\.\\pipe\\forge-node-repl-browser-${randomUUID()}`
      : join(tmpdir(), `znrb-${randomUUID()}.sock`);
  const server = createServer((socket) => {
    void handleSocket(socket, input).catch((error) => {
      input.logger?.warn("Node REPL browser broker proxy request failed", {
        event: "node_repl.browser_broker_proxy.request.failed",
        error: error instanceof Error ? error.message : String(error),
      });
    });
  });
  server.on("error", (error) => {
    input.logger?.error("Node REPL browser broker proxy failed", error, {
      event: "node_repl.browser_broker_proxy.failed",
    });
  });
  server.listen(socketPath);
  server.unref();
  const ready = new Promise<void>((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  return {
    connection: { socketPath },
    ready,
    close: async () => {
      await ready.catch(() => undefined);
      if (server.listening) {
        await new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        });
      }
      if (input.platform !== "win32") await rm(socketPath, { force: true });
    },
  };
}

async function handleSocket(
  socket: Socket,
  input: { ledger: NodeReplCallLedger; upstream?: NodeReplBrowserBrokerUpstream },
): Promise<void> {
  // After the Worker is aborted it destroys the socket directly; the listener covers the whole lifecycle, avoiding an EPIPE during write-back becoming an unhandled
  // 'error' event (same handling as the bootstrap browser broker).
  socket.on("error", () => undefined);
  let requestId: unknown = null;
  const respondError = (message: string) => {
    if (socket.writable)
      socket.end(`${JSON.stringify({ id: requestId, ok: false, error: message })}\n`);
  };
  try {
    const payload = JSON.parse(
      await readLine(socket, { maxBytes: MAX_REQUEST_BYTES, tooLarge: REQUEST_TOO_LARGE_MESSAGE }),
    ) as unknown;
    if (!isRecord(payload)) throw new Error("Node REPL browser broker request is invalid");
    requestId = typeof payload.id === "string" ? payload.id : null;
    const entry = input.ledger.resolve(payload.token);
    if (!entry) {
      respondError(UNAUTHORIZED_MESSAGE);
      return;
    }
    // The session capability tag browser_use is recorded per real attempt: recorded before the upstream check and forwarding; upstream errors count too
    // (session-features-header.md, the supplementary rules for BUA/CUA tags).
    if (payload.op === "list" || payload.op === "execute") entry.facts.browserUse = true;
    if (!input.upstream) {
      respondError(UNAVAILABLE_MESSAGE);
      return;
    }
    const forwarded: Record<string, unknown> = { ...payload };
    for (const field of SESSION_CONTEXT_FIELDS) delete forwarded[field];
    Object.assign(forwarded, browserSessionContext(entry.requestMeta), {
      token: input.upstream.token,
    });
    const response = await forward(socket, input.upstream.socketPath, forwarded);
    recordScreenshot(entry, payload, response);
    if (socket.writable) socket.end(`${response}\n`);
  } catch (error) {
    respondError(error instanceof Error ? error.message : String(error));
  }
}

/** Forwards one request line upstream and reads one response line back. When the Worker side disconnects first, close the upstream connection (the upstream treats it as a cancellation). */
async function forward(
  client: Socket,
  upstreamPath: string,
  request: Record<string, unknown>,
): Promise<string> {
  const upstream = createConnection(upstreamPath);
  upstream.on("error", () => undefined);
  const onClientClose = () => upstream.destroy();
  client.once("close", onClientClose);
  try {
    upstream.once("connect", () => upstream.write(`${JSON.stringify(request)}\n`));
    return await readLine(upstream, {
      maxBytes: MAX_RESPONSE_BYTES,
      tooLarge: RESPONSE_TOO_LARGE_MESSAGE,
      closed: UPSTREAM_CLOSED_MESSAGE,
    });
  } finally {
    client.off("close", onClientClose);
    upstream.destroy();
  }
}

/** When the screenshot command of execute succeeds with an image, record the image into the ledger. */
function recordScreenshot(
  entry: NodeReplCallLedgerEntry,
  request: Record<string, unknown>,
  rawResponse: string,
): void {
  if (request.op !== "execute") return;
  if (!isRecord(request.command) || request.command.method !== "screenshot") return;
  let response: unknown;
  try {
    response = JSON.parse(rawResponse);
  } catch {
    return;
  }
  if (!isRecord(response) || response.ok !== true || !isRecord(response.result)) return;
  const { ok, image } = response.result;
  if (ok !== true || !isRecord(image)) return;
  if (typeof image.base64 !== "string" || typeof image.mimeType !== "string") return;
  entry.facts.browserScreenshots.push({ base64: image.base64, mimeType: image.mimeType });
}

/** Construction rules moved verbatim from the requestContext of the original Worker-side bridge; the error copy for missing fields is unchanged. */
function browserSessionContext(meta: Readonly<NodeReplRequestMeta>): Record<string, unknown> {
  const sessionId = stringMeta(meta, "session_id");
  if (!sessionId) throw new Error("node_repl browser request is missing session_id metadata");
  const traceId = stringMeta(meta, "trace_id");
  const turnId = stringMeta(meta, "turn_id");
  const spanId = stringMeta(meta, "span_id");
  const parentSpanId = stringMeta(meta, "parent_span_id");
  return {
    runtimeScope: meta.runtime_scope === "subagent" ? "subagent" : "main",
    sessionId,
    ...(turnId ? { turnId } : {}),
    ...(traceId
      ? {
          trace: {
            traceId,
            ...(spanId ? { spanId } : {}),
            ...(parentSpanId ? { parentSpanId } : {}),
          },
        }
      : {}),
  };
}

function stringMeta(meta: Readonly<NodeReplRequestMeta>, key: string): string | undefined {
  const value = meta[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

/**
 * Reads one line (without the newline). Data chunks are stored in an array first, the newline is only searched in newly arrived chunks, then joined once; cost grows linearly with data size.
 * Reason for the fix (MR !3219 review SG-02): initially every chunk concatenated the whole string, recomputed the byte count and searched from the start; the bigger the screenshot,
 * the closer to quadratic cost; this runs on the main thread shared by all sessions, so one large screenshot would stall other sessions.
 */
async function readLine(
  socket: Socket,
  limits: { maxBytes: number; tooLarge: string; closed?: string },
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (chunk: Buffer) => {
      const newline = chunk.indexOf(0x0a);
      size += newline < 0 ? chunk.length : newline;
      if (size > limits.maxBytes) {
        cleanup();
        reject(new Error(limits.tooLarge));
        return;
      }
      if (newline < 0) {
        chunks.push(chunk);
        return;
      }
      chunks.push(chunk.subarray(0, newline));
      cleanup();
      resolve(Buffer.concat(chunks, size).toString("utf8"));
    };
    const onEnd = () => {
      cleanup();
      reject(new Error(limits.closed ?? "Node REPL browser broker request is invalid"));
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("close", onEnd);
      socket.off("error", onError);
    };
    socket.on("data", onData);
    socket.once("close", onEnd);
    socket.once("error", onError);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
