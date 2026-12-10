import { updateUiLocaleInFileConfig, type ConfigResult } from "@spark/adapters/config";
import {
  McpResourceSubscribeUnsupportedError,
  resolveMcpToolVisibility,
  SESSION_ENTRY_MODEL_SELECTION,
  traceContextToLogContext,
  type CollaborationMode,
  type ExecutionPort,
  type GoalStatus,
  type LocalSettingStorePort,
  type Logger,
  type LoggerFactory,
  type McpPort,
  type McpServerConfig,
  type MessageId,
  type ProjectId,
  type SessionId,
  type SessionStorePort,
  type SupportedLocale,
  type TraceContext,
  type TurnInputIntentMetadata,
  type UiLocale,
  type UiThemePreference,
} from "@spark/contracts";
import {
  createMcpAppProvidedToolEntry,
  createMcpToolEntry,
  toMcpToolName,
  type AgentRuntime,
} from "@spark/core";
import { resolveLocale } from "@spark/i18n";
import { normalizeModelSelection, type ModelSelection } from "@spark/provider";
import { listMcpServerStatuses } from "../mcp-config.js";
import { loadSessionTranscriptFromStore } from "../session-transcript.js";
import { getLocaleConfigPath } from "./locale-selection.js";
import type { ProviderRegistryModelSource } from "./provider-registry-model-runtime.js";
import {
  completeAuxiliaryRegistryModelSelection,
  getRegistryBackedModel,
  listRegistryBackedModels,
  requireRegistryThoughtLevel,
  resolveRegistryModelSelection,
  resolveRegistryOwnedModelSelection,
  resolveRegistryOwnedSelection,
  resolveRegistryThoughtLevel,
  type ResolvedRegistrySelection,
} from "./provider-registry-selection.js";
import { isClosableSessionStore } from "./session-store.js";
import { createSubagentObservation } from "./subagent-observation.js";
import type { PrepareUserExecutionBoundary, SparkApp } from "./types.js";
import type { CliDefaultSelection } from "./cli-default-selection.js";

type SessionFacade = Pick<
  SparkApp,
  | "readBackgroundBashOutput"
  | "cancelBackgroundTask"
  | "clearTarget"
  | "close"
  | "callMcpToolForUi"
  | "getMcpAppConnectionSnapshot"
  | "waitForMcpAppConnection"
  | "onMcpAppConnectionInvalidated"
  | "reconnectMcpAppConnection"
  | "replaceMcpAppProvidedTools"
  | "connectMcpServer"
  | "disconnectMcpServer"
  | "generateWorkspaceText"
  | "sampleModel"
  | "testModelConnectivity"
  | "forkFromCheckpoint"
  | "getMode"
  | "getModel"
  | "getCurrentModelOption"
  | "getModelOption"
  | "getLocale"
  | "getDefaultThoughtLevel"
  | "getThoughtLevel"
  | "getTheme"
  | "listCheckpoints"
  | "listMcpServers"
  | "getMcpToolVisibility"
  | "listModels"
  | "listThoughtLevels"
  | "loadSessionTranscript"
  | "readMcpResource"
  | "readMcpResourceForUi"
  | "listMcpResourcesForUi"
  | "listMcpResourceTemplatesForUi"
  | "subscribeMcpResourceForUi"
  | "unsubscribeMcpResourceForUi"
  | "unsubscribeMcpResourcesForUi"
  | "readSubagents"
  | "readSubagentTranscript"
  | "readTodos"
  | "readTarget"
  | "setCustomSessionTitle"
  | "setMode"
  | "setModel"
  | "setThoughtLevel"
  | "setLocale"
  | "setTarget"
  | "updateTargetStatus"
>;

/** The wait ceiling for reconnecting when opening an MCP App, consistent with the MCP default request timeout. */
const MCP_APP_OPEN_RECONNECT_BUDGET_MS = 30_000;

interface SessionResourceCloseInput {
  beginShutdown: () => void;
  closeBrowserSession: () => Promise<void>;
  closeExecution?: () => Promise<void> | void;
  closeMcp?: () => Promise<void> | void;
  closeNodeReplBrowserBroker?: () => Promise<void> | void;
  closeSkillCatalog?: () => void;
  closeSessionStore?: () => void;
  logger: Logger;
}

interface CreateSessionFacadeDeps {
  cliDefaultSelection?: CliDefaultSelection;
  /**
   * Stop the dwf runs this session owns:
   * the run service `close()`. Absent means this assembly has no dwf port (journal narrowing failed, a test assembly).
   */
  closeDynamicWorkflowRuns?: () => Promise<void>;
  closeScriptWorkflowRuns?: () => Promise<void>;
  closeNodeReplBrowserBroker?: () => Promise<void> | undefined;
  /** Release the skill live-directory reference this app acquired; borrowers like the Memory agent share the same port and must not have it closed by the runtime. */
  closeSkillCatalog?: () => void;
  configResult: ConfigResult;
  getConfiguredMcpServers(): Record<string, McpServerConfig>;
  configuredDefaultModelSelection?: ModelSelection;
  executionPort: ExecutionPort;
  localSettingStore?: LocalSettingStorePort;
  logger: Logger;
  loggerFactory: LoggerFactory;
  mcpPort?: McpPort;
  ownsExecutionPort: boolean;
  ownsMcpPort: boolean;
  ownsSessionStore: boolean;
  prepareUserExecutionBoundary: PrepareUserExecutionBoundary;
  prepareResume(traceContext?: TraceContext): Promise<void>;
  projectID: ProjectId;
  providerRegistry: ProviderRegistryModelSource;
  resolveUiLocale(locale: UiLocale): SupportedLocale;
  runtime: AgentRuntime;
  sessionId: SessionId;
  sessionStore: SessionStorePort;
  traceContext: TraceContext;
  untrustedProjectMcpServers: Set<string>;
  workingDirectory: string;
}

export function createSessionFacade(deps: CreateSessionFacadeDeps): SessionFacade {
  let closePromise: Promise<void> | undefined;
  let currentLocale = resolveLocale(deps.configResult.config.ui.locale);
  // App-Provided Tools: the model-side names this session currently has registered in the ToolRegistry (unregistered first on a wholesale replacement).
  let appProvidedToolNames: string[] = [];
  const currentRegistrySelection = ():
    | { owned: false }
    | {
        owned: true;
        registry: ProviderRegistryModelSource;
        selection?: ResolvedRegistrySelection;
      } => {
    const registry = deps.providerRegistry;
    const selection = readUserModelSelection(deps);
    if (!selection) return { owned: false };
    const { providerId } = selection;
    if (!registry.getProvider(providerId)) return { owned: false };
    const resolved = resolveRegistryModelSelection(registry, selection);
    return resolved ? { owned: true, registry, selection: resolved } : { owned: true, registry };
  };

  const readTargetWithInterruptedRunRecovery = async () => {
    const target = await deps.sessionStore.readTarget({
      sessionID: deps.sessionId,
    });
    if (
      !deps.runtime.getActiveTurnInfo() &&
      target?.activeInputId &&
      target.activeRunStartedAtMs != null &&
      deps.sessionStore.recoverInterruptedTargetRun
    ) {
      // A previous app/agent exit may have left an uncleared active_run_started_at.
      // Do not settle with the current time here, or offline time would count into the goal run duration; the store closes it with last_seen.
      return await deps.sessionStore.recoverInterruptedTargetRun({
        sessionID: deps.sessionId,
      });
    }
    return target;
  };

  const setTargetStatus = async (
    action: "cleared" | "set" | "status_updated",
    input: {
      objective?: string;
      displayText?: string;
      status?: GoalStatus;
      tokenBudget?: number | null;
      intent?: TurnInputIntentMetadata;
    },
  ) => {
    const visibleObjective = action === "set" ? (input.objective ?? "").trim() : undefined;
    const visibleGoalQuery =
      action === "set" ? input.displayText?.trim() || visibleObjective : undefined;
    // /goal does not walk the normal prompt submission flow, but still walks the unified user-execution boundary first: read the shell settings and complete the resume preparation.
    await deps.prepareUserExecutionBoundary({
      traceContext: deps.traceContext,
    });
    await deps.runtime.ensureSessionPersistedForExternalActivity(
      visibleObjective ?? `/goal ${input.status ?? "clear"}`,
      { traceContext: deps.traceContext },
    );
    const previousTarget = await deps.sessionStore.readTarget({
      sessionID: deps.sessionId,
    });
    const target =
      action === "set"
        ? await deps.sessionStore.setTarget({
            objective: visibleObjective ?? "",
            sessionID: deps.sessionId,
            status: input.status,
            tokenBudget: input.tokenBudget,
          })
        : action === "status_updated"
          ? await deps.sessionStore.updateTargetStatus({
              sessionID: deps.sessionId,
              status: input.status ?? "active",
            })
          : null;

    if (action === "cleared") {
      const cleared = await deps.sessionStore.clearTarget({
        sessionID: deps.sessionId,
      });
      if (cleared) {
        await deps.runtime.recordGoalStateChangeReminder({
          text: goalStateChangeReminderText("cleared"),
          traceContext: deps.traceContext,
        });
      }
      // The TUI and protocol clients may still cache an old goal after a reconnect or restore.
      // Even when the session store is already empty, project an explicit clear into target:null,
      // so a client cannot keep its old panel just because of the "No goal to clear." text.
      await deps.runtime.recordTargetChanged({
        action,
        previousTarget,
        source: "command",
        target,
        traceContext: deps.traceContext,
      });
      return cleared;
    }
    if (target) {
      if (visibleObjective !== undefined) {
        // /goal is both a control command and a user query. The old path persisted only the parsed objective,
        // and the live events lacked this input; so the first-round live list was empty, and after a cold restore the
        // `/goal` / `/target` / `replace` originals were lost. target keeps storing the canonical objective,
        // while the visible message separately keeps the raw display text passed in by the protocol layer.
        await deps.runtime.recordExternalUserPrompt(visibleGoalQuery ?? visibleObjective, {
          goalSummaryTargetID: target.targetID,
          intent: input.intent,
          traceContext: deps.traceContext,
        });
      }
      const reminderAction =
        input.status === "paused" && previousTarget?.status !== "paused"
          ? "paused"
          : input.status === "active" && previousTarget?.status === "paused"
            ? "resumed"
            : undefined;
      const reminderText = goalStateChangeReminderText(reminderAction);
      if (reminderText) {
        await deps.runtime.recordGoalStateChangeReminder({
          text: reminderText,
          traceContext: deps.traceContext,
        });
      }
      await deps.runtime.recordTargetChanged({
        action,
        previousTarget,
        source: "command",
        target,
        traceContext: deps.traceContext,
      });
    }
    return target;
  };

  return {
    close: async () => {
      // A close result must represent real completion; a caller wait timeout must not leave the lifecycle permanently misjudged as faulted.
      // Register the Promise before running the shutdown callback, so even a synchronous re-entry closes only once.
      closePromise ??= Promise.resolve().then(async () => {
        // The close entry first blocks new scheduling and cancels the in-flight Memory Extraction, then waits for the cancel chain to wind down.
        const errors: unknown[] = [];
        deps.runtime.beginShutdown();
        const owners: Array<[string, (() => Promise<void>) | undefined]> = [
          ["runtime_work", () => deps.runtime.closeOwnedWork()],
          ["dynamic_workflow", deps.closeDynamicWorkflowRuns],
          ["script_workflow", deps.closeScriptWorkflowRuns],
        ];
        // Dependent resources are released only after the owning work truly winds down; the process-exit budget is owned by the outer process owner.
        const closed = await closeNamedResources(owners, deps.logger);
        for (const result of closed) if (result.status === "rejected") errors.push(result.reason);
        const closableSessionStore =
          deps.ownsSessionStore && isClosableSessionStore(deps.sessionStore)
            ? deps.sessionStore
            : undefined;
        try {
          await closeSessionResources({
            beginShutdown: () => deps.runtime.beginShutdown(),
            closeBrowserSession: () => deps.runtime.closeBrowserSession(),
            closeExecution:
              deps.ownsExecutionPort && deps.executionPort.close
                ? () => deps.executionPort.close?.()
                : undefined,
            closeMcp: deps.ownsMcpPort && deps.mcpPort ? () => deps.mcpPort?.close() : undefined,
            closeNodeReplBrowserBroker: deps.closeNodeReplBrowserBroker,
            closeSkillCatalog: deps.closeSkillCatalog,
            closeSessionStore: closableSessionStore
              ? () => closableSessionStore.close()
              : undefined,
            logger: deps.logger,
          });
        } catch (error) {
          errors.push(error);
        }
        if (errors.length)
          throw new AggregateError(
            errors,
            `Session shutdown failed: ${errors.map((error) => (error instanceof Error ? error.message : String(error))).join("; ")}`,
          );
      });
      return await closePromise;
    },
    getMode: () => deps.runtime.getMode(),
    getModel: () => formatLegacyRuntimeModelValue(readUserModelSelection(deps)),
    getLocale: () => currentLocale,
    getTheme: () => deps.configResult.config.ui.theme as UiThemePreference,
    getDefaultThoughtLevel: () => {
      const registryState = currentRegistrySelection();
      return registryState.owned
        ? resolveRegistryThoughtLevel(registryState.selection)
        : readUserModelSelection(deps)?.options?.reasoningLevel;
    },
    // The current tier reads session facts only; when missing, the default tier must not be borrowed to masquerade as a completed selection.
    getThoughtLevel: () => readUserModelSelection(deps)?.options?.reasoningLevel,
    loadSessionTranscript: async () =>
      await loadSessionTranscriptFromStore({
        sessionId: deps.sessionId,
        sessionStore: deps.sessionStore,
      }),
    ...createSubagentObservation(deps),
    readTodos: async () => deps.sessionStore.readTodos({ sessionID: deps.sessionId }),
    readTarget: readTargetWithInterruptedRunRecovery,
    setCustomSessionTitle: async (input) =>
      deps.runtime.setCustomSessionTitle({
        title: input.title,
        traceContext: input.traceContext ?? deps.traceContext,
      }),
    setTarget: async (input) =>
      (await setTargetStatus("set", input)) as Awaited<ReturnType<SparkApp["setTarget"]>>,
    updateTargetStatus: async (status) =>
      (await setTargetStatus("status_updated", { status })) as Awaited<
        ReturnType<SparkApp["updateTargetStatus"]>
      >,
    clearTarget: async () => (await setTargetStatus("cleared", {})) as boolean,
    listModels: () => {
      return listRegistryBackedModels(deps.providerRegistry);
    },
    getCurrentModelOption: () => {
      const selection = readUserModelSelection(deps);
      return selection && getRegistryBackedModel(deps.providerRegistry, selection);
    },
    getModelOption: (selection) => getRegistryBackedModel(deps.providerRegistry, selection),
    listThoughtLevels: () => {
      const registryState = currentRegistrySelection();
      return registryState.owned
        ? [...(registryState.selection?.model.config.optionSpecs.reasoningLevel.values ?? [])]
        : [];
    },
    listMcpServers: async () =>
      listMcpServerStatuses(
        deps.mcpPort,
        deps.getConfiguredMcpServers(),
        deps.untrustedProjectMcpServers,
      ),
    connectMcpServer: async (name) => {
      const config = deps.getConfiguredMcpServers()[name];
      if (!config) {
        throw new Error(`MCP server is not configured: ${name}`);
      }
      if (!deps.mcpPort) {
        throw new Error("MCP is disabled");
      }
      // The settings-page "connect" is an explicit action: the same config is re-validated too, and a failed connection reconnects accordingly.
      return deps.mcpPort.connectServer(name, config, {
        revalidate: true,
        trace: deps.traceContext,
        workingDirectory: deps.workingDirectory,
      });
    },
    readMcpResource: async (serverName, uri, options) => {
      if (!deps.mcpPort) {
        throw new Error("MCP is disabled");
      }
      if (!deps.mcpPort.readResource) {
        throw new Error("MCP resources are not supported by this runtime");
      }
      return deps.mcpPort.readResource(
        { serverName, uri, trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    readMcpResourceForUi: async (serverName, uri, options) => {
      if (!deps.mcpPort) {
        throw new Error("MCP is disabled");
      }
      if (!deps.mcpPort.readResource) {
        throw new Error("MCP resources are not supported by this runtime");
      }
      return deps.mcpPort.readResource(
        { serverName, uri, trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    listMcpResourcesForUi: async (serverName, cursor, options) => {
      if (!deps.mcpPort) throw new Error("MCP is disabled");
      if (!deps.mcpPort.listResources) {
        throw new McpResourceSubscribeUnsupportedError(serverName);
      }
      return deps.mcpPort.listResources(
        { serverName, ...(cursor ? { cursor } : {}), trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    listMcpResourceTemplatesForUi: async (serverName, cursor, options) => {
      if (!deps.mcpPort) throw new Error("MCP is disabled");
      if (!deps.mcpPort.listResourceTemplates) {
        throw new McpResourceSubscribeUnsupportedError(serverName);
      }
      return deps.mcpPort.listResourceTemplates(
        { serverName, ...(cursor ? { cursor } : {}), trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    subscribeMcpResourceForUi: async (serverName, uri, subscriberKey, options) => {
      if (!deps.mcpPort) throw new Error("MCP is disabled");
      if (!deps.mcpPort.subscribeResource) {
        throw new McpResourceSubscribeUnsupportedError(serverName);
      }
      await deps.mcpPort.subscribeResource(
        { serverName, uri, subscriberKey, trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    unsubscribeMcpResourceForUi: async (serverName, uri, subscriberKey, options) => {
      if (!deps.mcpPort?.unsubscribeResource) return;
      await deps.mcpPort.unsubscribeResource(
        { serverName, uri, subscriberKey, trace: deps.traceContext },
        { signal: options?.signal },
      );
    },
    unsubscribeMcpResourcesForUi: async (subscriberKeyPrefix) => {
      if (!deps.mcpPort?.unsubscribeResourcesBySubscriber) return 0;
      return deps.mcpPort.unsubscribeResourcesBySubscriber(subscriberKeyPrefix);
    },
    onMcpAppConnectionInvalidated: (name, listener) =>
      deps.mcpPort?.onAppConnectionInvalidated?.(name, listener) ?? (() => {}),
    getMcpAppConnectionSnapshot: (name) => deps.mcpPort?.appConnectionSnapshot?.(name) ?? null,
    waitForMcpAppConnection: async (name) =>
      deps.mcpPort?.waitForAppConnection
        ? deps.mcpPort.waitForAppConnection(name)
        : (deps.mcpPort?.appConnectionSnapshot?.(name) ?? null),
    reconnectMcpAppConnection: async (name) => {
      await deps.mcpPort?.waitForServer?.(name, {
        reconnect: true,
        timeoutMs: MCP_APP_OPEN_RECONNECT_BUDGET_MS,
      });
    },
    callMcpToolForUi: async (serverName, toolName, args, options) => {
      if (!deps.mcpPort) {
        throw new Error("MCP is disabled");
      }
      const snapshot = deps.mcpPort.appConnectionSnapshot?.(serverName);
      if (!snapshot) throw new Error("MCP App connection is unavailable");
      const descriptor = (await deps.mcpPort.listTools()).find(
        (tool) => tool.serverName === serverName && tool.toolName === toolName,
      );
      if (!descriptor || !resolveMcpToolVisibility(descriptor).includes("app"))
        throw new Error("Tool is not available to this App");
      const registry = deps.runtime.getToolRegistry();
      const registered = registry
        .list()
        .map((name) => registry.get(name))
        .find(
          (entry) =>
            entry?.metadata.mcpPresentation?.serverName === serverName &&
            entry.metadata.mcpPresentation.toolName === toolName,
        );
      const entry =
        registered ??
        createMcpToolEntry(toMcpToolName(descriptor), descriptor, deps.mcpPort, false);
      const executor = deps.runtime.getToolExecutor();
      if (!executor.authorizeAppTool) throw new Error("MCP App host authorization is unavailable");
      const input = await executor.authorizeAppTool(
        { id: crypto.randomUUID(), name: entry.metadata.name, input: args ?? {} },
        entry,
        { signal: options?.signal, traceContext: deps.traceContext },
      );
      // The connection may have been replaced during approval: an approval belongs to the original connection only, and execution must re-validate first.
      options?.signal?.throwIfAborted();
      const current = deps.mcpPort.appConnectionSnapshot?.(serverName);
      if (
        !current ||
        current.identity !== snapshot.identity ||
        current.generation !== snapshot.generation
      )
        throw new Error("MCP App connection changed during authorization");
      return deps.mcpPort.callTool(
        {
          serverName,
          toolName,
          arguments: input as Record<string, unknown>,
          trace: deps.traceContext,
          runtimeScope: "main",
        },
        { signal: options?.signal, appConnection: snapshot },
      );
    },
    replaceMcpAppProvidedTools: (definitions, execute) => {
      const registry = deps.runtime.getToolRegistry();
      for (const name of appProvidedToolNames) registry.unregister(name);
      const registered: string[] = [];
      for (const definition of definitions) {
        // Never override built-in / MCP tools: the `app__` prefix should not collide by design; on a collision, the existing tool wins.
        if (registry.has(definition.modelName) || registered.includes(definition.modelName))
          continue;
        registry.register(createMcpAppProvidedToolEntry(definition, execute), {
          silentDuplicateWarning: true,
        });
        registered.push(definition.modelName);
      }
      appProvidedToolNames = registered;
      // Visible on the very next model request of the same turn: it only has getTools rebuild the cache; when the tool set is unchanged, what is sent to the model is unchanged too.
      deps.runtime.invalidateToolCache();
      return registered;
    },
    getMcpToolVisibility: async (serverName, toolName) => {
      if (!deps.mcpPort) return null;
      // The truth is the adapter-normalized descriptor (the same tools/list); no separate copy is stored.
      const descriptor = (await deps.mcpPort.listTools()).find(
        (tool) => tool.serverName === serverName && tool.toolName === toolName,
      );
      return descriptor ? resolveMcpToolVisibility(descriptor) : null;
    },
    readBackgroundBashOutput: (workId, sessionId) =>
      deps.runtime.readBackgroundBashOutput(workId, sessionId),
    cancelBackgroundTask: async (taskId, options) =>
      deps.runtime.cancelBackgroundTask(taskId, {
        traceContext: options?.traceContext ?? deps.traceContext,
      }),
    disconnectMcpServer: async (name) => {
      if (!deps.mcpPort) return undefined;
      return deps.mcpPort.disconnectServer(name);
    },
    listCheckpoints: async (options) => {
      await deps.prepareResume();
      return deps.runtime.listWorkspaceCheckpoints(options);
    },
    forkFromCheckpoint: async (options) => {
      await deps.prepareResume(options?.traceContext);
      return deps.runtime.forkWorkspaceFromCheckpoint({
        targetCheckpointId: options?.targetCheckpointId,
        targetMessageId: options?.targetMessageId as MessageId | undefined,
        traceContext: options?.traceContext ?? deps.traceContext,
      });
    },
    sampleModel: (input, options) =>
      deps.runtime.sampleModel(input, {
        ...options,
        traceContext: options.traceContext ?? deps.traceContext,
      }),
    generateWorkspaceText: async (input, options) => {
      // The auxiliary-text entry normalizes only the model identity; the concrete minimum tier is decided explicitly at the Core auxiliary-request call site.
      const selection =
        normalizeModelSelection(deps.providerRegistry.getView(), input.selection) ??
        input.selection;
      return await deps.runtime.generateWorkspaceText(
        { ...input, selection },
        {
          abortSignal: options?.abortSignal,
          traceContext: options?.traceContext ?? deps.traceContext,
        },
      );
    },
    testModelConnectivity: async (input, options) => {
      // The Model for a connection test must also bind the minimum tier first, or the strict Factory fails earlier for the missing tier.
      const selection = completeAuxiliaryRegistryModelSelection(
        deps.providerRegistry,
        input.selection,
      );
      await deps.runtime.testModelConnectivity(
        { ...input, selection },
        {
          abortSignal: options?.abortSignal,
          traceContext: options?.traceContext ?? deps.traceContext,
        },
      );
    },
    setMode: async (mode: CollaborationMode) => {
      const previousMode = deps.runtime.getMode();
      const session = await deps.sessionStore.getSession(deps.sessionId);
      // Group mode is task authorization; it must not be written into the workspace default mode for other groups or private chats to inherit.
      if (session?.permission?.scope === "session") {
        await deps.sessionStore.updateSession({
          id: deps.sessionId,
          permission: { ...session.permission, mode },
        });
      }
      await deps.runtime.setExecutionState({ mode }, deps.traceContext);
      if (deps.localSettingStore && session?.permission?.scope !== "session") {
        try {
          await deps.localSettingStore.saveProjectPermissionMode({
            mode: deps.runtime.getMode(),
            projectID: deps.projectID,
          });
        } catch (error) {
          deps.logger.warn("Project mode preference write failed", {
            ...traceContextToLogContext(deps.traceContext),
            error: error instanceof Error ? error.message : String(error),
            event: "local_setting.permission_mode.write_failed",
            mode,
            module: "bootstrap",
            projectId: deps.projectID,
            status: "failed",
          });
        }
      }
      deps.logger.info("Session mode updated", {
        ...traceContextToLogContext(deps.traceContext),
        event: "session.mode.updated",
        mode,
        module: "bootstrap",
        previousMode,
        status: "completed",
      });
      return {
        mode: deps.runtime.getMode(),
        previousMode,
        traceId: deps.traceContext.traceId,
      };
    },
    setModel: async (modelId, options) => {
      // A config command submits a complete Selection; converting it to a string would lose the tier. Validate the whole, then
      // update/save once - an illegal tier must not leave a half-applied modification with the model already switched. The legacy string entry keeps the identity-only semantics.
      const registrySelection =
        typeof modelId === "string"
          ? resolveRegistryOwnedSelection(
              deps.providerRegistry,
              modelId,
              deps.configuredDefaultModelSelection,
              { allowMissingReasoning: true },
            )
          : resolveRegistryOwnedModelSelection(deps.providerRegistry, modelId);
      if (!registrySelection) {
        throw new Error(`Provider Registry 中不存在 Model: ${modelId}`);
      }
      const previousSelection = readUserModelSelection(deps);
      const previousModel = formatLegacyRuntimeModelValue(previousSelection);
      const model = formatLegacyRuntimeModelValue(registrySelection.selection);
      const sessionSelection: ModelSelection = {
        providerId: registrySelection.selection.providerId,
        modelId: registrySelection.selection.modelId,
        ...(typeof modelId !== "string" && registrySelection.selection.options
          ? { options: { ...registrySelection.selection.options } }
          : {}),
      };
      if (deps.cliDefaultSelection && !options?.transient) {
        deps.cliDefaultSelection.set(sessionSelection);
      } else {
        deps.runtime.setSessionModelSelection(sessionSelection);
      }
      // After a model switch, the context composition of the next request changes with it (context-composition.md section 3.4).
      deps.runtime.markContextCompositionChanged();
      // A transient switch produces no modelChange chat notification: apply/restore come in pairs and would flush two meaningless notifications.
      if (!options?.transient) {
        deps.runtime.recordPendingModelChange({
          fromModel: previousSelection,
          fromModelLabel: previousModel,
          toModel: sessionSelection,
          toModelLabel: model,
        });
        await persistSessionModelSelection(deps);
      }
      deps.logger.info("Session model updated", {
        ...traceContextToLogContext(deps.traceContext),
        event: "session.model.updated",
        model,
        module: "bootstrap",
        previousModel,
        status: "completed",
      });
      return {
        model,
        previousModel,
        traceId: deps.traceContext.traceId,
      };
    },
    setThoughtLevel: async (level) => {
      const registryState = currentRegistrySelection();
      if (registryState.owned) {
        const currentSelection = readUserModelSelection(deps);
        if (!currentSelection) throw new Error("Select a model before choosing reasoning effort");
        const registrySelection =
          registryState.selection ??
          resolveRegistryOwnedModelSelection(registryState.registry, {
            providerId: currentSelection.providerId,
            modelId: currentSelection.modelId,
          })!;
        const previousThoughtLevel = resolveRegistryThoughtLevel(
          registrySelection,
          currentSelection.options?.reasoningLevel,
        );
        const thoughtLevel = requireRegistryThoughtLevel(registrySelection, level);
        const nextSelection = {
          ...currentSelection,
          options: {
            ...currentSelection.options,
            reasoningLevel: thoughtLevel,
          },
        };
        if (deps.cliDefaultSelection) deps.cliDefaultSelection.set(nextSelection);
        else deps.runtime.setSessionModelSelection(nextSelection);
        await persistSessionModelSelection(deps);
        deps.logger.info("Session reasoning effort updated", {
          ...traceContextToLogContext(deps.traceContext),
          event: "session.reasoning_effort.updated",
          module: "bootstrap",
          previousThoughtLevel,
          status: "completed",
          thoughtLevel,
        });
        return {
          previousThoughtLevel,
          thoughtLevel,
          traceId: deps.traceContext.traceId,
        };
      }
      throw new Error("当前 Session Model 不属于 Provider Registry");
    },
    setLocale: async (locale) => {
      const previousLocale = currentLocale;
      const configPath = getLocaleConfigPath(deps.configResult);
      const persisted = await updateUiLocaleInFileConfig(configPath, locale);
      currentLocale = deps.resolveUiLocale(locale);
      deps.configResult.config.ui.locale = currentLocale;
      deps.logger.info("Session locale updated", {
        ...traceContextToLogContext(deps.traceContext),
        event: "session.locale.updated",
        locale: currentLocale,
        module: "bootstrap",
        previousLocale,
        requestedLocale: locale,
        status: "completed",
      });
      return {
        configPath: persisted.path,
        locale: currentLocale,
        previousLocale,
        requestedLocale: locale,
        traceId: deps.traceContext.traceId,
      };
    },
  };
}

/** A slow close offers diagnostics only; a timeout result must not replace the real completion of the resource. */
async function closeNamedResources(
  resources: Array<[string, (() => Promise<void> | void) | undefined]>,
  logger: Logger,
): Promise<PromiseSettledResult<void>[]> {
  const pending = new Set(resources.filter(([, close]) => close).map(([name]) => name));
  const slow = setTimeout(() => {
    if (pending.size)
      logger.warn("Session resources are still closing", {
        event: "session.resource_close.slow",
        pendingResources: [...pending],
        elapsedMs: 30_000,
      });
  }, 30_000);
  slow.unref();
  try {
    return await Promise.allSettled(
      resources.flatMap(([name, close]) =>
        close
          ? [
              Promise.resolve()
                .then(close)
                .catch((cause: unknown) => {
                  logger.warn("Session resource close failed", {
                    event: "session.resource_close.failed",
                    resource: name,
                    error: cause instanceof Error ? cause.message : String(cause),
                  });
                  throw new Error(
                    `${name}: ${cause instanceof Error ? cause.message : String(cause)}`,
                    { cause },
                  );
                })
                .finally(() => pending.delete(name)),
            ]
          : [],
      ),
    );
  } finally {
    clearTimeout(slow);
  }
}

export async function closeSessionResources(input: SessionResourceCloseInput): Promise<void> {
  const errors: unknown[] = [];
  try {
    // The first beat closes runtime admission; a later execution cancel can only wind down state, never wake the model again.
    input.beginShutdown();
  } catch (error) {
    errors.push(error);
    input.logger.warn("Failed to begin runtime shutdown", {
      error: error instanceof Error ? error.message : String(error),
      event: "session.shutdown_admission.failed",
    });
  }

  const resources: Array<[name: string, close: (() => Promise<void> | void) | undefined]> = [
    ["browser_session", input.closeBrowserSession],
    ["execution", input.closeExecution],
    ["mcp", input.closeMcp],
    ["node_repl_browser_broker", input.closeNodeReplBrowserBroker],
    ["skill_catalog", input.closeSkillCatalog],
  ];

  // Independent resources release in parallel; an external timeout must not let a still-winding-down borrower touch an already-closed store.
  const completion = (async () => {
    const results = await closeNamedResources(resources, input.logger);
    for (const result of results) if (result.status === "rejected") errors.push(result.reason);
    try {
      input.closeSessionStore?.();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        `Session resources could not be safely released: ${errors.map((error) => (error instanceof Error ? error.message : String(error))).join("; ")}`,
      );
  })();
  return completion;
}

async function persistSessionModelSelection(deps: CreateSessionFacadeDeps): Promise<void> {
  if (!deps.sessionStore.saveSessionEntry) return;
  const selection = readUserModelSelection(deps);
  if (!selection) return;
  const timestamp = Date.now();
  try {
    await deps.sessionStore.saveSessionEntry({
      id: `${deps.sessionId}:runtime-model-selection`,
      sessionID: deps.sessionId,
      type: SESSION_ENTRY_MODEL_SELECTION,
      touchSession: false,
      time: { created: timestamp, updated: timestamp },
      // Model and thinking tier are session-local atomic selections; right after a switch, land the same stable entry -
      // no waiting for the next message, and no reading of the workspace/draft global latest selection on cold restore.
      // A config backfill does not count as new user activity and must not trigger session.time_updated into "just now".
      data: {
        modelId: selection.modelId,
        providerId: selection.providerId,
        ...(selection.options ? { options: selection.options } : {}),
      },
    });
  } catch (error) {
    const logContext = {
      ...traceContextToLogContext(deps.traceContext),
      error: error instanceof Error ? error.message : String(error),
      modelId: selection.modelId,
      module: "bootstrap",
      providerId: selection.providerId,
      thoughtLevel: selection.options?.reasoningLevel,
    };
    // Bug cause (ZCT-2109847556412547072): when the App sets the selection/tier before the first message of a deferred session,
    // the session row does not exist yet, the entry write necessarily reports FOREIGN KEY, and it entered production logs as a warn, misleading the investigation.
    // The first persistence (ensureSessionPersisted) backfills the same entry with the Session Selection of that moment,
    // so the log is degraded to debug only while the session is not yet persisted. Still try the write first instead of skipping ahead: if the first persistence is in flight,
    // a predicted skip would miss a selection later than its read.
    if (!deps.runtime.isSessionPersisted()) {
      deps.logger.debug("Session model selection persistence deferred until session is persisted", {
        ...logContext,
        event: "session.model_selection.persist_deferred",
        status: "waiting",
      });
      return;
    }
    // The selection has already taken effect in the current runtime; a persistence failure must not masquerade backwards as a switch failure, but a production log must be kept.
    deps.logger.warn("Session model selection persistence failed", {
      ...logContext,
      event: "session.model_selection.persist_failed",
      status: "failed",
    });
  }
}

/** Only for internal App facades still working with provider/model strings; not a ModelSelection serialization. */
function formatLegacyRuntimeModelValue(selection: ModelSelection | undefined): string {
  return selection ? `${selection.providerId}/${selection.modelId}` : "";
}

type GoalStateChangeReminderAction = "paused" | "resumed" | "cleared";

function goalStateChangeReminderText(action: GoalStateChangeReminderAction): string;
function goalStateChangeReminderText(action: undefined): undefined;
function goalStateChangeReminderText(
  action: GoalStateChangeReminderAction | undefined,
): string | undefined;
function goalStateChangeReminderText(
  action: GoalStateChangeReminderAction | undefined,
): string | undefined {
  switch (action) {
    case "paused":
      return "The active session goal is paused. Do not continue pursuing it unless the user resumes or replaces the goal.";
    case "resumed":
      return "The session goal is active again and will be pursued.";
    case "cleared":
      return "The session goal has been cleared. Do not continue pursuing any previous goal unless the user sets a new goal.";
    default:
      return undefined;
  }
}

function readUserModelSelection(deps: CreateSessionFacadeDeps): ModelSelection | undefined {
  return deps.cliDefaultSelection
    ? deps.cliDefaultSelection.get()
    : deps.runtime.getSessionModelSelection();
}
