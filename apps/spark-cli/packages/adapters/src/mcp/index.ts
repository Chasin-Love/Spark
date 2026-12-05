import {
  Client,
  ClientCredentialsProvider,
  computeScopeUnion,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  SseError,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  UnsupportedProtocolVersionError,
  type AuthProvider,
  type OAuthClientProvider,
  type VersionNegotiationMode,
  type VersionNegotiationOptions,
} from "@modelcontextprotocol/client";
import { shouldSendMcpRequestMeta } from "./request-meta-policy.js";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type {
  Logger,
  McpCallToolOptions,
  McpCallToolRequest,
  McpConnectionSnapshot,
  McpConnectOptions,
  McpContentBlock,
  McpElicitationPort,
  McpElicitationTrace,
  McpListResourcesRequest,
  McpListResourcesResult,
  McpListResourceTemplatesResult,
  McpNotificationPort,
  McpOAuthConfig,
  McpPort,
  McpReadResourceRequest,
  McpReadResourceResult,
  McpResourceSubscriptionRequest,
  McpServerConfig,
  McpServerStatus,
  McpServerToolSnapshot,
  McpToolCallResult,
  McpToolDescriptor,
  McpWaitForServerOptions,
  OfficialMcpAuthFailureReason,
  OfficialMcpAuthHeadersPort,
  OfficialMcpTrustedOriginRegistry,
} from "@spark/contracts";
import {
  mcpConfigKey,
  McpResourceSubscribeUnsupportedError,
  SPARK_MCP_SERVER_REQUEST_ID_META_KEY,
} from "@spark/contracts";
import {
  OFFICIAL_MCP_AUTH_META_KEY,
  SPARK_OFFICIAL_MCP_AUTH_TYPE,
  type McpServerFailureKind,
  type OfficialMcpAuthFailureKind,
} from "@spark/shared";
import { buildMcpAppsClientCapabilities } from "@spark/shared/mcp-apps";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  createSharedSparkCredentialStore,
  type SharedSparkCredentialStore,
} from "../auth/shared-credentials.js";
import { normalizeMcpToolDescriptor } from "./descriptor.js";
import {
  buildMcpStdioEnv,
  createMcpTransportFetch,
  type NetworkEgressEnvPolicy,
} from "./network.js";
import {
  applyMcpNodeFallbackEnv,
  type McpNodeFallback,
  type McpNodeFallbackProvider,
} from "./node-fallback.js";
import { loadCredentialPair } from "./oauth-credentials.js";
import {
  classifyInteractiveAuthorizationTrigger,
  type InteractiveAuthorizationTrigger,
} from "./oauth-errors.js";
import {
  MCP_OAUTH_AUTHORIZATION_TRANSACTION_TTL_MS,
  runMcpInteractiveAuthorization,
  type McpInteractiveAuthorizationOutcome,
} from "./oauth-interactive.js";
import { createMcpOAuthTokenProvider } from "./oauth-provider.js";
import {
  createCredentialKeyPrefix,
  type McpOAuthAuthorizationContext,
  type McpOAuthRuntimeOptions,
} from "./oauth.js";
import {
  createOfficialMcpAuthFetch,
  OfficialMcpAuthError,
  type OfficialMcpServerResponseInfo,
} from "./official-auth.js";
import {
  createMcpConnectionPool,
  type McpConnectionContext,
  type McpConnectionPool,
} from "./pool.js";
import { terminateMcpStdioProcessTree } from "./process-tree.js";
import { McpResourceSubscriptionRegistry } from "./resource-subscriptions.js";
import { ProcessTreeStdioClientTransport } from "./stdio-transport.js";
import type { McpTelemetryTracker } from "./telemetry.js";
import {
  classifyTransportError,
  countNetworkFailures,
  isRetryableCallError,
} from "./transport-errors.js";
import {
  createMcpDeadline,
  McpTimeoutError,
  remainingMcpDeadlineMs,
  waitWithinMcpDeadline,
  withTimeout,
  type McpDeadline,
} from "./timeout.js";

const MCP_RECOVERY_ATTEMPTS = 5;
const MCP_RECOVERY_INITIAL_DELAY_MS = 1_000;
/** Maximum automatic restarts of a built-in stdio server within a rolling window, preventing "exits right after start" loops.*/
const MCP_BUILTIN_RESTART_LIMIT = 5;
const MCP_BUILTIN_RESTART_WINDOW_MS = 10 * 60_000;
const DEFAULT_MCP_TIMEOUT_MS = 30_000;
/** Upper bound on waiting for reconnect before a tool-call retry; the actual wait is also limited by the call's remaining budget.*/
const MCP_RECONNECT_WAIT_MS = 30_000;
const MCP_TOOLS_REFRESH_ATTEMPTS = 3;
const MCP_TOOLS_REFRESH_INITIAL_DELAY_MS = 1_000;
// A liveness probe may only take a very short time: it sits on the settings page refresh's synchronous path, and a timeout means dead and triggers reconnect.
const MCP_PING_TIMEOUT_MS = 5_000;
const MAX_MCP_VERSION_PROBE_TIMEOUT_MS = 5_000;
const MCP_STDIO_STDERR_LOG_MAX_CHARS = 4_000;
const MCP_STDIO_ERROR_MESSAGE_MAX_CHARS = 512;
/**
 * Cap on buffered span -> request id entries. Normally each is claimed at the end of the same tool call;
 * only unclaimed ones remain (such as requests during connect), and a few dozen is enough, purely to prevent unbounded growth in long sessions.
 */
const MAX_TRACKED_SERVER_REQUEST_IDS = 64;

export interface CreateMcpAdapterOptions {
  clientName?: string;
  clientVersion?: string;
  connectionContext?: McpConnectionContext;
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  telemetry?: McpTelemetryTracker;
  mcpOAuth?: McpOAuthRuntimeOptions;
  network?: NetworkEgressEnvPolicy;
  /**
   * Desktop Electron Node fallback: when injected by the host and node/npm/npx for stdio MCP is missing from the user's PATH,
   * fall back to Electron and the bundled npm (docs/design/v2/mcp-node-fallback.md). Unchanged env by default.
   */
  nodeFallback?: McpNodeFallbackProvider;
  /**
   * Official Server MCP auth dependency. Missing trustedOrigins still fails closed; authHeadersPort
   * may be omitted, in which case requests degrade to anonymous and the server makes the authoritative call.
   */
  officialMcpAuth?: {
    authHeadersPort?: OfficialMcpAuthHeadersPort;
    trustedOrigins: OfficialMcpTrustedOriginRegistry;
    /**
     * Current Spark API origin. The stdio form has no \`url\` to verify, so targetOrigin can only come from the host;
     * this keeps the plugin from pointing identity headers at another origin.
     * It must resolve to the same origin as trustedOrigins' \`resolveSparkApiOrigin\`, otherwise the two sides' decisions diverge.
     */
    resolveSparkApiOrigin?: () => string;
    workspaceIdentity?: string;
  };
  workingDirectory?: string;
  /**
   * The key of the workspace the session belongs to; official MCP authorization header requests use it as the identity sent to the Host. A managed worktree session =
   * the project, not the workingDirectory (docs/git/worktree.md section 9.3).
   */
  workspaceKey?: string;
  /** The elicitation capability is announced to the server only with this port; without it the server's elicitation/create gets method not found.*/
  elicitation?: McpElicitationPort;
  /** The outlet for server -> client notifications (resource updates / list changes / tool list changes / logs); by default only debug is logged.*/
  notifications?: McpNotificationPort;
}

type McpClient = Client;
type McpTransport = StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport;
type AuthorizationCodeOAuthConfig = Extract<McpOAuthConfig, { type: "authorization_code" }>;

/**
 * The identity header payload of a stdio official MCP, delivered with every outbound protocol message's \`_meta\`.
 *
 * Delivered on failure too (\`ok: false\` + an enumerated reason); a stdio plugin that cannot get headers never calls the official endpoint. On the HTTP path
 * the adapter issues an identity-less tools/call so the Spark server returns the authoritative structured error. Handing the reason to the stdio
 * plugin is what lets it present "not logged in" and "no Coding Plan
 * subscription" faithfully to the user, instead of silently degrading into one inexplicable failure.
 */
type OfficialMcpAuthMetaPayload =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; reason: OfficialMcpAuthFailureReason };

/** The subscribed server -> client notification method names (MCP spec).*/
export const MCP_NOTIFICATION_TOOLS_LIST_CHANGED = "notifications/tools/list_changed";
export const MCP_NOTIFICATION_RESOURCES_UPDATED = "notifications/resources/updated";
export const MCP_NOTIFICATION_RESOURCES_LIST_CHANGED = "notifications/resources/list_changed";
export const MCP_NOTIFICATION_MESSAGE = "notifications/message";

interface McpServerRecord {
  client?: McpClient;
  abortController?: AbortController;
  connecting?: Promise<McpServerStatus>;
  config: McpServerConfig;
  status: McpServerStatus;
  tools: McpToolDescriptor[];
  /** Set after tools/list_changed is received and kept until the background refresh succeeds; failures are retried finitely by this task, and a later notification triggers again after exhaustion.*/
  toolsStale?: boolean;
  /** Single-flight for the background tools/list refresh; only one per record at a time.*/
  toolsRefresh?: Promise<void>;
  /** Set only after a successful tools/list; unset means "the list was never fetched", not an empty list.*/
  toolsVersion?: number;
  transport?: McpTransport;
  /** The remote subscriptions this client has confirmed and same-URI serial tasks; subscription intent lives only in the registry.*/
  resourceSubscriptions?: Map<string, { subscribed: boolean | undefined; task?: Promise<boolean> }>;
}

/**
 * Why a new connection exists. The default is first connect or explicit reconnect, where interactive authorization is allowed;
 * recovering: the remote side dropped unexpectedly or the built-in stdio process exited unexpectedly; the catalog is kept, retries are finite and in the background, no interactive authorization prompt;
 * oauthTrigger: a tool call hit an authorization error; do interactive authorization first (step-up merges scopes), keeping the catalog.
 */
interface StartConnectionMode {
  recovering?: boolean;
  oauthTrigger?: InteractiveAuthorizationTrigger;
  /**
   * Records that kept their catalog (ended before authorization finished, or a builtin-source server past the restart cap) get one execution-admission reconnect:
   * the catalog is kept and tools never leave the model's view.
   */
  retainTools?: boolean;
}

/** resources/list items: only standard fields (including _meta) pass through; the SDK's extra runtime fields are dropped.*/
function pickResourceDescriptor(
  resource: unknown,
  includeUri = true,
): {
  uri?: string;
  name?: string;
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
} {
  const item = isRecord(resource) ? resource : {};
  return {
    ...(includeUri ? { uri: typeof item.uri === "string" ? item.uri : "" } : {}),
    ...(typeof item.name === "string" ? { name: item.name } : {}),
    ...(typeof item.title === "string" ? { title: item.title } : {}),
    ...(typeof item.description === "string" ? { description: item.description } : {}),
    ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
    ...(isRecord(item._meta) ? { _meta: item._meta } : {}),
  };
}

export function createMcpAdapter(options: CreateMcpAdapterOptions = {}): McpPort {
  return new NodeMcpAdapter(options);
}

export function createMcpAdapterConnectionPool(
  options: CreateMcpAdapterOptions = {},
): McpConnectionPool {
  return createMcpConnectionPool({
    logger: options.logger,
    telemetry: options.telemetry,
    createAdapter: ({ connectionContext, workingDirectory, workspaceKey }) =>
      createMcpAdapter({
        ...options,
        connectionContext,
        workingDirectory: workingDirectory ?? options.workingDirectory,
        ...(workspaceKey ? { workspaceKey } : {}),
      }),
  });
}

export {
  createMcpConnectionPool,
  type McpConnectionPool,
  type McpConnectionPoolOptions,
} from "./pool.js";
export {
  createMcpNodeFallbackProvider,
  type CreateMcpNodeFallbackProviderOptions,
  type McpNodeFallback,
  type McpNodeFallbackProvider,
} from "./node-fallback.js";
export {
  createMcpTelemetryTracker,
  resolvePluginName,
  type McpTelemetryTracker,
  type McpTrackedProcess,
} from "./telemetry.js";
export {
  createInMemoryMcpToolCatalog,
  type InMemoryMcpToolCatalogOptions,
} from "./tool-catalog-cache.js";

/** Elicitation mode whitelist (MCP form and compatibility aliases).*/
const SUPPORTED_ELICITATION_MODES = new Set(["form", "openai/form", "openaiForm"]);
function isSupportedElicitationMode(mode: unknown): boolean {
  return mode === undefined || (typeof mode === "string" && SUPPORTED_ELICITATION_MODES.has(mode));
}

class NodeMcpAdapter implements McpPort {
  private readonly adapterInstanceId = randomUUID();
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly connectionContext?: McpConnectionContext;
  private readonly env?: NodeJS.ProcessEnv;
  private readonly logger?: Logger;
  private readonly mcpOAuth?: McpOAuthRuntimeOptions;
  private readonly network?: NetworkEgressEnvPolicy;
  private readonly nodeFallback?: McpNodeFallbackProvider;
  private readonly officialMcpAuth?: CreateMcpAdapterOptions["officialMcpAuth"];
  private readonly telemetry?: McpTelemetryTracker;
  private readonly connectionGenerations = new Map<string, number>();
  private credentialStore?: SharedSparkCredentialStore;
  /**
   * Staging slot for the official auth failure classification. It cannot be read from the error object: the SDK's version
   * negotiation re-wraps OfficialMcpAuthError into a plain Error, so instanceof stops working;
   * reverse-parsing the error text is not allowed either. So it is written at the throw site, and failConnection clears it right after reading.
   */
  private readonly lastOfficialAuthKind = new Map<string, OfficialMcpAuthFailureKind>();
  /**
   * span -> server request id. Only the official MCP writes it (the only place that can see response headers is the auth fetch
   * wrapper), so in-band failures (HTTP 200 + \`isError\`) can carry the id back into the tool result.
   *
   * Keyed by span instead of traceId: a traceId spans the whole top-level session, and multiple calls of the same session
   * share it, so correlations would cross; a span is the granularity of one tool call.
   *
   * Bounded and deleted on read: when no matching span exists (as with initialize / tools/list, which have no \`_meta\`)
   * let the entry be evicted naturally, never fall back to "take the most recent", which would paste the previous call's id onto this call's failure.
   */
  private readonly serverRequestIdBySpan = new Map<string, string>();
  private readonly connectionDiagnosticByServer = new Map<
    string,
    Pick<McpServerStatus, "failureKind" | "serverRequestId">
  >();
  private readonly records = new Map<string, McpServerRecord>();
  /** The built-in stdio server's most recent automatic restart time; cleared for non-recovery connections.*/
  private readonly builtinRestarts = new Map<string, number[]>();
  /** waitForServer's authorization boundary waiter: woken by onAuthorizationRequired when a start turns into OAuth pending.*/
  private readonly authorizationWaiters = new Map<string, Set<() => void>>();
  private readonly workingDirectory?: string;
  private readonly workspaceKey?: string;
  private readonly elicitation?: McpElicitationPort;
  private readonly notifications?: McpNotificationPort;
  /** Resource subscription registry serverName -> uri -> subscriberKey; the single owner, with counting at the connection layer.*/
  private readonly resourceSubscriptions = new McpResourceSubscriptionRegistry();
  /** Cumulative tools/list_changed count; the runtime uses it to decide whether re-registration is needed.*/
  /** Incremented every time a server's tool list is successfully replaced, serving as McpServerToolSnapshot.toolsVersion.*/
  private toolsVersionCounter = 0;
  private readonly snapshotListeners = new Set<() => void>();
  private snapshotNotificationPending = false;
  /** A call error arriving late after close() must not start a reconnect.*/
  private closed = false;

  onSnapshotChanged(listener: () => void): () => void {
    this.snapshotListeners.add(listener);
    return () => {
      this.snapshotListeners.delete(listener);
    };
  }

  private notifySnapshot(): void {
    if (this.snapshotNotificationPending) return;
    this.snapshotNotificationPending = true;
    queueMicrotask(() => {
      this.snapshotNotificationPending = false;
      for (const listener of this.snapshotListeners) {
        // Before the fix, one listener throwing became an uncaught exception in a microtask (the CLI exits on fatal errors),
        // and later listeners never got notified. The dispatch boundary isolates each subscriber; errors are logged as error.
        try {
          listener();
        } catch (error) {
          this.logger?.error(
            "MCP snapshot listener failed",
            error instanceof Error ? error : new Error(String(error)),
            { event: "mcp.snapshot.listener_failed" },
          );
        }
      }
    });
  }

  /** Each server's currently executing tool-call trace; elicitation is attributed to the session / tool row through it.*/
  private readonly activeCallTraces = new Map<string, McpElicitationTrace>();

  constructor(options: CreateMcpAdapterOptions) {
    this.clientName = options.clientName ?? "spark";
    this.clientVersion = options.clientVersion ?? "0.0.0";
    this.connectionContext = options.connectionContext;
    this.env = options.env;
    this.logger = options.logger?.child({
      ...this.connectionContext,
      module: "adapters.mcp",
    });
    this.mcpOAuth = options.mcpOAuth;
    this.network = options.network;
    this.nodeFallback = options.nodeFallback;
    this.officialMcpAuth = options.officialMcpAuth;
    this.telemetry = options.telemetry;
    this.workingDirectory = options.workingDirectory;
    this.workspaceKey = options.workspaceKey;
    this.elicitation = options.elicitation;
    this.notifications = options.notifications;
  }

  async connectConfiguredServers(
    servers: Record<string, McpServerConfig>,
    options: McpConnectOptions = {},
  ): Promise<McpConnectionSnapshot> {
    const startedAt = Date.now();
    const serverNames = Object.keys(servers);
    this.logger?.info("MCP configured servers connection started", {
      event: "mcp.configured_servers.connect.started",
      serverCount: serverNames.length,
      serverNames,
      status: "started",
    });
    const configuredNames = new Set(Object.keys(servers));
    // Old records are withdrawn synchronously and all new records registered first; new config must not read or cache the old catalog.
    const disconnecting = Array.from(this.records.keys())
      .filter((name) => !configuredNames.has(name))
      .map((name) => this.disconnectServer(name));
    const connecting = Object.entries(servers).map(([name, config]) =>
      this.connectServer(name, config, options),
    );
    await Promise.all([...disconnecting, ...connecting]);

    const statuses = await this.status();
    const tools = await this.listTools();
    const statusCounts = Object.values(statuses).reduce<Record<string, number>>(
      (counts, status) => {
        counts[status.status] = (counts[status.status] ?? 0) + 1;
        return counts;
      },
      {},
    );
    this.logger?.info("MCP configured servers connection completed", {
      durationMs: Date.now() - startedAt,
      event: "mcp.configured_servers.connect.completed",
      serverCount: serverNames.length,
      status: "completed",
      statusCounts,
      toolCount: tools.length,
    });
    return {
      statuses,
      tools,
    };
  }

  async connectServer(
    name: string,
    config: McpServerConfig,
    options: McpConnectOptions = {},
  ): Promise<McpServerStatus> {
    const existing = this.records.get(name);
    // Identical config only reuses the current record; a record left after an explicit disconnect no longer represents this config and needs a fresh connection.
    if (
      existing &&
      existing.status.status !== "disconnected" &&
      mcpConfigKey(existing.config) === mcpConfigKey(config)
    ) {
      return options.revalidate
        ? this.revalidateConnection(name, existing, options)
        : this.waitForSharedConnection(name, existing, options);
    }
    return this.startConnection(name, config, options);
  }

  private async startConnection(
    name: string,
    config: McpServerConfig,
    options: McpConnectOptions,
    mode: StartConnectionMode = {},
  ): Promise<McpServerStatus> {
    const { recovering = false, oauthTrigger, retainTools = false } = mode;
    // Fix reason: while close() waited for the old connection to close, new records could still be registered; close then cleared the records,
    // and the new connection threw TypeError on completion because it could not read its record. After close, no connection starts and no record is registered.
    if (this.closed) return this.createStatus(config, "disconnected");
    // Recovery, call-time authorization, and reconnects after authorization failure all keep the announced catalog, so tools are not misjudged as gone while pending.
    const keepTools = recovering || oauthTrigger !== undefined || retainTools;
    // Config changes, explicit reconnects, and other non-recovery connections restart the count.
    if (!recovering) this.builtinRestarts.delete(name);
    const startedAt = Date.now();
    const timeoutMs = config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
    const generation = this.nextConnectionGeneration(name);
    this.lastOfficialAuthKind.delete(name);
    this.connectionDiagnosticByServer.delete(name);
    this.logger?.info("MCP server connection started", {
      event: "mcp.server.connect.started",
      mcpServerName: name,
      status: "started",
      timeoutMs,
      transport: config.type,
    });
    const previous = this.records.get(name);

    if (config.enabled === false) {
      const status = this.createStatus(config, "disabled");
      this.records.set(name, { config, status, tools: [] });
      this.notifySnapshot();
      await this.closeRecord(name, previous);
      this.logger?.info("MCP server connection skipped", {
        durationMs: Date.now() - startedAt,
        event: "mcp.server.connect.skipped",
        mcpServerName: name,
        status: "completed",
        transport: config.type,
      });
      return status;
    }

    const abortController = new AbortController();
    const connectingStatus = this.createStatus(config, "connecting");
    const record: McpServerRecord = {
      abortController,
      config,
      status: keepTools
        ? this.createStatus(config, "connecting", { toolCount: previous?.tools.length })
        : connectingStatus,
      tools: keepTools ? (previous?.tools ?? []) : [],
      toolsVersion: keepTools ? previous?.toolsVersion : undefined,
    };
    // Fix reason: it used to await the old connection's close before registering the new record; in that gap waitForServer could only see the old
    // connected/failed record and reported "ended" immediately. Now a new connecting record is registered synchronously before the old record object is closed.
    this.records.set(name, record);
    this.notifySnapshot();
    const connecting = (async () => {
      if (previous) await this.closeRecord(name, previous);
      let status = record.status;
      const attempts = recovering ? MCP_RECOVERY_ATTEMPTS : 1;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (attempt > 0)
          await waitForMcpRetry(
            MCP_RECOVERY_INITIAL_DELAY_MS * 2 ** (attempt - 1),
            abortController.signal,
          );
        if (abortController.signal.aborted || !this.isCurrentConnection(name, generation))
          return this.records.get(name)?.status ?? record.status;
        status = await this.openServerConnection({
          config,
          generation,
          name,
          interactive: !recovering,
          oauthAuthorizationTimeoutMs: options.oauthAuthorizationTimeoutMs,
          ...(attempt === 0 && oauthTrigger ? { oauthTrigger } : {}),
          abortController,
          timeoutMs,
          workingDirectory: options.workingDirectory ?? this.workingDirectory,
        });
        // End recovery when authorization is needed: interactive authorization is not prompted during recovery, and retries would not succeed.
        if (
          status.status === "connected" ||
          status.status === "disabled" ||
          status.status === "untrusted" ||
          status.failureKind === "official_origin_untrusted" ||
          status.failureKind === "oauth_authorization_failed"
        )
          break;
      }
      return status;
    })()
      .catch((error) => {
        if (abortController.signal.aborted || !this.isCurrentConnection(name, generation))
          return this.records.get(name)?.status ?? record.status;
        return this.failConnection({ name, config, generation, startedAt, error });
      })
      .then((status) => {
        // The end of the connection task is the only committer of failure; before the fix failConnection also committed, and subscribers got the terminal state twice.
        if (this.isCurrentConnection(name, generation) && record.status.status !== "connected") {
          this.commitUnavailable(name, record, status);
        }
        return this.records.get(name)?.status ?? status;
      });
    record.connecting = connecting;
    // In the past \`oauthAuthorizationTimeoutMs\` (the session's 15 seconds) was treated as the OAuth transaction's lifetime,
    // and after 15 seconds the callback listener was closed along with it, leaving no time for a real person to finish authorizing in the browser (field evidence:
    // one successful authorization took about 74 seconds). Now it is only THIS caller's wait budget: on timeout it returns the
    // snapshot of that moment (with the authorization URL), while the background connection and the 300-second authorization transaction stay alive.
    return await this.waitForSharedConnection(name, record, options);
  }

  private async revalidateConnection(
    name: string,
    record: McpServerRecord,
    options: McpConnectOptions,
  ): Promise<McpServerStatus> {
    const state = record.status.status;
    // An in-flight connect/recover/authorize only reports the current state; repeated refreshes cannot replace the existing task.
    if (state === "connecting" || state === "disabled" || state === "untrusted") {
      return record.status;
    }
    if (state === "connected") {
      // Probing has no side effects; a caller cancel only ends its own wait, and the probe result is still handled by the invalidation entry.
      const alive = await withTimeout(
        this.pingServer(name),
        undefined,
        "MCP server revalidation cancelled",
        options.signal,
      ).catch(() => undefined);
      if (alive !== false) return this.records.get(name)?.status ?? record.status;
    }
    const current = this.records.get(name);
    // A remote probe failure has already been swapped for a recovery record by the invalidation entry: report the current state, do not replace the recovery, and do not wait for it.
    if (current !== record) return current?.status ?? record.status;
    return this.startConnection(name, record.config, { ...options, revalidate: false });
  }

  async disconnectServer(name: string): Promise<McpServerStatus | undefined> {
    const record = this.records.get(name);
    if (!record) return undefined;

    this.nextConnectionGeneration(name);
    const status = this.createStatus(record.config, "disconnected");
    this.records.set(name, {
      config: record.config,
      status,
      tools: [],
    });
    this.notifySnapshot();
    // Close only operates on the old record object; a late completion must not overwrite a connection established later.
    await this.closeRecord(name, record);
    return status;
  }

  async status(): Promise<Record<string, McpServerStatus>> {
    return Object.fromEntries(
      Object.entries(this.getToolSnapshot()).map(([name, record]) => [name, record.status]),
    );
  }

  // When an HTTP/SSE MCP service is stopped, no onclose is dispatched (there is no standing stream to break), so the record would sit at
  // connected for a long time; the settings page refresh would read this silently-dead old snapshot, looking as if the refresh button did nothing.
  // ping is a base MCP protocol method; it makes transport liveness explicit.
  async pingServer(name: string, options: { timeoutMs?: number } = {}): Promise<boolean> {
    const record = this.records.get(name);
    if (!record?.client || record.status.status !== "connected") {
      return false;
    }
    const timeoutMs = Math.min(
      options.timeoutMs ?? MCP_PING_TIMEOUT_MS,
      record.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS,
    );
    const generation = this.connectionGenerations.get(name) ?? 0;
    try {
      await record.client.ping({ timeout: timeoutMs });
      return true;
    } catch (error) {
      // A JSON-RPC error from the server (for example ping not implemented) proves the connection itself is alive; do not tear it down over that.
      if (isPeerAnsweredError(error)) {
        return true;
      }
      // Probe failure and transport disconnect share the invalidation entry: remote keeps the pending catalog and enters recovery; stdio enters failed.
      // Before the fix, stdio only changed state to disconnected: it neither closed the still-running process nor published a terminal state.
      const { client, transport } = record;
      if (this.invalidateConnection(name, generation, client) && record.config.type === "stdio")
        void this.closeClientAndTransport(name, client, transport);
      this.logger?.warn("MCP server ping failed", {
        ...this.connectionContext,
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.server.ping.failed",
        mcpServerName: name,
        status: "failed",
        transport: record.config.type,
      });
      return false;
    }
  }

  async listTools(): Promise<McpToolDescriptor[]> {
    // Read only the current snapshot: dirtied servers are advanced by the background refresh; callers must not be held back by refresh backoff.
    return Object.values(this.getToolSnapshot()).flatMap((record) => record.tools ?? []);
  }

  getToolSnapshot(): Record<string, McpServerToolSnapshot> {
    const snapshot: Record<string, McpServerToolSnapshot> = {};
    for (const [name, record] of this.records) {
      // Read memory only, no I/O: dirtied servers are refreshed by the list_changed notification; this call still returns the old list.
      // Snapshots of unavailable records that kept their catalog (see retainsCatalog) are output as usual.
      const retainsTools =
        ["connected", "connecting"].includes(record.status.status) ||
        retainsCatalog(record.config, record.status);
      snapshot[name] = {
        status: { ...record.status },
        ...(record.toolsVersion === undefined || !retainsTools
          ? {}
          : { tools: [...record.tools], toolsVersion: String(record.toolsVersion) }),
      };
    }
    return snapshot;
  }

  async waitForServer(
    name: string,
    options: McpWaitForServerOptions,
  ): Promise<{ timedOut: boolean }> {
    options.signal?.throwIfAborted();
    // Fix reason: opening an MCP App also passes reconnect, which used to walk the authorization-failure reconnect and start interactive authorization; authorization now hangs only on execution admission.
    const connecting = options.reconnect
      ? (this.connectionTask(name) ??
        (options.reauthorize ? this.reconnectAfterAuthorizationFailure(name) : undefined))
      : this.records.get(name)?.connecting;
    const record = this.records.get(name);
    if (!connecting || record?.status.authorization) return { timedOut: false };
    const authorization = this.watchAuthorizationLink(name);
    try {
      // Reuse the same start Promise; success, failure, or turning into authorization pending all mean "this wait is over", and callers read the result from the snapshot.
      await withTimeout(
        Promise.race([
          connecting.then(
            () => undefined,
            () => undefined,
          ),
          authorization.published,
        ]),
        options.timeoutMs,
        `MCP server ${name} startup wait timed out after ${options.timeoutMs}ms`,
        options.signal,
      );
      return { timedOut: false };
    } catch (error) {
      if (error instanceof McpTimeoutError) return { timedOut: true };
      throw error;
    } finally {
      authorization.dispose();
    }
  }

  /** End the wait when the authorization link is published; only registers a waiter, never cancels the authorization or the shared connection.*/
  private watchAuthorizationLink(name: string): { published: Promise<void>; dispose(): void } {
    const published = Promise.withResolvers<void>();
    const waiters = this.authorizationWaiters.get(name) ?? new Set<() => void>();
    this.authorizationWaiters.set(name, waiters);
    waiters.add(published.resolve);
    return {
      published: published.promise,
      dispose: () => {
        waiters.delete(published.resolve);
        if (waiters.size === 0 && this.authorizationWaiters.get(name) === waiters) {
          this.authorizationWaiters.delete(name);
        }
      },
    };
  }

  /**
   * Records that ended before authorization finished (expired, failed) keep their catalog; at execution admission they reconnect once as a normal connection, single-flight via record.connecting.
   * Before the fix this state had no reconnect entry at all, and the server stayed at needs-auth forever. If authorization completed elsewhere meanwhile, connect directly with the latest credentials;
   * if authorization is still needed, start interactive authorization, and waiters end as soon as the link is published. Triggered only at execution admission (reauthorize); opening an MCP App does not trigger it.
   */
  private reconnectAfterAuthorizationFailure(name: string): Promise<McpServerStatus> | undefined {
    const record = this.records.get(name);
    if (
      !record ||
      record.connecting ||
      record.status.failureKind !== "oauth_authorization_failed" ||
      record.toolsVersion === undefined
    )
      return undefined;
    return this.startConnection(name, record.config, {}, { retainTools: true });
  }

  private refreshTools(name: string): Promise<void> {
    const record = this.records.get(name);
    if (!record) return Promise.resolve();
    if (!record.toolsStale || record.status.status !== "connected") return Promise.resolve();
    record.toolsRefresh ??= Promise.resolve().then(() => this.runToolsRefresh(name, record));
    return record.toolsRefresh;
  }

  private async runToolsRefresh(name: string, record: McpServerRecord): Promise<void> {
    // A list_changed arriving during a refresh re-marks dirty and the loop pulls another round, so the last notification is never lost.
    // The dirty loop's exit and the cleanup of the task slot must be synchronous, or a notification arriving just before the Promise finally would be lost.
    try {
      let failures = 0;
      while (record.toolsStale) {
        const client = record.client;
        if (!client || this.records.get(name) !== record || record.status.status !== "connected") {
          return;
        }
        record.toolsStale = false;
        const timeoutMs = record.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
        try {
          const listed = await withTimeout(
            client.listTools(),
            timeoutMs,
            `MCP server ${name} tool listing timed out after ${timeoutMs}ms`,
          );
          const tools = listed.tools.map((tool) =>
            normalizeMcpToolDescriptor(
              name,
              tool,
              record.config.timeoutMs,
              record.config.type === "http" &&
                record.config.auth?.type === SPARK_OFFICIAL_MCP_AUTH_TYPE,
              record.config.alwaysLoad,
            ),
          );
          if (!this.commitConnected(name, record, client, tools, record.status)) return;
          failures = 0;
          this.logger?.info("MCP tool list refreshed after list_changed", {
            event: "mcp.tools.refreshed",
            mcpServerName: name,
            toolCount: record.tools.length,
          });
        } catch (error) {
          // Keeping only dirty would lose one-shot notifications forever; the connection owner retries finitely, and reading the snapshot stays a pure read.
          record.toolsStale = true;
          this.logger?.warn("MCP tool list refresh failed", {
            event: "mcp.tools.refresh_failed",
            mcpServerName: name,
            error: error instanceof Error ? error.message : String(error),
          });
          if (
            ++failures >= MCP_TOOLS_REFRESH_ATTEMPTS ||
            this.records.get(name) !== record ||
            record.abortController?.signal.aborted
          )
            return;
          try {
            await waitForMcpRetry(
              MCP_TOOLS_REFRESH_INITIAL_DELAY_MS * 2 ** (failures - 1),
              record.abortController?.signal,
            );
          } catch {
            return;
          } // After the connection closes or the generation changes, the retry task is canceled with its owner.
        }
      }
    } finally {
      record.toolsRefresh = undefined;
    }
  }

  /** \`resources/list\`, with the pagination cursor passed through.*/
  async listResources(
    request: McpListResourcesRequest,
    options: McpCallToolOptions = {},
  ): Promise<McpListResourcesResult> {
    const { record, deadline, timeoutMessage } = await this.resolveForResourceRequest(
      request.serverName,
      "resources/list",
      options,
    );
    const result = await record.client.listResources(
      request.cursor ? { cursor: request.cursor } : {},
      { signal: options.signal, timeout: remainingMcpDeadlineMs(deadline, timeoutMessage) },
    );
    return {
      resources: (result.resources ?? []).map((resource) => {
        const { uri, ...rest } = pickResourceDescriptor(resource);
        return { uri: uri ?? "", ...rest };
      }),
      ...(typeof result.nextCursor === "string" ? { nextCursor: result.nextCursor } : {}),
    };
  }

  async listResourceTemplates(
    request: McpListResourcesRequest,
    options: McpCallToolOptions = {},
  ): Promise<McpListResourceTemplatesResult> {
    const { record, deadline, timeoutMessage } = await this.resolveForResourceRequest(
      request.serverName,
      "resources/templates/list",
      options,
    );
    const result = await record.client.listResourceTemplates(
      request.cursor ? { cursor: request.cursor } : {},
      { signal: options.signal, timeout: remainingMcpDeadlineMs(deadline, timeoutMessage) },
    );
    return {
      resourceTemplates: (result.resourceTemplates ?? []).map((template) => {
        const item = template as Record<string, unknown>;
        return {
          uriTemplate: typeof item.uriTemplate === "string" ? item.uriTemplate : "",
          ...pickResourceDescriptor(item, false),
        };
      }),
      ...(typeof result.nextCursor === "string" ? { nextCursor: result.nextCursor } : {}),
    };
  }

  /**
   * Subscriptions counted by (serverName, uri). When one connection is shared by multiple sessions, the server gets only one subscription;
   * a server that did not declare the resources.subscribe capability -> McpResourceSubscribeUnsupportedError.
   */
  async subscribeResource(
    request: McpResourceSubscriptionRequest,
    options: McpCallToolOptions = {},
  ): Promise<void> {
    options.signal?.throwIfAborted();
    const registration = this.resourceSubscriptions.begin(
      request.serverName,
      request.uri,
      request.subscriberKey,
    );
    try {
      const { record, deadline, timeoutMessage } = await this.resolveForResourceRequest(
        request.serverName,
        "resources/subscribe",
        options,
      );
      if (!record.client.getServerCapabilities()?.resources?.subscribe) {
        throw new McpResourceSubscribeUnsupportedError(request.serverName);
      }
      await waitWithinMcpDeadline(
        this.syncResourceSubscription(request.serverName, record, request.uri),
        deadline,
        timeoutMessage,
        options.signal,
      );
      options.signal?.throwIfAborted();
      registration.commit();
    } catch (error) {
      // A single cancel must not delete a same-key registration that succeeded or is still pending; the remote side effect converges only at zero.
      if (registration.release()) {
        void this.unsubscribeOnServer(request.serverName, request.uri, {});
      }
      throw error;
    }
    this.logger?.info("MCP resource subscribed", {
      event: "mcp.resource.subscribe",
      mcpServerName: request.serverName,
      uri: request.uri,
      status: "completed",
    });
  }

  async unsubscribeResource(
    request: McpResourceSubscriptionRequest,
    options: McpCallToolOptions = {},
  ): Promise<void> {
    const removed = this.resourceSubscriptions.remove(
      request.serverName,
      request.uri,
      request.subscriberKey,
    );
    if (!removed?.last) return;
    await this.unsubscribeOnServer(request.serverName, request.uri, options);
  }

  async unsubscribeResourcesBySubscriber(subscriberKeyPrefix: string): Promise<number> {
    const released = this.resourceSubscriptions.removeByPrefix(subscriberKeyPrefix);
    for (const { serverName, uri } of released) {
      await this.unsubscribeOnServer(serverName, uri, {});
    }
    return released.length;
  }

  /** Registry snapshot (tests / diagnostics): serverName -> uri -> subscriber count.*/
  resourceSubscriptionCounts(): Record<string, Record<string, number>> {
    return this.resourceSubscriptions.counts();
  }

  private async unsubscribeOnServer(
    serverName: string,
    uri: string,
    options: McpCallToolOptions,
  ): Promise<void> {
    const record = this.records.get(serverName);
    if (!record?.client || record.status.status !== "connected") return;
    try {
      const sent = await waitWithinMcpDeadline(
        this.syncResourceSubscription(serverName, record, uri),
        createMcpDeadline(options.timeoutMs ?? record.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS),
        `MCP resources/unsubscribe ${serverName} timed out`,
        options.signal,
      );
      // No RPC is sent when the remote side never had a subscription; before the fix this case still logged "unsubscribe complete", which disagreed with the actual requests.
      if (!sent) return;
      this.logger?.info("MCP resource unsubscribed", {
        event: "mcp.resource.unsubscribe",
        mcpServerName: serverName,
        uri,
        status: "completed",
      });
    } catch (error) {
      // An unsubscribe failure is only logged: the registry is already clean, and extra notifications from the server are dropped for lack of subscribers.
      this.logger?.warn("MCP resource unsubscribe failed", {
        event: "mcp.resource.unsubscribe",
        mcpServerName: serverName,
        uri,
        error: error instanceof Error ? error.message : String(error),
        status: "failed",
      });
    }
  }

  /** Remote side effects of the same URI complete in order; the registry is read at send time. Returns whether this call actually sent a subscribe/unsubscribe request.*/
  private syncResourceSubscription(
    serverName: string,
    record: McpServerRecord,
    uri: string,
  ): Promise<boolean> {
    const client = record.client;
    const states = (record.resourceSubscriptions ??= new Map());
    const state: { subscribed: boolean | undefined; task?: Promise<boolean> } = states.get(uri) ?? {
      subscribed: false,
    };
    states.set(uri, state);
    // The previous request's error is handled by its caller or the recovery entry; later intents still need a chance to converge.
    const task = (state.task ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (
          this.records.get(serverName) !== record ||
          !client ||
          record.client !== client ||
          record.status.status !== "connected"
        )
          throw new SdkError(SdkErrorCode.ConnectionClosed, "Connection closed");
        record.abortController?.signal.throwIfAborted();
        const subscribed = this.resourceSubscriptions.subscribers(serverName, uri).length > 0;
        if (subscribed === state.subscribed) return false;
        const options = {
          signal: record.abortController?.signal,
          timeout: record.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS,
        };
        try {
          if (subscribed) await client.subscribeResource({ uri }, options);
          else await client.unsubscribeResource({ uri }, options);
          state.subscribed = subscribed;
          return true;
        } catch (error) {
          // When the server explicitly refuses, the remote state is unchanged; other failures do not prove the remote did not act, so the next request must reconfirm.
          // Before the fix, a refusal also marked the state unknown, which later sent one more meaningless unsubscribe.
          if (!isPeerAnsweredError(error)) state.subscribed = undefined;
          throw error;
        }
      })
      .finally(() => {
        if (state.task !== task) return;
        state.task = undefined;
        if (state.subscribed === false) states.delete(uri);
      });
    state.task = task;
    return task;
  }

  private async resolveForResourceRequest(
    serverName: string,
    operation: string,
    options: McpCallToolOptions,
  ): Promise<{
    record: McpServerRecord & { client: McpClient };
    deadline: McpDeadline;
    timeoutMessage: string;
  }> {
    const timeoutMs =
      options.timeoutMs ?? this.records.get(serverName)?.config.timeoutMs ?? DEFAULT_MCP_TIMEOUT_MS;
    const deadline = createMcpDeadline(timeoutMs);
    const timeoutMessage = `MCP ${operation} ${serverName} timed out after ${timeoutMs}ms`;
    const record = await this.resolveConnectedRecord(
      serverName,
      deadline,
      timeoutMessage,
      options.signal,
    );
    return { record, deadline, timeoutMessage };
  }

  /**
   * Server-initiated notifications. Subscription notifications carry the currently registered subscriberKey (the host splits by session with it);
   * tools/list_changed marks dirty and refreshes that server in the background; without a port the SDK drops it by default.
   */
  private installNotificationHandlers(client: McpClient, serverName: string): void {
    const setNotificationHandler = (client as unknown as { setNotificationHandler?: unknown })
      .setNotificationHandler;
    if (typeof setNotificationHandler !== "function") return;
    // SDK 2.x: the first argument is the notification method name (spec methods use the string directly), and the schema is an optional second argument.
    const typed = client as unknown as {
      setNotificationHandler(method: string, handler: (notification: unknown) => void): void;
    };
    typed.setNotificationHandler(MCP_NOTIFICATION_TOOLS_LIST_CHANGED, () => {
      const record = this.records.get(serverName);
      // Verify the source against the client identity: a late notification from a replaced old connection must not dirty the same-name new connection.
      if (!record || record.client !== client) return;
      record.toolsStale = true;
      // Each server refreshes independently in the background; the next normal request adopts it when reading the snapshot.
      void this.refreshTools(serverName);
      this.notifications?.onNotification({ kind: "toolListChanged", serverName });
    });
    typed.setNotificationHandler(MCP_NOTIFICATION_RESOURCES_UPDATED, (notification) => {
      const uri = (notification as { params?: { uri?: unknown } }).params?.uri;
      if (typeof uri !== "string") return;
      this.notifications?.onNotification({
        kind: "resourceUpdated",
        serverName,
        uri,
        subscribers: this.resourceSubscriptions.subscribers(serverName, uri),
      });
    });
    typed.setNotificationHandler(MCP_NOTIFICATION_RESOURCES_LIST_CHANGED, () => {
      this.notifications?.onNotification({
        kind: "resourceListChanged",
        serverName,
        subscribers: this.resourceSubscriptions.allSubscribers(serverName),
      });
    });
    typed.setNotificationHandler(MCP_NOTIFICATION_MESSAGE, (notification) => {
      const params = (notification as { params?: Record<string, unknown> }).params ?? {};
      this.notifications?.onNotification({
        kind: "loggingMessage",
        serverName,
        level: typeof params.level === "string" ? params.level : "info",
        ...(typeof params.logger === "string" ? { logger: params.logger } : {}),
        data: params.data,
      });
    });
  }

  async callTool(
    request: McpCallToolRequest,
    options: McpCallToolOptions = {},
  ): Promise<McpToolCallResult> {
    const timeoutMs =
      options.timeoutMs ??
      this.records.get(request.serverName)?.config.timeoutMs ??
      DEFAULT_MCP_TIMEOUT_MS;
    const deadline = createMcpDeadline(timeoutMs);
    const timeoutMessage = `MCP tool ${request.serverName}/${request.toolName} timed out after ${timeoutMs}ms`;
    if (options.appConnection) {
      // An MCP App can only execute on the connection it opened with: after a generation change, refuse, with no retry and no in-call authorization recovery.
      const snapshot = this.appConnectionSnapshot(request.serverName);
      const current = this.records.get(request.serverName);
      if (
        !snapshot ||
        snapshot.identity !== options.appConnection.identity ||
        snapshot.generation !== options.appConnection.generation ||
        !current?.client
      )
        throw new Error("MCP App connection changed");
      options.signal?.throwIfAborted();
      return await this.callToolOnClient(
        current.client,
        request,
        remainingMcpDeadlineMs(deadline, timeoutMessage),
        options.signal,
        options.onProgress,
      );
    }

    // Model calls bind the current client late: a new connection reconnected with the same config is directly usable, with no fixed connection identity.
    const record = await this.resolveConnectedRecord(
      request.serverName,
      deadline,
      timeoutMessage,
      options.signal,
    );
    // Only a 404 for a call that had a session assigned at start means the session expired; a stateless server's 404 is an ordinary error.
    const hadSessionId =
      record.transport instanceof StreamableHTTPClientTransport &&
      record.transport.sessionId !== undefined;
    try {
      return await this.callToolOnClient(
        record.client,
        request,
        remainingMcpDeadlineMs(deadline, timeoutMessage),
        options.signal,
        options.onProgress,
      );
    } catch (error) {
      const trigger =
        record.config.type !== "stdio" && resolveAuthorizationCodeOAuthConfig(record.config)
          ? classifyInteractiveAuthorizationTrigger(error)
          : undefined;
      if (!trigger && !isRetryableCallError(error, { type: record.config.type, hadSessionId }))
        throw error;
      const revived = await this.reconnectForRetry({
        name: request.serverName,
        record,
        toolName: request.toolName,
        deadline,
        timeoutMessage,
        options,
        ...(trigger ? { trigger } : {}),
      });
      if (!revived) throw error;
      return await this.callToolOnClient(
        revived.client,
        request,
        remainingMcpDeadlineMs(deadline, timeoutMessage),
        options.signal,
        options.onProgress,
      );
    }
  }

  /**
   * The single entry before a tool-call retry: when its own record is still the current record, start a reconnect first (authorization errors go through call-time authorization),
   * then wait for the current connection task within \`min(reconnect wait cap, remaining budget)\`. Before the fix, session expiry, not-sent, and authorization loss
   * each had its own recovery path and target check; now the only check is whether the connection still belongs to this call:
   * adapter not closed, same config key, connected, tool still present, and the lease holder allows it.
   */
  private async reconnectForRetry(input: {
    name: string;
    record: McpServerRecord & { client: McpClient };
    toolName: string;
    deadline: McpDeadline;
    timeoutMessage: string;
    options: McpCallToolOptions;
    trigger?: InteractiveAuthorizationTrigger;
  }): Promise<(McpServerRecord & { client: McpClient }) | undefined> {
    const { name, record, options } = input;
    if (this.closed) return undefined;
    if (this.records.get(name) === record && record.status.status === "connected") {
      if (input.trigger) {
        this.logger?.warn("MCP tool call requires OAuth authorization", {
          event: "mcp.oauth.tool_call.authorization_required",
          mcpServerName: name,
          oauthTriggerReason: input.trigger.reason,
          status: "started",
          toolName: input.toolName,
        });
        void this.startConnection(name, record.config, {}, { oauthTrigger: input.trigger });
      } else {
        // A server-returned connection close does not trigger onerror; this is where the current connection is invalidated.
        this.invalidateConnection(name, this.connectionGenerations.get(name) ?? 0, record.client);
      }
    }
    const pending = this.records.get(name);
    // Stop waiting once the authorization link is published: this call ends with the original error, core rewrites the result as needs-auth, and authorization continues in the background.
    if (pending?.connecting && !pending.status.authorization) {
      const capAt = Date.now() + MCP_RECONNECT_WAIT_MS;
      const authorization = this.watchAuthorizationLink(name);
      try {
        await waitWithinMcpDeadline(
          // Fix reason: call-time authorization waits for the user to act in the browser; before the fix this call waited out the full 30 s and ended as a tool timeout,
          // and the model never knew user authorization was needed. The wait ends as soon as the link is published.
          Promise.race([pending.connecting.then(() => undefined), authorization.published]),
          { ...input.deadline, expiresAt: Math.min(input.deadline.expiresAt, capAt) },
          input.timeoutMessage,
          options.signal,
        );
      } catch (error) {
        // Fix reason: when the reconnect wait cap expired first, the pre-fix code reported "tool timeout" and the model mistook it for the tool itself timing out; return the original error.
        // When the call's own budget expires first, it is still a tool timeout.
        if (!(error instanceof McpTimeoutError) || capAt >= input.deadline.expiresAt) throw error;
        return undefined;
      } finally {
        authorization.dispose();
      }
    }
    options.signal?.throwIfAborted();
    const current = this.records.get(name);
    if (
      this.closed ||
      !current?.client ||
      current.status.status !== "connected" ||
      mcpConfigKey(current.config) !== mcpConfigKey(record.config) ||
      !current.tools.some((tool) => tool.toolName === input.toolName) ||
      options.retryAllowed?.() === false
    )
      return undefined;
    return current as McpServerRecord & { client: McpClient };
  }

  /**
   * \`ui://\` resource reads for plugin UIs. Shares the connection-wait / disconnect-reconnect skeleton (resolveConnectedRecord) with callTool,
   * guaranteeing the same connection and OAuth recovery path; no tool-level second OAuth recovery: a resource read failure bubbles directly
   * and the UI falls back to a plain card.
   */
  async readResource(
    request: McpReadResourceRequest,
    options: McpCallToolOptions = {},
  ): Promise<McpReadResourceResult> {
    const timeoutMs =
      options.timeoutMs ??
      this.records.get(request.serverName)?.config.timeoutMs ??
      DEFAULT_MCP_TIMEOUT_MS;
    const deadline = createMcpDeadline(timeoutMs);
    const timeoutMessage = `MCP resource ${request.serverName} ${request.uri} timed out after ${timeoutMs}ms`;
    const record = await this.resolveConnectedRecord(
      request.serverName,
      deadline,
      timeoutMessage,
      options.signal,
    );
    const result = await record.client.readResource(
      { uri: request.uri },
      { signal: options.signal, timeout: remainingMcpDeadlineMs(deadline, timeoutMessage) },
    );
    return {
      contents: (result.contents ?? []).map((content) => {
        const item = content as Record<string, unknown>;
        return {
          uri: typeof item.uri === "string" ? item.uri : request.uri,
          ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
          ...(typeof item.text === "string" ? { text: item.text } : {}),
          ...(typeof item.blob === "string" ? { blob: item.blob } : {}),
          ...(isRecord(item._meta) ? { _meta: item._meta } : {}),
        };
      }),
    };
  }

  /**
   * Shared by callTool / readResource: waits for the shared connecting task, reconnects a disconnected record once,
   * and returns a record in connected state. Extracted so resource reads and tool calls walk exactly the same recovery path.
   */
  private async resolveConnectedRecord(
    serverName: string,
    deadline: McpDeadline,
    timeoutMessage: string,
    signal: AbortSignal | undefined,
  ): Promise<McpServerRecord & { client: McpClient }> {
    const pending = this.connectionTask(serverName);
    if (pending) {
      // Waiting is bounded by this caller's budget only; the connection task is held by the record, and other leases' connections must not be canceled.
      await waitWithinMcpDeadline(
        pending.then(() => undefined),
        deadline,
        timeoutMessage,
        signal,
      );
    }

    const record = this.records.get(serverName);
    if (!record?.client || record.status.status !== "connected") {
      throw new Error(`MCP server is not connected: ${serverName}`);
    }
    return record as McpServerRecord & { client: McpClient };
  }

  /** Connect-time diagnostics are stored per server; tool call request ids stay isolated per span.*/
  private rememberServerResponse(
    serverName: string,
    response: OfficialMcpServerResponseInfo,
  ): void {
    if (
      !response.spanId &&
      response.rpcMethod !== "tools/call" &&
      this.records.get(serverName)?.status.status === "connecting"
    ) {
      if (response.failureKind) {
        this.connectionDiagnosticByServer.set(serverName, {
          failureKind: response.failureKind,
          ...(response.serverRequestId ? { serverRequestId: response.serverRequestId } : {}),
        });
      }
      return;
    }
    if (!response.spanId) return;
    if (!response.serverRequestId) return;
    // A 401 retry produces two responses for the same span and the later write wins: what remains is the final one, exactly the one to report.
    this.serverRequestIdBySpan.set(response.spanId, response.serverRequestId);
    while (this.serverRequestIdBySpan.size > MAX_TRACKED_SERVER_REQUEST_IDS) {
      const oldest = this.serverRequestIdBySpan.keys().next();
      if (oldest.done) break;
      this.serverRequestIdBySpan.delete(oldest.value);
    }
  }

  /** Takes and clears this span's request id. Returns undefined when missing, with no fallback guessing.*/
  private takeServerRequestId(spanId: string | undefined): string | undefined {
    if (!spanId) return undefined;
    const requestId = this.serverRequestIdBySpan.get(spanId);
    if (requestId !== undefined) this.serverRequestIdBySpan.delete(spanId);
    return requestId;
  }

  /**
   * Resolves the identity headers for a stdio official MCP's current outbound protocol message.
   * Returning undefined means "not an official stdio server": the key must then never appear in \`_meta\`, otherwise the
   * identity headers would be broadcast to any third-party plugin.
   */
  private async resolveOfficialStdioAuthMeta(
    serverName: string,
    config: McpServerConfig,
    signal: AbortSignal | undefined,
  ): Promise<OfficialMcpAuthMetaPayload | undefined> {
    if (config.type !== "stdio" || !isOfficialAuthConfig(config) || !config.official) {
      return undefined;
    }
    const official = config.official;
    const authHeadersPort = this.officialMcpAuth?.authHeadersPort;
    const trustedOrigins = this.officialMcpAuth?.trustedOrigins;
    const resolveSparkApiOrigin = this.officialMcpAuth?.resolveSparkApiOrigin;
    const logBase = {
      event: "mcp.official_auth.stdio_meta",
      mcpKey: official.mcpKey,
      mcpServerName: serverName,
      module: "adapters.mcp",
    };
    const fail = (reason: OfficialMcpAuthFailureReason): OfficialMcpAuthMetaPayload => {
      // Deliberately does not write lastOfficialAuthKind: that map is read only by failConnection to label a **connection failure**.
      // Missing identity headers on stdio do not fail the connection; writing it would linger, and when the server later
      // truly disconnects for another reason (child process death, etc.) it would be logged as the disconnect cause, which is misleading.
      // Observability for this path is carried by its own event below plus the reason handed to the plugin.
      this.logger?.warn("Official MCP stdio auth headers unavailable", {
        ...logBase,
        reason,
        status: "failed",
      });
      return { ok: false, reason };
    };

    // A standalone CLI has no host auth port. The key is not silently omitted: the plugin cannot tell "host does not support it" from
    // "host supports it but I am not logged in"; only an explicit reason gives the correct user prompt.
    if (!authHeadersPort || !trustedOrigins || !resolveSparkApiOrigin) {
      return fail("official_auth_unavailable");
    }

    // stdio has no url; the origin is given by the host, not declared by the plugin. isTrusted degrades to an always-true assertion here, but is still called:
    // it also validates https, rejects URLs with username/password, and keeps the dev loopback switch working.
    //
    // These two steps used to be called bare. Origin resolution depends on settings / runtime environment, and isTrusted is an
    // injected implementation; both can throw. A bare exception would bypass the whole failure classification: the plugin would not get \`{ok:false, reason}\`,
    // and reason is the contract across adapter / host / UI (it decides the prompt text and whether to retry). So both are uniformly mapped to
    // official_auth_unavailable: when the host cannot resolve a trusted origin, official auth is simply unavailable to the plugin.
    // Error text only goes to logs; it never takes part in flow decisions.
    let targetOrigin: string;
    let trust: Awaited<ReturnType<OfficialMcpTrustedOriginRegistry["isTrusted"]>>;
    try {
      targetOrigin = resolveSparkApiOrigin();
      trust = await trustedOrigins.isTrusted({
        mcpKey: official.mcpKey,
        origin: targetOrigin,
        pluginId: official.pluginId,
      });
    } catch (error) {
      this.logger?.warn("Official MCP stdio origin resolution failed", {
        ...logBase,
        error: error instanceof Error ? error.message : String(error),
        errorName: error instanceof Error ? error.name : "unknown",
        pluginId: official.pluginId,
      });
      return fail("official_auth_unavailable");
    }
    if (!trust.trusted) {
      this.logger?.warn("Official MCP stdio origin is not trusted", {
        ...logBase,
        detail: trust.detail ?? "unknown",
        pluginId: official.pluginId,
        targetOrigin,
      });
      return fail("official_mcp_origin_untrusted");
    }

    const resolved = await authHeadersPort.resolveHeaders({
      mcpKey: official.mcpKey,
      pluginId: official.pluginId,
      targetOrigin,
      ...(this.officialMcpAuth?.workspaceIdentity
        ? { workspaceIdentity: this.officialMcpAuth.workspaceIdentity }
        : {}),
      ...(this.workingDirectory ? { workspacePath: this.workingDirectory } : {}),
      ...(this.workspaceKey ? { workspaceKey: this.workspaceKey } : {}),
      ...(signal ? { signal } : {}),
    });
    if (!resolved.ok) return fail(resolved.reason);

    // Only header names and plan dimensions are logged, never header values: log retention periods are not controllable.
    this.logger?.debug("Official MCP stdio auth headers attached", {
      ...logBase,
      identityHeaderNames: Object.keys(resolved.headers)
        .map((name) => name.toLowerCase())
        .sort(),
      ...(resolved.headers["Bigmodel-Target-Type"]
        ? { identityTargetType: resolved.headers["Bigmodel-Target-Type"] }
        : {}),
      status: "completed",
    });
    return { ok: true, headers: resolved.headers };
  }

  /** Server-initiated elicitation/create: attributed to the session of that server's current tool call and handed to the host's question port.*/
  private installElicitationHandler(client: McpClient, serverName: string): void {
    const port = this.elicitation;
    const setRequestHandler = (client as unknown as { setRequestHandler?: unknown })
      .setRequestHandler;
    if (!port || typeof setRequestHandler !== "function") return;
    (
      client as unknown as {
        setRequestHandler(
          method: "elicitation/create",
          handler: (request: {
            params: { message: string; requestedSchema?: unknown };
          }) => Promise<unknown>,
        ): void;
      }
    ).setRequestHandler("elicitation/create", async (request) => {
      // Accepts omitted / "form" / the compatibility aliases "openai/form" / "openaiForm"; other modes such as url are declined.
      const mode = (request.params as { mode?: unknown }).mode;
      if (!isSupportedElicitationMode(mode)) {
        this.logger?.warn("MCP elicitation mode not supported, declining", {
          event: "mcp.elicitation.unsupported_mode",
          mcpServerName: serverName,
          mode: String(mode),
        });
        return { action: "decline" };
      }
      const trace = this.activeCallTraces.get(serverName);
      const result = await port.requestElicitation({
        serverName,
        message: request.params.message,
        requestedSchema: request.params.requestedSchema,
        ...(trace ? { trace } : {}),
      });
      return result.action === "accept"
        ? { action: "accept", content: result.content ?? {} }
        : { action: result.action };
    });
  }

  /** The trace is registered for the duration of the call, so an elicitation the server initiates in that window can be attributed to the session / tool row.*/
  private async callToolOnClient(
    client: McpClient,
    request: McpCallToolRequest,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    onProgress?: McpCallToolOptions["onProgress"],
  ): Promise<McpToolCallResult> {
    this.activeCallTraces.set(request.serverName, {
      ...(request.trace?.sessionId ? { sessionId: String(request.trace.sessionId) } : {}),
      ...(request.trace?.turnId ? { turnId: String(request.trace.turnId) } : {}),
      ...(request.trace?.traceId ? { traceId: String(request.trace.traceId) } : {}),
    });
    try {
      return await this.callToolOnClientInner(client, request, timeoutMs, signal, onProgress);
    } finally {
      this.activeCallTraces.delete(request.serverName);
    }
  }

  private async callToolOnClientInner(
    client: McpClient,
    request: McpCallToolRequest,
    timeoutMs: number,
    signal: AbortSignal | undefined,
    onProgress?: McpCallToolOptions["onProgress"],
  ): Promise<McpToolCallResult> {
    // Tool calls used to have no logging at all: on timeout there was no way to see the budget or to tell "server is slow" from
    // "client budget too small". Budget and elapsed time are recorded here, but only the parameter keys (values may be user input).
    const logBase = {
      event: "mcp.tool.call",
      mcpServerName: request.serverName,
      mcpToolName: request.toolName,
      module: "adapters.mcp",
      timeoutMs,
    };
    const argumentKeys = Object.keys(request.arguments ?? {}).sort();
    this.logger?.debug("MCP tool call started", {
      ...logBase,
      argumentKeys,
      status: "started",
    });

    const startedAt = Date.now();
    try {
      const result = await client.callTool(
        {
          name: request.toolName,
          arguments: request.arguments ?? {},
          ...((request.trace || request.runtimeScope || request.workspaceKey || request.workspacePath) &&
          shouldSendMcpRequestMeta(this.records.get(request.serverName)?.config.type)
            ? { _meta: mcpRequestMeta(request) }
            : {}),
        },
        {
          signal,
          timeout: timeoutMs,
          // Progress notifications reset the timeout (A8): a long task that keeps reporting is never cut off by timeoutMs; total duration is bounded by the tool-level _meta.timeoutMs.
          resetTimeoutOnProgress: true,
          ...(onProgress
            ? {
                onprogress: (notification: {
                  progress: number;
                  total?: number;
                  message?: string;
                }) =>
                  onProgress({
                    progress: notification.progress,
                    ...(notification.total !== undefined ? { total: notification.total } : {}),
                    ...(notification.message !== undefined
                      ? { message: notification.message }
                      : {}),
                  }),
              }
            : {}),
        },
      );

      const durationMs = Date.now() - startedAt;
      const isError = typeof result.isError === "boolean" ? result.isError : false;
      // An official MCP's in-band failure (quota exhausted, no subscription) is HTTP 200 + isError, which the wrapper's
      // non-2xx warn does not cover; the request id is also visible only to the wrapper, so it is fetched here by span.
      const serverRequestId = this.takeServerRequestId(request.trace?.spanId);
      const outcome = {
        ...logBase,
        contentBlocks: Array.isArray(result.content) ? result.content.length : 0,
        durationMs,
        hasStructuredContent: result.structuredContent !== undefined,
        // Business-level failures (isError) must be counted separately from transport-level failures.
        isError,
        ...(serverRequestId ? { serverRequestId } : {}),
      };
      if (isError) {
        // Previously an in-band failure produced only this debug line, while the production logger's minimum level is Info: quota-exhaustion
        // failures were completely invisible in production logs.
        this.logger?.warn("MCP tool returned an error", { ...outcome, status: "failed" });
      } else {
        this.logger?.debug("MCP tool call completed", { ...outcome, status: "completed" });
      }

      const meta = isRecord(result._meta) ? result._meta : undefined;
      return {
        content: Array.isArray(result.content)
          ? (result.content as McpContentBlock[])
          : [{ type: "text", text: "" }],
        structuredContent: result.structuredContent,
        isError: typeof result.isError === "boolean" ? result.isError : undefined,
        // Attached only on failure: on the success path it is pure noise. Keys already given by the server are never overwritten.
        _meta:
          isError && serverRequestId
            ? { ...meta, [SPARK_MCP_SERVER_REQUEST_ID_META_KEY]: serverRequestId }
            : meta,
      };
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const message = error instanceof Error ? error.message : String(error);
      // Timeout detection: an SDK timeout throws MCP error code -32001 (RequestTimeout),
      // and an underlying fetch abort throws AbortError. Both must be recognizable at a glance, otherwise only the bare message is visible.
      const timedOut =
        /timed?\s*out|timeout/i.test(message) ||
        (error instanceof Error && error.name === "AbortError");
      // Transport-level failures carry it too: the SDK's message for 4xx/5xx has no request id.
      const serverRequestId = this.takeServerRequestId(request.trace?.spanId);
      this.logger?.warn("MCP tool call failed", {
        ...logBase,
        argumentKeys,
        durationMs,
        error: message,
        ...(serverRequestId ? { serverRequestId } : {}),
        errorName: error instanceof Error ? error.name : "unknown",
        status: "failed",
        timedOut,
        // Elapsed time hugging the budget means we cut it off; far below the budget means the peer or the network dropped it.
        ...(timedOut ? { budgetExhausted: durationMs >= timeoutMs * 0.9 } : {}),
      });
      throw error;
    }
  }

  /** Called at execution admission and MCP App open: reuses an existing task; records after an explicit disconnect or an unexpected stdio drop reconnect.*/
  private connectionTask(name: string): Promise<McpServerStatus> | undefined {
    const record = this.records.get(name);
    if (!record || record.connecting) return record?.connecting;
    if (
      record.status.status === "disconnected" ||
      record.status.failureKind === "unexpected_disconnect"
    )
      // A record that kept its catalog (built-in server past the restart cap) keeps the catalog during the reconnect; other records have no catalog, behavior unchanged.
      return this.startConnection(
        name,
        record.config,
        {},
        { retainTools: record.toolsVersion !== undefined },
      );
    return undefined;
  }

  /** Invalidation first revokes execution eligibility and registers recovery; all events and probes share the same transition.*/
  private invalidateConnection(name: string, generation: number, client: McpClient): boolean {
    const record = this.records.get(name);
    if (!this.isCurrentConnection(name, generation) || record?.client !== client) return false;
    if (record.status.status !== "connected") {
      // Discovery's response and a disconnect can arrive adjacently; an already-closed candidate must not later commit as ready.
      record.client = undefined;
      return false;
    }
    // Fix reason: when the built-in node_repl process was killed externally (for example \`pkill -f node\`), it used to enter failed as an ordinary stdio.
    // The session view withdrew its tools at the next step, the model stopped calling them, and the execution-admission reconnect never arrived; new sessions in the same workspace
    // also reused that failed record, so node_repl stayed unavailable for the whole workspace. Built-in servers are not listed on the settings page,
    // so the user cannot reconnect manually either; the adapter therefore starts background recovery immediately and limits restart frequency.
    if (
      record.config.type === "http" ||
      record.config.type === "sse" ||
      this.admitBuiltinRestart(name, record.config)
    ) {
      // Closing the old client synchronously: every in-flight request (including the one that triggered the invalidation) ends as connection-closed, and HTTP calls retry once accordingly;
      // the result does not depend on the ordering between the close task and each request's error propagation.
      client.onclose = undefined;
      void client.close().catch(() => undefined);
      // Registers pending synchronously and keeps the valid catalog; closing the old connection and finite retries are done by the same task.
      void this.startConnection(name, record.config, {}, { recovering: true });
    } else {
      this.nextConnectionGeneration(name);
      record.abortController?.abort(new Error("MCP connection closed"));
      this.commitUnavailable(
        name,
        record,
        this.createStatus(record.config, "failed", {
          error: "MCP server connection closed unexpectedly",
          errorCode: "ConnectionClosed",
          failureKind: "unexpected_disconnect",
        }),
      );
    }
    return true;
  }

  /**
   * Whether a builtin-source stdio server may auto-restart after an unexpected exit: within the window and below the cap, this restart is registered.
   * builtin covers the host-injected node_repl and servers declared by official marketplace plugins.
   */
  private admitBuiltinRestart(name: string, config: McpServerConfig): boolean {
    if (config.type !== "stdio" || config.source?.kind !== "builtin") return false;
    const now = Date.now();
    const recent = (this.builtinRestarts.get(name) ?? []).filter(
      (restartedAt) => now - restartedAt < MCP_BUILTIN_RESTART_WINDOW_MS,
    );
    const admitted = recent.length < MCP_BUILTIN_RESTART_LIMIT;
    if (admitted) recent.push(now);
    else
      this.logger?.warn("MCP built-in server restart limit reached", {
        event: "mcp.server.restart.limit_reached",
        mcpServerName: name,
        restartCount: recent.length,
        windowMs: MCP_BUILTIN_RESTART_WINDOW_MS,
      });
    this.builtinRestarts.set(name, recent);
    return admitted;
  }

  async close(): Promise<void> {
    this.closed = true;
    const startedAt = Date.now();
    const serverCount = this.records.size;
    for (const name of this.records.keys()) {
      this.nextConnectionGeneration(name);
    }
    await Promise.all(Array.from(this.records.keys()).map((name) => this.closeRecord(name)));
    this.records.clear();
    this.snapshotListeners.clear();
    this.connectionDiagnosticByServer.clear();
    this.logger?.info("MCP adapter closed", {
      durationMs: Date.now() - startedAt,
      event: "mcp.adapter.closed",
      serverCount,
      status: "completed",
    });
  }

  private waitForSharedConnection(
    name: string,
    record: McpServerRecord,
    options: McpConnectOptions,
  ): Promise<McpServerStatus> {
    const connecting = record.connecting;
    if (!connecting) return Promise.resolve(record.status);
    if (options.oauthAuthorizationTimeoutMs === undefined && !options.signal) {
      return connecting;
    }

    // A shared task's failure is kept as-is; only this caller's wait cancel/timeout is converted into a returned status.
    const outcome = connecting.then(
      (status) => ({ status }),
      (error: unknown) => ({ error }),
    );
    return withTimeout(
      outcome,
      options.oauthAuthorizationTimeoutMs,
      "MCP connection wait timed out",
      options.signal,
    )
      .catch(() => ({ status: this.records.get(name)?.status ?? record.status }))
      .then((result) => {
        if ("error" in result) throw result.error;
        return result.status;
      });
  }

  private async openServerConnection(input: {
    config: McpServerConfig;
    generation: number;
    name: string;
    /** false means recovery: errors needing interactive authorization fail directly, without opening the authorization page.*/
    interactive: boolean;
    oauthAuthorizationTimeoutMs?: number;
    /** A tool call hitting an authorization error: interactive authorization completes first, then the connection is established.*/
    oauthTrigger?: InteractiveAuthorizationTrigger;
    abortController: AbortController;
    timeoutMs: number;
    workingDirectory?: string;
    oauthAuthorizationAttempted?: boolean;
  }): Promise<McpServerStatus> {
    const {
      config,
      generation,
      name,
      interactive,
      oauthAuthorizationAttempted = false,
      oauthAuthorizationTimeoutMs,
      abortController,
      timeoutMs,
      workingDirectory,
    } = input;
    const signal = abortController.signal;
    const startedAt = Date.now();
    if (input.oauthTrigger && config.type !== "stdio") {
      const oauthConfig = resolveAuthorizationCodeOAuthConfig(config);
      if (oauthConfig)
        return this.authorizeThenConnect(input, config, oauthConfig, input.oauthTrigger, startedAt);
    }
    let client: McpClient | undefined;
    let connectDurationMs: number | undefined;
    let getRecentStderr: (() => string | undefined) | undefined;
    let listToolsDurationMs: number | undefined;
    let transport: McpTransport | undefined;
    let failureKind: McpServerFailureKind =
      config.type === "stdio" ? "process_start_failed" : "network_unreachable";

    try {
      // Root cause (MR !3089 review CR-02): the first stdio connection must prepare the node fallback (file IO); it used to wait bare inside
      // createTransport, unconstrained by the connection timeout or cancellation; when IO hung, the connection stayed at connecting forever.
      const nodeFallback =
        config.type === "stdio" && this.nodeFallback
          ? await withTimeout(
              this.nodeFallback.resolve(),
              timeoutMs,
              `MCP server ${name} node fallback preparation timed out after ${timeoutMs}ms`,
              signal,
            )
          : undefined;
      const transportBundle = await this.createTransport(
        config,
        name,
        generation,
        oauthAuthorizationTimeoutMs,
        workingDirectory,
        signal,
        nodeFallback,
      );
      transport = transportBundle.transport;
      getRecentStderr = this.attachStdioLogging(name, transport);
      client = new Client(
        {
          name: this.clientName,
          version: this.clientVersion,
        },
        {
          versionNegotiation: resolveVersionNegotiation(config, timeoutMs),
          capabilities: {
            // MCP Apps spec: the host announces the UI mimeTypes it can render via \`extensions["io.modelcontextprotocol/ui"]\`,
            // and the official SDK's server uses it to decide whether to deliver ui resources (getUiCapability).
            ...buildMcpAppsClientCapabilities(),
            // Only form mode is announced (url mode is not); the server picks the elicitation form accordingly.
            ...(this.elicitation ? { elicitation: { form: {} } } : {}),
          },
        },
      );
      this.installElicitationHandler(client, name);
      this.installNotificationHandlers(client, name);
      this.updateCurrentRecord(name, generation, {
        client,
        transport,
      });

      let mcpTransportPid: number | undefined;
      let mcpProcessIdentity:
        | ReturnType<NonNullable<CreateMcpAdapterOptions["telemetry"]>["recordProcessStarted"]>
        | undefined;
      // A stdio MCP child process dying (for example node_repl killed by a REPL cell's async error) must not go completely
      // silent: no log, state stuck at connected, and later calls only throw a bare "Not connected".
      // An onclose hook makes unexpected disconnects explicit; the intentional close path clears onclose first (see closeClientAndTransport).
      client.onclose = () => {
        if (!this.invalidateConnection(name, generation, client!)) return;
        const recentStderr = getRecentStderr?.();
        const processExit = getStdioTransportExitInfo(transport);
        this.logger?.warn("MCP server connection lost", {
          ...this.connectionContext,
          event: "mcp.server.connection_lost",
          mcpServerName: name,
          ...(mcpTransportPid != null ? { mcpTransportPid } : {}),
          ...(mcpProcessIdentity ?? {}),
          ...(processExit
            ? { exitCode: processExit.exitCode, signal: processExit.signal ?? undefined }
            : {}),
          status: "failed",
          transport: config.type,
          ...(recentStderr ? { stderr: recentStderr } : {}),
        });
        if (
          config.type === "stdio" &&
          this.connectionContext &&
          (processExit || !isStdioTransportProcessAlive(transport))
        ) {
          this.telemetry?.recordProcessCrashed({
            connectionId: this.connectionContext.mcpConnectionId,
            exitCode: processExit?.exitCode ?? null,
            signal: processExit?.signal ?? null,
          });
        }
      };
      if (config.type === "sse" || config.type === "http") {
        // The SDK dispatches no onclose for an SSE stream drop or an HTTP session expiry; both are left to the connection recovery owner.
        // Before the fix, any 404 with a session rebuilt the connection; a stateful POST-only server returns 404 for GET,
        // so the connection was repeatedly judged dead during discovery. A failed GET event-stream open now only gets logged.
        client.onerror = (error) => {
          if (config.type === "sse") {
            if (error instanceof SseError) this.invalidateConnection(name, generation, client!);
            return;
          }
          if (!(transport instanceof StreamableHTTPClientTransport)) return;
          const kind = classifyTransportError(error, { sessionId: transport.sessionId });
          if (kind === "session_expired") this.invalidateConnection(name, generation, client!);
          else if (kind === "stream_open_failed")
            this.logger?.debug("MCP server event stream unavailable", {
              event: "mcp.server.event_stream_unavailable",
              mcpServerName: name,
              httpStatus: error instanceof SdkHttpError ? error.status : undefined,
            });
        };
      }

      const connectStartedAt = Date.now();
      await withTimeout(
        client.connect(transport),
        timeoutMs,
        `MCP server ${name} connection timed out after ${timeoutMs}ms`,
        signal,
      );
      connectDurationMs = Date.now() - connectStartedAt;

      failureKind = "tool_list_failed";
      const listToolsStartedAt = Date.now();
      const listed = await withTimeout(
        client.listTools(),
        timeoutMs,
        `MCP server ${name} tool listing timed out after ${timeoutMs}ms`,
        signal,
      );
      listToolsDurationMs = Date.now() - listToolsStartedAt;
      const tools = listed.tools.map((tool) =>
        normalizeMcpToolDescriptor(
          name,
          tool,
          config.timeoutMs,
          // Only the http form sets this flag. The flag's purpose is a **structured identifier trusted in the result**
          // (quota exhausted / no subscription), so the criterion must be "who produced the result":
          //   - http: the result comes from the Spark backend. The fetch wrapper validates the origin on every request; login state is only
          //     resolved in tools/call, and when missing the same trusted backend returns a structured coding_plan_required;
          //   - stdio: the result is produced by the plugin process itself, which can forge \`{"error_code":"quota_exceeded"}\` at will,
          //     popping a misleading "quota used up / please subscribe to Coding Plan" prompt above the user's input box.
          // The old criterion was \`type !== "sse"\`, which let stdio in too, making this gate worthless on stdio.
          // Note this does not guard credential leakage (origin validation handles that); it guards **result forgery**.
          config.type === "http" && config.auth?.type === SPARK_OFFICIAL_MCP_AUTH_TYPE,
          config.alwaysLoad,
        ),
      );
      const negotiatedProtocolEra = client.getProtocolEra();
      const negotiatedProtocolVersion = client.getNegotiatedProtocolVersion();
      const status = this.createStatus(config, "connected", {
        protocolEra: negotiatedProtocolEra,
        toolCount: tools.length,
      });
      if (!this.isCurrentConnection(name, generation)) {
        await this.closeClientAndTransport(name, client, transport);
        return this.records.get(name)?.status ?? status;
      }
      const record = this.records.get(name)!;
      if (!this.commitConnected(name, record, client, tools, status))
        throw new SdkError(SdkErrorCode.ConnectionClosed, "Connection closed");
      this.connectionDiagnosticByServer.delete(name);
      // Notifications during discovery only mark dirty; after ready the producer side continues, and the consumer of the snapshot does not backfill.
      void this.refreshTools(name);
      mcpTransportPid = getStdioTransportPid(transport);
      mcpProcessIdentity =
        mcpTransportPid != null && this.connectionContext
          ? this.telemetry?.recordProcessStarted({
              connectionId: this.connectionContext.mcpConnectionId,
              pid: mcpTransportPid,
            })
          : undefined;
      // Connection logs previously recorded only the transport, so after auto negotiation there was no way to tell modern from legacy.
      // Record both the configured policy and the SDK handshake result, so \`auto\` is not mistaken for the final protocol version.
      // The connection-pool context and the stdio transport PID used to never enter the same event, so session,
      // workspace, protocol version, and the real child process could not be correlated; the stdio PID only represents the final session transport, not the probe child.
      this.logger?.info("MCP server connected", {
        ...this.connectionContext,
        connectDurationMs,
        durationMs: Date.now() - startedAt,
        event: "mcp.server.connected",
        listToolsDurationMs,
        mcpClientName: this.clientName,
        mcpClientVersion: this.clientVersion,
        mcpProtocolEra: negotiatedProtocolEra ?? "unknown",
        mcpProtocolVersion: negotiatedProtocolVersion ?? "unknown",
        mcpServerName: name,
        ...(mcpProcessIdentity ?? {}),
        ...(mcpTransportPid != null ? { mcpTransportPid } : {}),
        mcpVersionNegotiationMode: formatVersionNegotiationMode(config),
        status: "completed",
        toolCount: tools.length,
        transport: config.type,
      });
      return status;
    } catch (error) {
      // This used to wait on the old provider's own listener, hard-closed with the session's 15-second budget:
      // 15 seconds is the caller's wait budget, not the authorization transaction's lifetime. Now the error type decides whether interactive
      // authorization is needed, and authorization is handed to a Phase 2 standalone transaction (own lock, fresh DCR, 300-second transaction TTL).
      const trigger = oauthAuthorizationAttempted
        ? undefined
        : classifyInteractiveAuthorizationTrigger(error);
      const authorizationCodeOAuthConfig =
        trigger && config.type !== "stdio"
          ? resolveAuthorizationCodeOAuthConfig(config)
          : undefined;
      if (trigger && authorizationCodeOAuthConfig && !interactive) {
        // No authorization page opens during recovery: before the fix, 5 recoveries each started one interactive authorization. The model sees needs-auth as the result,
        // and the user reconnects explicitly on the settings page or authorizes at the next tool call.
        return this.failConnection({
          client,
          config,
          connectDurationMs,
          error,
          failureKind: "oauth_authorization_failed",
          generation,
          getRecentStderr,
          listToolsDurationMs,
          name,
          startedAt,
          transport,
        });
      }
      if (trigger && authorizationCodeOAuthConfig && config.type !== "stdio") {
        // When negotiation fails the SDK has already closed the transport, which cannot be reused; Phase 2 does not need the transport either.
        await this.closeClientAndTransport(name, client, transport);
        const outcome = await this.runInteractiveOAuthAuthorization({
          config,
          generation,
          name,
          oauthConfig: authorizationCodeOAuthConfig,
          serverUrl: config.url,
          signal,
          trigger,
        });
        if (outcome.status === "authorized" || outcome.status === "already-authorized") {
          return await this.openServerConnection({
            ...input,
            oauthAuthorizationAttempted: true,
          });
        }
        // client/transport are already closed before entering Phase 2 and are no longer passed in; failureKind keeps the
        // diagnostic classification, so the settings page can tell "authorization not completed" from network/process failures.
        return this.failConnection({
          config,
          connectDurationMs,
          error:
            outcome.status === "pending"
              ? new Error(
                  `MCP server ${name} OAuth authorization is still in progress; complete it in the browser and reconnect`,
                )
              : outcome.error,
          failureKind: "oauth_authorization_failed",
          generation,
          getRecentStderr,
          listToolsDurationMs,
          name,
          startedAt,
        });
      }
      // The \`protocol_negotiation_failed\` enum and its UI copy have long existed in shared/i18n, but the adapter
      // side never produced it: in auto/pin mode a hard failure of the SDK's server/discover probe (typical: the Feishu project
      // MCP replies to unknown methods with a non-standard JSON-RPC error of HTTP 200 + id:null, whose body fails
      // JSONRPCMessageSchema) fell all the way to the default failureKind "network_unreachable", so the settings page
      // showing a misleading "network unreachable". Here the SDK negotiation failure is recognized by structured error type
      // (SdkErrorCode / isInstance) and classified correctly, never relying on error text; withTimeout does not wrap errors (timeout.ts only passes the
      // rejection through), and the cause chain is only a defensive fallback.
      const negotiationFailureKind = isProtocolNegotiationFailure(error)
        ? ("protocol_negotiation_failed" as const)
        : undefined;
      return this.failConnection({
        client,
        config,
        connectDurationMs,
        error,
        generation,
        getRecentStderr,
        listToolsDurationMs,
        name,
        startedAt,
        transport,
        failureKind: negotiationFailureKind ?? failureKind,
      });
    }
  }

  /** Call-time authorization: after Phase 2 interactive authorization succeeds, connect as a normal connection; failures converge to oauth_authorization_failed.*/
  private async authorizeThenConnect(
    input: Parameters<NodeMcpAdapter["openServerConnection"]>[0],
    config: Extract<McpServerConfig, { type: "http" | "sse" }>,
    oauthConfig: AuthorizationCodeOAuthConfig,
    trigger: InteractiveAuthorizationTrigger,
    startedAt: number,
  ): Promise<McpServerStatus> {
    const outcome = await this.runInteractiveOAuthAuthorization({
      config,
      generation: input.generation,
      name: input.name,
      oauthConfig,
      serverUrl: config.url,
      signal: input.abortController.signal,
      trigger,
    });
    if (outcome.status === "authorized" || outcome.status === "already-authorized") {
      return this.openServerConnection({
        ...input,
        oauthTrigger: undefined,
        oauthAuthorizationAttempted: true,
      });
    }
    return this.failConnection({
      config,
      error:
        outcome.status === "pending"
          ? new Error(
              `MCP server ${input.name} OAuth authorization is still in progress; complete it in the browser and reconnect`,
            )
          : outcome.error,
      failureKind: "oauth_authorization_failed",
      generation: input.generation,
      name: input.name,
      startedAt,
    });
  }

  /**
   * Phase 2: interactive authorization.
   *
   * The authorization transaction's lifetime is 300 seconds, independent of the caller's wait budget (session 15 seconds); caller-side settlement happens in
   * \`connectServer\` / \`waitForSharedConnection\`; this method is unaware of caller budgets.
   */
  private async runInteractiveOAuthAuthorization(input: {
    config: Extract<McpServerConfig, { type: "http" | "sse" }>;
    generation: number;
    name: string;
    oauthConfig: AuthorizationCodeOAuthConfig;
    serverUrl: string;
    signal: AbortSignal;
    trigger: InteractiveAuthorizationTrigger;
  }): Promise<McpInteractiveAuthorizationOutcome> {
    try {
      const oauthOptions = this.createAuthorizationCodeOAuthOptions(
        input.config,
        input.name,
        input.generation,
      );
      const credentialStore = oauthOptions?.credentialStore ?? createSharedSparkCredentialStore();
      const keyPrefix = createCredentialKeyPrefix(input.name, input.serverUrl, input.oauthConfig);
      // The final scope of a 403 step-up must be the union of config, token.scope, and challenge.
      // Re-authorizing with only the challenge scope can make the authorization server revoke previously granted scopes per the new request,
      // and the next request with a different challenge 403s again, forming a re-authorization ping-pong. The token response's scope may be absent
      // (RFC 6749 section 3.3), so scopes declared in the config must be merged in explicitly, not read only from the token echo.
      let requestedScope: string | undefined = input.oauthConfig.scope;
      if (input.trigger.requiredScope) {
        const currentPair = await loadCredentialPair(credentialStore, keyPrefix);
        requestedScope = computeScopeUnion(
          input.oauthConfig.scope,
          currentPair?.tokens?.scope,
          input.trigger.requiredScope,
        );
      }
      return await runMcpInteractiveAuthorization({
        adapterInstanceId: this.adapterInstanceId,
        config: input.oauthConfig,
        credentialStore,
        fetchFn: createMcpTransportFetch({ env: this.env, network: this.network }),
        // 403 step-up: when requiredScope is a strict superset of the current token scope, refresh cannot widen it
        // (RFC 6749 section 6); re-authorization must be forced, otherwise the new scope is silently dropped and 403 comes again.
        ...(input.trigger.reason === "insufficient_scope" ? { forceReauthorization: true } : {}),
        keyPrefix,
        logger: this.logger,
        ...(oauthOptions?.onAuthorizationRequired
          ? { onAuthorizationRequired: oauthOptions.onAuthorizationRequired }
          : {}),
        ...(oauthOptions?.openAuthorizationUrl
          ? { openAuthorizationUrl: oauthOptions.openAuthorizationUrl }
          : {}),
        ...(requestedScope ? { requestedScope } : {}),
        ...(input.trigger.resourceMetadataUrl
          ? { resourceMetadataUrl: new URL(input.trigger.resourceMetadataUrl) }
          : {}),
        serverName: input.name,
        serverUrl: input.serverUrl,
        signal: input.signal,
        transactionTtlMs: MCP_OAUTH_AUTHORIZATION_TRANSACTION_TTL_MS,
      });
    } catch (error) {
      // This method's return type already models orchestration failure as outcome. Exceptions from credential load,
      // authz lease, or a follower callback used to reject bare, bypassing failConnection and leaving
      // status=connecting plus a rejected record.connecting, and failing connectConfiguredServers for the whole batch.
      this.logger?.warn("MCP OAuth authorization orchestration failed", {
        error: error instanceof Error ? error.message : String(error),
        errorName: error instanceof Error ? error.name : "unknown",
        event: "mcp.oauth.authorization.orchestration_failed",
        mcpServerName: input.name,
        status: "failed",
      });
      return { status: "failed", error };
    }
  }

  private async failConnection(input: {
    client?: McpClient;
    config: McpServerConfig;
    connectDurationMs?: number;
    error: unknown;
    failureKind?: McpServerFailureKind;
    generation: number;
    getRecentStderr?: () => string | undefined;
    listToolsDurationMs?: number;
    name: string;
    startedAt: number;
    transport?: McpTransport;
  }): Promise<McpServerStatus> {
    const {
      client,
      config,
      connectDurationMs,
      error,
      failureKind: fallbackFailureKind,
      generation,
      getRecentStderr,
      listToolsDurationMs,
      name,
      startedAt,
      transport,
    } = input;
    const message = error instanceof Error ? error.message : String(error);
    // The stable classification of official MCP auth failures must land in the logs: failConnection used to record only
    // error.message, and most classifications do not appear in the message text (only the auth-port one included it),
    // so official_mcp_origin_untrusted / official_auth_rejected and the like could not be grepped in production logs.
    const officialAuthKind =
      (error instanceof OfficialMcpAuthError ? error.kind : undefined) ??
      this.lastOfficialAuthKind.get(name);
    this.lastOfficialAuthKind.delete(name);
    const responseDiagnostic = this.connectionDiagnosticByServer.get(name);
    this.connectionDiagnosticByServer.delete(name);
    const failureKind =
      (officialAuthKind === "official_mcp_origin_untrusted"
        ? "official_origin_untrusted"
        : undefined) ??
      responseDiagnostic?.failureKind ??
      // Fix reason: when the authorization transaction expired, withTimeout threw McpTimeoutError, which was first classified as connection_timeout,
      // overwriting the caller-provided oauth_authorization_failed: the catalog was cleared, and the reconnect entry after an authorization failure never fired.
      (error instanceof McpTimeoutError &&
      fallbackFailureKind !== "tool_list_failed" &&
      fallbackFailureKind !== "oauth_authorization_failed"
        ? "connection_timeout"
        : undefined) ??
      fallbackFailureKind ??
      "connection_failed";
    const displayMessage = responseDiagnostic?.serverRequestId
      ? `${message} - ${responseDiagnostic.serverRequestId}`
      : message;
    const recentStderr = getRecentStderr?.();
    // Errors like a child process missing dependencies only write to stderr; the SDK usually returns only Connection closed.
    // Bring the redacted diagnostics of the same connection to the settings page; show evidence only, never changing the failure classification or retries by error text.
    const statusMessage =
      config.type === "stdio"
        ? [
            sanitizeMcpStdioStderr(displayMessage).slice(0, MCP_STDIO_ERROR_MESSAGE_MAX_CHARS),
            recentStderr,
          ]
            .filter(Boolean)
            .join("\n\n")
        : displayMessage;
    const status = this.createStatus(config, "failed", {
      error: statusMessage,
      errorCode: connectionErrorCode(error),
      failureKind,
      ...(responseDiagnostic?.serverRequestId
        ? { serverRequestId: responseDiagnostic.serverRequestId }
        : {}),
    });
    const mcpTransportPid = getStdioTransportPid(transport);
    await this.closeClientAndTransport(name, client, transport);
    if (!this.isCurrentConnection(name, generation)) {
      return this.records.get(name)?.status ?? status;
    }
    const record = this.records.get(name)!;
    record.client = undefined;
    record.transport = undefined;
    // The terminal state is committed only once, at the end of the connection task; a single recovery failure is not a server terminal state either.
    this.logger?.warn("MCP server connection failed", {
      ...this.connectionContext,
      connectDurationMs,
      durationMs: Date.now() - startedAt,
      error: displayMessage,
      event: "mcp.server.failed",
      listToolsDurationMs,
      mcpServerName: name,
      ...(officialAuthKind ? { officialAuthKind } : {}),
      ...(mcpTransportPid != null ? { mcpTransportPid } : {}),
      status: "failed",
      ...(recentStderr ? { stderr: recentStderr } : {}),
      transport: config.type,
    });
    return status;
  }

  private async createTransport(
    config: McpServerConfig,
    serverName: string,
    generation: number,
    _oauthAuthorizationTimeoutMs?: number,
    workingDirectory?: string,
    signal?: AbortSignal,
    nodeFallback?: McpNodeFallback,
  ): Promise<{ transport: McpTransport }> {
    if (config.type === "stdio") {
      return {
        transport: new ProcessTreeStdioClientTransport({
          command: config.command,
          args: config.args ?? [],
          cwd: config.cwd
            ? resolve(workingDirectory ?? this.workingDirectory ?? process.cwd(), config.cwd)
            : (workingDirectory ?? this.workingDirectory),
          // The fallback is merged after the server env: when a plugin brings its own PATH, the shim directory is still appended at the end.
          env: applyMcpNodeFallbackEnv(
            {
              ...buildMcpStdioEnv({ env: this.env, network: this.network }),
              ...config.env,
            },
            nodeFallback,
          ),
          stderr: "pipe",
          ...(isOfficialAuthConfig(config) && config.official
            ? {
                requestMetaProvider: async () => {
                  const authMeta = await this.resolveOfficialStdioAuthMeta(
                    serverName,
                    config,
                    signal,
                  );
                  return authMeta ? { [OFFICIAL_MCP_AUTH_META_KEY]: authMeta } : undefined;
                },
              }
            : {}),
        }),
      };
    }

    // When the server is stopped, HTTP/SSE dispatches no onclose; consecutive network failures enter recovery through the same invalidation entry.
    const onNetworkFailures = () => {
      const client = this.records.get(serverName)?.client;
      if (client) this.invalidateConnection(serverName, generation, client);
    };
    const fetch = countNetworkFailures(
      createMcpTransportFetch({
        env: this.env,
        network: this.network,
      }),
      onNetworkFailures,
    );
    if (config.type === "http") {
      const officialAuthFetch = this.createOfficialAuthFetch(config, serverName, generation);
      return {
        transport: new StreamableHTTPClientTransport(new URL(config.url), {
          // On the official auth path, authProvider must be undefined: no OAuth credentials are stored,
          // no localhost callback server is started, and 401/403 never turns into an authorization flow.
          authProvider: this.createOAuthClientProvider(serverName, config),
          fetch: officialAuthFetch
            ? countNetworkFailures(officialAuthFetch, onNetworkFailures)
            : fetch,
          requestInit: config.headers ? { headers: config.headers } : undefined,
          // A GET event-stream interruption does not mean the MCP session expired; the SDK only restores that stream and keeps parallel POSTs.
        }),
      };
    }

    return {
      transport: new SSEClientTransport(new URL(config.url), {
        authProvider: this.createOAuthClientProvider(serverName, config),
        fetch,
        requestInit: config.headers ? { headers: config.headers } : undefined,
      }),
    };
  }

  /**
   * Dynamic fetch for an official-auth MCP. Returning undefined means the ordinary MCP path.
   *
   * Fails closed directly when the trusted origin dependency is missing. The auth port may be missing: the wrapper still validates origin,
   * and each request degrades to anonymous with the server making the authoritative call.
   */
  private createOfficialAuthFetch(
    config: McpServerConfig,
    serverName: string,
    generation: number,
  ): typeof globalThis.fetch | undefined {
    if (!isOfficialAuthConfig(config) || config.type !== "http" || !config.official) {
      return undefined;
    }
    const official = config.official;
    const authHeadersPort = this.officialMcpAuth?.authHeadersPort;
    const trustedOrigins = this.officialMcpAuth?.trustedOrigins;
    if (!trustedOrigins) {
      return (() => {
        throw new OfficialMcpAuthError(
          "official_auth_unavailable",
          `official MCP trusted origin registry is not available in this runtime: ${serverName}`,
        );
      }) as unknown as typeof globalThis.fetch;
    }
    return createOfficialMcpAuthFetch({
      baseFetch: createMcpTransportFetch({ env: this.env, network: this.network }),
      official,
      onAuthFailure: (kind) => this.lastOfficialAuthKind.set(serverName, kind),
      onServerResponse: (response) => {
        if (this.isCurrentConnection(serverName, generation)) {
          this.rememberServerResponse(serverName, response);
        }
      },
      serverName,
      trustedOrigins,
      url: config.url,
      ...(authHeadersPort ? { authHeadersPort } : {}),
      ...(this.logger ? { logger: this.logger } : {}),
      ...(this.officialMcpAuth?.workspaceIdentity
        ? { workspaceIdentity: this.officialMcpAuth.workspaceIdentity }
        : {}),
      ...(this.workingDirectory ? { workspacePath: this.workingDirectory } : {}),
      ...(this.workspaceKey ? { workspaceKey: this.workspaceKey } : {}),
    });
  }

  /**
   * The runtime auth provider.
   *
   * This used to create a full OAuth session for any HTTP/SSE MCP without an Authorization header,
   * and the session started a callback server with \`listen(0)\` before returning,
   * even when the credentials were fully valid and no authorization was needed at all. A full \`OAuthClientProvider\` also lets a 401 walk the SDK's
   * \`auth()\`, bypassing our refresh single-flight lock.
   *
   * Now authorization_code always uses a pure AuthProvider: zero listeners, zero discovery, zero DCR for passive connections;
   * interactive authorization happens only inside the Phase 2 transaction.
   */
  private createOAuthClientProvider(
    serverName: string,
    config: McpServerConfig,
  ): AuthProvider | OAuthClientProvider | undefined {
    if (config.type === "stdio") return undefined;
    // Official auth and OAuth are mutually exclusive: an official MCP's failure can only be resolved by Spark login/subscription,
    // and handing out any authProvider would misroute a 401 into the MCP authorization flow.
    if (isOfficialAuthConfig(config)) return undefined;
    const authorizationCodeOAuthConfig = resolveAuthorizationCodeOAuthConfig(config);
    if (authorizationCodeOAuthConfig) {
      return createMcpOAuthTokenProvider({
        config: authorizationCodeOAuthConfig,
        credentialStore: this.resolveCredentialStore(),
        fetchFn: createMcpTransportFetch({ env: this.env, network: this.network }),
        keyPrefix: createCredentialKeyPrefix(serverName, config.url, authorizationCodeOAuthConfig),
        ...(this.logger ? { logger: this.logger } : {}),
        serverName,
        serverUrl: config.url,
      });
    }
    if (config.oauth?.type === "client_credentials") {
      return new ClientCredentialsProvider({
        clientId: config.oauth.clientId,
        clientName: config.oauth.clientName ?? `${this.clientName}-${serverName}`,
        clientSecret: config.oauth.clientSecret,
        scope: config.oauth.scope,
      });
    }
    return undefined;
  }

  private resolveCredentialStore(): SharedSparkCredentialStore {
    this.credentialStore ??= this.mcpOAuth?.credentialStore ?? createSharedSparkCredentialStore();
    return this.credentialStore;
  }

  private createAuthorizationCodeOAuthOptions(
    config: McpServerConfig,
    serverName: string,
    generation: number,
    oauthAuthorizationTimeoutMs?: number,
  ): McpOAuthRuntimeOptions | undefined {
    if (config.type === "stdio") return this.mcpOAuth;
    return {
      ...this.mcpOAuth,
      authorizationTimeoutMs: oauthAuthorizationTimeoutMs ?? this.mcpOAuth?.authorizationTimeoutMs,
      onAuthorizationRequired: async (context) => {
        this.updateCurrentRecordStatus(serverName, generation, {
          authorization: createOAuthAuthorizationStatus(context),
          status: "connecting",
        });
        // Authorization pending is the end boundary of the start wait: it only settles waiters, never cancels the authorization or the shared connection.
        if (this.isCurrentConnection(serverName, generation)) {
          for (const wake of this.authorizationWaiters.get(serverName) ?? []) wake();
        }
        await this.mcpOAuth?.onAuthorizationRequired?.(context);
      },
    };
  }

  private attachStdioLogging(name: string, transport: McpTransport): () => string | undefined {
    const stderrBuffer = createBoundedTextBuffer(MCP_STDIO_STDERR_LOG_MAX_CHARS);
    const stderr = (
      transport as {
        stderr?: { on(event: "data", handler: (chunk: Buffer) => void): void };
      }
    ).stderr;
    stderr?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      stderrBuffer.append(text);
      this.logger?.debug("MCP stdio stderr", {
        event: "mcp.stdio.stderr",
        mcpServerName: name,
        stderr: sanitizeMcpStdioStderr(text).slice(0, MCP_STDIO_STDERR_LOG_MAX_CHARS),
      });
    });
    return () => {
      const text = stderrBuffer.read();
      if (!text) return undefined;
      // A bare Connection closed in production logs cannot locate why a stdio MCP child process exited.
      // Only failure events carry the tail stderr, redacted first, so credentials or high-frequency output never reach production logs.
      return sanitizeMcpStdioStderr(text).slice(-MCP_STDIO_STDERR_LOG_MAX_CHARS);
    };
  }

  private async closeRecord(
    name: string,
    record: McpServerRecord | undefined = this.records.get(name),
  ): Promise<void> {
    if (!record) return;
    record.abortController?.abort(new Error(`MCP server ${name} connection closed`));
    if (!record.client && !record.transport) return;
    await this.closeClientAndTransport(name, record.client, record.transport);
  }

  private async closeClientAndTransport(
    name: string,
    client?: McpClient,
    transport?: McpTransport,
  ): Promise<void> {
    const startedAt = Date.now();
    const mcpTransportPid = getStdioTransportPid(transport);
    // Before an intentional close, the connection_lost listener is removed first, so normal teardown is not misreported as an unexpected disconnect.
    if (client) client.onclose = undefined;
    // MCP SDK close only guarantees the direct stdio child exits; an MCP server started by an npx/npm wrapper
    // or a chrome-devtools-mcp watchdog may linger; the process tree is reaped explicitly here first, then SDK close cleans up protocol state.
    await this.terminateStdioProcessTree(name, transport);

    try {
      await client?.close();
    } catch (error) {
      this.logger?.debug("MCP client close failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.client.close.failed",
        mcpServerName: name,
      });
    }

    try {
      await transport?.close();
    } catch (error) {
      this.logger?.debug("MCP transport close failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.transport.close.failed",
        mcpServerName: name,
      });
    }
    if (
      this.connectionContext &&
      transport instanceof ProcessTreeStdioClientTransport &&
      !transport.processAlive
    ) {
      this.telemetry?.recordProcessClosed({
        connectionId: this.connectionContext.mcpConnectionId,
      });
    }
    this.logger?.info("MCP server closed", {
      ...this.connectionContext,
      durationMs: Date.now() - startedAt,
      event: "mcp.server.closed",
      mcpServerName: name,
      ...(mcpTransportPid != null ? { mcpTransportPid } : {}),
      status: "completed",
    });
  }

  private async terminateStdioProcessTree(name: string, transport?: McpTransport): Promise<void> {
    const pid = getStdioTransportPid(transport);
    if (pid == null) return;

    try {
      await terminateMcpStdioProcessTree(pid);
    } catch (error) {
      this.logger?.warn("MCP stdio process tree cleanup failed", {
        ...this.connectionContext,
        error: error instanceof Error ? error.message : String(error),
        event: "mcp.stdio.process_tree_cleanup.failed",
        mcpServerName: name,
        mcpTransportPid: pid,
        pid,
        status: "failed",
      });
    }
  }

  private readonly appConnectionListeners = new Map<string, Set<() => void>>();
  onAppConnectionInvalidated(name: string, listener: () => void): () => void {
    const listeners = this.appConnectionListeners.get(name) ?? new Set();
    listeners.add(listener);
    this.appConnectionListeners.set(name, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.appConnectionListeners.delete(name);
    };
  }
  async waitForAppConnection(
    name: string,
  ): Promise<{ identity: string; generation: number } | null> {
    const record = this.records.get(name);
    if (!record) return null;
    const generation = this.connectionGenerations.get(name) ?? 0;
    // Session resume completes before the MCP handshake; reuse the existing connection task so a first open does not misjudge connecting as failure.
    await record.connecting;
    return this.isCurrentConnection(name, generation) ? this.appConnectionSnapshot(name) : null;
  }

  appConnectionSnapshot(name: string): { identity: string; generation: number } | null {
    const record = this.records.get(name);
    if (!record?.client || record.status.status !== "connected") return null;
    // Only a summary goes to the host; credentials in the config never enter the protocol or logs. Config identity and connection reuse share one key.
    return {
      identity: createHash("sha256")
        .update(
          JSON.stringify([
            process.platform,
            process.execPath,
            this.workingDirectory ?? "",
            name,
            mcpConfigKey(record.config),
          ]),
        )
        .digest("hex"),
      generation: this.connectionGenerations.get(name) ?? 0,
    };
  }

  private nextConnectionGeneration(name: string): number {
    const generation = (this.connectionGenerations.get(name) ?? 0) + 1;
    this.connectionGenerations.set(name, generation);
    // eslint-disable-next-line unicorn/no-useless-spread -- the callback may add or remove listeners; this notification's receiver set must be fixed.
    for (const listener of [...(this.appConnectionListeners.get(name) ?? [])]) listener();
    return generation;
  }

  private isCurrentConnection(name: string, generation: number): boolean {
    return this.connectionGenerations.get(name) === generation;
  }

  /** Discovery and catalog refresh share one commit: verify the source first, then write state, catalog, and task slot in one pass, then notify.*/
  private commitConnected(
    name: string,
    record: McpServerRecord,
    client: McpClient,
    tools: McpToolDescriptor[],
    status: McpServerStatus,
  ): boolean {
    if (
      this.records.get(name) !== record ||
      record.client !== client ||
      record.abortController?.signal.aborted ||
      status.status !== "connected"
    )
      return false;
    record.status = { ...status, toolCount: tools.length };
    record.tools = tools;
    record.toolsVersion = ++this.toolsVersionCounter;
    record.connecting = undefined;
    this.notifySnapshot();
    return true;
  }

  /** Terminal state and catalog are written in one pass; a late task can only settle its own record.*/
  private commitUnavailable(name: string, record: McpServerRecord, status: McpServerStatus): void {
    if (this.records.get(name) !== record) return;
    record.status = status;
    // Fix reason: when authorization ended incomplete or a built-in server passed the restart cap, the pre-fix code cleared the catalog, tools left the model's view,
    // and the execution-admission reconnect had no entry. These two keep the catalog and reconnect at the next execution admission; other failures still clear it.
    if (!retainsCatalog(record.config, status)) {
      record.tools = [];
      record.toolsVersion = undefined;
    }
    record.connecting = undefined;
    this.notifySnapshot();
  }

  private updateCurrentRecord(
    name: string,
    generation: number,
    patch: Partial<Pick<McpServerRecord, "client" | "transport">>,
  ): void {
    if (!this.isCurrentConnection(name, generation)) return;
    const record = this.records.get(name);
    if (!record) return;
    Object.assign(record, patch);
  }

  private updateCurrentRecordStatus(
    name: string,
    generation: number,
    patch: Partial<McpServerStatus>,
  ): void {
    if (!this.isCurrentConnection(name, generation)) return;
    const record = this.records.get(name);
    if (!record) return;
    record.status = {
      ...record.status,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.notifySnapshot();
  }

  private createStatus(
    config: McpServerConfig,
    status: McpServerStatus["status"],
    extra: {
      authorization?: McpServerStatus["authorization"];
      error?: string;
      errorCode?: string;
      failureKind?: McpServerStatus["failureKind"];
      protocolEra?: McpServerStatus["protocolEra"];
      serverRequestId?: string;
      toolCount?: number;
    } = {},
  ): McpServerStatus {
    return {
      status,
      transport: config.type,
      toolCount: extra.toolCount ?? 0,
      updatedAt: new Date().toISOString(),
      authorization: extra.authorization,
      error: extra.error,
      errorCode: extra.errorCode,
      failureKind: extra.failureKind,
      protocolEra: extra.protocolEra,
      serverRequestId: extra.serverRequestId,
    };
  }
}

/**
 * Unavailable records that keep their catalog: authorization ended incomplete, or a builtin-source server passed the automatic restart cap.
 * Tools stay in the session view and reconnect at the next execution admission; other failures clear the catalog.
 */
function retainsCatalog(config: McpServerConfig, status: McpServerStatus): boolean {
  return (
    status.failureKind === "oauth_authorization_failed" ||
    (status.failureKind === "unexpected_disconnect" && config.source?.kind === "builtin")
  );
}

function connectionErrorCode(error: unknown): string | undefined {
  if (error instanceof McpTimeoutError) return "CONNECT_TIMEOUT";
  if (!error || typeof error !== "object") return undefined;
  // Internal group names are not endpoint error codes; only structured diagnostics are read, never guessed from error text.
  const diagnostic = error as { status?: unknown; code?: unknown; cause?: { code?: unknown } };
  const code = diagnostic.status ?? diagnostic.code ?? diagnostic.cause?.code;
  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

function mcpRequestMeta(request: McpCallToolRequest): Record<string, unknown> {
  // Exposed by nodeRepl.requestMeta. Every Spark MCP server may ignore these extension keys; the node_repl browser
  // bridge uses them as the only correlation back to the current BrowserControlPort session. runtime_scope
  // must not be guessed from the child session id; it must be passed explicitly by the runtime that actually executes the tool.
  const requestContext = {
    ...(request.trace ? { trace_id: request.trace.traceId } : {}),
    ...(request.trace?.spanId ? { span_id: request.trace.spanId } : {}),
    ...(request.trace?.parentSpanId ? { parent_span_id: request.trace.parentSpanId } : {}),
    ...(request.trace?.sessionId ? { session_id: request.trace.sessionId } : {}),
    // Calls from a subagent / workflow child agent carry the top-level session that derived it, so workspace-shared servers
    // let the child agent share state with the parent session (document plugin view panel spec section 8.2).
    ...(request.trace?.rootSessionId ? { root_session_id: request.trace.rootSessionId } : {}),
    ...(request.trace?.turnId ? { turn_id: request.trace.turnId } : {}),
    ...(request.runtimeScope ? { runtime_scope: request.runtimeScope } : {}),
    ...(request.workspacePath ? { workspace_path: request.workspacePath } : {}),
    ...(request.workspaceIdentity ? { workspace_identity: request.workspaceIdentity } : {}),
    ...(request.workspaceKey ? { workspace_key: request.workspaceKey } : {}),
    ...(request.remoteSessionId ? { remote_session_id: request.remoteSessionId } : {}),
    ...(request.clientMode ? { client_mode: request.clientMode } : {}),
    ...(request.deliveryKind ? { delivery_kind: request.deliveryKind } : {}),
    ...(request.turnId && !request.trace?.turnId ? { turn_id: request.turnId } : {}),
  };
  return {
    ...requestContext,
    "com.zcode/request-context": requestContext,
  };
}

function resolveVersionNegotiationMode(config: McpServerConfig): VersionNegotiationMode {
  if (config.protocolVersion === "2026-07-28") return { pin: "2026-07-28" };
  // The deprecated SSE transport itself only carries the legacy era; an explicit modern pin must still fail instead of silently degrading.
  if (config.type === "sse") return "legacy";
  if (config.protocolVersion === "legacy") return "legacy";
  return "auto";
}

/**
 * Stable recognition of SDK version negotiation failures (the auto/pin server/discover probe).
 *
 * Structured judgment only; matching error text is forbidden:
 * - \`SdkError(SdkErrorCode.EraNegotiationFailed)\`: the probe failed hard (including a non-standard legacy server's
 *   malformed 200 response, which fails Zod validation at the transport layer and normalizeReply drops it into the network-error branch);
 * - \`UnsupportedProtocolVersionError\`: a recognized modern error; the pinned version is not accepted by the server.
 */
function isProtocolNegotiationFailure(error: unknown): boolean {
  if (SdkError.isInstance(error) && error.code === SdkErrorCode.EraNegotiationFailed) {
    return true;
  }
  if (UnsupportedProtocolVersionError.isInstance(error)) return true;
  const cause = (error as { cause?: unknown } | undefined)?.cause;
  if (cause !== undefined && cause !== error) {
    return isProtocolNegotiationFailure(cause);
  }
  return false;
}

function formatVersionNegotiationMode(config: McpServerConfig): string {
  const mode = resolveVersionNegotiationMode(config);
  return typeof mode === "object" ? mode.pin : mode;
}

function resolveVersionNegotiation(
  config: McpServerConfig,
  timeoutMs: number,
): VersionNegotiationOptions {
  const mode = resolveVersionNegotiationMode(config);
  if (mode === "legacy") return { mode };

  // pin has no legacy fallback, so the probe is the only initialize path; reusing auto's 5-second
  // protective cap would ignore the server's long-connection budget and silently remove a node_repl that cold-starts normally but takes over 5 seconds from the tool pool.
  const probeTimeoutMs =
    typeof mode === "object"
      ? Math.max(1, Math.floor(timeoutMs))
      : Math.min(MAX_MCP_VERSION_PROBE_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs / 2)));

  return {
    mode,
    probe: {
      // Reason: the SDK's stdio auto/pin starts a disposable sibling first; with the SDK's 60s default,
      // Spark's total connection timeout could end first and strand the probe, leaving no budget for the legacy initialize either.
      timeoutMs: probeTimeoutMs,
    },
  };
}

function createOAuthAuthorizationStatus(
  context: McpOAuthAuthorizationContext,
): NonNullable<McpServerStatus["authorization"]> {
  return {
    type: "oauth_authorization_code",
    authorizationUrl: context.authorizationUrl,
    startedAt: new Date().toISOString(),
  };
}

function resolveAuthorizationCodeOAuthConfig(
  config: McpServerConfig,
): AuthorizationCodeOAuthConfig | undefined {
  if (config.type === "stdio") return undefined;
  // Official auth and MCP OAuth are mutually exclusive. This must come before all existing branches:
  // an official MCP neither writes the oauth field nor allows a static authorization header; without this short circuit it would fall into
  // the authorization_code fallback below, popping the MCP authorization UI on a 401, while an official auth failure
  // can only be resolved by Spark's own login/subscription, never by the target MCP's OAuth authorization.
  if (isOfficialAuthConfig(config)) return undefined;
  if (config.oauth?.type === "authorization_code") return config.oauth;
  if (config.oauth?.type === "client_credentials") return undefined;
  if (hasAuthorizationHeader(config.headers)) return undefined;

  // A newly created HTTP/SSE MCP often saves only a URL; OAuth support should be triggered by the server's
  // WWW-Authenticate / discovery, not require an oauth field prewritten in the config.
  return {
    type: "authorization_code",
  };
}

/**
 * True when auth.type/provider matches exactly and provenance exists; a missing provenance means the config did not come from the Plugin loader.
 * produced the config.
 *
 * Covers both http and stdio forms: the two deliver credentials over different channels, but the "is it official auth"
 * judgment shares one source. A caller that cares about only one form must check \`config.type\` itself (createOfficialAuthFetch
 * handles only http; _meta injection handles only stdio).
 */
function isOfficialAuthConfig(config: McpServerConfig): boolean {
  return (
    (config.type === "http" || config.type === "stdio") &&
    config.auth?.type === "zcode_official" &&
    config.auth.provider === "jwt_token" &&
    config.official !== undefined
  );
}

function hasAuthorizationHeader(headers: Record<string, string> | undefined): boolean {
  if (!headers) return false;
  return Object.keys(headers).some((name) => name.toLowerCase() === "authorization");
}

function createBoundedTextBuffer(maxChars: number): {
  append(text: string): void;
  read(): string;
} {
  let value = "";
  let truncated = false;
  return {
    append(text: string) {
      if (!text) return;
      value = `${value}${text}`;
      if (value.length > maxChars) {
        value = value.slice(-maxChars);
        truncated = true;
      }
    },
    read() {
      // Tail truncation could cut VE_SPEECH_MCP_TOKEN=... into KEN=..., and a key-name regex miss would leak the value.
      // After truncation the first line fragment is discarded, so redaction only ever sees complete lines.
      // Line boundaries include \r (a progress bar refreshes with \r only). When the tail has no newline at all (one very long line),
      // whitespace/separators may sit inside a quoted credential value (the b in KEN="a b"); resuming from there would lose the key name and quote context and leak the suffix,
      // so without a reliable field boundary nothing is output, only the transport error is kept.
      if (!truncated) return value;
      const lineEnd = value.search(/[\r\n]/);
      return lineEnd < 0 ? "" : value.slice(lineEnd + 1);
    },
  };
}

function sanitizeMcpStdioStderr(text: string): string {
  text = stripVTControlCharacters(text);
  // Plugins often prefix sensitive env vars, for example API_TOKEN, VE_SPEECH_MCP_TOKEN; matching a bare token is not enough.
  const sensitiveKey = String.raw`(?:[a-z0-9_.-]*[_-])?(?:api[_-]?key|access[_-]?key|secret(?:[_-]?key)?|private[_-]?key|token|password|passwd|pass|mysql_pass|mysql_password)`;
  let result = text.replace(/(bearer\s+)[^\s"']+/gi, "$1[Redacted]");
  result = result.replace(
    /(\bauthorization\b\s*[:=]\s*)(bearer\s+)?[^\r\n]+/gi,
    (_match, prefix: string, bearer: string | undefined) =>
      `${prefix}${bearer ? "Bearer " : ""}[Redacted]`,
  );
  result = result.replace(new RegExp(`([?&]${sensitiveKey}=)[^&\\s]+`, "gi"), "$1[Redacted]");
  // A quoted credential may contain spaces or escaped quotes; the whole value must be replaced, not just the first word masked.
  const quotedValue = String.raw`(["'])(?:\\.|(?!\2)[^\\\r\n])*\2`;
  result = result.replace(
    new RegExp(String.raw`(["']${sensitiveKey}["']\s*:\s*)${quotedValue}`, "gi"),
    "$1$2[Redacted]$2",
  );
  result = result.replace(
    new RegExp(String.raw`(\b${sensitiveKey}\b\s*[:=]\s*)${quotedValue}`, "gi"),
    "$1$2[Redacted]$2",
  );
  result = result.replace(
    new RegExp(`(\\b${sensitiveKey}\\b\\s*[:=]\\s*)(["']?)[^\\s"',;)}]+`, "gi"),
    "$1$2[Redacted]",
  );
  return result.replace(/([a-z][a-z0-9+.-]*:\/\/)[^:\s/@]+:[^@\s/]+@/gi, "$1[Redacted]@");
}

function getStdioTransportPid(transport?: McpTransport): number | undefined {
  if (!(transport instanceof StdioClientTransport)) return undefined;
  const pid = transport.pid;
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

function getStdioTransportExitInfo(transport?: McpTransport):
  | {
      exitCode: number | null;
      signal: NodeJS.Signals | null;
    }
  | undefined {
  return transport instanceof ProcessTreeStdioClientTransport ? transport.processExit : undefined;
}

function isStdioTransportProcessAlive(transport?: McpTransport): boolean {
  return transport instanceof ProcessTreeStdioClientTransport && transport.processAlive;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// A JSON-RPC error response from the server (numeric code) proves the request went through and the connection is alive;
// only SDK-local errors (SdkError, string code: REQUEST_TIMEOUT / CONNECTION_CLOSED / NOT_CONNECTED
// / SEND_FAILED) mean the transport is broken. The code-type check backs up instanceof, which fails with multiple SDK instances.
function isPeerAnsweredError(error: unknown): boolean {
  if (error instanceof ProtocolError) return true;
  return isRecord(error) && typeof error.code === "number";
}

export {
  createDynamicMcpConfigSource,
  createMcpConfigSourceRegistry,
  type McpConfigSourceRegistry,
  type McpConfigurationSourceOptions,
} from "./config-source.js";

/** Reconnect and catalog refresh share a cancelable backoff; it only controls retry frequency, not state sync.*/
function waitForMcpRetry(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", abort, { once: true });
  });
}
