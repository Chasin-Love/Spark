import {
  createRootTraceContext,
  createTraceId,
  type Logger,
  type PluginActivationPort,
  type LoggerFactory,
  type McpPort,
  type SessionEventStorePort,
  type SessionId,
  type SessionTaskType,
  type SessionStorePort,
  type TraceContext,
} from "@spark/contracts";
import type { McpTelemetryTracker } from "@spark/adapters";
import type { SessionDataFilesPort } from "@spark/adapters/storage";
import type { WorkspaceHookPolicyProvider } from "@spark/core";
import type { AccountProviderConfigSnapshot } from "@spark/provider";
import {
  forgeProtocolErrorCodes,
  type AppToolSearchMode,
  type SparkAutomationBotDeliveryTarget,
  type SparkDeliveryKind,
  type ModelSelection,
  type SparkModelContextBudgetStrategy,
  type ForgeProtocolMessage,
  type ForgeProtocolMethod,
  type ForgeProtocolNotification,
  type ForgeProtocolRequest,
  type ForgeProtocolRequestId,
  type ForgeProtocolTrace,
  type SparkSessionMode,
  type SparkSessionPersistence,
  type SparkWorkspaceRef,
} from "@spark/shared";
import type { SparkApp, SparkAppOptions } from "../app/types.js";
import type { V4InteractionRegistry } from "../forge-protocol-v4/interaction-registry.js";
import type { ConversationV4Gateway } from "../forge-protocol-v4/v4-gateway.js";
import type { SessionResidentPool, SessionResidentPoolOptions } from "./session-resident-pool.js";
import type { DynamicWorkflowMode } from "@spark/shared";

export interface ParamsSchema<T> {
  parse(input: unknown): T;
}

export interface ForgeProtocolAgentDependencies {
  pluginActivationPort?: PluginActivationPort;
  pluginPreparation?: SparkAppOptions["pluginPreparation"];
  pluginDiscovery?: SparkAppOptions["pluginDiscovery"];
  createSparkApp(options?: Omit<SparkAppOptions, "providerRegistry">): SparkApp | Promise<SparkApp>;
  /**
   * The in-memory event store factory of each session record.
   * The default turn-window retention policy; tests may inject a spy or unbounded implementation for contrast.
   */
  createSessionEventStore?(sessionId: string): SessionEventStorePort;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  loggerFactory?: LoggerFactory;
  mcpPort?: McpPort;
  /** Resource manager: `process/childProcesses` reads MCP child-process pids and plugin attribution */
  mcpTelemetry?: Pick<McpTelemetryTracker, "listProcesses">;
  platform?: NodeJS.Platform | string;
  /** Only for constructing the mixed resident strategy of a single CLI/app-server; production defaults are defined by the pool. */
  sessionResidentPoolOptions?: SessionResidentPoolOptions;
  /** Compatible with old tests/embedded callers; new code should set low-water through sessionResidentPoolOptions. */
  sessionResidentTargetCount?: number;
  sessionStore?: SessionStorePort;
  /** Files of sessions and directories under the CLI storage root; used only for measuring and deleting project data. */
  sessionDataFiles?: SessionDataFilesPort;
  version?: string;
  /** The Hook policy managed by the trusted Host; workspace/project config must not override it. */
  workspaceHookPolicyProvider?: WorkspaceHookPolicyProvider;
  /** Sync the third-layer Config Overlay formed from Host account state to the process Registry. */
  syncAccountProviderConfig?: (snapshot: AccountProviderConfigSnapshot) => Promise<boolean>;
  /** Proactively re-read the current process Config Source and wait for the Registry publish before a connection test. */
  refreshProviderRegistry?: (reason: string) => Promise<void>;
}

export type ForgeProtocolAgentResolvedDependencies = ForgeProtocolAgentDependencies & {
  createSessionEventStore(sessionId: string): SessionEventStorePort;
  workspaceHookPolicyProvider: WorkspaceHookPolicyProvider;
};

export interface ForgeProtocolEventSequenceState {
  lastSeq: number;
  seqBySourceEventKey: Map<string, number>;
}

export interface ForgeProtocolToolInputTransmissionState {
  streamedToolCallIdsWithInput: Set<string>;
}

export interface ForgeProtocolSessionRecord {
  app: SparkApp;
  appControlEnabled?: boolean;
  subagentRuntimeConfigEnabled?: boolean;
  memoryEnabled: boolean;
  nativeSearchEnhancementsEnabled: boolean;
  toolSearchMode: AppToolSearchMode;
  /** Read once from the Host at creation or cold restore; forks and sidecar sessions inherit the parent record. */
  totalTokensReminderEnabled: boolean;
  /** Whether the Agent always runs in the background; read once from the Host at creation or cold restore, forks and sidecar sessions inherit the parent record. */
  agentAlwaysBackgroundEnabled: boolean;
  modelContextBudgetStrategy: SparkModelContextBudgetStrategy;
  createdAt: number;
  deliveryKind?: SparkDeliveryKind;
  /**
   * The old session/subscribe has no unsubscribe RPC; the flag is set only on a real subscribe and cannot be replaced by
   * the deliveryKind that session/read writes. The end of the connection destroys the whole CLI process.
   */
  legacyStreamSubscribed?: boolean;
  eventStore: SessionEventStorePort;
  parentSessionId?: SessionId;
  persistence: SparkSessionPersistence;
  protocolEventSequences: Map<string, ForgeProtocolEventSequenceState>;
  protocolToolInputTransmissions: Map<string, ForgeProtocolToolInputTransmissionState>;
  stateRevision: number;
  taskType?: SessionTaskType;
  traceContext: TraceContext;
  unsubscribe?: () => void;
  updatedAt: number;
  lastOutcome?: "completed" | "interrupted" | "error";
  workspace: SparkWorkspaceRef;
  activeAbortController?: AbortController;
  /** Belongs only to this instance; removed when manually closed, deleted or replaced. */
  pluginReload?: { check(): void; dispose(): void };
  /** The reference count of persist/snapshot/broadcast work not yet complete after the background runner released the ready lock. */
  residencyFinalizationCount?: number;
  /** The automation dispatch turn currently executing; exists only while the turn runs, recursive CronCreate forbidden. */
  activeAutomationId?: string;
  /** The off-peak dispatch turn currently executing; exists only while the turn runs, recursive OffPeakCreate forbidden. */
  activeOffPeakTaskId?: string;
  /** The stable reply address of the current Bot inbound turn; only CronCreate may read it this round. */
  activeBotDeliveryTarget?: SparkAutomationBotDeliveryTarget;
  restoreWarning?: { message: string; type: string };
  /** Cold-restore candidates re-validated by projection and input admission; a new model-selection event clears them at once and model availability validation must not be skipped. */
  restoredModelSelection?: ModelSelection;
}

export interface ForgeProtocolClientRequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  trace?: ForgeProtocolTrace;
  reannounceIntervalMs?: number;
}

export interface ForgeProtocolAgentServerContext {
  /** This stdio Host has confirmed it can receive catalog source fields; lapses with process shutdown, no catalog cache is stored. */
  sessionDirectorySourceEnabled?: boolean;
  sessionWorkspaceRoutingEnabled?: boolean;
  /** During process exit, a late async materialization must not re-register a session. */
  assertServing?: () => void;
  deps: ForgeProtocolAgentResolvedDependencies;
  logger?: Logger;
  appRuntimePreferences: {
    askUserQuestionAutoResolutionEnabled: boolean;
    modelIoFullRetentionEnabled: boolean;
    modelIoRecordingEnabled?: boolean;
    gitContextSharingEnabled?: boolean;
    /** The host-synced Off-Peak tool-face gate; default false (fail-closed), read by host-parameter-less paths such as v4 cold restore. */
    offPeakToolEnabled: boolean;
    /**
     * The host-synced dynamic-workflow gray-release gate.
     * Default false (fail-closed): with an old Host that does not know this method, or in a startup window not yet synced,
     * the workflow tool face, `/workflow` and the dynamic-workflows skill are all hidden.
     */
    dynamicWorkflowEnabled: boolean;
    /**
     * The gray-release mode arriving in the same row as dynamicWorkflowEnabled (launch.md "On demand: activation").
     * Absent (old Host publishes only a boolean) = alwaysOn; `onDemand` makes createRecord write runtimeConfig.dynamicWorkflowToolsOnDemand.
     */
    dynamicWorkflowMode?: DynamicWorkflowMode;
  };
  // Vertical slice: the v4 conversation channel (subscribe/frames/commands), coexisting with the legacy session/* methods.
  // The construction-order problem (the gateway closure holds context) is converged with optional fields, assigned right after server construction.
  v4Gateway?: ConversationV4Gateway;
  // The meeting point of v4 forward command resolveInteraction and reverse requests (permission/AskUserQuestion).
  // The broker registers deferred, the v4 command face delivers answers (the same instance injected into V4CommandCoreHost via the binder).
  v4Interactions: V4InteractionRegistry;
  // The single-CLI resident session pool. The cold-restore entry waits for the old app.close wrap-up via waitForDeactivation,
  // and protocol requests hold an operation lease, forbidding async handlers interleaving with capacity reclamation.
  sessionResidentPool?: SessionResidentPool;
  sessionLifecycle?: import("../session-lifecycle/index.js").SessionLifecycleController;
  sessionRequestCounts?: Map<string, number>;
  /** The sole owner of the context composition revision number (context-composition/tracker.ts), created on first use. */
  contextCompositionTracker?: import("./context-composition/tracker.js").ContextCompositionRevisionTracker;
  sessions: Map<string, ForgeProtocolSessionRecord>;
  /** Covers only the async creation window, released when it ends; input commands are still queued by the CommandInbox. */
  sessionCreationIds?: Set<string>;
  notify(notification: ForgeProtocolNotification): void;
  requestClient<T>(
    method: ForgeProtocolMethod,
    params: unknown,
    resultSchema: ParamsSchema<T>,
    options?: ForgeProtocolClientRequestOptions,
  ): Promise<T>;
}

/** The protocol error code for a failed server -> client request; thrown by server.ts, translated by code in the adapter layer, no literals scattered in business logic. */
export const PROTOCOL_CLIENT_REQUEST_ERROR_CODES = {
  /** No Spark Protocol client mounted, the request cannot be delivered. */
  noClientAttached: -32020,
  /** The request was cancelled before its answer arrived. */
  cancelled: -32021,
  /** The request timed out waiting for its answer. */
  timedOut: -32022,
} as const;

export class ProtocolRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "ProtocolRequestError";
  }
}

export function isRequest(message: ForgeProtocolMessage): message is ForgeProtocolRequest {
  return "method" in message && "id" in message;
}

export function isNotification(
  message: ForgeProtocolMessage,
): message is ForgeProtocolNotification {
  return "method" in message && !("id" in message);
}

export function isResponse(
  message: ForgeProtocolMessage,
): message is { id: ForgeProtocolRequestId; result: unknown } {
  return "id" in message && "result" in message;
}

export function isErrorResponse(message: ForgeProtocolMessage): message is {
  id: ForgeProtocolRequestId;
  error: { code: number; message: string; data?: unknown };
} {
  return "id" in message && "error" in message;
}

/**
 * Distill a readable field-level summary from a zod (or zod-like) validation error, attached to the "Invalid params" message.
 * Originally only "Invalid params" came back with no word on which field was wrong; the model (a browser evaluate passing a function,
 * coordinates NaN, etc.) had no way to self-correct and kept retrying blindly. Here ZodError.issues is read by duck typing (no zod dependency),
 * assembled into actionable hints like `expression: Expected string, received function`.
 */
function summarizeParamsError(error: unknown): string | undefined {
  const issues = (error as { issues?: Array<{ path?: unknown[]; message?: string }> })?.issues;
  if (!Array.isArray(issues) || issues.length === 0) {
    return undefined;
  }
  const parts = issues.slice(0, 5).map((issue) => {
    const path =
      Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join(".") : "(root)";
    return `${path}: ${issue.message ?? "invalid"}`;
  });
  const more = issues.length > 5 ? ` (+${issues.length - 5} more)` : "";
  return parts.join("; ") + more;
}

export function parseParams<T>(schema: ParamsSchema<T>, params: unknown): T {
  try {
    return schema.parse(params);
  } catch (error) {
    const detail = summarizeParamsError(error);
    throw new ProtocolRequestError(
      -32602,
      detail ? `Invalid params — ${detail}` : "Invalid params",
      error,
    );
  }
}

export function assertExpectedRevision(
  record: ForgeProtocolSessionRecord,
  expectedRevision: number | undefined,
): void {
  if (expectedRevision !== undefined && expectedRevision !== record.stateRevision) {
    throw new ProtocolRequestError(-32009, "Session state revision mismatch", {
      actualRevision: record.stateRevision,
      expectedRevision,
    });
  }
}

export function toProtocolError(error: unknown): {
  code: number;
  data?: unknown;
  message: string;
} {
  if (error instanceof ProtocolRequestError) {
    return { code: error.code, data: error.data, message: error.message };
  }
  if (error instanceof Error) {
    const businessCode = "code" in error && typeof error.code === "string" ? error.code : undefined;
    return {
      code: -32603,
      // The code of business errors such as ModelProtocolError must survive JSON-RPC for the UI.
      // The outer layer stays a JSON-RPC internal error; the stable business code sits in data.code for banner localization.
      // error.context is not passed through: upstream context is not guaranteed JSON-safe, and an error response must not fail a second time on diagnostics.
      data: {
        name: error.name,
        stack: error.stack,
        ...(businessCode ? { code: businessCode } : {}),
      },
      message: error.message,
    };
  }
  return {
    code: -32603,
    message: String(error),
  };
}

export function createProtocolTraceId(_sessionId: SessionId): TraceContext["traceId"] {
  // Bugfix: traceId is an observability chain above the session and must not be assembled from sessionId.
  // The UUID algorithm of agent/contracts is reused here, keeping the trace format consistent between app and agent.
  return createTraceId();
}

export function createProtocolRootTraceContext(
  sessionId: SessionId,
  trace?: ForgeProtocolTrace,
): TraceContext {
  const context = createRootTraceContext({
    sessionId,
    traceId: (trace?.traceId ?? createProtocolTraceId(sessionId)) as TraceContext["traceId"],
  });
  if (trace?.spanId) {
    context.spanId = trace.spanId;
  }
  if (trace?.parentId) {
    context.parentId = trace.parentId;
    context.parentSpanId = trace.parentId;
  }
  return context;
}

export function protocolTraceFromTraceContext(context: TraceContext): ForgeProtocolTrace {
  return {
    traceId: context.traceId,
    ...(context.spanId ? { spanId: context.spanId } : {}),
    ...((context.parentId ?? context.parentSpanId)
      ? { parentId: context.parentId ?? context.parentSpanId }
      : {}),
  };
}

export function requireSession(
  context: ForgeProtocolAgentServerContext,
  sessionId: string,
  options: { deliveryKind?: SparkDeliveryKind; operation?: string } = {},
): ForgeProtocolSessionRecord {
  if (context.sessionLifecycle && !context.sessionLifecycle.isReady(sessionId)) {
    throw new ProtocolRequestError(
      forgeProtocolErrorCodes.sessionUnavailable,
      "Session runtime is not ready",
      { code: "runtimeNotReady" },
    );
  }
  const record = context.sessions.get(sessionId);
  if (!record) {
    // Diagnostics: readSession reads only the active runtime; a missing record must distinguish "cold session not yet restored" from "ID invalidated",
    // not leave the same error text, or there is no telling whether the UI read too early or the task index carried a stale reference.
    context.logger?.warn("Forge Protocol session runtime missing", {
      activeSessionCount: context.sessions.size,
      event: "forge_protocol.session.require_missing",
      hasSessionStore: Boolean(context.deps.sessionStore),
      module: "bootstrap.forge_protocol",
      operation: options.operation ?? "unknown",
      ...(options.deliveryKind ? { deliveryKind: options.deliveryKind } : {}),
      sessionId,
    });
    throw new ProtocolRequestError(
      forgeProtocolErrorCodes.sessionUnavailable,
      `Session is not active: ${sessionId}`,
    );
  }
  return record;
}

export function createProtocolLogger(deps: ForgeProtocolAgentDependencies): Logger | undefined {
  return deps.loggerFactory?.createLogger("forge").child({
    module: "bootstrap.forge_protocol",
  });
}
