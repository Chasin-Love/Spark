import {
  builtInTools,
  createConfiguredHookRunner,
  createInMemoryHookRunner,
  createSessionMailboxHookRegistrations,
  createToolExecutor,
  getCurrentTraceContext,
  registerBuiltInTools,
  traceContextToLogContext,
} from "../deps.js";
import type { HookRunner, SessionId, ToolExecutor, TraceContext } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { AgentRuntimeDeps } from "../types.js";
import { resolveRuntimeEmbeddedSearchEnabled } from "../methods/embedded-search-branch.js";
import { getSessionShellSelectionFromConfig } from "../methods/session-shell-environment.js";
import { createRuntimeSessionModePort } from "../session-mode-port.js";
import { shouldSuppressSealedSubagentBashNotification } from "../../runtime-task/notification-policy.js";
import {
  resolveRuntimeDynamicWorkflowToolSurfaceDeferral,
  resolveBuiltInToolAllowlist,
  resolveRuntimeAgentAlwaysBackground,
  resolveRuntimeDisallowedTools,
  resolveRuntimeDynamicWorkflowToolsIncluded,
} from "./tool-allowlist.js";
import { isStaleBranchRuntimeTaskEvent } from "../methods/runtime-command-generation.js";
import { resolveEnabledProjectMemoryRoot } from "./project-memory.js";
import { sessionHasLoadedSkill } from "../../agent/loaded-skills.js";
import { sessionControlForRuntime } from "../../tool/session-control/contract.js";
import {
  createMcpServerWaitPort,
  describeUnavailableMcpTool,
  resolveUnregisteredMcpTool,
} from "../methods/mcp.js";

const DEFAULT_SUBAGENT_BACKGROUND_BASH_MAX_MS = 3_600_000;
const EMPTY_RUNTIME_HOOK_CONFIG = {
  enabled: false,
  events: {},
  maxOutputBytes: 32_768,
  timeoutMs: 60_000,
} as const;

export function initializeRuntimeTooling(
  runtime: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
  sessionId: SessionId,
): { executor: ToolExecutor; hookRunner?: HookRunner } {
  registerRuntimeBuiltInTools(runtime, deps);
  const hookRunner = createRuntimeHookRunner(runtime, deps, sessionId);
  return {
    executor: deps.toolExecutor ?? createRuntimeToolExecutor(runtime, deps, hookRunner),
    hookRunner,
  };
}

function registerRuntimeBuiltInTools(runtime: AgentRuntimeInternal, deps: AgentRuntimeDeps): void {
  const nodeReplEnabled = runtime.config.runtimeFeatures?.nodeRepl === true;
  runtime.sessionControlKind = sessionControlForRuntime(
    deps.sessionControl,
    runtime.config.taskType,
    runtime.sessionId,
  )?.kind;
  const browserUseEnabled = resolveRuntimeBrowserUseEnabled(runtime, deps);
  registerBuiltInTools(runtime.registry, {
    bashTimeoutPolicy: runtime.config.bashTimeoutPolicy,
    includeSkill: Boolean(runtime.skillPort),
    includeAgent: Boolean(runtime.subagentPort),
    includeSendMessage: runtime.subagentPort?.sendMessage !== undefined,
    includeRespondToCoordinator:
      runtime.config.taskType === "subagent_child" && Boolean(deps.coordinatorResponsePort),
    // submit_result registers only in workflow actor sessions that had workflowSubmitPort injected. Gated by the port's presence,
    // regardless of taskType: a workflow actor is a workflow_child whose runtimeScope is currently "main".
    includeSubmitResult: Boolean(deps.workflowSubmitPort),
    // mono subagent: a typed declaration. The gate is still the port.
    ...(deps.workflowSubmitSchema === undefined
      ? {}
      : { submitResultSchema: deps.workflowSubmitSchema }),
    // escalate shares the gate and the reason with submit_result: register whenever the port is present (no opt-in: the actor most likely to hit the wall is the one its author forgot to mark).
    includeEscalate: Boolean(deps.workflowEscalatePort),
    includeWorkflow: Boolean(deps.workflowPort),
    sessionControlKind: runtime.sessionControlKind,
    includeAutomation: Boolean(deps.automationPort) && runtime.config.taskType !== "subagent_child",
    // offPeakPort is injected only when the host sends offPeakToolEnabled (the rollout/remote gate lives host-side),
    // and the port's presence means exposure is allowed; subagent child sessions and automation follow the same no-exposure rule.
    includeOffPeak: Boolean(deps.offPeakPort) && runtime.config.taskType !== "subagent_child",
    // Topic resources are readable only under the App-managed runtime; the CLI cannot know whether a session is a bot session, and authorization is validated as trusted input at call time.
    includeTopicResource: Boolean(deps.topicResourcePort),
    // Dynamic workflow rollout gate: the opposite of off-peak,
    // port presence cannot be the criterion here - the ten tools' ports are fully assembled in every CLI; rollout is the Host's decision.
    // The value converges in tool-allowlist.ts, sharing one derivation with the branch-refresh entry.
    includeDynamicWorkflow: resolveRuntimeDynamicWorkflowToolsIncluded(runtime),
    agentAlwaysBackground: resolveRuntimeAgentAlwaysBackground(runtime.config),
    includePluginDiscovery:
      Boolean(deps.pluginDiscoveryPort) && runtime.config.taskType !== "subagent_child",
    // Same gate as the MCP session (agent-runtime creates a session when an mcpPort exists); this turn's visibility is decided by getTools(model).
    includeMcpServerWait: Boolean(deps.mcpPort),
    // Fix reason: browserControlPort is only a host capability and must not implicitly expose the high-privilege node_repl.
    // node_repl/browser-use are controlled by the runtimeFeatures derived from the Spark official browser-use plugin's start/stop.
    includeNodeRepl: nodeReplEnabled,
    includeBrowserUse: browserUseEnabled,
    embeddedSearchEnabled: resolveRuntimeEmbeddedSearchEnabled(runtime),
    allowedTools: resolveBuiltInToolAllowlist(runtime.config),
    // The workflow_child structural disables (CreateWorkflow/SaveWorkflow silently hanging on alwaysAsk;
    // ResumeWorkflowRun already confirmation-free but still listed because 'children must not orchestrate') merge
    // with the turn-level list in the helper - see the root-cause comment in tool-allowlist.ts.
    disallowedTools: resolveRuntimeDisallowedTools(runtime.config),
  });
}

function createRuntimeHookRunner(
  runtime: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
  sessionId: SessionId,
): HookRunner | undefined {
  let hookRunner =
    deps.hookRunner ??
    ((runtime.config.hooks?.enabled || deps.workspaceHookSnapshot) && deps.executionPort
      ? createConfiguredHookRunner({
          config: runtime.config.hooks ?? EMPTY_RUNTIME_HOOK_CONFIG,
          emitEvent: async (event) => {
            await runtime.appendEvent(event, getCurrentTraceContext() ?? runtime.rootTraceContext);
          },
          executionPort: deps.executionPort,
          getWorkingDirectory: () => runtime.workingDirectory,
          logger: runtime.logger,
          workspaceHookAdmission: deps.workspaceHookAdmission,
          workspaceHookSnapshot: deps.workspaceHookSnapshot,
        })
      : undefined);

  if (!deps.sessionMailboxPort) {
    return hookRunner;
  }

  hookRunner ??= createInMemoryHookRunner({
    emitEvent: async (event) => {
      if (isStaleBranchRuntimeTaskEvent(runtime, event)) return;
      await runtime.appendEvent(event, getCurrentTraceContext() ?? runtime.rootTraceContext);
    },
    logger: runtime.logger,
  });
  for (const hook of createSessionMailboxHookRegistrations({
    enqueuePendingInput: async (input, traceContext) => {
      const result = await runtime.steerTurn({
        delivery: "guide",
        expectedTurnId: traceContext.turnId,
        input,
        traceContext,
      });
      if (result.kind === "rejected") {
        runtime.logger?.warn("Session mailbox input was not queued", {
          ...traceContextToLogContext(traceContext),
          event: "session.mailbox.queue_rejected",
          module: "core.runtime",
          reason: result.reason,
          status: "completed",
        });
      }
    },
    mailbox: deps.sessionMailboxPort,
    sessionId,
  })) {
    if ("register" in hookRunner && typeof hookRunner.register === "function") {
      hookRunner.register(hook);
    }
  }
  return hookRunner;
}

function createRuntimeToolExecutor(
  runtime: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
  hookRunner: HookRunner | undefined,
): ToolExecutor {
  const browserUseEnabled = resolveRuntimeBrowserUseEnabled(runtime, deps);
  return createToolExecutor({
    agentTelemetry: runtime.agentTelemetry.port,
    agentTelemetryActorKind: runtime.agentTelemetry.actorKind,
    registry: runtime.registry,
    permissionService: runtime.permissionService,
    permissionBroker: runtime.permissionBroker,
    emitEvent: async (event) => {
      await runtime.appendEvent(event, getCurrentTraceContext() ?? runtime.rootTraceContext);
    },
    enqueueBackgroundTaskNotification: (notification) => {
      runtime.enqueueBackgroundTaskNotification(notification);
    },
    shouldEnqueueBackgroundTaskNotification: (input) =>
      shouldEnqueueRuntimeBackgroundTaskNotification(runtime, input),
    logger: runtime.logger,
    backgroundTaskControlPort: {
      stopBackgroundTask: runtime.stopBackgroundTask.bind(runtime),
    },
    executionPort: deps.executionPort,
    browserControlPort: browserUseEnabled ? deps.browserControlPort : undefined,
    browserDocumentationRoot: browserUseEnabled
      ? runtime.config.runtimeFeatures?.browserDocumentationRoot
      : undefined,
    fileSystemPort: deps.fileSystemPort,
    httpClientPort: deps.httpClientPort,
    imageProcessorPort: deps.imageProcessorPort,
    // This port was missed once when the old model connection was merged away; Read pagination rendering and the whole-PDF page-count check still rely on host injection.
    pdfDocumentPort: deps.pdfDocumentPort,
    embeddedSearchBackend: runtime.config.embeddedSearchBackend,
    nativeSearchEnhancementsEnabled: runtime.config.nativeSearchEnhancementsEnabled,
    skillPort: deps.skillPort,
    subagentPort: runtime.subagentPort,
    coordinatorResponsePort: deps.coordinatorResponsePort,
    workflowSubmitPort: deps.workflowSubmitPort,
    workflowEscalatePort: deps.workflowEscalatePort,
    webSearchBudget: deps.webSearchBudget,
    artifactStore: deps.artifactStore,
    sessionControl: sessionControlForRuntime(
      deps.sessionControl,
      runtime.config.taskType,
      runtime.sessionId,
    ),
    automationPort: deps.automationPort,
    offPeakPort: deps.offPeakPort,
    topicResourcePort: deps.topicResourcePort,
    pluginDiscoveryPort: deps.pluginDiscoveryPort,
    sessionStore: deps.sessionStore,
    sessionModePort: createRuntimeSessionModePort(runtime),
    workflowPort: deps.workflowPort,
    dynamicWorkflowRunPort: deps.dynamicWorkflowRunPort,
    dynamicWorkflowSnippetPort: deps.dynamicWorkflowSnippetPort,
    modelCatalogPort: deps.modelCatalogPort,
    runtimeTaskRegistry: runtime.runtimeTaskRegistry,
    registerResidencyBlockingWork: (work) => {
      void runtime.trackResidencyBlockingWork(work).catch(() => undefined);
    },
    readFileState: runtime.readFileState,
    // The workflow authoring tool's skill gate (tool/handlers/workflow-skill-gate.ts): answers from the history the model can see right now
    // 'have you read the skill'. The probe is given only when the session truly has the Skill tool - a session without a skillPort cannot load that skill,
    // and a gate that stays in place then becomes a wall nobody can pass.
    ...(deps.skillPort === undefined
      ? {}
      : {
          hasLoadedSkill: (skillName: string) =>
            sessionHasLoadedSkill(runtime.messageHistory.borrowReadOnlyRuntimeEntries(), skillName),
        }),
    // The Skill tool's not-activated notice (tool/handlers/skill.ts): reads only the runtime's own activation state, fetched fresh per call,
    // so the next Skill call after `/workflow` activation reads "none".
    getDynamicWorkflowToolSurfaceDeferral: () =>
      resolveRuntimeDynamicWorkflowToolSurfaceDeferral(runtime),
    describeUnavailableTool: (toolName, model) =>
      describeUnavailableMcpTool(runtime, toolName, model) ||
      describeUnavailableBuiltInTool(runtime, toolName),
    ...(deps.mcpPort === undefined
      ? {}
      : {
          mcpServerWaitPort: createMcpServerWaitPort(runtime),
          resolveUnregisteredTool: (toolName, options) =>
            resolveUnregisteredMcpTool(runtime, toolName, options),
        }),
    subagentBackgroundBashMaxMs:
      runtime.config.taskType === "subagent_child"
        ? normalizeSubagentBackgroundBashMaxMs(runtime.config.subagents?.backgroundBashMaxMs)
        : undefined,
    getBashShellSelection: () => getSessionShellSelectionFromConfig(runtime.config),
    hookRunner,
    getWorkingDirectory: () => runtime.workingDirectory,
    setWorkingDirectory: runtime.setWorkingDirectory.bind(runtime),
    getWorkspaceRoot: () => runtime.workspaceRoot,
    workspaceIdentity: runtime.config.workspaceIdentity?.toString(),
    workspaceKey: runtime.config.workspaceKey,
    remoteSessionId: runtime.config.remoteSessionId,
    clientMode: runtime.config.clientMode,
    deliveryKind: runtime.config.deliveryKind,
    getMemoryRoot: () =>
      deps.memoryRoot ?? resolveEnabledProjectMemoryRoot(runtime.config, runtime.workspaceRoot),
    runtimeScope: runtime.config.taskType === "subagent_child" ? "subagent" : "main",
    syncSubagent:
      runtime.config.taskType === "subagent_child" &&
      runtime.config.subagents?.startedInForeground === true,
    permissionTimeoutMs: runtime.config.permissionTimeoutMs,
    sessionId: runtime.sessionId,
    traceContext: runtime.rootTraceContext,
    getMode: () => runtime.config.mode ?? "build",
    maxConcurrency: runtime.config.toolConcurrency?.maxConcurrency,
  });
}

/**
 * The unregistered-tool error suffix for non-MCP tools; judgment order in docs/model-tool-call-validation.md 'unknown-tool suffix'.
 * Fix reason: only MCP tools used to get the suffix. With a mistyped case, a call to the removed Grep/Glob, or a built-in tool a subagent was not given,
 * the model saw only "No such tool available", did not know which tool to switch to, and easily repeated the same call.
 */
function describeUnavailableBuiltInTool(runtime: AgentRuntimeInternal, toolName: string): string {
  // Embedded search registers no Grep/Glob, but they are still in builtInTools, so they rank before the built-in judgment.
  if (toolName === "Grep" || toolName === "Glob") {
    if (!runtime.registry.has("Bash")) return `. ${toolName} is disabled for this session.`;
    return toolName === "Grep"
      ? ". Grep is not available in this session — search file contents with `grep` via the Bash tool instead."
      : ". Glob is not available in this session — find files with `find` via the Bash tool instead.";
  }
  if (builtInTools.some((entry) => entry.metadata.name === toolName)) {
    return runtime.config.taskType === "subagent_child"
      ? `. ${toolName} is not available inside subagents. Complete the task with the tools provided and return your findings in your final response.`
      : `. ${toolName} is not among the tools available here. Continue with the tools you have.`;
  }
  const lowerName = toolName.toLowerCase();
  const matches = runtime.registry.list().filter((name) => name.toLowerCase() === lowerName);
  return matches.length === 1 ? `. Tool names are case-sensitive: call ${matches[0]} instead.` : "";
}

function resolveRuntimeBrowserUseEnabled(
  runtime: AgentRuntimeInternal,
  deps: AgentRuntimeDeps,
): boolean {
  return (
    runtime.config.runtimeFeatures?.browserUse === true && deps.browserControlPort !== undefined
  );
}

function shouldEnqueueRuntimeBackgroundTaskNotification(
  runtime: AgentRuntimeInternal,
  input: {
    status: string;
    taskId: string;
    toolName: string;
    traceContext: TraceContext;
  },
): boolean {
  if (runtime.shuttingDown) {
    runtime.logger?.info?.("Suppressed background task notification during runtime shutdown", {
      ...traceContextToLogContext(input.traceContext),
      event: "runtime.background_task_notification.shutdown_suppressed",
      module: "core.runtime",
      taskId: input.taskId,
      taskStatus: input.status,
      toolName: input.toolName,
    });
    return false;
  }
  const registryTask = runtime.runtimeTaskRegistry.get(input.taskId);
  if (
    !shouldSuppressSealedSubagentBashNotification({
      isSubagentChildRuntime: runtime.config.taskType === "subagent_child",
      notificationSealed: runtime.backgroundTaskNotificationsSealed,
      registryTask,
      toolName: input.toolName,
    })
  ) {
    return true;
  }
  runtime.logger?.info?.("Suppressed sealed subagent background Bash notification", {
    ...traceContextToLogContext(input.traceContext),
    event: "runtime.background_task_notification.suppressed",
    module: "core.runtime",
    reason: runtime.backgroundTaskNotificationSealReason,
    taskId: input.taskId,
    taskStatus: input.status,
    toolName: input.toolName,
  });
  return false;
}

function normalizeSubagentBackgroundBashMaxMs(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return DEFAULT_SUBAGENT_BACKGROUND_BASH_MAX_MS;
  }
  return Math.trunc(value);
}
