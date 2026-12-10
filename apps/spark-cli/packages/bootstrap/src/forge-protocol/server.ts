import { resolve } from "node:path";
import { resolveWorkspaceHookTrustIdentityForWorkspace } from "@spark/adapters/config";
import type { SessionId } from "@spark/contracts";
import {
  sessionLifecycleActivationParamsSchema,
  sessionLifecycleParamsSchema,
  sessionLifecycleSnapshotSchema,
  type SparkWorkspaceRef,
} from "@spark/shared";
import { querySessionDebug } from "./session-debug.js";
import {
  listAiCommentStagedForProtocol,
  resolveAiCommentStagedForProtocol,
} from "./ai-comment-watch.js";
import { offPeakControlParamsSchema, offPeakControlResultSchema } from "@spark/shared";
import { getConversationContextComposition } from "./context-composition/index.js";
import { createNodeNetworkCapture } from "@spark/shared/node";
import { networkCaptureControlSchema, forgeProtocolNotifications } from "@spark/shared";
import {
  sparkPluginsCancelOperationParamsSchema,
  forgeProtocolMethods,
  sparkRuntimeCapabilitiesParamsSchema,
  sparkWorkspaceCancelGenerateTextParamsSchema,
  sparkWorkspaceHookTrustGrantParamsSchema,
} from "@spark/shared";
import type { BrowserControlPort } from "@spark/contracts";
import type {
  McpElicitationRequest,
  McpElicitationResult,
  McpServerNotification,
} from "@spark/contracts";
import { requestMcpElicitation } from "./interaction-broker.js";
import { InMemoryWorkspaceHookPolicyProvider } from "@spark/core";
import {
  V4_METHODS,
  V4_NOTIFICATIONS,
  parseConversationTopic,
  parseSessionsIndexTopic,
  parseWorkspaceConfigTopic,
} from "@spark/shared/forge-protocol-v4";
import type {
  ForgeProtocolError,
  ForgeProtocolMessage,
  ForgeProtocolMethod,
  ForgeProtocolNotification,
  ForgeProtocolRequest,
  ForgeProtocolRequestId,
  ForgeProtocolResponse,
} from "@spark/shared";
import {
  cancelBackgroundTask,
  closeSession,
  releaseSessionsUnderDirectory,
  compactSession,
  createSession,
  forkSession,
  generateWorkspaceText,
  goalSession,
  getTaskTokenUsage,
  getUsageStats,
  listSessions,
  listSessionSubagents,
  readEvents,
  readMessages,
  readSession,
  resumeSession,
  sendPrompt,
  setMode,
  setModel,
  setThoughtLevel,
  stopSession,
  subscribeSession,
} from "./server-operations.js";
import { listChildProcesses } from "./process-child-processes.js";
import { ProtocolRuntimeResources } from "./runtime-resources.js";
import {
  ConversationInputPredictionHandler,
  createInputPredictionSessionLoader,
} from "./input-prediction-handler.js";
import {
  readWorkspacePresentation,
  testProviderModelConnectivity,
} from "./workspace-model-runtime.js";
import {
  addPluginMarketplace,
  configurePlugin,
  describePlugin,
  getPluginsOverview,
  installPlugin,
  listPlugins,
  removePluginMarketplace,
  resetPluginConfig,
  restoreBuiltinPlugin,
  setPluginEnabled,
  setPluginHookConsentHandler,
  setPluginWorkspaceTrust,
  uninstallPlugin,
  updatePlugin,
  updatePluginMarketplace,
  validatePlugin,
} from "./plugins.js";
import {
  getPluginReferenceCatalog,
  resolveSuggestedPluginReference,
} from "./plugin-reference-catalog.js";
import { getSkillReferenceCatalog } from "./skill-reference-catalog.js";
import { readPluginUserOptions } from "./plugin-user-options.js";
import { getPluginMentionItems } from "./plugin-mention-items.js";
import {
  deleteSavedWorkflowOp,
  getSavedWorkflowOp,
  listSavedWorkflowRunsOp,
  listSavedWorkflowsOp,
  moveSavedWorkflowOp,
  updateSavedWorkflowMetaOp,
} from "./saved-workflows.js";
import { findSavedWorkflowForRunOp, saveSavedWorkflowFromRunOp } from "./saved-workflows-run.js";
import { listMcpServers, setWorkspaceMcpTrust } from "./mcp.js";
import {
  callMcpUiTool,
  sampleMcpUi,
  cancelMcpUiSampling,
  cancelMcpUiToolCall,
  listMcpUiResourceTemplates,
  listMcpUiResources,
  claimMcpUiAppToolCall,
  registerMcpUiAppTools,
  resolveMcpUiAppToolCall,
  unregisterMcpUiAppTools,
  readMcpUiResource,
  readMcpUiResourceForUi,
  routeMcpServerNotification,
  subscribeMcpUiResource,
  unsubscribeMcpUiResource,
} from "./mcp-ui/index.js";
import { listPluginUiSurfaces } from "./plugin-ui-surfaces.js";
import { updateInteractionPreferences } from "./interaction-preferences.js";
import { refreshProviderRegistry, updateAccountProviderConfig } from "./account-provider-config.js";
import { updateModelIoPreferences } from "./model-io-preferences.js";
import { updateOffPeakToolPolicy } from "./off-peak-tool-policy.js";
import { updateDynamicWorkflowPolicy } from "./dynamic-workflow-policy.js";
import { grantWorkspaceHookTrustForProtocol } from "./workspace-hook-trust.js";
import {
  V4InteractionRegistry,
  resolveV4InteractionRegistryOptionsFromEnv,
} from "../forge-protocol-v4/interaction-registry.js";
import { createConversationV4Gateway } from "./v4-bridge.js";
import {
  createSessionResidentPoolHost,
  getSessionLifecycle,
  shutdownSessionRuntime,
} from "./session-residency.js";
import {
  measureSessionData,
  purgeSessionData,
  restoreSessions,
  previewSessionDeletion,
  previewSessionDeletions,
  executeSessionDeletion,
} from "./session-data/index.js";
import {
  DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT,
  SessionResidentPool,
} from "./session-resident-pool.js";
import { createProtocolBrowserControlBroker } from "./browser-control-broker.js";
import {
  createProtocolLogger,
  isErrorResponse,
  isNotification,
  isRequest,
  isResponse,
  PROTOCOL_CLIENT_REQUEST_ERROR_CODES,
  ProtocolRequestError,
  type ParamsSchema,
  parseParams,
  toProtocolError,
  type ForgeProtocolClientRequestOptions,
  type ForgeProtocolAgentDependencies,
  type ForgeProtocolAgentServerContext,
  type ForgeProtocolSessionRecord,
} from "./server-types.js";
import { createInMemorySessionEventStore } from "@spark/contracts";

export type { ForgeProtocolAgentDependencies, ForgeProtocolSessionRecord };

import { closeMcpUiInstance, openMcpUiInstance, validateMcpUiInstance } from "./mcp-ui/index.js";
const PLUGIN_PREPARATION_MUTATION_METHODS = new Set<string>([
  forgeProtocolMethods.pluginsSetEnabled,
  forgeProtocolMethods.pluginsInstall,
  forgeProtocolMethods.pluginsUninstall,
  forgeProtocolMethods.pluginsUpdate,
  forgeProtocolMethods.pluginsRestoreBuiltin,
  forgeProtocolMethods.pluginsConfigure,
  forgeProtocolMethods.pluginsMarketplaceAdd,
  forgeProtocolMethods.pluginsMarketplaceRemove,
  forgeProtocolMethods.pluginsMarketplaceUpdate,
]);

const MAX_CLIENT_REQUEST_REANNOUNCE_INTERVAL_MS = 10_000;

type ForgeProtocolOutboundMessage = ForgeProtocolNotification | ForgeProtocolRequest;

/**
 * After the Trust store lands on disk, each session coordinator
 * in-memory mirror (loaded only at creation) does not update by itself; an already-trusted Hook kept being refused and the banner pendingCount
 * stayed stale. After a pretrust authorization succeeds, every matching active session is notified by workspaceKey to reload.
 * Exported standalone as a pure scheduling function (no network, no events), so regression tests can construct the sessions Map directly.
 */
export async function notifyWorkspaceHookTrustGrantSessions(input: {
  grantedWorkspace?: SparkWorkspaceRef;
  sessions: Map<string, ForgeProtocolSessionRecord>;
}): Promise<void> {
  if (!input.grantedWorkspace) return;
  // A Trust record is shared by Trust identity (D23): after the source repo grants, its managed-worktree
  // sessions in the same process must reload too; filtering by workspaceKey would miss the worktrees. Cross-process notification is the Host job.
  const trustIdentityOf = (workspace: SparkWorkspaceRef) =>
    resolveWorkspaceHookTrustIdentityForWorkspace({
      workspacePath: resolve(workspace.workspacePath),
      ...(workspace.workspaceIdentity?.trim()
        ? { workspaceIdentity: workspace.workspaceIdentity.trim() }
        : {}),
    });
  const granted = await trustIdentityOf(input.grantedWorkspace);
  const records = [...input.sessions.values()];
  const identities = await Promise.all(records.map((record) => trustIdentityOf(record.workspace)));
  await Promise.all(
    records
      .filter((_record, index) => identities[index] === granted)
      .map((record) => record.app.reloadWorkspaceHookTrust()),
  );
}

function collectResidencySessionIds(params: unknown): string[] {
  if (!params || typeof params !== "object") return [];
  const candidate = params as {
    commands?: unknown;
    sessionId?: unknown;
    topic?: unknown;
  };
  const sessionIds = new Set<string>();
  if (typeof candidate.sessionId === "string" && candidate.sessionId.length > 0) {
    sessionIds.add(candidate.sessionId);
  }
  if (typeof candidate.topic === "string") {
    const topicSessionId = parseConversationTopic(candidate.topic);
    if (topicSessionId) sessionIds.add(topicSessionId);
  }
  if (Array.isArray(candidate.commands)) {
    for (const command of candidate.commands) {
      if (!command || typeof command !== "object") continue;
      const sessionId = (command as { sessionId?: unknown }).sessionId;
      if (typeof sessionId === "string" && sessionId.length > 0) {
        sessionIds.add(sessionId);
      }
    }
  }
  return [...sessionIds];
}

function getPluginOperationId(params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const operationId = (params as { operationId?: unknown }).operationId;
  return typeof operationId === "string" && operationId.trim().length > 0
    ? operationId.trim()
    : undefined;
}

function getOperationId(params: unknown): string | undefined {
  if (!params || typeof params !== "object") return undefined;
  const operationId = (params as { operationId?: unknown }).operationId;
  return typeof operationId === "string" && operationId.trim().length > 0
    ? operationId.trim()
    : undefined;
}

export interface ForgeProtocolPostResponseBatch {
  readonly messages: readonly ForgeProtocolOutboundMessage[];
  commit(): boolean;
}

interface PendingClientRequest<T> {
  method: string;
  reject: (error: Error) => void;
  resolve: (value: T) => void;
  resultSchema: ParamsSchema<T>;
  requestKeys: Set<string>;
  signal?: AbortSignal;
  timeout?: ReturnType<typeof setTimeout>;
  reannounceTimer?: ReturnType<typeof setTimeout>;
  abortHandler?: () => void;
}

export class ForgeProtocolAgentServer {
  private readonly networkCapture = createNodeNetworkCapture("cli", (batch) => {
    this.messageSink?.({
      method: forgeProtocolNotifications.processNetworkRequests,
      params: batch,
    });
  });
  private readonly runtimeResources: ProtocolRuntimeResources;
  private shutdownPromise?: Promise<void>;
  readonly browserControlPort: BrowserControlPort;
  /**
   * The minimal context the official MCP identity-header port needs.
   * The MCP connection pool is constructed before the server, so the closure-held reference is backfilled once the server is ready -
   * the same construction-order convergence as v4Gateway. Only requestClient is exposed, never the whole context.
   */
  /** MCP server initiated elicitation/create -> user question. */
  requestMcpElicitation(
    request: McpElicitationRequest,
    options?: { signal?: AbortSignal },
  ): Promise<McpElicitationResult> {
    return requestMcpElicitation(this.context, request, options);
  }

  /** MCP server notification -> session live event / agent log. */
  handleMcpNotification(notification: McpServerNotification): void {
    routeMcpServerNotification(this.context, notification);
  }

  get officialMcpAuthRequestContext(): Pick<ForgeProtocolAgentServerContext, "requestClient"> {
    return this.context;
  }

  private messageSink?: (message: ForgeProtocolOutboundMessage) => void;
  private clientDisconnectError?: Error;
  private readonly context: ForgeProtocolAgentServerContext;
  private readonly logger;
  private readonly pendingClientRequests = new Map<string, PendingClientRequest<unknown>>();
  private readonly pluginOperationControllers = new Map<string, AbortController>();
  private readonly workspaceGenerateTextControllers = new Map<string, AbortController>();
  private readonly inputPrediction: ConversationInputPredictionHandler;
  /**
   * The subscribe initial frame is isolated by JSON-RPC request id. The connection must take first,
   * then write the response line, finally write notifications in array order; timing must not be guessed from microtasks.
   */
  private readonly postResponseOutbox = new Map<
    ForgeProtocolRequestId,
    ForgeProtocolPostResponseBatch
  >();
  private nextClientRequestId = 1;

  constructor(deps: ForgeProtocolAgentDependencies) {
    this.runtimeResources = new ProtocolRuntimeResources((options) =>
      deps.createSparkApp({
        ...options,
        ...(deps.pluginPreparation ? { pluginPreparation: deps.pluginPreparation } : {}),
        ...(deps.pluginDiscovery ? { pluginDiscovery: deps.pluginDiscovery } : {}),
      }),
    );
    const resolvedDeps = {
      ...deps,
      createSparkApp: this.runtimeResources.create,
      // The default turn-window retention policy.
      createSessionEventStore:
        deps.createSessionEventStore ?? (() => createInMemorySessionEventStore()),
      workspaceHookPolicyProvider:
        deps.workspaceHookPolicyProvider ?? new InMemoryWorkspaceHookPolicyProvider(),
    };
    this.logger = createProtocolLogger(resolvedDeps);
    this.context = {
      assertServing: () => this.runtimeResources.assertServing(),
      deps: resolvedDeps,
      logger: this.logger,
      appRuntimePreferences: {
        askUserQuestionAutoResolutionEnabled: false,
        modelIoFullRetentionEnabled: false,
        modelIoRecordingEnabled: false,
        gitContextSharingEnabled: true,
        offPeakToolEnabled: false,
        // The dynamic-workflow gray-release gate is fail-closed: the Host must explicitly workspace/updateDynamicWorkflowPolicy
        // to turn it on.
        dynamicWorkflowEnabled: false,
      },
      notify: (notification) => this.messageSink?.(notification),
      requestClient: (method, params, resultSchema, options) =>
        this.requestClient(method, params, resultSchema, options),
      sessions: new Map<string, ForgeProtocolSessionRecord>(),
      // The interaction answer registry (the meeting point of broker reverse requests and v4 resolveInteraction commands).
      v4Interactions: new V4InteractionRegistry(
        resolveV4InteractionRegistryOptionsFromEnv(deps.env ?? process.env),
      ),
    };
    // The v4 channel: the gateway closure holds context as the frame exit and command side effects, hung back right after construction.
    this.context.v4Gateway = createConversationV4Gateway(this.context);
    this.inputPrediction = new ConversationInputPredictionHandler({
      loadSession: createInputPredictionSessionLoader({
        sessions: this.context.sessions,
        sessionStore: resolvedDeps.sessionStore,
      }),
      logger: this.logger,
    });
    this.browserControlPort = createProtocolBrowserControlBroker(this.context);
    const sessionResidentTargetCount =
      deps.sessionResidentPoolOptions?.targetCount ?? deps.sessionResidentTargetCount;
    const sessionResidentHighWaterCount =
      deps.sessionResidentPoolOptions?.highWaterCount ??
      (sessionResidentTargetCount === undefined
        ? undefined
        : Math.max(DEFAULT_SESSION_RESIDENT_HIGH_WATER_COUNT, sessionResidentTargetCount));
    // The single-CLI resident session pool: protocol request release converges proactively, the resource sampler is only a backstop.
    this.context.sessionResidentPool = new SessionResidentPool(
      createSessionResidentPoolHost(this.context),
      {
        ...deps.sessionResidentPoolOptions,
        // A legacy target once covered high/low at once, collapsing the hysteresis window to 0; only low is covered.
        // When only target is configured and it exceeds the default high, the implicit high is raised; explicitly illegal combinations are still refused by the pool.
        highWaterCount: sessionResidentHighWaterCount,
        targetCount: sessionResidentTargetCount,
      },
    );
  }

  /** The low-frequency sampler backstop entry; normal convergence is triggered by each protocol request operation lease release. */
  rebalanceResidentSessions(): void {
    this.context.sessionResidentPool?.rebalance();
  }

  /**
   * Borrow the same 60s tick for time-based backstop eviction of the event store:
   * a subagent child session has only one turn and never sees the next turn_started, so it can only be cleared by time. Returns the evicted count.
   */
  pruneSessionEventStores(nowMs: number = Date.now()): number {
    let evicted = 0;
    for (const record of this.context.sessions.values()) {
      evicted += record.eventStore.pruneTransientEvents?.(nowMs) ?? 0;
    }
    return evicted;
  }

  /** The same 60s tick: release detached subagent child publishers that are terminal, subscriber-less and record-less. */
  pruneDetachedChildPublishers(nowMs: number = Date.now()): number {
    return this.context.v4Gateway?.pruneDetachedChildPublishers(nowMs) ?? 0;
  }

  /**
   * In-memory diagnostic counters; full event stats keep the 60s cadence and never touch session state.
   * getStats scans historical events; the 15s allocation diagnostics must skip it, avoiding CPU overhead from collection in long conversations.
   */
  collectMemoryDiagnostics(options?: { includeEventStats?: boolean }): Record<string, number> {
    const counters: Record<string, number> = {
      sessions: this.context.sessions.size,
    };
    if (options?.includeEventStats !== false) {
      counters.eventRows = 0;
      counters.eventEvicted = 0;
      counters.eventTransientRetained = 0;
      for (const record of this.context.sessions.values()) {
        const stats = record.eventStore.getStats?.();
        counters.eventRows += stats?.events ?? 0;
        counters.eventEvicted += stats?.evictedEvents ?? 0;
        counters.eventTransientRetained += stats?.retainedTransient ?? 0;
      }
    }
    const v4 = this.context.v4Gateway?.collectMemoryDiagnostics();
    if (v4) {
      for (const [key, value] of Object.entries(v4)) {
        counters[`v4.${key}`] = value;
      }
    }
    return counters;
  }

  setNotificationSink(sink: (message: ForgeProtocolOutboundMessage) => void): void {
    this.runtimeResources.assertServing();
    this.clientDisconnectError = undefined;
    this.messageSink = sink;
  }

  disconnectClient(error: Error): void {
    this.networkCapture.setCaptureId(null);
    this.clientDisconnectError = error;
    // After the connection closes, reverse requests can no longer get responses; pending must be ended first,
    // or a handler materializing a Session would block the connection close flow.
    const pendingRequests = new Set(this.pendingClientRequests.values());
    for (const pending of pendingRequests) {
      this.cleanupClientRequest(pending);
      pending.reject(error);
    }
    // Bug reason: after Server Core is SIGKILLed, the Agent stdin receives EOF, but the connection close
    // only refused reverse requests and never interrupted foreground execution already inside the Bash/tool loop. transport would keep
    // waiting for that request to end naturally, leaving the old Agent an orphan of PPID 1 writing files outside the new Core generation.
    // The protocol owner disappearing is the termination boundary of all foreground execution in this process; it must be cancelled in step.
    for (const record of this.context.sessions.values()) {
      try {
        record.app.runtime.stopActiveForegroundExecution?.({
          reason: "Forge Protocol owner disconnected",
        });
      } catch (cause) {
        this.logger?.warn("Failed to stop foreground execution after protocol disconnect", {
          errorType: cause instanceof Error ? cause.name : typeof cause,
          sessionId: record.app.sessionId,
        });
      }
      record.activeAbortController?.abort(error);
    }
    for (const controller of this.workspaceGenerateTextControllers.values()) {
      controller.abort(error);
    }
    this.workspaceGenerateTextControllers.clear();
    this.inputPrediction.dispose(error);
    for (const controller of this.pluginOperationControllers.values()) {
      controller.abort(error);
    }
    this.pluginOperationControllers.clear();
  }

  /** Process resource close; not the session/close that deletes the product session / publishes session.removed. */
  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    // An abort listener can re-enter synchronously; the same close result is claimed before any owner is notified.
    const shutdown = Promise.withResolvers<void>();
    this.shutdownPromise = shutdown.promise;
    const closingResources = this.runtimeResources.close();
    const closingSessions: Promise<void>[] = [];
    const error = new Error("Forge Protocol runtime stopping");
    this.disconnectClient(error);
    this.messageSink = undefined;
    this.clearPostResponseMessages();
    for (const controller of this.pluginOperationControllers.values()) controller.abort(error);
    for (const controller of this.workspaceGenerateTextControllers.values())
      controller.abort(error);
    for (const record of this.context.sessions.values()) {
      record.activeAbortController?.abort(error);
      if (getSessionLifecycle(this.context).isReady(record.app.sessionId)) {
        closingSessions.push(shutdownSessionRuntime(this.context, record.app.sessionId));
        continue;
      }
      try {
        record.unsubscribe?.();
      } catch {
        this.logger?.warn("Session unsubscribe failed during protocol shutdown", {
          event: "forge_protocol.session.unsubscribe.failed",
        });
      }
    }
    void Promise.allSettled([closingResources, ...closingSessions]).then((results) => {
      const errors = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (errors.length)
        shutdown.reject(new AggregateError(errors, "Protocol runtime shutdown failed"));
      else shutdown.resolve();
    });
    return this.shutdownPromise;
  }

  /** Release the projection after the bounded app drain ends; must run even if some app.close hangs. */
  disposeProjections(): void {
    this.context.v4Gateway?.dispose();
    this.context.sessions.clear();
  }

  /** Take a request post-response messages once; a repeated take returns an empty array. */
  takePostResponseMessages(requestId: ForgeProtocolRequestId): ForgeProtocolOutboundMessage[] {
    const batch = this.takePostResponseBatch(requestId);
    batch?.commit();
    return [...(batch?.messages ?? [])];
  }

  /** Production NDJSON takes the whole batch; commit is called only after every write succeeds. */
  takePostResponseBatch(requestId: ForgeProtocolRequestId): ForgeProtocolPostResponseBatch | null {
    const batch = this.postResponseOutbox.get(requestId) ?? null;
    this.postResponseOutbox.delete(requestId);
    return batch;
  }

  /** Release not-yet-written initial frame references on connection close / server dispose. */
  clearPostResponseMessages(): void {
    this.postResponseOutbox.clear();
  }

  async handleMessage(
    message: ForgeProtocolMessage,
  ): Promise<ForgeProtocolError | ForgeProtocolResponse | undefined> {
    this.runtimeResources.assertServing();
    if (isResponse(message)) {
      this.resolveClientRequest(message.id, message.result);
      return undefined;
    }
    if (isErrorResponse(message)) {
      this.rejectClientRequest(
        message.id,
        new ProtocolRequestError(message.error.code, message.error.message, message.error.data),
      );
      return undefined;
    }
    if (isRequest(message)) {
      return await this.handleRequest(message);
    }
    if (isNotification(message)) {
      if (message.method === forgeProtocolMethods.processNetworkCapture) {
        const control = networkCaptureControlSchema.safeParse(message.params);
        if (control.success) this.networkCapture.setCaptureId(control.data.captureId);
        return undefined;
      }
      this.logger?.debug("Forge Protocol notification ignored", {
        event: "forge_protocol.notification.ignored",
        method: message.method,
        module: "bootstrap.forge_protocol",
      });
    }
    return undefined;
  }

  private async handleRequest(
    request: ForgeProtocolRequest,
  ): Promise<ForgeProtocolError | ForgeProtocolResponse> {
    // A request id may be reused after the previous request completes; a new request must not inherit an unconsumed old outbox.
    this.postResponseOutbox.delete(request.id);
    let releaseResidencyOperation: (() => void) | undefined;
    const deletionRequest =
      request.method === V4_METHODS.sessionDeletionPreview ||
      request.method === V4_METHODS.sessionDeletionPreviewBatch ||
      request.method === V4_METHODS.sessionDeletionExecute;
    const requestSessionIds = deletionRequest ? [] : collectResidencySessionIds(request.params);
    const requestCounts = (this.context.sessionRequestCounts ??= new Map<string, number>());
    // An async request whose run state has not yet entered busy must also block deletion, avoiding restore and deletion interleaving during confirmation.
    for (const id of requestSessionIds) requestCounts.set(id, (requestCounts.get(id) ?? 0) + 1);
    const changesPlugins = PLUGIN_PREPARATION_MUTATION_METHODS.has(request.method);
    // Validation still runs by source metadata before the change; invalidation only after completion, so one write does not repeatedly break concurrent reads.
    try {
      // Subscribe hydration, workspace config and resume can all span awaits. Looking only at
      // the current session state, the sampler would close it while the handler still holds the old record. The process-level lease
      // covers the whole request; recognizable sessionIds additionally feed the cold-restore gate and LRU touch.
      const lifecycleQuery = request.method === forgeProtocolMethods.sessionLifecycleGetState;
      const lifecycleMutation =
        request.method === forgeProtocolMethods.sessionLifecycleEnsureReady ||
        request.method === forgeProtocolMethods.sessionLifecycleStop ||
        request.method === forgeProtocolMethods.sessionLifecycleRestart;
      // A query must neither renew nor trigger reclamation. Lifecycle changes use the process lease; per-session mutual exclusion is managed by the owner.
      const sessionIds = lifecycleMutation ? [] : collectResidencySessionIds(request.params);
      if (!lifecycleQuery) {
        // If auto-reload eligibility was claimed first, a new request takes its lease only after the new instance is ready and must not leave input in the old Inbox.
        for (const id of sessionIds) {
          const flight = this.context.sessionLifecycle?.idleRestartInProgress(id);
          if (flight) await flight;
        }
        releaseResidencyOperation =
          await this.context.sessionResidentPool?.acquireOperation(sessionIds);
      }
      if (!deletionRequest)
        for (const id of collectResidencySessionIds(request.params))
          await this.context.deps.sessionStore?.assertSessionNotDeleting?.(id as SessionId);
      const result = await this.dispatchRequest(request);
      return this.ok(request.id, result);
    } catch (error) {
      this.postResponseOutbox.delete(request.id);
      const protocolError = toProtocolError(error);
      return this.fail(request.id, protocolError.code, protocolError.message, protocolError.data);
    } finally {
      if (changesPlugins) {
        this.context.deps?.pluginPreparation?.invalidate();
        this.context.deps?.pluginDiscovery?.invalidate?.();
      }
      releaseResidencyOperation?.();
      for (const id of requestSessionIds) {
        const remaining = (requestCounts.get(id) ?? 1) - 1;
        if (remaining) requestCounts.set(id, remaining);
        else requestCounts.delete(id);
      }
    }
  }

  private async dispatchRequest(request: ForgeProtocolRequest) {
    switch (request.method) {
      // ---- v4 conversation channel (vertical slice, coexisting with legacy session/*) ----
      case V4_METHODS.connectionFlow: {
        this.requireV4Gateway().setConnectionFlowState(request.params);
        return {};
      }
      case V4_METHODS.conversationSubscribe: {
        // The same subscribe method dispatches by topic prefix:
        // sessions-index/* -> list subscription; workspace-config/* -> config catalog subscription; otherwise conversation.
        const gateway = this.requireV4Gateway();
        const topic = (request.params as { topic?: unknown } | null)?.topic;
        let dispatch;
        if (typeof topic === "string" && parseSessionsIndexTopic(topic) !== null) {
          dispatch = await gateway.subscribeSessionsIndexReserved(request.params);
        } else if (typeof topic === "string" && parseWorkspaceConfigTopic(topic) !== null) {
          dispatch = await gateway.subscribeWorkspaceConfigReserved(request.params);
        } else {
          dispatch = await gateway.subscribeReserved(request.params);
        }
        if (dispatch.initialWires.length > 0) {
          this.postResponseOutbox.set(request.id, {
            messages: dispatch.initialWires.map((wire) => ({
              method: V4_NOTIFICATIONS.conversationFrame,
              params: wire,
            })),
            commit: dispatch.commit,
          });
        }
        return { ack: dispatch.ack };
      }
      case V4_METHODS.conversationResync: {
        // same-sub recovery and subscribe share the deterministic post-response outbox; the common
        // response stays strict ACK-only, and physical recovery can only be sent after the ACK line.
        const dispatch = this.requireV4Gateway().resyncReserved(request.params);
        if (dispatch.initialWires.length > 0) {
          this.postResponseOutbox.set(request.id, {
            messages: dispatch.initialWires.map((wire) => ({
              method: V4_NOTIFICATIONS.conversationFrame,
              params: wire,
            })),
            commit: dispatch.commit,
          });
        }
        return { ack: dispatch.ack };
      }
      case V4_METHODS.conversationUnsubscribe: {
        // topic + subscriptionId + connectionId hit exactly one publisher; broadcasting by a bare
        // subId across conversation/sessions-index/workspace-config is forbidden.
        this.requireV4Gateway().unsubscribe(request.params);
        return {};
      }
      // ---- row-paging queries (separate branch, easier to merge with frame-dispatch changes) ----
      case V4_METHODS.conversationRowsRange:
        return await this.requireV4Gateway().rowsRange(request.params);
      // Phone input prediction: read-only, stateless; a new same-session request replaces the old one.
      case V4_METHODS.conversationInputPrediction:
        return await this.inputPrediction.handle(request.params);
      case V4_METHODS.conversationPlans:
        return await this.requireV4Gateway().plans(request.params);
      case V4_METHODS.backgroundBashOutput:
        return await this.requireV4Gateway().backgroundBashOutput(request.params);
      case V4_METHODS.offPeakControl: {
        const params = offPeakControlParamsSchema.parse(request.params);
        const record = this.context.sessions.get(params.sessionId);
        // Lifecycle exists only in a resident runtime; a ticket swap must not restore a cold session or replay the original input.
        return offPeakControlResultSchema.parse(
          record ? await record.app.runtime.controlOffPeakExecution(params) : { accepted: false },
        );
      }
      case V4_METHODS.conversationFileChanges:
        return await this.requireV4Gateway().fileChanges(request.params);
      case V4_METHODS.conversationFileRewindPreview:
        return await this.requireV4Gateway().fileRewindPreview(request.params);
      // Workflow run event-log paging (read-only, stateless, timeout-resend safe; a new method is skew-safe by nature).
      case V4_METHODS.conversationWorkflowRunEvents:
        return await this.requireV4Gateway().workflowRunEvents(request.params);
      // dwf run enumeration (the discovery query after a restart).
      case V4_METHODS.conversationWorkflowRuns:
        return await this.requireV4Gateway().workflowRuns(request.params);
      // The three read faces of dwf user-facing artifacts. Same family: read-only, stateless,
      // timeout-resend safe; ArtifactRead authorization sits on the host port side, the gateway only validates params and chunking.
      case V4_METHODS.conversationWorkflowRunArtifacts:
        return await this.requireV4Gateway().workflowRunArtifacts(request.params);
      case V4_METHODS.conversationWorkflowRunArtifactData:
        return await this.requireV4Gateway().workflowRunArtifactData(request.params);
      case V4_METHODS.conversationWorkflowRunArtifactRead:
        return await this.requireV4Gateway().workflowRunArtifactRead(request.params);
      // The two read faces of the dwf workspace transcript. Same family.
      case V4_METHODS.conversationWorkflowRunWorkspace:
        return await this.requireV4Gateway().workflowRunWorkspace(request.params);
      case V4_METHODS.conversationWorkflowRunNodeResult:
        return await this.requireV4Gateway().workflowRunNodeResult(request.params);
      // Attachments may only go through small RPC transactions; a full-data attachment/put single line is forbidden.
      case V4_METHODS.attachmentBegin:
        return await this.requireV4Gateway().attachmentBegin(request.params);
      case V4_METHODS.attachmentChunk:
        return await this.requireV4Gateway().attachmentChunk(request.params);
      case V4_METHODS.attachmentCommit:
        return await this.requireV4Gateway().attachmentCommit(request.params);
      case V4_METHODS.attachmentAbort:
        await this.requireV4Gateway().attachmentAbort(request.params);
        return {};
      case V4_METHODS.attachmentRead:
        return await this.requireV4Gateway().attachmentRead(request.params);
      case V4_METHODS.conversationAttachmentRead:
        return await this.requireV4Gateway().conversationAttachmentRead(request.params);
      case V4_METHODS.conversationAttachmentStat:
        return await this.requireV4Gateway().conversationAttachmentStat(request.params);
      case V4_METHODS.attachmentPreviewSource:
        return await this.requireV4Gateway().attachmentPreviewSource(request.params);
      // ---- usage queries (additive): same data-access layer as the legacy usage/stats, session/usage
      // (usage store aggregation), only renamed into the v4 namespace - not via v4Gateway (no session projection dependency),
      // nor via the legacy op dispatch (no bridge). The legacy case stays until the legacy words are deleted (old host version compatibility). ----
      case V4_METHODS.usageStats:
        return await getUsageStats(this.context, request.params);
      case V4_METHODS.conversationUsage:
        return await getTaskTokenUsage(this.context, request.params);
      case V4_METHODS.conversationContextComposition:
        return await getConversationContextComposition(this.context, request.params);
      // Thorough project-data deletion: not via the v4Gateway session projection, operating directly on this process store and session registry.
      case V4_METHODS.sessionDeletionPreview:
        return previewSessionDeletion(this.context, request.params);
      case V4_METHODS.sessionDeletionPreviewBatch:
        return previewSessionDeletions(this.context, request.params);
      case V4_METHODS.sessionDeletionExecute:
        return executeSessionDeletion(this.context, request.params);
      case V4_METHODS.sessionDataMeasure:
        return await measureSessionData(this.context, request.params);
      case V4_METHODS.sessionRestore:
        return await restoreSessions(this.context, request.params);
      case V4_METHODS.sessionDataPurge:
        return await purgeSessionData(this.context, request.params);
      case V4_METHODS.command:
        return this.requireV4Gateway().handleCommand(request.params);
      case V4_METHODS.commandsQuery:
        return this.requireV4Gateway().queryCommands(request.params);
      case V4_METHODS.sessionsIndexReconcile:
        return this.requireV4Gateway().reconcileSessions(request.params);
      case forgeProtocolMethods.sessionCreate:
        return await createSession(this.context, request.params, request.trace);
      case forgeProtocolMethods.sessionLifecycleGetState: {
        const { sessionId } = parseParams(sessionLifecycleParamsSchema, request.params);
        return sessionLifecycleSnapshotSchema.parse(
          await getSessionLifecycle(this.context).getState(sessionId),
        );
      }
      case forgeProtocolMethods.sessionLifecycleStop: {
        const { sessionId } = parseParams(sessionLifecycleParamsSchema, request.params);
        await getSessionLifecycle(this.context).stop(sessionId);
        return { completed: true as const };
      }
      case forgeProtocolMethods.sessionLifecycleEnsureReady:
      case forgeProtocolMethods.sessionLifecycleRestart: {
        const { sessionId, workspace } = parseParams(
          sessionLifecycleActivationParamsSchema,
          request.params,
        );
        const lifecycle = getSessionLifecycle(this.context);
        if (request.method === forgeProtocolMethods.sessionLifecycleEnsureReady)
          await lifecycle.ensureReady(sessionId, workspace);
        else await lifecycle.restart(sessionId, workspace);
        return { completed: true as const };
      }
      case forgeProtocolMethods.sessionResume:
        return await resumeSession(this.context, request.params);
      case forgeProtocolMethods.sessionList:
        return await listSessions(this.context, request.params);
      case forgeProtocolMethods.sessionSubagents:
        return await listSessionSubagents(this.context, request.params);
      case forgeProtocolMethods.sessionRead:
        return await readSession(this.context, request.params);
      case forgeProtocolMethods.sessionMessages:
        return await readMessages(this.context, request.params);
      case forgeProtocolMethods.sessionEvents:
        return await readEvents(this.context, request.params);
      case forgeProtocolMethods.sessionSubscribe:
        return await subscribeSession(this.context, request.params);
      case forgeProtocolMethods.sessionSend:
        return await sendPrompt(this.context, request.params);
      case forgeProtocolMethods.sessionStop:
        return await stopSession(this.context, request.params);
      case forgeProtocolMethods.sessionCancelBackgroundTask:
        return await cancelBackgroundTask(this.context, request.params);
      case forgeProtocolMethods.sessionFork:
        return await forkSession(this.context, request.params);
      case forgeProtocolMethods.sessionCompact:
        return await compactSession(this.context, request.params);
      case forgeProtocolMethods.sessionGoal:
        return await goalSession(this.context, request.params);
      case forgeProtocolMethods.sessionSetModel:
        return await setModel(this.context, request.params);
      case forgeProtocolMethods.sessionSetThoughtLevel:
        return await setThoughtLevel(this.context, request.params);
      case forgeProtocolMethods.sessionSetMode:
        return await setMode(this.context, request.params);
      case forgeProtocolMethods.aiCommentWatchListStaged:
        return listAiCommentStagedForProtocol(request.params);
      case forgeProtocolMethods.aiCommentWatchResolve:
        return await resolveAiCommentStagedForProtocol(this.context, request.params);
      case forgeProtocolMethods.sessionClose:
        return await closeSession(this.context, request.params);
      case forgeProtocolMethods.sessionReleaseUnderDirectory:
        return await releaseSessionsUnderDirectory(this.context, request.params);
      case forgeProtocolMethods.workspaceReadPresentation:
        return await readWorkspacePresentation(this.context, request.params);
      case forgeProtocolMethods.workspaceHookTrustGrant: {
        const grantResult = await grantWorkspaceHookTrustForProtocol(request.params, {
          appVersion: this.context.deps.version,
          policyProvider: this.context.deps.workspaceHookPolicyProvider,
        });
        if (grantResult.accepted) {
          const grantedParams = sparkWorkspaceHookTrustGrantParamsSchema.safeParse(request.params);
          await notifyWorkspaceHookTrustGrantSessions({
            // The dispatch-layer params are weakly typed; grant internals already parsed them with the same schema. Here
            // safeParse only extracts workspace for matching; a failure skips the notification (defensive, normally always succeeds).
            grantedWorkspace: grantedParams.success ? grantedParams.data.workspace : undefined,
            sessions: this.context.sessions,
          });
        }
        return grantResult;
      }
      case forgeProtocolMethods.providerUpdateAccountConfig:
        return await updateAccountProviderConfig(this.context, request.params);
      case forgeProtocolMethods.providerRefreshRegistry:
        return await refreshProviderRegistry(this.context, request.params);
      case forgeProtocolMethods.workspaceUpdateInteractionPreferences:
        return await updateInteractionPreferences(this.context, request.params);
      case forgeProtocolMethods.workspaceUpdateModelIoPreferences:
        return await updateModelIoPreferences(this.context, request.params);
      case forgeProtocolMethods.workspaceUpdateOffPeakToolPolicy:
        return await updateOffPeakToolPolicy(this.context, request.params);
      case forgeProtocolMethods.workspaceUpdateDynamicWorkflowPolicy:
        return await updateDynamicWorkflowPolicy(this.context, request.params);
      case forgeProtocolMethods.workspaceGenerateText:
        return await this.withWorkspaceGenerateTextSignal(request, (signal) =>
          generateWorkspaceText(this.context, request.params, signal),
        );
      case forgeProtocolMethods.workspaceCancelGenerateText:
        return this.cancelWorkspaceGenerateText(request.params);
      case forgeProtocolMethods.providerTestModelConnectivity:
        return await testProviderModelConnectivity(this.context, request.params);
      case forgeProtocolMethods.workspaceMcpTrust:
        return await setWorkspaceMcpTrust(this.context, request.params);
      case forgeProtocolMethods.mcpList:
        return await listMcpServers(this.context, request.params);
      case forgeProtocolMethods.mcpReadResource:
        return await readMcpUiResource(this.context, request.params);
      case forgeProtocolMethods.mcpUiOpenInstance:
        return openMcpUiInstance(this.context, request.params);
      case forgeProtocolMethods.mcpUiValidateInstance:
        return validateMcpUiInstance(this.context, request.params);
      case forgeProtocolMethods.mcpUiCloseInstance:
        return closeMcpUiInstance(this.context, request.params);
      case forgeProtocolMethods.mcpUiSampling:
        return sampleMcpUi(this.context, request.params);
      case forgeProtocolMethods.mcpUiCancelSampling:
        return cancelMcpUiSampling(this.context, request.params);
      case forgeProtocolMethods.mcpUiCallTool:
        return await callMcpUiTool(this.context, request.params);
      case forgeProtocolMethods.mcpUiCancelCall:
        return await cancelMcpUiToolCall(this.context, request.params);
      case forgeProtocolMethods.mcpUiReadResource:
        return await readMcpUiResourceForUi(this.context, request.params);
      case forgeProtocolMethods.mcpUiListResources:
        return await listMcpUiResources(this.context, request.params);
      case forgeProtocolMethods.mcpUiListResourceTemplates:
        return await listMcpUiResourceTemplates(this.context, request.params);
      case forgeProtocolMethods.mcpUiSubscribeResource:
        return await subscribeMcpUiResource(this.context, request.params);
      case forgeProtocolMethods.mcpUiUnsubscribeResource:
        return await unsubscribeMcpUiResource(this.context, request.params);
      case forgeProtocolMethods.mcpUiRegisterAppTools:
        return await registerMcpUiAppTools(this.context, request.params);
      case forgeProtocolMethods.mcpUiUnregisterAppTools:
        return await unregisterMcpUiAppTools(this.context, request.params);
      case forgeProtocolMethods.mcpUiClaimAppToolCall:
        return await claimMcpUiAppToolCall(this.context, request.params);
      case forgeProtocolMethods.mcpUiResolveAppToolCall:
        return await resolveMcpUiAppToolCall(this.context, request.params);
      case forgeProtocolMethods.pluginsList:
        return await listPlugins(this.context, request.params);
      case forgeProtocolMethods.pluginsReferenceCatalogWithCategory:
        return await getPluginReferenceCatalog(this.context, request.params, true);
      case forgeProtocolMethods.pluginsReferenceCatalog:
        return await getPluginReferenceCatalog(this.context, request.params);
      case forgeProtocolMethods.pluginsListUiSurfaces:
        return await listPluginUiSurfaces(this.context, request.params);
      case forgeProtocolMethods.skillsReferenceCatalog:
        return await getSkillReferenceCatalog(this.context, request.params);
      case forgeProtocolMethods.workflowsList:
        return await listSavedWorkflowsOp(this.context, request.params);
      case forgeProtocolMethods.workflowsGet:
        return await getSavedWorkflowOp(this.context, request.params);
      case forgeProtocolMethods.workflowsUpdateMeta:
        return await updateSavedWorkflowMetaOp(this.context, request.params);
      case forgeProtocolMethods.workflowsDelete:
        return await deleteSavedWorkflowOp(this.context, request.params);
      case forgeProtocolMethods.workflowsRuns:
        return await listSavedWorkflowRunsOp(this.context, request.params);
      case forgeProtocolMethods.workflowsMove:
        return await moveSavedWorkflowOp(this.context, request.params);
      case forgeProtocolMethods.workflowsSave:
        return await saveSavedWorkflowFromRunOp(this.context, request.params);
      case forgeProtocolMethods.workflowsForRun:
        return await findSavedWorkflowForRunOp(this.context, request.params);
      case forgeProtocolMethods.pluginsResolveSuggestedReference:
        return await this.withPluginOperationSignal(request, (signal) =>
          resolveSuggestedPluginReference(this.context, request.params, signal),
        );
      case forgeProtocolMethods.pluginsSetEnabled:
        return await this.withPluginOperationSignal(request, (signal) =>
          setPluginEnabled(this.context, request.params, signal),
        );
      case forgeProtocolMethods.pluginsWorkspaceTrust:
        return await setPluginWorkspaceTrust(this.context, request.params);
      case forgeProtocolMethods.pluginsHookConsent:
        return await setPluginHookConsentHandler(this.context, request.params);
      case forgeProtocolMethods.pluginsOverview:
        return await getPluginsOverview(this.context, request.params);
      case forgeProtocolMethods.processChildProcesses:
        return listChildProcesses(this.context.deps.mcpTelemetry?.listProcesses() ?? []);
      case forgeProtocolMethods.runtimeCapabilities: {
        const params = sparkRuntimeCapabilitiesParamsSchema.parse(request.params ?? {});
        // The old Host strict schema accepts no added fields; negotiate first, then publish catalog provenance.
        this.context.sessionDirectorySourceEnabled ||=
          params.hostCapabilities?.sessionDirectorySource === true;
        this.context.sessionWorkspaceRoutingEnabled ||=
          params.hostCapabilities?.sessionWorkspaceRouting === true;
        return {
          sessionLifecycleWorkspace: true,
          sessionWorkspaceRouting: true,
          independentPlanState: true,
          highspeedCardOwner: true,
          historyFirst: true,
          pluginDiscoveryUi: true,
          sessionDirectorySource: true,
          residentRowsRange: true,
          genUiContext: true,
          // A session cwd may differ from the workspace (managed worktree): createSession.cwd / worktreeCreation,
          // forkAssistant.targetCwd, and cold restore by the Host workspace key. The old Host result schema is non-strict.
          worktreeCwd: true,
          // Recognize the {kind:"extension"} input source (sendText / createSession.firstInput). An old CLI would refuse or
          // silently strip it; the Host decides from this whether it may send for the extension (docs/design/v2/conversation-input-source.md section 7).
          extensionInputSource: true,
          // The comment / agent fields of a conversation reference enter the model input (selection annotations); an old CLI would silently strip them.
          conversationQuoteComment: true,
          // plugins/overview recognizes includeExtensionSummary and carries extension summaries in store info by it.
          // （docs/design/v2/plugin-compat.md「Extension summary」）。
          pluginExtensionSummary: true,
        };
      }
      case forgeProtocolMethods.pluginsMarketplaceAdd:
        return await this.withPluginOperationSignal(request, (signal) =>
          addPluginMarketplace(this.context, request.params, signal),
        );
      case forgeProtocolMethods.pluginsMarketplaceRemove:
        return await removePluginMarketplace(this.context, request.params);
      case forgeProtocolMethods.pluginsMarketplaceUpdate:
        return await this.withPluginOperationSignal(request, (signal) =>
          updatePluginMarketplace(this.context, request.params, signal),
        );
      case forgeProtocolMethods.pluginsInstall:
        return await this.withPluginOperationSignal(request, (signal) =>
          installPlugin(this.context, request.params, signal),
        );
      case forgeProtocolMethods.pluginsCancelOperation:
        return this.cancelPluginOperation(request.params);
      case forgeProtocolMethods.pluginsUninstall:
        return await uninstallPlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsUpdate:
        return await updatePlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsRestoreBuiltin:
        return await restoreBuiltinPlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsConfigure:
        return await configurePlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsResetConfig:
        return await resetPluginConfig(this.context, request.params);
      case forgeProtocolMethods.pluginsValidate:
        return await validatePlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsDescribe:
        return await describePlugin(this.context, request.params);
      case forgeProtocolMethods.pluginsReadUserOptions:
        return await readPluginUserOptions(this.context, request.params);
      case forgeProtocolMethods.pluginsMentionItems:
        return await getPluginMentionItems(this.context, request.params);
      case forgeProtocolMethods.usageStats:
        return await getUsageStats(this.context, request.params);
      case forgeProtocolMethods.sessionDebug:
        return querySessionDebug(this.context, request.params);
      case forgeProtocolMethods.sessionUsage:
        return await getTaskTokenUsage(this.context, request.params);
      default:
        throw new ProtocolRequestError(-32601, `Method not found: ${request.method}`);
    }
  }

  private requireV4Gateway() {
    if (!this.context.v4Gateway) {
      throw new ProtocolRequestError(-32603, "v4 gateway is not initialized");
    }
    return this.context.v4Gateway;
  }

  private async withPluginOperationSignal<T>(
    request: ForgeProtocolRequest,
    run: (signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const operationId = getPluginOperationId(request.params);
    if (!operationId) return await run();

    const controller = new AbortController();
    this.pluginOperationControllers.set(operationId, controller);
    try {
      return await run(controller.signal);
    } finally {
      if (this.pluginOperationControllers.get(operationId) === controller) {
        this.pluginOperationControllers.delete(operationId);
      }
    }
  }

  private cancelPluginOperation(rawParams: unknown) {
    const params = parseParams(sparkPluginsCancelOperationParamsSchema, rawParams);
    const controller = this.pluginOperationControllers.get(params.operationId);
    if (!controller) return { operationId: params.operationId, cancelled: false };
    // The plugin-sync cancellable capability must stay on the V4 server; only the matching chain is aborted by operationId.
    controller.abort();
    this.pluginOperationControllers.delete(params.operationId);
    return { operationId: params.operationId, cancelled: true };
  }

  private async withWorkspaceGenerateTextSignal<T>(
    request: ForgeProtocolRequest,
    run: (signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const operationId = getOperationId(request.params);
    if (!operationId) return await run();

    if (this.workspaceGenerateTextControllers.has(operationId)) {
      // A repeated operationId would overwrite the first request AbortController, leaving the first request uncancellable.
      // An active operationId must stay unique; finally releases it when the request ends, and reuse is allowed only after that.
      throw new ProtocolRequestError(
        -32600,
        `Workspace generate operation is already active: ${operationId}`,
      );
    }

    const controller = new AbortController();
    this.workspaceGenerateTextControllers.set(operationId, controller);
    try {
      return await run(controller.signal);
    } finally {
      if (this.workspaceGenerateTextControllers.get(operationId) === controller) {
        this.workspaceGenerateTextControllers.delete(operationId);
      }
    }
  }

  private cancelWorkspaceGenerateText(rawParams: unknown) {
    const params = parseParams(sparkWorkspaceCancelGenerateTextParamsSchema, rawParams);
    const controller = this.workspaceGenerateTextControllers.get(params.operationId);
    if (!controller) return { operationId: params.operationId, cancelled: false };
    controller.abort(new DOMException("Workspace model request cancelled", "AbortError"));
    this.workspaceGenerateTextControllers.delete(params.operationId);
    return { operationId: params.operationId, cancelled: true };
  }

  private ok(id: ForgeProtocolRequestId, result: unknown): ForgeProtocolResponse {
    return { id, result };
  }

  private fail(
    id: ForgeProtocolRequestId,
    code: number,
    message: string,
    data?: unknown,
  ): ForgeProtocolError {
    return { error: { code, data, message }, id };
  }

  private requestClient<T>(
    method: ForgeProtocolMethod,
    params: unknown,
    resultSchema: ParamsSchema<T>,
    options?: ForgeProtocolClientRequestOptions,
  ): Promise<T> {
    if (this.clientDisconnectError) {
      throw this.clientDisconnectError;
    }
    if (!this.messageSink) {
      throw new ProtocolRequestError(
        PROTOCOL_CLIENT_REQUEST_ERROR_CODES.noClientAttached,
        `No Forge Protocol client is attached for ${method}`,
      );
    }

    return new Promise<T>((resolve, reject) => {
      let active = true;
      const pending: PendingClientRequest<T> = {
        method,
        reject,
        resolve,
        resultSchema,
        requestKeys: new Set(),
        signal: options?.signal,
      };
      const cleanup = () => {
        active = false;
        this.cleanupClientRequest(pending);
      };
      pending.abortHandler = () => {
        cleanup();
        reject(
          new ProtocolRequestError(
            PROTOCOL_CLIENT_REQUEST_ERROR_CODES.cancelled,
            `Client request cancelled: ${method}`,
          ),
        );
      };
      if (options?.signal?.aborted) {
        pending.abortHandler();
        return;
      }
      if (options?.timeoutMs !== undefined) {
        pending.timeout = setTimeout(() => {
          cleanup();
          reject(
            new ProtocolRequestError(
              PROTOCOL_CLIENT_REQUEST_ERROR_CODES.timedOut,
              `Client request timed out: ${method}`,
              {
                timeoutMs: options.timeoutMs,
              },
            ),
          );
        }, options.timeoutMs);
      }
      options?.signal?.addEventListener("abort", pending.abortHandler, { once: true });
      const sendClientRequest = () => {
        if (!active) {
          return;
        }
        const id = `server-${this.nextClientRequestId++}`;
        const key = String(id);
        pending.requestKeys.add(key);
        this.pendingClientRequests.set(key, pending as PendingClientRequest<unknown>);
        this.messageSink?.({
          id,
          method,
          params,
          ...(options?.trace ? { trace: options.trace } : {}),
        });
      };
      sendClientRequest();
      const reannounceIntervalMs =
        options?.reannounceIntervalMs !== undefined &&
        Number.isFinite(options.reannounceIntervalMs) &&
        options.reannounceIntervalMs > 0
          ? Math.floor(options.reannounceIntervalMs)
          : undefined;
      if (reannounceIntervalMs !== undefined) {
        let nextReannounceIntervalMs = reannounceIntervalMs;
        const scheduleReannounce = () => {
          pending.reannounceTimer = setTimeout(() => {
            if (!active) {
              return;
            }
            sendClientRequest();
            nextReannounceIntervalMs = Math.min(
              nextReannounceIntervalMs * 2,
              MAX_CLIENT_REQUEST_REANNOUNCE_INTERVAL_MS,
            );
            scheduleReannounce();
          }, nextReannounceIntervalMs);
        };
        scheduleReannounce();
      }
    });
  }

  private resolveClientRequest(id: ForgeProtocolRequestId, result: unknown): void {
    const key = String(id);
    const pending = this.pendingClientRequests.get(key);
    if (!pending) {
      return;
    }
    this.cleanupClientRequest(pending);
    try {
      pending.resolve(pending.resultSchema.parse(result));
    } catch (error) {
      pending.reject(
        error instanceof Error ? error : new Error(`Invalid response: ${pending.method}`),
      );
    }
  }

  private rejectClientRequest(id: ForgeProtocolRequestId, error: Error): void {
    const key = String(id);
    const pending = this.pendingClientRequests.get(key);
    if (!pending) {
      return;
    }
    this.cleanupClientRequest(pending);
    pending.reject(error);
  }

  private cleanupClientRequest<T>(pending: PendingClientRequest<T>): void {
    if (pending.timeout) {
      clearTimeout(pending.timeout);
    }
    if (pending.reannounceTimer) {
      clearTimeout(pending.reannounceTimer);
    }
    if (pending.abortHandler) {
      pending.signal?.removeEventListener("abort", pending.abortHandler);
    }
    for (const requestKey of pending.requestKeys) {
      this.pendingClientRequests.delete(requestKey);
    }
    pending.requestKeys.clear();
  }
}
