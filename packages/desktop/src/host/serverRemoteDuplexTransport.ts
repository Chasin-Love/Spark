import { Agent, request } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket } from "ws";

export type ServerRemoteDuplexFactory = () => Duplex | Promise<Duplex>;

interface SocketCompatibleDuplex extends Duplex {
  ref(): this;
  unref(): this;
  setKeepAlive(enable?: boolean, initialDelay?: number): this;
  setNoDelay(noDelay?: boolean): this;
  setTimeout(timeout: number, callback?: () => void): this;
}

function asSocketCompatibleDuplex(stream: Duplex): SocketCompatibleDuplex {
  // Why: both ssh2 ClientChannel and child stdio satisfy Duplex, but ws calls
  // net.Socket's optional tuning methods when the upgrade completes. The tunnel is already established, and these TCP tunings do not belong to the upper HTTP/WS contract,
  // so chainable no-ops are provided on a plain Duplex, avoiding leaking the transport's concrete type into the handshake layer.
  const socket = stream as SocketCompatibleDuplex;
  // The keep-alive Agent calls unref when releasing an HTTP socket; an opaque Duplex has no event-loop reference semantics,
  // Chainable no-ops mirror the TCP tuning methods above, only completing the structural contract the Node Agent requires.
  socket.ref ??= () => socket;
  socket.unref ??= () => socket;
  socket.setKeepAlive ??= () => socket;
  socket.setNoDelay ??= () => socket;
  socket.setTimeout ??= (_timeout: number, callback?: () => void) => {
    if (callback) socket.once("timeout", callback);
    return socket;
  };
  return socket;
}

export async function createReusableDuplexHttpAgent(
  createConnection: ServerRemoteDuplexFactory,
): Promise<Agent> {
  const stream = asSocketCompatibleDuplex(await createConnection());
  // Why: the Source handshake's server-info, capability, and WebSocket upgrade used to each start a
  // proxy-stdio. Docker/SSH creates a remote CLI process per one, so three handshakes on a cold start exhausted the 10-second budget.
  // The three requests are strictly serial and point at the same loopback server, so they can complete over one HTTP keep-alive connection,
  // with the WebSocket upgrade finally taking over that Duplex.
  const agent = new Agent({
    keepAlive: true,
    maxFreeSockets: 1,
    maxSockets: 1,
  });
  let connectionCreated = false;
  agent.createConnection = (() => {
    if (connectionCreated) {
      throw new Error("Reusable Duplex HTTP agent attempted to create a second connection");
    }
    connectionCreated = true;
    return stream;
  }) as Agent["createConnection"];
  return agent;
}

export interface DuplexJsonRequestOptions {
  url: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  createConnection: ServerRemoteDuplexFactory;
  agent?: Agent;
}

export async function requestJsonOverDuplex<T>(
  options: DuplexJsonRequestOptions,
): Promise<{ status: number; body: T }> {
  const url = new URL(options.url);
  if (url.protocol !== "http:") {
    throw new Error(`Duplex Server requests require http:, received ${url.protocol}`);
  }
  let agent = options.agent;
  if (!agent) {
    const stream = asSocketCompatibleDuplex(await options.createConnection());
    agent = new Agent({ keepAlive: false });
    agent.createConnection = (() => stream) as Agent["createConnection"];
  }
  return await new Promise((resolve, reject) => {
    const clientRequest = request(
      url,
      {
        agent,
        method: options.method ?? "GET",
        headers: {
          connection: options.agent ? "keep-alive" : "close",
          ...options.headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer | Uint8Array | string) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        response.once("error", reject);
        response.once("end", () => {
          try {
            resolve({
              status: response.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as T,
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    clientRequest.once("error", reject);
    if (options.body) clientRequest.write(options.body);
    clientRequest.end();
  });
}

export interface DuplexWebSocketOptions {
  url: string;
  headers?: Record<string, string>;
  createConnection: ServerRemoteDuplexFactory;
  agent?: Agent;
  onSocketCreated?: (socket: WebSocket) => void;
}

export async function connectWebSocketOverDuplex(
  options: DuplexWebSocketOptions,
): Promise<WebSocket> {
  const url = new URL(options.url);
  if (url.protocol !== "ws:") {
    throw new Error(`Duplex Server WebSockets require ws:, received ${url.protocol}`);
  }
  let agent = options.agent;
  if (!agent) {
    const stream = asSocketCompatibleDuplex(await options.createConnection());
    agent = new Agent({ keepAlive: false });
    agent.createConnection = (() => stream) as Agent["createConnection"];
  }
  return await new Promise((resolve, reject) => {
    const webSocket = new WebSocket(url, {
      agent,
      headers: options.headers,
    });
    // Why: a tunnel Duplex may deliver the first post-upgrade frame faster than plain TCP. ChannelServer sends
    // Initialize synchronously in the open callback; if message subscription waited for the open Promise to resolve, the first frame would be lost
    // and every RPC would stay at whenInitialized forever. The protocol listener must be established before awaiting open.
    options.onSocketCreated?.(webSocket);
    let settled = false;
    webSocket.once("open", () => {
      settled = true;
      resolve(webSocket);
    });
    webSocket.once("error", (error) => {
      if (!settled) reject(error);
    });
    webSocket.once("close", (code, reason) => {
      if (!settled) {
        reject(
          new Error(
            reason.length > 0
              ? `WebSocket closed before ready: ${reason.toString("utf8")}`
              : `WebSocket closed before ready (${code})`,
          ),
        );
      }
    });
  });
}
