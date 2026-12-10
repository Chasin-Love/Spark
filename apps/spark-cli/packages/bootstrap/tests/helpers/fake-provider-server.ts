/**
 * The fake provider server (apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Verification").
 *
 * An in-process `node:http` server speaking both Anthropic Messages and OpenAI chat completions
 * wires (frames in fake-provider-wire.ts); in front hangs a format-agnostic **fault program** (judging by arrival ordinal / in-flight count /
 * conversation progress), behind sits a **canned model**: deciding which round this is by the `tool_result` count already in the conversation -
 * the first K rounds answer an idle `Glob` tool call, afterwards `submit_result`. The answer is a pure function of request content: retrying the same request
 * yields the same answer, the root of matrix determinism.
 *
 * Bound only to 127.0.0.1:0; one per cell; `close()` destroys hanging sockets along, lest a hang verdict
 * hold up the test process.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import {
  businessErrorBody,
  cannedTurn,
  DEFAULT_VISIBLE_TEXT,
  firstFrame,
  SSE_HEADERS,
  streamErrorFrame,
  successBody,
  successStream,
  visibleFrame,
  type CannedModelOptions,
  type WireFormat,
} from "./fake-provider-wire.js";

export {
  type WireFormat,
} from "./fake-provider-wire.js";

/** The fault-program verdict on one arriving request; wire-agnostic. */
export type Verdict =
  | { kind: "serve" }
  | {
      kind: "status";
      status: number;
      code?: string;
      message?: string;
      headers?: Record<string, string>;
      bodyShape?: "error-object" | "top-level";
    }
  | { kind: "reset" }
  | { kind: "hang" }
  | { kind: "cut"; after: "headers" | "message_start" | "visible" }
  | { kind: "stream_error"; code: string; message: string }
  | { kind: "delay"; ms: number; next: Verdict };

/** The request facts the fault program sees: arrival ordinal (1-based), in-flight count **excluding itself** at arrival, conversation progress, streaming or not, route. */
export interface FaultRequest {
  ordinal: number;
  inFlight: number;
  toolResultCount: number;
  stream: boolean;
  route: WireFormat;
}

export type FaultProgram = (request: FaultRequest) => Verdict;

export interface RequestLedgerEntry {
  ordinal: number;
  /** The arrival moment (Date.now()). */
  at: number;
  route: WireFormat;
  stream: boolean;
  toolResultCount: number;
  inFlightAtArrival: number;
  verdict: Verdict;
  /** The status code actually written; reset / hang have none. */
  servedStatus?: number;
  /** The client disconnected before the response finished writing (physical evidence of an abort). */
  closedByClient: boolean;
  finishedAt?: number;
}

export interface FakeProviderServer {
  readonly baseURL: string;
  readonly requests: readonly RequestLedgerEntry[];
  readonly inFlightPeak: number;
  readonly inFlight: number;
  setProgram(program: FaultProgram): void;
  close(): Promise<void>;
}

// ————————————————————————————————————————————————————————————————
// Request parsing
// ————————————————————————————————————————————————————————————————

function routeOf(pathname: string): WireFormat | undefined {
  if (pathname.endsWith("/messages")) return "anthropic-messages";
  if (pathname.endsWith("/chat/completions")) return "openai-chat-completions";
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The tool_result count already in the conversation: Anthropic counts `tool_result` blocks in user messages, OpenAI counts `role:"tool"` messages. */
function countToolResults(route: WireFormat, body: Record<string, unknown>): number {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let count = 0;
  for (const raw of messages) {
    const message = asRecord(raw);
    if (!message) continue;
    if (route === "openai-chat-completions") {
      if (message.role === "tool") count += 1;
      continue;
    }
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (asRecord(block)?.type === "tool_result") count += 1;
    }
  }
  return count;
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Writes a data segment and waits until it truly enters the kernel buffer (the cut verdict must send the earlier frames out before cutting). */
function writeFlushed(response: ServerResponse, chunk: string): Promise<void> {
  return new Promise((resolve) => {
    response.write(chunk, () => resolve());
  });
}

// ————————————————————————————————————————————————————————————————
// The server
// ————————————————————————————————————————————————————————————————

interface ServerState {
  program: FaultProgram;
  canned: CannedModelOptions;
  requests: RequestLedgerEntry[];
  inFlight: number;
  inFlightPeak: number;
  nextOrdinal: number;
}

/** Writes out one accounted, judged request per its verdict. */
async function respond(
  entry: RequestLedgerEntry,
  verdict: Exclude<Verdict, { kind: "delay" }>,
  request: IncomingMessage,
  response: ServerResponse,
  state: ServerState,
): Promise<void> {
  const { route, ordinal, stream } = entry;
  switch (verdict.kind) {
    case "reset": {
      request.socket.destroy();
      return;
    }
    case "hang": {
      // Never answers; when the client disconnects, response "close" records the account.
      return;
    }
    case "status": {
      entry.servedStatus = verdict.status;
      response.writeHead(verdict.status, { "content-type": "application/json", ...verdict.headers });
      response.end(businessErrorBody(verdict));
      return;
    }
    case "cut": {
      entry.servedStatus = 200;
      if (!stream) {
        // A non-streaming request has no "frame" to cut: disconnecting after the headers equals a reset.
        response.writeHead(200, { "content-type": "application/json" });
        response.flushHeaders();
        await sleep(0);
        response.socket?.destroy();
        return;
      }
      response.writeHead(200, SSE_HEADERS);
      response.flushHeaders();
      if (verdict.after !== "headers") {
        await writeFlushed(response, firstFrame(route, ordinal));
        if (verdict.after === "visible") {
          await writeFlushed(
            response,
            visibleFrame(route, ordinal, state.canned.visibleText ?? DEFAULT_VISIBLE_TEXT),
          );
        }
      }
      // Let the written frames leave the process first, then tear down the connection.
      await sleep(5);
      response.socket?.destroy();
      return;
    }
    case "stream_error": {
      entry.servedStatus = 200;
      response.writeHead(200, SSE_HEADERS);
      response.flushHeaders();
      await writeFlushed(response, firstFrame(route, ordinal));
      response.end(streamErrorFrame(route, verdict.code, verdict.message));
      return;
    }
    case "serve": {
      entry.servedStatus = 200;
      const turn = cannedTurn(entry.toolResultCount, state.canned);
      if (!stream) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(successBody(route, ordinal, turn));
        return;
      }
      response.writeHead(200, SSE_HEADERS);
      response.end(successStream(route, ordinal, turn));
      return;
    }
    default: {
      const never: never = verdict;
      throw new Error(`fake provider: unknown verdict ${JSON.stringify(never)}`);
    }
  }
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  state: ServerState,
): Promise<void> {
  const pathname = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
  const route = routeOf(pathname);
  const rawBody = await readBody(request);
  if (request.method !== "POST" || route === undefined) {
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: { message: `fake provider: no route for ${pathname}` } }));
    return;
  }
  let body: Record<string, unknown> = {};
  try {
    body = asRecord(JSON.parse(rawBody)) ?? {};
  } catch {
    body = {};
  }
  const stream = body.stream === true;
  const toolResultCount = countToolResults(route, body);

  const entry: RequestLedgerEntry = {
    ordinal: state.nextOrdinal++,
    at: Date.now(),
    route,
    stream,
    toolResultCount,
    inFlightAtArrival: state.inFlight,
    verdict: { kind: "serve" },
    closedByClient: false,
  };
  state.requests.push(entry);
  state.inFlight += 1;
  state.inFlightPeak = Math.max(state.inFlightPeak, state.inFlight);

  let finished = false;
  const finish = (): void => {
    if (finished) return;
    finished = true;
    state.inFlight -= 1;
    entry.finishedAt = Date.now();
  };
  response.on("finish", finish);
  response.on("close", () => {
    if (!response.writableFinished) entry.closedByClient = true;
    finish();
  });

  let verdict = state.program({
    ordinal: entry.ordinal,
    inFlight: entry.inFlightAtArrival,
    toolResultCount,
    stream,
    route,
  });
  while (verdict.kind === "delay") {
    await sleep(verdict.ms);
    verdict = verdict.next;
  }
  entry.verdict = verdict;
  if (response.destroyed) return;
  await respond(entry, verdict, request, response, state);
}

export async function startFakeProviderServer(options: {
  program: FaultProgram;
  canned?: CannedModelOptions;
}): Promise<FakeProviderServer> {
  const state: ServerState = {
    program: options.program,
    canned: options.canned ?? {},
    requests: [],
    inFlight: 0,
    inFlightPeak: 0,
    nextOrdinal: 1,
  };
  const sockets = new Set<Socket>();

  const server: Server = createServer((request, response) => {
    void handle(request, response, state).catch((error: unknown) => {
      if (!response.headersSent) {
        response.writeHead(500, { "content-type": "application/json" });
      }
      response.end(JSON.stringify({ error: { message: `fake provider crashed: ${String(error)}` } }));
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  const baseURL = await new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });

  return {
    baseURL,
    requests: state.requests,
    get inFlightPeak() {
      return state.inFlightPeak;
    },
    get inFlight() {
      return state.inFlight;
    },
    setProgram(next) {
      state.program = next;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      if (!server.listening) return;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    },
  };
}
