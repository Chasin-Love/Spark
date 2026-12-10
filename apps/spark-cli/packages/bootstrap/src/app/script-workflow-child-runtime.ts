import { join } from "node:path";
import { tmpdir } from "node:os";
import { createNodeContextSourceAdapter } from "@spark/adapters/context";
import { createNodeExecutionAdapter } from "@spark/adapters/exec";
import { createNodeFileSystemAdapter } from "@spark/adapters/fs";
import { createNodeWebFetchHttpClientAdapter } from "@spark/adapters/http";
import { createNodeSkillAdapter } from "@spark/adapters/skills";
import type { ConfigResult } from "@spark/adapters/config";
import {
  AgentRuntime,
  type AgentRuntimeConfig,
  type AgentRuntimeDeps,
  type ChildClientPortsContext,
  type PermissionService,
} from "@spark/core";
import {
  type AgentExecutionTelemetryPort,
  type BrowserControlPort,
  type ContextSourcePort,
  type FileSystemPort,
  type HttpClientPort,
  type ImageProcessorPort,
  type JsonSchema,
  type PdfDocumentPort,
  type Logger,
  type ModelRequestAdmission,
  type SessionId,
  type SessionStorePort,
  type SkillPort,
  type SkillRoot,
  type ToolArtifactStorePort,
  type TraceContext,
  type WorkflowAgentCallInput,
  type WorkflowEscalatePort,
  type WorkflowWebSearchBudgetPort,
  type WorkflowSubmitPort,
} from "@spark/contracts";
import { collectDisabledPaths } from "../skill-command-overrides.js";
import { parseProviderQualifiedModelSelection } from "./provider-registry-selection.js";
import type { SparkAppOptions } from "./types.js";

export interface ScriptWorkflowAgentRuntimeDeps {
  agentTelemetry: AgentExecutionTelemetryPort;
  appOptions: SparkAppOptions;
  appVersion: string;
  artifactStore?: ToolArtifactStorePort;
  configResult: ConfigResult;
  contextSourcePort?: ContextSourcePort;
  fileSystemPort: FileSystemPort;
  httpClientPort?: HttpClientPort;
  imageProcessorPort: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  logger: Logger;
  /** The parent-session model factory: the child and the main turn build Models from the same Registry view, never frozen separately. */
  modelFactory: NonNullable<AgentRuntimeDeps["modelFactory"]>;
  permissionService: PermissionService;
  /**
   * The plugin skill roots (the same `pluginOutcome.skillRoots` as the main-session skill port). Bundled skill roots are not in it:
   * Only dynamic-workflows lives there, and a sub-agent cannot start a workflow.
   */
  pluginSkillRoots: readonly SkillRoot[];
  runtime: AgentRuntime;
  runtimeConfig: AgentRuntimeConfig;
  sessionId: SessionId;
  sessionStore: SessionStorePort;
  storageRoot: string;
  workingDirectory: string;
}

export async function createScriptWorkflowAgentRuntime(input: {
  childSessionId: SessionId;
  deps: ScriptWorkflowAgentRuntimeDeps;
  request: WorkflowAgentCallInput;
  traceContext: TraceContext;
  /**
   * The config slice that overrides the child runtime. A dwf actor uses it to land the tool surface: `workflowActorToolPolicy` gives
   * `toolDisallowlist` (a subtraction from the full set), while `request.opts.tools` can only express an allowlist - the two are not
   * the same degree of freedom.
   */
  configOverrides?: Partial<AgentRuntimeConfig>;
  /**
   * The session-level submit port. Injecting it registers the submit_result tool for that session (the core registration gate goes by port presence),
   * the termination channel of a dwf typed ask.
   */
  workflowSubmitPort?: WorkflowSubmitPort;
  /**
   * The typed `submit_result` declaration of a mono sub-agent:
   * when present, core registers `{ result: <schema> }` instead of arbitrary JSON. Meaningful only together with workflowSubmitPort.
   */
  workflowSubmitSchema?: JsonSchema;
  /**
   * The session-level escalation port. Injecting it registers the `escalate` tool for that session
   * (the core registration gate likewise goes by port presence) - the only help channel when an actor hits a real block.
   */
  workflowEscalatePort?: WorkflowEscalatePort;
  /** The per-ask WebSearch budget port (a dwf actor always has one); absent means uncapped (the legacy `Workflow` sub-agent). */
  webSearchBudget?: WorkflowWebSearchBudgetPort;
  /**
   * The model-request admission port. A dwf actor gets it from the driver
   * (every model-request attempt passes the process-level gate first); a legacy `Workflow`-tool sub-agent gets none - ungated,
   * and feeding no signal. It enters runtime deps by the same road as the two tool ports.
   */
  modelRequestAdmission?: ModelRequestAdmission;
  /**
   * The `description` on the interaction-request origin (the text of the permission-window source badge). A dwf actor gets
   * `<persona name> (<siteId>@<ordinal>)` from the factory (workflow-actor-permission.ts); absent, it falls back to
   * `request.opts.label` / agentType (the legacy workflow-child existing behavior).
   */
  interactionDescription?: string;
  /**
   * The **parent-session** browser port (the same copy the main runtime uses). Present means the sub-agent gets Browser Use: here
   * `forChildSession` derives the child port - tab ownership is the child-session own id, workspace / clientMode come from the parent session,
   * and runtime close closes the tabs along and revokes the registration. Only a dwf actor passes it: its runtime necessarily
   * `closeBrowserSession`s at run dispose; the legacy workflow child has no close chain and passes none
   * （apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md「Subagent sessions」）。
   */
  browserControlPort?: BrowserControlPort;
}): Promise<AgentRuntime> {
  // A dwf actor walks the builder overlay path via configOverrides.workflowActor, so systemPrompt must be
  // absent then (the builder throws when both are present) - the parent-session own custom system prompt must not leak to the sub-agent, so
  // it is stripped from the inherited config rather than relying on a later override.
  const { systemPrompt: inheritedSystemPrompt, ...inheritedConfig } = input.deps.runtimeConfig;
  const systemPrompt =
    input.configOverrides?.workflowActor === undefined
      ? (input.request.opts?.systemPrompt ?? inheritedSystemPrompt)
      : undefined;
  const childMcp = await input.deps.runtime.createChildMcpAccess();
  const parentSelection = input.deps.runtime.getSessionModelSelection();
  const requestedSelection = input.request.opts?.model
    ? parseProviderQualifiedModelSelection(input.request.opts.model)
    : undefined;
  if (input.request.opts?.model && !requestedSelection) {
    throw new Error(`Workflow child model must be provider-qualified: ${input.request.opts.model}`);
  }
  const modelSelection = requestedSelection ?? parentSelection;
  return new AgentRuntime(
    input.childSessionId,
    {
      ...inheritedConfig,
      ...(systemPrompt === undefined ? {} : { systemPrompt }),
      agentName: input.request.opts?.agentType ?? "zcode-workflow",
      maxTurns: input.request.opts?.maxTurns ?? input.deps.runtimeConfig.maxTurns,
      // The baseline is YOLO, and the parent task keeps its own Guarded. The legacy script workflow child stops here; a dwf actor
      // gets overridden through configOverrides into the mode the run recorded (docs/dynamic-workflow/launch.md
      // 「Permissions inside a run」）。
      mode: "yolo",
      modelSelection,
      // The parent Shell resolves only on the first input; the child session must inherit the parent runtime already-initialized shell.
      bashShellSelection: input.deps.runtime.getSessionShellSelection(),
      parentSessionId: input.deps.sessionId,
      subagents: { enabled: false },
      taskType: "workflow_child",
      // An actor exists only under one run, naturally "already activated" (launch.md "On demand: activation", the Children section):
      // it does not inherit the parent-session on-demand flag, or the spread would carry onDemand in while the child session has no activation entry at all.
      dynamicWorkflowToolsOnDemand: false,
      toolAllowlist: input.request.opts?.tools,
      workingDirectory: input.deps.workingDirectory,
      ...input.configOverrides,
      mcp: childMcp.config,
    },
    {
      ...createRuntimeDeps(input.deps, input.traceContext, input.childSessionId, {
        // The outward-interaction ports can only be minted by the parent runtime: a child session is not an identity the client knows.
        // This used to take `appOptions.providerRuntimeHeadersPort` /
        // `deps.permissionBroker` directly, so the actor asked the desktop with a `sess_dwf-…` and the desktop
        // `requireSession` threw, the response never went out, and the sub-agent hung dead before its first model request.
        agentId: input.childSessionId,
        agentType: input.request.opts?.agentType ?? "zcode-workflow",
        childSessionId: input.childSessionId,
        description:
          input.interactionDescription ??
          input.request.opts?.label ??
          input.request.opts?.agentType ??
          "workflow agent",
        ...(input.traceContext.turnId === undefined
          ? {}
          : { parentTurnId: input.traceContext.turnId }),
      }),
      ...childMcp.deps,
      ...(input.browserControlPort === undefined
        ? {}
        : {
            browserControlPort:
              input.browserControlPort.forChildSession?.({
                childSessionId: input.childSessionId,
                parentSessionId: input.deps.sessionId,
              }) ?? input.browserControlPort,
          }),
      ...(input.workflowSubmitPort ? { workflowSubmitPort: input.workflowSubmitPort } : {}),
      ...(input.workflowSubmitPort && input.workflowSubmitSchema
        ? { workflowSubmitSchema: input.workflowSubmitSchema }
        : {}),
      ...(input.workflowEscalatePort ? { workflowEscalatePort: input.workflowEscalatePort } : {}),
      ...(input.webSearchBudget ? { webSearchBudget: input.webSearchBudget } : {}),
      ...(input.modelRequestAdmission
        ? { modelRequestAdmission: input.modelRequestAdmission }
        : {}),
    },
  );
}

function createRuntimeDeps(
  deps: ScriptWorkflowAgentRuntimeDeps,
  traceContext: TraceContext,
  childSessionId: SessionId,
  clientPortsContext: ChildClientPortsContext,
): ConstructorParameters<typeof AgentRuntime>[2] {
  return {
    agentTelemetry: deps.agentTelemetry,
    agentTelemetryCausation: deps.agentTelemetry.captureCausation(),
    // A script workflow child has a lifecycle of its own; a Link keeps the launch relationship.
    agentTelemetryCausationMode: "linked_root",
    appVersion: deps.appVersion,
    artifactStore: deps.artifactStore,
    contextSourcePort:
      deps.contextSourcePort ??
      deps.appOptions.contextSourcePort ??
      createNodeContextSourceAdapter({ env: deps.appOptions.env }),
    // The live channel (same pattern as subagent): raw child-session events only **notify** the parent-runtime external sink set,
    // keeping the child sessionId so the protocol layer routes by detached live session; the parent side no longer appends,
    // so the shared store holds exactly one copy of every event.
    //
    // Must be installed at **construction time**: `ensureSessionPersistedForExternalActivity` writes SessionTitleUpdated
    // as sequenceNumber 1, and the v4 gateway drains only contiguous seq - a subscription attached after construction starts at seq 2
    // and would wait forever for a seq 1 that never comes again (exactly why the old subscribeEvents channel never went live).
    eventSink: {
      onSessionEvent: async (event) => {
        await deps.runtime.notifyExternalChildSessionEvent({
          childSessionId,
          event,
          traceContext,
          // Interaction events are additionally mirrored into the parent session: the confirmation window is generated only from the parent-session projection (the same
          // attribution as createChildClientPorts, docs/dynamic-workflow/launch.md "Permissions inside a run").
          interactionOrigin: clientPortsContext,
        });
      },
    },
    // Share the event store with the parent runtime: child events land in the same store under the child own sessionId,
    // so the v4 `loadPersistedEvents(childSessionId)` hits. With a privately built in-memory store it would never hit,
    // and the transcript would stay permanently blank (following subagent.ts `eventStore: this.eventStore`).
    eventStore: deps.runtime.getSessionEventStore(),
    executionPort:
      deps.appOptions.executionPort ??
      createNodeExecutionAdapter({
        onToolExecResource: deps.appOptions.onToolExecResource,
        network: {
          httpProxy: deps.configResult.config.network.httpProxy,
          noProxy: deps.configResult.config.network.noProxy,
          caCertFile: deps.configResult.config.network.caCertFile,
        },
        outputRootDir: join(deps.storageRoot, "cli", "exec"),
        bashOutputTempDir: tmpdir(),
        processEnv: deps.appOptions.env ?? process.env,
      }),
    fileSystemPort: deps.appOptions.fileSystemPort ?? createNodeFileSystemAdapter(),
    httpClientPort:
      deps.httpClientPort ??
      deps.appOptions.httpClientPort ??
      createNodeWebFetchHttpClientAdapter({
        env: deps.appOptions.env ?? process.env,
        proxyUrl: deps.configResult.config.network.httpProxy,
        noProxy: deps.configResult.config.network.noProxy,
        caCertFile: deps.configResult.config.network.caCertFile,
        timeoutMs: deps.configResult.config.network.timeout,
      }),
    imageProcessorPort: deps.imageProcessorPort,
    pdfDocumentPort: deps.pdfDocumentPort,
    logger: deps.logger,
    modelFactory: deps.modelFactory,
    resolveEffectiveModelSelection: deps.appOptions.resolveEffectiveModelSelection,
    // permissionBroker + providerRuntimeHeadersPort are both in here: derived by the parent runtime, the routing identity already rewritten to the parent session.
    ...deps.runtime.createChildClientPorts(clientPortsContext),
    permissionService: deps.permissionService,
    sessionStore: deps.sessionStore,
    skillPort: createWorkflowChildSkillPort(deps),
    traceContext,
  };
}

/**
 * The workflow-child skill port: the user-config roots + the plugin skill roots, with the disabled paths following the main session.
 *
 * Bug root cause (2026-09-30): this used to carry only the user-config roots - the plugin skill roots were added to the main-session copy later,
 * and the child drifted off: a dwf sub-agent could not see browser-use control-browser and could only grope around the plugin directories itself.
 */
export function createWorkflowChildSkillPort(
  deps: Pick<ScriptWorkflowAgentRuntimeDeps, "appOptions" | "configResult" | "pluginSkillRoots">,
): SkillPort | undefined {
  if (!deps.configResult.config.features.skill || !deps.configResult.config.skills.enabled) {
    return undefined;
  }
  return (
    deps.appOptions.skillPort ??
    createNodeSkillAdapter({
      extraRoots: deps.configResult.config.skills.roots,
      extraResolvedRoots: [...deps.pluginSkillRoots],
      // A script workflow child runtime must not bypass a user-disabled SKILL.md path.
      disabledPaths: collectDisabledPaths(deps.configResult.config.skillOverrides),
    })
  );
}
