import { Emitter } from "@spark/rpc";
import type { ApiClient } from "@spark/shared";
import type { WebSocket } from "undici";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  IVoiceInputService,
  VoiceInputErrorCode,
  VoiceInputEvent,
} from "#src/voice-input/contract.js";

const log = createServiceLogger("voice-input");

// For the zcode-server ASR protocol see docs/asr.md in its repository; only realtime mode is used here.
const TICKET_PATH = "/api/v1/asr/tickets";
const TICKET_TIMEOUT_MS = 10_000;

interface Session {
  attemptId: string;
  language: "zh-CN" | "en-US";
  startedAt: number;
  socket: WebSocket | null;
  /** Whether this connection goes through an HTTP proxy; decided by the routing result of the Host network transport */
  viaProxy: boolean;
  /** WS handshake succeeded (onopen); used to tell a handshake failure from being disconnected after the handshake */
  opened: boolean;
  started: boolean;
  finishRequested: boolean;
  /** Audio arriving before started; sent out in order and cleared after started */
  pending: Uint8Array[];
  sentBytes: number;
  /** A terminal event (completed / error) has already been emitted, and later closes no longer report errors */
  settled: boolean;
  serverSessionId?: string;
  provider?: string;
}

export function mapAsrErrorCode(code: string | undefined, status?: number): VoiceInputErrorCode {
  switch (code) {
    case "unauthorized":
      return "unauthorized";
    case "rate_limited":
      return "rate_limited";
    case "unavailable":
    case "upstream_unavailable":
      return "unavailable";
    case "upstream_timeout":
      return "upstream_timeout";
    case "audio_limit_exceeded":
      return "audio_limit_exceeded";
    case "empty_audio":
    case "audio_too_short":
      return "audio_too_short";
  }
  if (status === 401) return "unauthorized";
  // A generic rate-limit middleware returns a 429 with no response body.
  if (status === 429) return "rate_limited";
  if (status === 503) return "unavailable";
  return "failed";
}

function readServerMessage(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function createVoiceInputService(options: {
  apiClient: ApiClient;
  getToken: () => Promise<string | null | undefined>;
  resolveOrigin: () => Promise<string>;
  /** Provided by the Host network transport, sharing the proxy, No Proxy and custom CA with HTTP requests; no default direct-connect implementation is provided */
  createSocket: (url: string) => Promise<{ socket: WebSocket; viaProxy: boolean }>;
}): IVoiceInputService & { dispose(): void } {
  const emitter = new Emitter<VoiceInputEvent>();
  const createSocket = options.createSocket;
  // The only data source: the current session. Callbacks of an old session are dropped after the check `current !== session`.
  let current: Session | null = null;

  function emit(session: Session, event: VoiceInputEvent) {
    if (current !== session || session.settled) return;
    if (event.type === "completed" || event.type === "error") session.settled = true;
    emitter.fire(event);
  }

  function summary(session: Session) {
    return {
      attemptId: session.attemptId,
      serverSessionId: session.serverSessionId,
      provider: session.provider,
      sentBytes: session.sentBytes,
      elapsedMs: Date.now() - session.startedAt,
    };
  }

  function fail(session: Session, code: VoiceInputErrorCode, detail: Record<string, unknown>) {
    if (current !== session || session.settled) return;
    log.warn(undefined, "voice input failed", { ...summary(session), code, ...detail });
    emit(session, { attemptId: session.attemptId, type: "error", code });
    release(session);
  }

  function release(session: Session) {
    if (current === session) current = null;
    const socket = session.socket;
    session.socket = null;
    if (socket && socket.readyState <= 1) socket.close(1000);
  }

  function sendChunk(session: Session, chunk: Uint8Array) {
    session.sentBytes += chunk.byteLength;
    log.debug(undefined, "voice input audio chunk", {
      attemptId: session.attemptId,
      bytes: chunk.byteLength,
    });
    session.socket?.send(chunk);
  }

  async function requestTicket(): Promise<{ ticket: string; wsPath: string }> {
    const origin = await options.resolveOrigin();
    const token = (await options.getToken())?.trim();
    if (!token) throw Object.assign(new Error("missing_token"), { status: 401 });
    const response = await options.apiClient.request(new URL(TICKET_PATH, origin).href, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "realtime" }),
      timeoutMs: TICKET_TIMEOUT_MS,
      redirect: "error",
    });
    const body = (await response.json().catch(() => null)) as {
      code?: number;
      logid?: string;
      data?: { ticket?: string; ws_path?: string; error_code?: string };
    } | null;
    if (!response.ok || body?.code !== 0 || !body.data?.ticket || !body.data.ws_path) {
      throw Object.assign(new Error("ticket_rejected"), {
        status: response.status,
        errorCode: body?.data?.error_code,
        logid: body?.logid,
      });
    }
    return { ticket: body.data.ticket, wsPath: new URL(body.data.ws_path, origin).href };
  }

  function handleMessage(session: Session, data: unknown) {
    const message = readServerMessage(data);
    if (!message) return;
    const text = typeof message.text === "string" ? message.text : "";
    switch (message.type) {
      case "started": {
        session.started = true;
        session.serverSessionId =
          typeof message.session_id === "string" ? message.session_id : undefined;
        session.provider = typeof message.provider === "string" ? message.provider : undefined;
        log.info(undefined, "voice input started", summary(session));
        emit(session, { attemptId: session.attemptId, type: "started" });
        for (const chunk of session.pending.splice(0)) sendChunk(session, chunk);
        if (session.finishRequested) session.socket?.send(JSON.stringify({ type: "finish" }));
        return;
      }
      case "result":
        log.debug(undefined, "voice input result", {
          attemptId: session.attemptId,
          length: text.length,
        });
        emit(session, { attemptId: session.attemptId, type: "result", text });
        return;
      case "completed":
        log.info(undefined, "voice input completed", {
          ...summary(session),
          length: text.length,
          audioDurationMs: message.audio_duration_ms,
        });
        emit(session, { attemptId: session.attemptId, type: "completed", text });
        release(session);
        return;
      case "error":
        fail(session, mapAsrErrorCode(String(message.code ?? "")), {
          serverCode: message.code,
          retryable: message.retryable,
        });
        return;
    }
  }

  async function connect(session: Session) {
    let ticket: { ticket: string; wsPath: string };
    try {
      ticket = await requestTicket();
    } catch (error) {
      const status = (error as { status?: number }).status;
      const errorCode = (error as { errorCode?: string }).errorCode;
      // With no HTTP status, the request did not reach the server (DNS, network down, timeout, proxy).
      fail(session, status === undefined ? "network" : mapAsrErrorCode(errorCode, status), {
        stage: "ticket",
        status,
        errorCode,
        logid: (error as { logid?: string }).logid,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (current !== session) return;
    const url = new URL(ticket.wsPath);
    url.protocol = url.protocol === "http:" ? "ws:" : "wss:";
    url.searchParams.set("ticket", ticket.ticket);
    // Node's WebSocket carries no Origin header; the renderer's file:// origin would be rejected by the server's allowed_origins.
    let socket: WebSocket;
    try {
      const connection = await createSocket(url.href);
      socket = connection.socket;
      session.viaProxy = connection.viaProxy;
    } catch (error) {
      // Invalid proxy config, CA read failure etc.: fail closed, with no fallback to a direct connection.
      fail(session, "network", {
        stage: "socket-create",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (current !== session) {
      socket.close(1000);
      return;
    }
    socket.binaryType = "arraybuffer";
    session.socket = socket;
    socket.onopen = () => {
      if (current !== session) return;
      session.opened = true;
      log.info(undefined, "voice input socket open", {
        attemptId: session.attemptId,
        viaProxy: session.viaProxy,
        elapsedMs: Date.now() - session.startedAt,
      });
      socket.send(
        JSON.stringify({
          type: "start",
          audio: { encoding: "pcm_s16le", sample_rate: 16000, channels: 1 },
          language: session.language,
          options: { punctuation: true, itn: true },
        }),
      );
    };
    socket.onmessage = (event) => {
      if (current === session) handleMessage(session, event.data);
    };
    socket.onerror = () => {
      // Fix reason: the Host transport uses undici 6's WebSocket, and when the handshake is rejected (non-101, such as an expired ticket 401/403)
      // it only fires error and not close; it used to fail only in onclose, so the session stayed in connecting, with no hint and no log.
      // An error before the handshake ends directly as a handshake failure; an error after the handshake is still followed by onclose recording the close code.
      // On a handshake failure Node provides no HTTP status and cannot tell the proxy from the server, so it is classed as failed.
      if (!session.opened) {
        fail(session, "failed", { stage: "handshake", opened: false, viaProxy: session.viaProxy });
      }
    };
    socket.onclose = (event) => {
      // Fix reason: when a user used a local MITM capture proxy, the ticket succeeded and the WS disconnected with 1006 about 5 seconds each time.
      // When the server fails before started it always sends the error event first and then the close frame (1011); the client received neither of the two,
      // which shows the frames were dropped by an intermediate proxy; it used to show one uniform "voice recognition failed, please retry" hint, and the user could not trace it to the proxy.
      // Only when going through a proxy, after a successful handshake, before started, and on an abnormal close is it classed as proxy; other disconnects are still failed.
      // opened must be required: when during the handshake stage the server rejects with an HTTP status (such as a 403 for an invalid ticket),
      // the client likewise sees only 1006 and cannot tell the proxy from the server, and classing it as proxy would mislead the user into checking the proxy.
      const code =
        session.viaProxy && session.opened && !session.started && !event.wasClean
          ? "proxy"
          : "failed";
      fail(session, code, {
        stage: "socket",
        opened: session.opened,
        viaProxy: session.viaProxy,
        closeCode: event.code,
        wasClean: event.wasClean,
        reason: event.reason,
      });
    };
  }

  return {
    onEvent: emitter.event,
    async start({ attemptId, language }) {
      if (current) {
        log.info(undefined, "voice input replaced", summary(current));
        const previous = current;
        previous.settled = true;
        if (previous.socket?.readyState === 1)
          previous.socket.send(JSON.stringify({ type: "cancel" }));
        release(previous);
      }
      const session: Session = {
        attemptId,
        language,
        startedAt: Date.now(),
        socket: null,
        viaProxy: false,
        opened: false,
        started: false,
        finishRequested: false,
        pending: [],
        sentBytes: 0,
        settled: false,
      };
      current = session;
      log.info(undefined, "voice input start", { attemptId, language });
      void connect(session);
    },
    async sendAudio({ attemptId, chunk }) {
      const session = current;
      if (!session || session.attemptId !== attemptId || session.finishRequested) return;
      if (!session.started) session.pending.push(chunk);
      else sendChunk(session, chunk);
    },
    async finish({ attemptId }) {
      const session = current;
      if (!session || session.attemptId !== attemptId || session.finishRequested) return;
      session.finishRequested = true;
      if (session.started) session.socket?.send(JSON.stringify({ type: "finish" }));
    },
    async cancel({ attemptId }) {
      const session = current;
      if (!session || session.attemptId !== attemptId) return;
      log.info(undefined, "voice input cancelled", summary(session));
      session.settled = true;
      if (session.socket?.readyState === 1) session.socket.send(JSON.stringify({ type: "cancel" }));
      release(session);
    },
    dispose() {
      if (current) {
        current.settled = true;
        release(current);
      }
      emitter.dispose();
    },
  };
}
