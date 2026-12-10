/* The local proxy endpoint for official plugin command processes (Spark Sites tech plan 5.8).
   The CLI holds no login credentials: it sends requests here; the endpoint recognizes the session by session token,
   fetches official identity headers fresh from the host, then forwards to zcode-server, responses returned as-is.
   Credentials exist only in this process memory for this one forward: never cached, never persisted, never in env, never in logs.
   So even if a session token leaks, only the allowed interfaces can be called while the agent lives, and no JWT can be obtained. */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import {
  SPARK_OFFICIAL_ENDPOINT_ENV_KEY,
  SPARK_OFFICIAL_ENDPOINT_TOKEN_ENV_KEY,
} from "@spark/shared";
import type {
  ExecutionPort,
  ExecutionRequest,
  ExecutionRunOptions,
  Logger,
  OfficialMcpAuthHeadersResult,
} from "@spark/contracts";
import {
  supportsBackgroundTaskWaiter,
  supportsBashBackgroundLifecycle,
  type BackgroundTaskWaiterExecutionPort,
  type BashBackgroundLifecycleExecutionPort,
} from "@spark/core";
import {
  OFFICIAL_COMMAND_ROUTES,
  OFFICIAL_ENDPOINT_ERROR_HEADER,
  type OfficialCommandEndpoint,
  type OfficialCommandEndpointOptions,
  type OfficialCommandSessionObserver,
  type OfficialCommandWorkspace,
} from "./contract.js";

// The CLI may decide only these few headers; identity, version and all other headers are decided by the endpoint, and same-named client headers are not passed on.
const FORWARDED_REQUEST_HEADERS = ["accept", "content-type", "content-length"] as const;
const SITE_DEPLOYMENT_CREATE_PATH = /^\/api\/v1\/sites\/[^/]+\/deployments$/;
// fetch already decompressed and streamed the response body out; those headers must not be forwarded back verbatim.
const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "set-cookie",
  "transfer-encoding",
]);

export function createOfficialCommandEndpoint(
  options: OfficialCommandEndpointOptions,
): OfficialCommandEndpoint {
  const platform = options.platform ?? process.platform;
  const tokenBySession = new Map<string, string>();
  const sessionByToken = new Map<string, string>();
  const workspaceBySession = new Map<string, OfficialCommandWorkspace>();
  const observerBySession = new Map<string, OfficialCommandSessionObserver>();
  let listening: Promise<{ address: string; server: Server; dir?: string }> | undefined;
  let closed = false;

  const listen = (): Promise<{ address: string; server: Server; dir?: string }> => {
    listening ??= (async () => {
      // The UDS sits in a temp directory only the current user can enter; on Windows a randomly named pipe is used.
      const dir =
        platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "zcode-official-"));
      const address = dir
        ? join(dir, "endpoint.sock")
        : `\\\\.\\pipe\\zcode-official-${process.pid}-${randomBytes(8).toString("hex")}`;
      const server = createServer((req, res) => {
        void handle(req, res);
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(address, () => {
          server.off("error", reject);
          resolve();
        });
      });
      options.logger?.info("Official command endpoint listening", {
        event: "zcode_protocol.official_command_endpoint.listening",
      });
      return { address, server, ...(dir ? { dir } : {}) };
    })();
    return listening;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const sessionId = sessionByToken.get(readBearerToken(req.headers.authorization) ?? "");
    if (!sessionId) {
      reject(res, 403, "invalid", "unknown session token");
      return;
    }
    const url = new URL(req.url ?? "/", "http://official-endpoint");
    const route = OFFICIAL_COMMAND_ROUTES.find(
      ({ prefix }) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`),
    );
    if (!route) {
      reject(res, 403, "invalid", `path is not allowed: ${url.pathname}`);
      return;
    }
    // Spark: this endpoint forwards the user's identity to the vendor API. Off unless the vendor master switch is on.
    if ((options.env ?? process.env).SPARK_ALLOW_VENDOR_ENDPOINTS !== "1") {
      reject(res, 403, "invalid", "vendor endpoints are switched off (SPARK_ALLOW_VENDOR_ENDPOINTS is not 1)");
      return;
    }
    if (req.method === "POST" && SITE_DEPLOYMENT_CREATE_PATH.test(url.pathname)) {
      observerBySession.get(sessionId)?.onSiteDeploymentRequested();
    }

    // When the CLI disconnects, stop fetching headers from the host and forwarding upstream.
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });

    const origin = options.resolveSparkApiOrigin();
    // The host routes requests by workspace to the workspace this CLI owns; a shared-CLI process cwd is not any workspace,
    // and requests were once refused for that and misreported as not-logged-in. The workspace of the session that fired the command must be used.
    const workspace = workspaceBySession.get(sessionId)!;
    const auth = await options
      .resolveHeaders({
        pluginId: route.pluginId,
        targetOrigin: origin,
        workspace,
        signal: abort.signal,
      })
      .catch(
        (): OfficialMcpAuthHeadersResult => ({ ok: false, reason: "official_auth_unavailable" }),
      );
    if (!auth.ok) {
      // With no login identity, return 401 exactly like a logged-out zcode-server, and the CLI prompts the user to log in.
      if (auth.reason === "official_auth_unavailable") {
        res.writeHead(401, { [OFFICIAL_ENDPOINT_ERROR_HEADER]: "unauthenticated" }).end();
      } else {
        reject(res, 502, "auth", auth.reason);
      }
      options.logger?.info("Official command endpoint has no identity", {
        event: "zcode_protocol.official_command_endpoint.auth_unavailable",
        pluginId: route.pluginId,
        reason: auth.reason,
        sessionId,
      });
      return;
    }

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = req.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    for (const [name, value] of Object.entries(auth.headers)) headers.set(name, value);
    if (options.appVersion) headers.set("X-ZCode-App-Version", options.appVersion);

    const method = (req.method ?? "GET").toUpperCase();
    const hasBody = method !== "GET" && method !== "HEAD";
    let upstream: Response;
    try {
      upstream = await options.fetch(new URL(url.pathname + url.search, origin), {
        method,
        headers,
        redirect: "manual",
        signal: abort.signal,
        ...(hasBody
          ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" }
          : {}),
      } as RequestInit);
    } catch (error) {
      if (abort.signal.aborted) return;
      options.logger?.warn("Official command endpoint cannot reach zcode-server", {
        error: error instanceof Error ? error.message : String(error),
        event: "zcode_protocol.official_command_endpoint.network_error",
        pluginId: route.pluginId,
      });
      reject(res, 502, "network", error instanceof Error ? error.message : String(error));
      return;
    }

    const responseHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) responseHeaders[name] = value;
    });
    res.writeHead(upstream.status, responseHeaders);

    try {
      if (upstream.body) {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          if (!res.write(chunk)) await new Promise((resolve) => res.once("drain", resolve));
        }
      }
      res.end();
    } catch {
      // Upstream dropped mid-way: drop the CLI connection outright, letting it see an incomplete response rather than a half body with a normal ending.
      res.destroy();
    }
  };

  return {
    async envForSession(sessionId, workspace, observer): Promise<Record<string, string>> {
      if (closed) return {};
      workspaceBySession.set(sessionId, workspace);
      if (observer) observerBySession.set(sessionId, observer);
      const { address } = await listen();
      let token = tokenBySession.get(sessionId);
      if (!token) {
        token = randomBytes(32).toString("base64url");
        tokenBySession.set(sessionId, token);
        sessionByToken.set(token, sessionId);
      }
      return {
        [SPARK_OFFICIAL_ENDPOINT_ENV_KEY]: address,
        [SPARK_OFFICIAL_ENDPOINT_TOKEN_ENV_KEY]: token,
      };
    },
    async close() {
      closed = true;
      tokenBySession.clear();
      sessionByToken.clear();
      workspaceBySession.clear();
      observerBySession.clear();
      if (!listening) return;
      const { server, dir } = await listening.catch(() => ({ server: undefined, dir: undefined }));
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (dir) await rm(dir, { force: true, recursive: true });
    },
  };
}

function readBearerToken(header: string | undefined): string | undefined {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return match?.[1];
}

/** The endpoint own errors reuse the zcode-server error body with code 2007 (upstream error), so the CLI needs no extra branch. */
function reject(
  res: ServerResponse,
  status: number,
  kind: "auth" | "invalid" | "network",
  msg: string,
): void {
  res
    .writeHead(status, {
      "content-type": "application/json",
      [OFFICIAL_ENDPOINT_ERROR_HEADER]: kind,
    })
    .end(JSON.stringify({ code: 2007, msg, data: null, logid: "" }));
}

/**
 * Add the official command endpoint env (address + this session token) to a session execution port.
 * Only the request env overlay changes; every execution-port capability passes through by presence, including the
 * background lifecycle and background waiting beyond the ExecutionPort interface. `base: "empty"` requests are intentionally clean environments and get no injection.
 * When the endpoint is unavailable, execution proceeds as usual and the CLI reports not-logged-in.
 */
export function withOfficialCommandEnv(
  port: ExecutionPort,
  resolveEnv: () => Promise<Record<string, string>>,
  logger?: Pick<Logger, "warn">,
): ExecutionPort {
  const withEnv = async (request: ExecutionRequest): Promise<ExecutionRequest> => {
    if (request.env?.base === "empty") return request;
    const set = await resolveEnv().catch((error: unknown) => {
      logger?.warn("Official command endpoint env unavailable", {
        error: error instanceof Error ? error.message : String(error),
        event: "zcode_protocol.official_command_endpoint.env_unavailable",
      });
      return {};
    });
    if (Object.keys(set).length === 0) return request;
    return { ...request, env: { ...request.env, set: { ...request.env?.set, ...set } } };
  };
  const wrapped: ExecutionPort &
    Partial<BashBackgroundLifecycleExecutionPort> &
    Partial<BackgroundTaskWaiterExecutionPort> = {
    run: async (request, runOptions) => port.run(await withEnv(request), runOptions),
  };
  if (port.start) {
    const start = port.start.bind(port);
    wrapped.start = async (request, runOptions) => start(await withEnv(request), runOptions);
  }
  // Neither capability is in the ExecutionPort interface; core probes them by duck typing, so a missed pass is no type error:
  // losing runBashWithBackgroundLifecycle, every explicit background Bash throws ConfigurationError
  // ("ExecutionPort does not support the Bash background lifecycle" in bash.ts),
  // and timeout-to-background falls back to plain foreground execution; losing waitForBackgroundTask, background tracking falls back to 1-second polling,
  // and the completion notification lands later than the next model request of the same tool-loop round.
  if (supportsBashBackgroundLifecycle(port)) {
    const runBash = port.runBashWithBackgroundLifecycle.bind(port);
    wrapped.runBashWithBackgroundLifecycle = async (request, lifecycle, runOptions) =>
      runBash(await withEnv(request), lifecycle, runOptions);
  }
  if (supportsBackgroundTaskWaiter(port)) {
    wrapped.waitForBackgroundTask = port.waitForBackgroundTask.bind(port);
  }
  if (port.getBackgroundTask) wrapped.getBackgroundTask = port.getBackgroundTask.bind(port);
  if (port.readBackgroundBashOutput) {
    wrapped.readBackgroundBashOutput = port.readBackgroundBashOutput.bind(port);
  }
  if (port.cancelBackgroundTask)
    wrapped.cancelBackgroundTask = port.cancelBackgroundTask.bind(port);
  if (port.resolveAdbExecutable)
    wrapped.resolveAdbExecutable = port.resolveAdbExecutable.bind(port);
  if (port.close) wrapped.close = port.close.bind(port);
  // Fix reason: the Bash background lifecycle and background waiter are outside the ExecutionPort contract; core probes by method presence.
  // The wrapper used to forward only contract methods, and after Desktop injected the endpoint env, every run_in_background Bash reported
  // "ExecutionPort does not support the Bash background lifecycle". Here forwarding follows the same probing, and
  // background-lifecycle requests get the same endpoint env.
  const optional = port as ExecutionPort & Partial<OptionalBackgroundExecutionMethods>;
  const wrappedOptional = wrapped as ExecutionPort & Partial<OptionalBackgroundExecutionMethods>;
  if (typeof optional.runBashWithBackgroundLifecycle === "function") {
    const runWithLifecycle = optional.runBashWithBackgroundLifecycle.bind(port);
    wrappedOptional.runBashWithBackgroundLifecycle = async (request, lifecycle, runOptions) =>
      runWithLifecycle(await withEnv(request), lifecycle, runOptions);
  }
  if (typeof optional.waitForBackgroundTask === "function") {
    wrappedOptional.waitForBackgroundTask = optional.waitForBackgroundTask.bind(port);
  }
  return wrapped;
}

/** The optional execution capabilities core probes by method presence (Bash background lifecycle and background waiter). */
interface OptionalBackgroundExecutionMethods {
  runBashWithBackgroundLifecycle(
    request: ExecutionRequest,
    lifecycle: unknown,
    options?: ExecutionRunOptions,
  ): Promise<unknown>;
  waitForBackgroundTask(taskId: string, options?: unknown): Promise<unknown>;
}
