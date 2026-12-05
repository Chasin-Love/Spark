/* eslint-disable max-lines -- the mock gateway centrally simulates availability, ticket, status, settle, and messages; splitting would split the shared ticket state. */
/* off-peak in-process mock gateway.
   Runs a local 127.0.0.1 http service fully simulating quota-snapshot/take-ticket/batch-status/settle/messages,
   so the real HTTP client and the idle plan provider only need their baseURL pointed at this gateway's origin; the production code path
   is exactly the same as joint debugging, and removing the SPARK_OFFPEAK_MOCK switch gives joint debugging (tech-design §10 step 3).

   Note: after admission the messages endpoint proxies the request as-is to the real model endpoint given by resolveUpstream()
   (usually the user coding plan's anthropic-compatible endpoint): mock mode runs the real model,
   billed to the user's own key, dev/demo only, as the docs state.

   State machine (aligned with the server axis of the D26 two axes):
   take -> queued (FIFO position); status polling triggers promotion (poll = Promote):
   taken longer than readyDelayMs -> ready (readyDeadline = +readyTtlMs); ready timed out without a first
   message -> expired; first message admitted -> active (activeDeadline = +activeMs);
   active expired -> expired, messages return 400/3106; settle -> settled (idempotent).
   N injected 429/3105 + Retry-After allowed before messages admission (simulating the fine valve at full resources, D24). */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { ServiceLogger } from "../logger/serviceLogger.js";
import { isOffPeakMockRequested } from "./devMockSwitch.js";

export interface OffPeakMockGatewayOptions {
  /** queued->ready promotion delay; default 15s (demo off-peak wait). */
  readyDelayMs?: number;
  /** Window to send the first message after ready; default 5min. */
  readyTtlMs?: number;
  /** active hard cap; default 3h (lower it to demo the 400/3106 expiry wrap-up). */
  activeMs?: number;
  /** How many 429/3105 to return before each ticket's admission; default 0. */
  queue429Count?: number;
  /** First N ticket-takes directly return 3103 (free quota exhausted), to verify retry still works after the error toast; default 0. */
  quotaExhaustedCount?: number;
  /** How long availability and real ticket-taking stay unavailable; default 0, E2E uses it to verify the server snapshot grays out. */
  availabilityBlockedMs?: number;
  /** Retry-After seconds of a 429; default 5. */
  retryAfterS?: number;
  /** next_poll_after seconds sent by status/take; default 5. */
  nextPollS?: number;
  /** messages script only for deterministic E2E; neither production nor ordinary mock demos set it. */
  scenario?: "foreground-subagents" | "capture" | "invalid-ticket";
}

export interface OffPeakMockGatewayDeps {
  logger: ServiceLogger;
  /**
   * Forward target of admitted messages: full messages URL + outbound headers (including upstream auth).
   * Returning null = do not proxy, answer a fixed Anthropic response directly (E2E/offline demo: the agent loop completes immediately,
   * no real model key needed).
   */
  resolveUpstream: () => Promise<{
    url: string;
    headers: Record<string, string>;
  } | null>;
}

interface MockTicket {
  ticketId: string;
  taskId: string;
  state: "queued" | "ready" | "active" | "expired" | "settled";
  takenAt: number;
  readyAt?: number;
  readyDeadline?: number;
  activeDeadline?: number;
  queue429Remaining: number;
  /** FIFO sequence number, for position computation. */
  seq: number;
}

export function isOffPeakMockEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return isOffPeakMockRequested(env);
}

/** Environment-variable overrides of numeric options (for real-device demos; tests pass options directly). */
function readEnvOptions(env: NodeJS.ProcessEnv): OffPeakMockGatewayOptions {
  const num = (key: string): number | undefined => {
    const raw = env[key];
    if (!raw) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : undefined;
  };
  const scenarioValue = env["SPARK_OFFPEAK_MOCK_SCENARIO"];
  const scenario =
    scenarioValue === "foreground-subagents" ||
    scenarioValue === "capture" ||
    scenarioValue === "invalid-ticket"
      ? scenarioValue
      : undefined;
  return {
    ...(num("SPARK_OFFPEAK_MOCK_READY_DELAY_MS") !== undefined
      ? { readyDelayMs: num("SPARK_OFFPEAK_MOCK_READY_DELAY_MS") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_READY_TTL_MS") !== undefined
      ? { readyTtlMs: num("SPARK_OFFPEAK_MOCK_READY_TTL_MS") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_ACTIVE_MS") !== undefined
      ? { activeMs: num("SPARK_OFFPEAK_MOCK_ACTIVE_MS") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_QUEUE_429_COUNT") !== undefined
      ? { queue429Count: num("SPARK_OFFPEAK_MOCK_QUEUE_429_COUNT") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_QUOTA_COUNT") !== undefined
      ? { quotaExhaustedCount: num("SPARK_OFFPEAK_MOCK_QUOTA_COUNT") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_AVAILABILITY_BLOCK_MS") !== undefined
      ? {
          availabilityBlockedMs: num("SPARK_OFFPEAK_MOCK_AVAILABILITY_BLOCK_MS"),
        }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_RETRY_AFTER_S") !== undefined
      ? { retryAfterS: num("SPARK_OFFPEAK_MOCK_RETRY_AFTER_S") }
      : {}),
    ...(num("SPARK_OFFPEAK_MOCK_NEXT_POLL_S") !== undefined
      ? { nextPollS: num("SPARK_OFFPEAK_MOCK_NEXT_POLL_S") }
      : {}),
    ...(scenario ? { scenario } : {}),
  };
}

interface OffPeakMockCapturedRequest {
  hasApiKey: boolean;
  hasAuthorization: boolean;
  hasCodingPlanApiKey: boolean;
  maxTokens?: number;
  model?: string;
  requestJson: unknown;
  stage: string;
  ticketId: string;
  organization?: string;
  project?: string;
}

export interface OffPeakMockGatewayHandle {
  origin: string;
  port: number;
  /** true = the port is already taken by another host's gateway and this handle only points at it (close is a no-op). */
  external: boolean;
  close: () => Promise<void>;
}

/** Fixed port (overridable via SPARK_OFFPEAK_MOCK_PORT): multi-window multi-host shares the same mock ticket state. */
const DEFAULT_MOCK_PORT = 45_197;

export async function startOffPeakMockGateway(
  deps: OffPeakMockGatewayDeps,
  options?: OffPeakMockGatewayOptions & { port?: number },
): Promise<OffPeakMockGatewayHandle> {
  const config = {
    readyDelayMs: 15_000,
    readyTtlMs: 5 * 60_000,
    activeMs: 3 * 60 * 60_000,
    queue429Count: 0,
    quotaExhaustedCount: 0,
    availabilityBlockedMs: 0,
    retryAfterS: 5,
    nextPollS: 5,
    ...readEnvOptions(process.env),
    ...options,
  };
  const tickets = new Map<string, MockTicket>();
  let quotaInjectionsRemaining = config.quotaExhaustedCount;
  const availabilityBlockedUntil = Date.now() + config.availabilityBlockedMs;
  /** taskId -> newest ticket (re-taking a ticket for the same task_id voids the old one). */
  const latestByTask = new Map<string, string>();
  const capturedRequests: OffPeakMockCapturedRequest[] = [];
  let invalidTicketRequests = 0;
  let expireNextWake = false;
  let releaseBackground!: () => void;
  const backgroundBarrier = new Promise<void>((resolve) => {
    releaseBackground = resolve;
  });
  let seqCounter = 0;

  /** Lazily advances time-driven states (evaluated on poll/messages, no background timer). */
  function advance(ticket: MockTicket, now: number): void {
    if (ticket.state === "queued" && now - ticket.takenAt >= config.readyDelayMs) {
      ticket.state = "ready";
      ticket.readyAt = now;
      ticket.readyDeadline = now + config.readyTtlMs;
    }
    if (
      ticket.state === "ready" &&
      ticket.readyDeadline !== undefined &&
      now > ticket.readyDeadline
    ) {
      ticket.state = "expired";
    }
    if (
      ticket.state === "active" &&
      ticket.activeDeadline !== undefined &&
      now > ticket.activeDeadline
    ) {
      ticket.state = "expired";
    }
  }

  /** Queue position = how many live unpromoted tickets are ahead. */
  function positionOf(ticket: MockTicket): number {
    let ahead = 0;
    for (const other of tickets.values()) {
      if (other.state === "queued" && other.seq < ticket.seq) ahead += 1;
    }
    return ahead + 1;
  }

  function json(
    res: ServerResponse,
    status: number,
    body: unknown,
    headers?: Record<string, string>,
  ): void {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  }

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }

  async function handleTake(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = (await readBody(req)) as { task_id?: string };
    const taskId = body.task_id;
    if (!taskId) {
      json(res, 400, { code: 3000, msg: "task_id required" });
      return;
    }
    const now = Date.now();
    if (now < availabilityBlockedUntil) {
      json(res, 429, {
        code: 3103,
        msg: "free tier limit reached",
        data: { next_take_at: availabilityBlockedUntil },
      });
      return;
    }
    if (quotaInjectionsRemaining > 0) {
      quotaInjectionsRemaining -= 1;
      json(res, 429, {
        code: 3103,
        msg: "free tier limit reached",
        data: { next_take_at: now + 60_000 },
      });
      return;
    }
    // Re-taking a ticket for the same task_id: the old ticket is voided directly (on the real server the old ticket is already naturally terminal).
    const previous = latestByTask.get(taskId);
    if (previous) {
      const old = tickets.get(previous);
      if (old && (old.state === "queued" || old.state === "ready" || old.state === "active")) {
        old.state = "expired";
      }
    }
    seqCounter += 1;
    const ticket: MockTicket = {
      ticketId: `mock-ticket-${seqCounter}`,
      taskId,
      state: "queued",
      takenAt: now,
      queue429Remaining: config.queue429Count,
      seq: seqCounter,
    };
    // With readyDelayMs=0, taking a ticket is immediately ready (the shape of direct promotion at off-peak idle).
    advance(ticket, now);
    tickets.set(ticket.ticketId, ticket);
    latestByTask.set(taskId, ticket.ticketId);
    deps.logger.info(
      `mock gateway take task=${taskId} ticket=${ticket.ticketId} state=${ticket.state}`,
    );
    json(res, 200, {
      ticket_id: ticket.ticketId,
      task_id: taskId,
      state: ticket.state,
      accepted: true,
      position: ticket.state === "queued" ? positionOf(ticket) : null,
      next_poll_after: config.nextPollS,
      queued_at: now,
      ...(ticket.readyDeadline ? { ready_deadline: ticket.readyDeadline } : {}),
    });
  }

  function handleAvailability(res: ServerResponse): void {
    const now = Date.now();
    json(res, 200, {
      can_take_number: now >= availabilityBlockedUntil,
      ...(now < availabilityBlockedUntil ? { next_take_at: availabilityBlockedUntil } : {}),
    });
  }

  async function handleStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = (await readBody(req)) as { ticket_ids?: string[] };
    const ids = Array.isArray(body.ticket_ids) ? body.ticket_ids.slice(0, 100) : [];
    const now = Date.now();
    const entries = ids.map((id) => {
      const ticket = tickets.get(id);
      if (!ticket) return { ticket_id: id, state: "not_found" as const };
      advance(ticket, now);
      return {
        ticket_id: ticket.ticketId,
        task_id: ticket.taskId,
        state: ticket.state,
        position: ticket.state === "queued" ? positionOf(ticket) : null,
        ...(ticket.activeDeadline ? { active_deadline: ticket.activeDeadline } : {}),
      };
    });
    json(res, 200, { next_poll_after: config.nextPollS, tickets: entries });
  }

  function handleSettle(res: ServerResponse, ticketId: string): void {
    const ticket = tickets.get(ticketId);
    if (ticket) ticket.state = "settled";
    // Idempotent: unknown tickets also get 200.
    json(res, 200, {
      ticket_id: ticketId,
      state: "settled",
      settled_at: Date.now(),
    });
  }

  async function handleMessages(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ticketId = String(req.headers["x-off-peak-ticket-id"] ?? "");
    const ticket = tickets.get(ticketId);
    const now = Date.now();
    if (ticket) advance(ticket, now);
    if (!ticket || ticket.state === "settled" || ticket.state === "queued") {
      json(res, 400, { code: 3104, msg: "invalid off-peak ticket" });
      return;
    }
    if (ticket.state === "expired") {
      // Activated and unactivated expired tickets must be coded separately per the new server contract, so the mock cannot mask the client missing 3106.
      json(res, 400, {
        code: ticket.activeDeadline === undefined ? 3102 : 3106,
        msg:
          ticket.activeDeadline === undefined
            ? "off-peak ready window expired"
            : "off-peak active window expired",
      });
      return;
    }
    if (config.scenario === "invalid-ticket") {
      // Fault injection of a run timeout; the real Host/CLI must end the task, not re-ticket or switch to a normal plan.
      invalidTicketRequests += 1;
      json(res, 400, { code: 3106, msg: "off-peak active window expired" });
      return;
    }
    if (ticket.queue429Remaining > 0) {
      ticket.queue429Remaining -= 1;
      json(
        res,
        429,
        { code: 3105, msg: "model concurrency saturated (mock)" },
        { "retry-after": String(config.retryAfterS) },
      );
      return;
    }
    if (ticket.state === "ready") {
      // The first message within 5min of ready admits active and enters the 3h window.
      ticket.state = "active";
      ticket.activeDeadline = now + config.activeMs;
      deps.logger.info(
        `mock gateway admitted ticket=${ticketId} activeDeadline=${ticket.activeDeadline}`,
      );
    }
    // admitted: proxy as-is to the real upstream (SSE pass-through).
    const requestBody = await (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    })();
    const requestJson = parseMockRequestJson(requestBody);
    if (config.scenario === "foreground-subagents" || config.scenario === "capture") {
      const stage = classifyForegroundSubagentScenarioRequest(requestJson);
      const maxTokens = readRequestNumber(requestJson, "max_tokens");
      const model = readRequestString(requestJson, "model");
      capturedRequests.push({
        hasApiKey: Boolean(req.headers["x-api-key"]),
        hasAuthorization: Boolean(req.headers.authorization),
        hasCodingPlanApiKey: Boolean(req.headers["x-coding-plan-api-key"]),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
        ...(model ? { model } : {}),
        requestJson,
        stage,
        ticketId,
        ...(typeof req.headers["bigmodel-organization"] === "string"
          ? { organization: req.headers["bigmodel-organization"] }
          : {}),
        ...(typeof req.headers["bigmodel-project"] === "string"
          ? { project: req.headers["bigmodel-project"] }
          : {}),
      });
      if (expireNextWake && stage === "parent-wakeup") {
        expireNextWake = false;
        ticket.state = "expired";
        invalidTicketRequests++;
        capturedRequests[capturedRequests.length - 1]!.stage = "parent-wakeup-expired";
        json(res, 400, { code: 3106, msg: "off-peak active window expired" });
        return;
      }
      const scripted =
        config.scenario === "foreground-subagents"
          ? buildForegroundSubagentScenarioResponse(
              stage,
              (server.address() as { port: number }).port,
            )
          : null;
      if (scripted) {
        if (stage.startsWith("background-")) await backgroundBarrier;
        respondWithAnthropicMock(res, scripted, readRequestBoolean(requestJson, "stream"));
        return;
      }
    }
    let upstream: { url: string; headers: Record<string, string> } | null;
    try {
      upstream = await deps.resolveUpstream();
    } catch (error) {
      deps.logger.warn("mock gateway resolveUpstream failed:", error);
      upstream = null;
    }
    if (!upstream) {
      // Offline/E2E: answer a fixed non-streaming Anthropic response, and the agent loop gets stop to wrap up immediately.
      json(res, 200, {
        id: "msg_offpeak_mock",
        type: "message",
        role: "assistant",
        model: "offpeak-mock",
        stop_reason: "end_turn",
        content: [{ type: "text", text: "Off-peak mock run completed." }],
        usage: { input_tokens: 1, output_tokens: 1 },
      });
      return;
    }
    try {
      const upstreamResponse = await fetch(upstream.url, {
        method: "POST",
        headers: {
          "content-type": String(req.headers["content-type"] ?? "application/json"),
          ...(req.headers["anthropic-version"]
            ? { "anthropic-version": String(req.headers["anthropic-version"]) }
            : {}),
          ...upstream.headers,
        },
        body: new Uint8Array(requestBody),
      });
      const responseHeaders: Record<string, string> = {};
      upstreamResponse.headers.forEach((value, key) => {
        // hop-by-hop headers are not passed through.
        if (
          ["transfer-encoding", "connection", "content-length", "content-encoding"].includes(key)
        ) {
          return;
        }
        responseHeaders[key] = value;
      });
      res.writeHead(upstreamResponse.status, responseHeaders);
      if (!upstreamResponse.body) {
        res.end();
        return;
      }
      const reader = upstreamResponse.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(value);
      }
      res.end();
    } catch (error) {
      deps.logger.warn("mock gateway upstream proxy failed:", error);
      json(res, 502, { code: 2001, msg: "mock upstream proxy failed" });
    }
  }

  const server: Server = createServer((req, res) => {
    const url = req.url ?? "";
    void (async () => {
      if (
        req.method === "GET" &&
        url === "/__e2e/off-peak/background-bash" &&
        config.scenario === "foreground-subagents"
      ) {
        capturedRequests.push({
          stage: "bash-started",
          requestJson: {},
          ticketId: "",
          hasApiKey: false,
          hasAuthorization: false,
          hasCodingPlanApiKey: false,
        });
        await backgroundBarrier;
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("E2E_OFFPEAK_BACKGROUND_BASH_OK");
        return;
      }
      if (
        req.method === "POST" &&
        url === "/__e2e/off-peak/release-background" &&
        config.scenario === "foreground-subagents"
      ) {
        const input = (await readBody(req)) as { expireOnWake?: boolean };
        expireNextWake = input.expireOnWake === true;
        releaseBackground();
        json(res, 200, { released: true });
        return;
      }
      if (
        req.method === "GET" &&
        url === "/__e2e/off-peak/requests" &&
        (config.scenario === "foreground-subagents" ||
          config.scenario === "capture" ||
          config.scenario === "invalid-ticket")
      ) {
        json(res, 200, {
          invalidTicketRequests,
          issuedTicketCount: tickets.size,
          requests: capturedRequests,
        });
        return;
      }
      if (req.method === "GET" && url === "/api/v1/off-peak/ticket/availability") {
        handleAvailability(res);
        return;
      }
      if (req.method !== "POST") {
        json(res, 405, { msg: "method not allowed" });
        return;
      }
      if (url === "/api/v1/off-peak/ticket") {
        await handleTake(req, res);
        return;
      }
      if (url === "/api/v1/off-peak/ticket/status") {
        await handleStatus(req, res);
        return;
      }
      const settleMatch = /^\/api\/v1\/off-peak\/ticket\/([^/]+)\/settle$/.exec(url);
      if (settleMatch) {
        handleSettle(res, decodeURIComponent(settleMatch[1]!));
        return;
      }
      if (url === "/api/v1/off-peak/anthropic/v1/messages") {
        await handleMessages(req, res);
        return;
      }
      json(res, 404, { msg: `no mock route for ${url}` });
    })().catch((error) => {
      deps.logger.warn("mock gateway handler failed:", error);
      try {
        json(res, 500, { msg: "mock gateway internal error" });
      } catch {
        // Response already sent; ignore.
      }
    });
  });

  const requestedPort =
    options?.port ??
    (Number(process.env["SPARK_OFFPEAK_MOCK_PORT"]) > 0
      ? Number(process.env["SPARK_OFFPEAK_MOCK_PORT"])
      : DEFAULT_MOCK_PORT);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(requestedPort, "127.0.0.1", () => resolve());
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
      // Multi-window: another host already runs the gateway, so share its ticket state (tickets flow across hosts in the shared sqlite,
      // and mock state must be single-instance, otherwise a ticket taken by A cannot be queried at B's gateway).
      const origin = `http://127.0.0.1:${requestedPort}`;
      deps.logger.info(`off-peak mock gateway reusing existing instance at ${origin}`);
      return {
        origin,
        port: requestedPort,
        external: true,
        close: async () => {},
      };
    }
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("off-peak mock gateway failed to bind");
  }
  const origin = `http://127.0.0.1:${address.port}`;
  deps.logger.info(`off-peak mock gateway listening at ${origin}`);
  return {
    origin,
    port: address.port,
    external: false,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

const FOREGROUND_SUBAGENT_SCENARIO = {
  parentMarker: "E2E_OFFPEAK_SUBAGENTS_PARENT",
  parentFinal: "E2E_OFFPEAK_SUBAGENTS_PARENT_OK",
  children: [
    {
      stage: "child-explore",
      marker: "E2E_OFFPEAK_SUBAGENT_CHILD_EXPLORE",
      reply: "E2E_OFFPEAK_SUBAGENT_CHILD_EXPLORE_OK",
      toolId: "toolu_e2e_offpeak_explore",
      input: {
        description: "Verify Explore foreground inheritance",
        prompt:
          "E2E_OFFPEAK_SUBAGENT_CHILD_EXPLORE: reply exactly E2E_OFFPEAK_SUBAGENT_CHILD_EXPLORE_OK.",
        subagent_type: "Explore",
      },
    },
    {
      stage: "child-general-purpose",
      marker: "E2E_OFFPEAK_SUBAGENT_CHILD_GENERAL",
      reply: "E2E_OFFPEAK_SUBAGENT_CHILD_GENERAL_OK",
      toolId: "toolu_e2e_offpeak_general",
      input: {
        description: "Verify general-purpose foreground inheritance",
        prompt:
          "E2E_OFFPEAK_SUBAGENT_CHILD_GENERAL: reply exactly E2E_OFFPEAK_SUBAGENT_CHILD_GENERAL_OK.",
        subagent_type: "general-purpose",
      },
    },
    {
      stage: "child-code-search",
      marker: "E2E_OFFPEAK_SUBAGENT_CHILD_CODE_SEARCH",
      reply: "E2E_OFFPEAK_SUBAGENT_CHILD_CODE_SEARCH_OK",
      toolId: "toolu_e2e_offpeak_code_search",
      input: {
        description: "Verify custom Code Search foreground inheritance",
        prompt:
          "E2E_OFFPEAK_SUBAGENT_CHILD_CODE_SEARCH: reply exactly E2E_OFFPEAK_SUBAGENT_CHILD_CODE_SEARCH_OK.",
        subagent_type: "Code Search",
      },
    },
    {
      stage: "child-custom-inherit",
      marker: "E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT",
      reply: "E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT_OK",
      toolId: "toolu_e2e_offpeak_inherit",
      input: {
        description: "Verify custom inherited-model foreground agent",
        prompt:
          "E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT: reply exactly E2E_OFFPEAK_SUBAGENT_CHILD_INHERIT_OK.",
        subagent_type: "E2E OffPeak Inherit Reviewer",
      },
    },
  ],
  backgrounds: [
    {
      stage: "background-explicit",
      marker: "E2E_OFFPEAK_SUBAGENT_BACKGROUND_EXPLICIT",
      toolId: "toolu_e2e_offpeak_background_explicit",
      input: {
        description: "Verify explicit background inheritance",
        prompt: "E2E_OFFPEAK_SUBAGENT_BACKGROUND_EXPLICIT: reply when released.",
        run_in_background: true,
        subagent_type: "general-purpose",
      },
    },
    {
      stage: "background-profile",
      marker: "E2E_OFFPEAK_SUBAGENT_BACKGROUND_PROFILE",
      toolId: "toolu_e2e_offpeak_background_profile",
      input: {
        description: "Verify profile background inheritance",
        prompt: "E2E_OFFPEAK_SUBAGENT_BACKGROUND_PROFILE: reply when released.",
        subagent_type: "E2E OffPeak Background Reviewer",
      },
    },
  ],
} as const;

function parseMockRequestJson(requestBody: Buffer): unknown {
  try {
    return JSON.parse(requestBody.toString("utf8"));
  } catch {
    return {};
  }
}

function readRequestString(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "string" ? candidate : undefined;
}

function readRequestNumber(value: unknown, key: string): number | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
}

function readRequestBoolean(value: unknown, key: string): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return (value as Record<string, unknown>)[key] === true;
}

function classifyForegroundSubagentScenarioRequest(requestJson: unknown): string {
  const serialized = JSON.stringify(requestJson);
  // Titles contain the same user material, so they must be distinguished by system task first, otherwise the whole Agent script is triggered by mistake.
  if (serialized.includes("Generate a concise title for this coding session."))
    return "session-title";
  if (serialized.includes(FOREGROUND_SUBAGENT_SCENARIO.parentMarker)) {
    if (serialized.includes(FOREGROUND_SUBAGENT_SCENARIO.parentFinal)) return "parent-wakeup";
    if (serialized.includes(FOREGROUND_SUBAGENT_SCENARIO.children[0].toolId))
      return "parent-continuation";
    return "parent-initial";
  }
  for (const child of FOREGROUND_SUBAGENT_SCENARIO.children) {
    if (serialized.includes(child.marker)) return child.stage;
  }
  for (const background of FOREGROUND_SUBAGENT_SCENARIO.backgrounds) {
    if (serialized.includes(background.marker)) return background.stage;
  }
  if (serialized.includes(FOREGROUND_SUBAGENT_SCENARIO.parentMarker)) {
    return "parent-initial";
  }
  return "unknown";
}

function buildForegroundSubagentScenarioResponse(
  stage: string,
  port: number,
): AnthropicMockResponse | undefined {
  if (stage === "session-title") {
    return anthropicMockResponse({
      content: [{ type: "text", text: '{"title":"E2E 闲时后台验证"}' }],
      stopReason: "end_turn",
    });
  }
  if (stage === "parent-initial") {
    return anthropicMockResponse({
      content: [
        {
          type: "tool_use",
          id: "toolu_e2e_offpeak_bash",
          name: "Bash",
          input: {
            run_in_background: true,
            command: `node -e 'fetch("http://127.0.0.1:${port}/__e2e/off-peak/background-bash").then(r=>r.text()).then(console.log)'`,
          },
        },
        ...FOREGROUND_SUBAGENT_SCENARIO.children.map((child) => ({
          type: "tool_use" as const,
          id: child.toolId,
          name: "Agent",
          input: child.input,
        })),
        ...FOREGROUND_SUBAGENT_SCENARIO.backgrounds.map((background) => ({
          type: "tool_use" as const,
          id: background.toolId,
          name: "Agent",
          input: background.input,
        })),
      ],
      stopReason: "tool_use",
    });
  }
  const child = FOREGROUND_SUBAGENT_SCENARIO.children.find(
    (candidate) => candidate.stage === stage,
  );
  if (child) {
    return anthropicMockResponse({
      content: [{ type: "text", text: child.reply }],
      stopReason: "end_turn",
    });
  }
  const background = FOREGROUND_SUBAGENT_SCENARIO.backgrounds.find(
    (candidate) => candidate.stage === stage,
  );
  if (background) {
    return anthropicMockResponse({
      content: [{ type: "text", text: `${background.marker}_OK` }],
      stopReason: "end_turn",
    });
  }
  if (stage === "parent-continuation" || stage === "parent-wakeup") {
    return anthropicMockResponse({
      content: [{ type: "text", text: FOREGROUND_SUBAGENT_SCENARIO.parentFinal }],
      stopReason: "end_turn",
    });
  }
  return undefined;
}

interface AnthropicMockResponse {
  content: readonly Record<string, unknown>[];
  id: string;
  model: string;
  role: "assistant";
  stop_reason: "end_turn" | "tool_use";
  type: "message";
  usage: { input_tokens: number; output_tokens: number };
}

function anthropicMockResponse(input: {
  content: readonly Record<string, unknown>[];
  stopReason: "end_turn" | "tool_use";
}): AnthropicMockResponse {
  return {
    id: `msg_offpeak_mock_${input.stopReason}`,
    type: "message",
    role: "assistant",
    model: "offpeak-mock",
    stop_reason: input.stopReason,
    content: input.content,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}

function respondWithAnthropicMock(
  res: ServerResponse,
  response: AnthropicMockResponse,
  stream: boolean,
): void {
  if (!stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(response));
    return;
  }

  const events: string[] = [
    anthropicSseEvent("message_start", {
      type: "message_start",
      message: { ...response, content: [], stop_reason: null },
    }),
  ];
  response.content.forEach((block, index) => {
    if (block.type === "tool_use") {
      events.push(
        anthropicSseEvent("content_block_start", {
          type: "content_block_start",
          index,
          content_block: {
            type: "tool_use",
            id: block.id,
            name: block.name,
            input: {},
          },
        }),
        anthropicSseEvent("content_block_delta", {
          type: "content_block_delta",
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block.input ?? {}),
          },
        }),
        anthropicSseEvent("content_block_stop", {
          type: "content_block_stop",
          index,
        }),
      );
      return;
    }
    events.push(
      anthropicSseEvent("content_block_start", {
        type: "content_block_start",
        index,
        content_block: { type: "text", text: "" },
      }),
      anthropicSseEvent("content_block_delta", {
        type: "content_block_delta",
        index,
        delta: { type: "text_delta", text: block.text ?? "" },
      }),
      anthropicSseEvent("content_block_stop", {
        type: "content_block_stop",
        index,
      }),
    );
  });
  events.push(
    anthropicSseEvent("message_delta", {
      type: "message_delta",
      delta: { stop_reason: response.stop_reason, stop_sequence: null },
      usage: response.usage,
    }),
    anthropicSseEvent("message_stop", { type: "message_stop" }),
  );
  res.writeHead(200, {
    "cache-control": "no-cache",
    "content-type": "text/event-stream; charset=utf-8",
  });
  res.end(events.join(""));
}

function anthropicSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
