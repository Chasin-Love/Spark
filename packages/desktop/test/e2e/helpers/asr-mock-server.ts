/**
 * The forge-server ASR stand-in for voice input E2E (protocol: forge-server docs/asr.md).
 *
 * Implements only the `POST /api/v1/asr/tickets` and `WS /api/v1/asr/realtime` the Composer voice input uses,
 * with behavior controlled by `scenario`; other spark / account requests return 404.
 * Root cause record: a fake JWT hitting the real control plane gets a 401, the global login-invalidation flow then logs out,
 * and the voice button hides for being logged out; so the spark and account domains must both point at this stand-in before Electron starts.
 * The spec switches scenarios and reads records through the `/__e2e/asr/*` control endpoints.
 */
import { createServer, type IncomingMessage } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import { WebSocketServer } from "ws";

export type AsrMockScenario =
  /** Sends no interim result when partial is empty; with holdFinal, receiving finish does not reply completed, waiting for /__e2e/asr/release */
  | { kind: "normal"; partial: string; final: string; holdFinal?: boolean }
  | { kind: "ticket-error"; status: number; errorCode: string }
  | { kind: "empty-final" }
  /** Ticket is issued normally, and the WS handshake stage returns this HTTP status (simulating an invalid ticket, a rejected Origin, etc.) */
  | { kind: "ws-reject"; status: number };

export interface AsrMockSession {
  start?: Record<string, unknown>;
  audioBytes: number;
  /** Audio bytes received when finish arrives; audio arriving after finish counts into audioAfterFinish */
  audioBytesAtFinish?: number;
  audioAfterFinish: number;
  controls: string[];
  closed: boolean;
}

export interface AsrMockServer {
  origin: string;
  scenario: AsrMockScenario;
  ticketRequests: Array<{ authorization?: string; body: string }>;
  sessions: AsrMockSession[];
  close(): Promise<void>;
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
    request.on("end", () => resolve(body));
  });
}

export async function startAsrMockServer(scenario: AsrMockScenario): Promise<AsrMockServer> {
  const tickets = new Set<string>();
  const heldCompletions: Array<() => void> = [];
  let ticketSeq = 0;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/__e2e/asr/reset" && request.method === "POST") {
      mock.scenario = JSON.parse(await readBody(request)) as AsrMockScenario;
      mock.ticketRequests.length = 0;
      heldCompletions.length = 0;
      mock.sessions.length = 0;
      response.end("{}");
      return;
    }
    if (url.pathname === "/__e2e/asr/release" && request.method === "POST") {
      for (const complete of heldCompletions.splice(0)) complete();
      response.end("{}");
      return;
    }
    if (url.pathname === "/__e2e/asr/state") {
      response.setHeader("Content-Type", "application/json");
      response.end(
        JSON.stringify({ ticketRequests: mock.ticketRequests, sessions: mock.sessions }),
      );
      return;
    }
    if (request.method === "POST" && url.pathname === "/api/v1/asr/tickets") {
      const body = await readBody(request);
      mock.ticketRequests.push({ authorization: request.headers.authorization, body });
      response.setHeader("Content-Type", "application/json");
      if (mock.scenario.kind === "ticket-error") {
        response.statusCode = mock.scenario.status;
        response.end(
          JSON.stringify({
            code: mock.scenario.status,
            msg: "error",
            data: { error_code: mock.scenario.errorCode, retryable: true },
          }),
        );
        return;
      }
      const ticket = Buffer.alloc(32, ++ticketSeq).toString("base64url");
      tickets.add(ticket);
      response.end(
        JSON.stringify({
          code: 0,
          msg: "",
          data: { ticket, expires_in: 60, ws_path: "/api/v1/asr/realtime" },
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const ticket = url.searchParams.get("ticket") ?? "";
    // Same as the real service: a ticket is single-use; connections with an Origin are rejected per allowed_origins (no Origin is allowed here).
    if (
      url.pathname !== "/api/v1/asr/realtime" ||
      !tickets.delete(ticket) ||
      request.headers.origin
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    if (mock.scenario.kind === "ws-reject") {
      socket.end(`HTTP/1.1 ${mock.scenario.status} Rejected\r\nContent-Length: 0\r\n\r\n`);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      const session: AsrMockSession = {
        audioBytes: 0,
        audioAfterFinish: 0,
        controls: [],
        closed: false,
      };
      mock.sessions.push(session);
      let seq = 0;
      const send = (event: Record<string, unknown>) =>
        ws.send(JSON.stringify({ ...event, session_id: "e2e-session", seq: ++seq }));
      ws.on("close", () => {
        session.closed = true;
      });
      ws.on("message", (data, isBinary) => {
        if (isBinary) {
          if (session.audioBytesAtFinish !== undefined) {
            session.audioAfterFinish += (data as Buffer).byteLength;
          }
          const firstAudio = session.audioBytes === 0;
          session.audioBytes += (data as Buffer).byteLength;
          if (firstAudio && mock.scenario.kind === "normal" && mock.scenario.partial) {
            send({ type: "result", text: mock.scenario.partial, segments: [] });
          }
          return;
        }
        const message = JSON.parse(data.toString()) as { type: string };
        if (message.type === "start") {
          session.start = message as Record<string, unknown>;
          send({
            type: "started",
            mode: "realtime",
            provider: "volcengine",
            max_audio_duration_ms: 1_800_000,
          });
          return;
        }
        session.controls.push(message.type);
        if (message.type === "finish") session.audioBytesAtFinish = session.audioBytes;
        if (message.type === "finish") {
          const text = mock.scenario.kind === "normal" ? mock.scenario.final : "";
          const complete = () => {
            if (ws.readyState !== ws.OPEN) return;
            send({
              type: "completed",
              text,
              segments: [],
              audio_duration_ms: session.audioBytes / 32,
            });
            ws.close(1000);
          };
          if (mock.scenario.kind === "normal" && mock.scenario.holdFinal) {
            heldCompletions.push(complete);
            return;
          }
          send({
            type: "completed",
            text,
            segments: [],
            audio_duration_ms: session.audioBytes / 32,
          });
          ws.close(1000);
        } else if (message.type === "cancel") {
          send({ type: "cancelled" });
          ws.close(1000);
        }
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const mock: AsrMockServer = {
    origin: `http://127.0.0.1:${port}`,
    scenario,
    ticketRequests: [],
    sessions: [],
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.close(() => resolve());
      }),
  };
  return mock;
}

export interface AsrFrameDroppingProxy {
  url: string;
  /** The number of ASR WebSockets whose handshake completed through this proxy */
  upgradedSockets: number;
  close(): Promise<void>;
}

/**
 * Simulates the MITM capture proxy from user logs: ordinary HTTP requests (including tickets) are forwarded normally;
 * after an ASR WebSocket's 101 response is forwarded, data frames in both directions are dropped, then the TCP is cut directly (the client sees 1006).
 * A handshake rejected by the origin (non-101) is forwarded as an ordinary response, verbatim.
 * TCP is a byte stream and the request line and status line may split across data events, so judge by the accumulated buffer, not by a single chunk.
 */
export async function startAsrFrameDroppingProxy(): Promise<AsrFrameDroppingProxy> {
  const sockets = new Set<Socket>();
  const server = createServer();
  server.on("connect", (request: IncomingMessage, client: Socket, head: Buffer) => {
    const [host = "", port = "80"] = (request.url ?? "").split(":");
    const upstream = connect(Number(port), host, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
    });
    sockets.add(client).add(upstream);
    // On the client side only the tail is kept, enough to match a request line spanning chunks; on the upstream side, response headers accumulate from the upgrade request onward.
    let clientTail = "";
    let responseHead: string | null = null;
    let dropping = false;
    client.on("data", (chunk: Buffer) => {
      if (dropping) return;
      if (responseHead === null) {
        clientTail = (clientTail + chunk.toString("latin1")).slice(-4096);
        if (clientTail.includes("GET /api/v1/asr/realtime")) {
          clientTail = "";
          responseHead = "";
        }
      }
      upstream.write(chunk);
    });
    upstream.on("data", (chunk: Buffer) => {
      if (dropping) return;
      client.write(chunk);
      if (responseHead === null) return;
      responseHead += chunk.toString("latin1");
      if (!responseHead.includes("\r\n\r\n")) return;
      if (responseHead.startsWith("HTTP/1.1 101 ")) {
        dropping = true;
        proxy.upgradedSockets += 1;
        setTimeout(() => {
          client.destroy();
          upstream.destroy();
        }, 1_000);
      }
      // Non-101: the handshake was rejected by the origin, the response was forwarded verbatim, and ordinary traffic handling follows.
      responseHead = null;
    });
    const cleanup = () => {
      client.destroy();
      upstream.destroy();
      sockets.delete(client);
      sockets.delete(upstream);
    };
    client.on("error", cleanup).on("close", cleanup);
    upstream.on("error", cleanup).on("close", cleanup);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const proxy: AsrFrameDroppingProxy = {
    url: `http://127.0.0.1:${port}`,
    upgradedSockets: 0,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
  return proxy;
}

export const VOICE_INPUT_SPEC = "composer-voice-input.test.ts";

/** wdio beforeSession: starts the stand-in and rewrites the spark / account domains before Electron starts; a no-op for other specs. */
export async function prepareVoiceInputFixture(
  specs: string[],
): Promise<(() => Promise<void>) | null> {
  if (!specs.some((spec) => spec.replaceAll("\\", "/").endsWith(`/${VOICE_INPUT_SPEC}`)))
    return null;
  const mock = await startAsrMockServer({ kind: "normal", partial: "", final: "" });
  const envPatch = {
    SPARK_E2E_ASR_MOCK_URL: mock.origin,
    SPARK_BASE_URL: mock.origin,
    SPARK_TEST_BASE_URL: mock.origin,
    SPARK_ENDPOINT_ORIGIN: mock.origin,
    ZAI_BUSINESS_BASE_URL: mock.origin,
    ZAI_OAUTH_USERINFO_URL: `${mock.origin}/api/oauth/userinfo`,
    BIGMODEL_API_BASE_URL: mock.origin,
    BIGMODEL_OAUTH_USERINFO_URL: `${mock.origin}/api/biz/customer/getCustomerInfo`,
  };
  const previous = Object.fromEntries(Object.keys(envPatch).map((key) => [key, process.env[key]]));
  Object.assign(process.env, envPatch);
  return async () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await mock.close();
  };
}
