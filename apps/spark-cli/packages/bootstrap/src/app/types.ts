import type { McpConfigSourceRegistry } from "@spark/adapters/mcp";
import type { SkillCatalogSourceRegistry } from "@spark/adapters/skills/catalog";
import type { OfficialPluginPreparation } from "./bundled-plugins.js";
import type { OfficialCommandSessionObserver } from "../official-command-endpoint/index.js";
import type { AiSdkModelAdapter } from "@spark/adapters/model";
import type { SessionControlBinding } from "@spark/core/session-control";
import type {
  AgentTelemetryRuntimeOwner,
  AutomationPort,
  PluginDiscoveryPort,
  BackgroundTaskCancelResult,
  BrowserControlPort,
  CollaborationMode,
  ContextSourcePort,
  DynamicWorkflowRunArtifact,
  DynamicWorkflowRunArtifactBytes,
  DynamicWorkflowRunArtifactItemsResult,
  DynamicWorkflowRunEventsResult,
  DynamicWorkflowRunProgressPayload,
  DynamicWorkflowRunResumeResult,
  DynamicWorkflowRunSessionSummary,
  DynamicWorkflowRunWorkspaceNode,
  DynamicWorkflowRunWorkspaceNodeResult,
  ExecutionPort,
  ExecutionShellSelection,
  FileSystemPort,
  GoalStatus,
  HttpClientPort,
  ImageProcessorPort,
  InputDelivery,
  InputHistoryEntry,
  InputHistoryKind,
  InputHistoryStorePort,
  LoggerFactory,
  McpListResourceTemplatesResult,
  McpListResourcesResult,
  McpPort,
  McpReadResourceResult,
  McpServerStatus,
  McpToolCallResult,
  McpToolCatalogPort,
  MessageWithParts,
  ModelSelection,
  ModelToolCall,
  ModelUsage,
  OffPeakPort,
  TopicResourcePort,
  PdfDocumentPort,
  PermissionBrokerPort,
  PluginPort,
  PluginLoadOutcome,
  PluginMetadata,
  PluginReferenceCatalog,
  ProviderEndpointRoutingPort,
  QueryId,
  SessionEvent,
  SessionEventSink,
  SessionEventStorePort,
  SessionGoal,
  SessionId,
  SessionMailboxPort,
  SessionStorePort,
  SkillLoadOutcome,
  SkillPort,
  SupportedLocale,
  TodoItem,
  ToolArtifactReadResult,
  ToolArtifactStorePort,
  TraceContext,
  TurnId,
  TurnInputIntentMetadata,
  TurnSteerResult,
  UiLocale,
  UiThemePreference,
  WorkflowEvent,
  WorkflowRunListItem,
  WorkspaceHookPolicy,
  PendingInputEditLock,
} from "@spark/contracts";
import type {
  AgentRuntime,
  AgentRuntimeConfig,
  AmendWorkflowRunSettingsInput,
  AmendWorkflowRunSettingsResult,
  EditPendingInputOptions,
  EditPendingInputResult,
  ExecuteTurnOptions,
  ExpertWorkflowCommandResult,
  LockPendingInputEditResult,
  McpAppProvidedToolDefinition,
  McpAppProvidedToolExecutor,
  McpStartupPolicy,
  ModelExecutionContext,
  PresentationSurface,
  AgentRuntimeDeps,
  ProviderRuntimeHeadersPort,
  ResumeSessionResult,
  StartSavedWorkflowRunResult,
  TurnAttachment,
  TurnResult,
  WorkflowAgentRunner,
  WorkspaceCheckpointSummary,
  WorkspaceForkResult,
  WorkspaceGenerateTextInput,
  WorkspaceHookPolicyProvider,
  WorkspaceHookReviewTarget,
} from "@spark/core";
import type {
  BackgroundBashOutputResult,
  SubagentRuntimeConfig,
  SparkModelOption,
  SparkToolExecResource,
} from "@spark/shared";
import type { McpAppsToolVisibility } from "@spark/shared/mcp-apps";
import type { EffectiveModelSelectionResult } from "@spark/shared/model-selection";
import type {
  WorkspaceHookReviewDecision,
  WorkspaceHookTrustRevokeTarget,
} from "@spark/shared/forge-protocol-v4";
import type { ModelProviderSourceTitle } from "../model-config.js";
import type { SparkInstalledPluginData } from "../plugins.js";
import type { SessionTranscriptMessage } from "../session-transcript.js";
import type { NodeReplBrowserBroker } from "./node-repl-browser-broker.js";
import type { ProviderRegistryModelSource } from "./provider-registry-model-runtime.js";
import type { WorkspaceHookReviewCommandResult } from "./workspace-hook-review-controller.js";
export type { SparkModelOption } from "@spark/shared";

export interface WorkspaceHookReviewHostContext {
  taskId: string;
  runId: string;
  workspaceLabel: string;
  remoteSessionId?: string;
}

export type RespondWorkspaceHookReviewInput = WorkspaceHookReviewTarget & {
  decision: WorkspaceHookReviewDecision;
};

export type ToggleWorkspaceHookReviewItemInput = WorkspaceHookReviewTarget & {
  reviewItemId: string;
  enabled: boolean;
};

export type RevokeWorkspaceHookTrustInput =
  | (WorkspaceHookReviewTarget & { reviewItemIds: string[] })
  | WorkspaceHookTrustRevokeTarget;

/** A new Session may use the Environment default selection; a restored Session may stay unbound, with no default model filled. */
export type SparkAppRuntimeConfigInput = AgentRuntimeConfig;

export interface SparkAppOptions {
  /** The config-menu edit input default of the standalone CLI; other assemblies keep the explicit Session-config semantics. */
  modelSelectionMode?: "cli-default";
  /** Enabled only by the standalone TUI/headless entry; must not be set by the model or project config. */
  standaloneSessionControl?: boolean;
  /** Passed in by the Host at run-instance creation; not refreshed during the run. */
  additionalDirectories?: readonly string[];
  /**
   * The outward key of the workspace this session belongs to (Hook Trust admission, audit request, etc.). A managed-worktree session
   * belongs to the project workspace, and the key differs from the working directory (docs/git/worktree.md section 7.3); by default prefer the remote identity,
   * otherwise the working directory.
   */
  workspaceKey?: string;
  sessionId?: SessionId;
  resume?: boolean;
  version?: string;
  traceContext?: TraceContext;
  runtimeConfig?: SparkAppRuntimeConfigInput;
  /**
   * In stdio protocol mode the agent process is spawned by the Electron host, and the model service needs to see the electron origin.
   * An ordinary CLI passes nothing and keeps the cli default.
   */
  sourceTitle?: ModelProviderSourceTitle;
  /** Local Host source-document reads; without this capability, keep the startup-time config. */
  readSubagentRuntimeConfig?: (input: {
    signal: AbortSignal;
    traceContext: TraceContext;
  }) => Promise<SubagentRuntimeConfig>;
  eventStore?: SessionEventStorePort;
  sessionStore?: SessionStorePort;
  sessionMailboxPort?: SessionMailboxPort;
  inputHistoryStore?: InputHistoryStorePort;
  modelAdapter?: AiSdkModelAdapter;
  /** The Worker-process-owned Registry; the App only borrows it and does not release it. */
  providerRegistry: ProviderRegistryModelSource;
  resolveEffectiveModelSelection?: (selection: ModelSelection) => EffectiveModelSelectionResult;
  /** The Environment default selection a new Session uses; participates in initialization only when there is no explicit runtime modelSelection. */
  configuredDefaultModelSelection?: ModelSelection;
  modelIoFullRetentionEnabled?: boolean;
  modelIoRecordingEnabled?: boolean;
  gitContextSharingEnabled?: boolean;
  /** A same-process embedding host may inject the complete borrowed process-level Owner; the Endpoint config must not override it. */
  telemetryOwner?: AgentTelemetryRuntimeOwner;
  providerEndpointRoutingPort?: ProviderEndpointRoutingPort;
  /**
   * The provider-runtime-headers port: the main runtime reports its own session on every call; a child runtime always takes a derived instance
   * from the parent runtime.
   */
  providerRuntimeHeadersPort?: ProviderRuntimeHeadersPort;
  /** Reply-language source: read the reply-language setting from the Host. Main runtime only; absent without a Host (TUI/headless). */
  readReplyLanguage?: AgentRuntimeDeps["readReplyLanguage"];
  loggerFactory?: LoggerFactory;
  officialPluginRoots?: string[];
  pluginStorageRoot?: string;
  /** Borrow the process-level plugin-preparation state; the App is not responsible for closing it. */
  pluginPreparation?: OfficialPluginPreparation;
  pluginDiscovery?: PluginPort;
  executionPort?: ExecutionPort;
  /**
   * The official command endpoint (technical scheme 5.8): returns the endpoint address and token this-session Bash/tool subprocesses should carry.
   * workspace is this-session workspace, by which the endpoint routes when taking the identity header; the observer receives the facts the endpoint observed for this session.
   * Injected by the protocol host; by default, the official-plugin CLI gets no identity.
   */
  officialCommandEnv?: (
    sessionId: string,
    workspace: { workspacePath: string; workspaceIdentity?: string },
    observer?: OfficialCommandSessionObserver,
  ) => Promise<Record<string, string>>;
  /** The resource-telemetry bypass; injected by the protocol host, shared by the execution adapters of the main task and workflows. */
  onToolExecResource?: (sample: SparkToolExecResource) => void;
  /** The browser-use control port; once injected, node_repl agent.browsers.* becomes available. Unavailable by default. */
  browserControlPort?: BrowserControlPort;
  /** A process-level node_repl Browser broker the protocol host may inject; by default the app builds and owns its own. */
  nodeReplBrowserBroker?: NodeReplBrowserBroker;
  fileSystemPort?: FileSystemPort;
  httpClientPort?: HttpClientPort;
  imageProcessorPort?: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  artifactStore?: ToolArtifactStorePort;
  contextSourcePort?: ContextSourcePort;
  /** Protocol-host only; an ordinary CLI does not load the built-in visualize skill. */
  includeVisualize?: boolean;
  skillPort?: SkillPort;
  mcpPort?: McpPort;
  /** The process-level catalog injected by the protocol host; holds no live MCP client. */
  mcpToolCatalogPort?: McpToolCatalogPort;
  /** The process-level MCP config-source registry injected by the protocol host; by default each app builds a private config source of its own. */
  mcpConfigSourceRegistry?: McpConfigSourceRegistry;
  /** The process-level Skill live-directory registry injected by the protocol host; by default each app builds a private directory of its own. */
  skillCatalogSourceRegistry?: SkillCatalogSourceRegistry;
  /** The MCP startup strategy, passed explicitly by the entry; defaults to blocking. Interactive entries pass background. */
  mcpStartupPolicy?: McpStartupPolicy;
  /** A per-app lease provided by the host; the produced port is owned by the app. */
  mcpPortFactory?: (input: { workingDirectory?: string }) => McpPort;
  permissionBroker?: PermissionBrokerPort;
  eventSink?: SessionEventSink;
  onOffPeakLifecycleEvent?: (event: import("@spark/shared").OffPeakLifecycleNotification) => void;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform | string;
  projectConfigPath?: string;
  skipUserConfig?: boolean;
  userConfigPath?: string;
  uiDetectedLocale?: string | null;
  uiLocale?: UiLocale;
  onWorkflowEvent?: (event: WorkflowEvent) => void | Promise<void>;
  /** A trusted startup assembly; must not be filled from project config or model input. */
  sessionControl?: SessionControlBinding;
  automationPort?: AutomationPort;
  offPeakPort?: OffPeakPort;
  topicResourcePort?: TopicResourcePort;
  pluginDiscoveryPort?: PluginDiscoveryPort;
  /** Resolved once at the first real user execution or the cold-resume fallback, then cached by the app lifecycle. */
  resolveInitialBashShellSelection?: () => Promise<ExecutionShellSelection | undefined>;
  /** Trusted embedder policy; workspace/project files cannot populate this field. */
  workspaceHookPolicy?: WorkspaceHookPolicy;
  /** Protocol Host-owned provider shared by session Runtime and no-session Settings pretrust. */
  workspaceHookPolicyProvider?: WorkspaceHookPolicyProvider;
  /** Rollout gate; false keeps project Hooks hard-blocked and does not read Trust records. */
  workspaceHookTrustEnabled?: boolean;
  /** Presence means this owner Host supports the dedicated Workspace Hook review route. */
  workspaceHookReviewHost?: WorkspaceHookReviewHostContext;
}

export interface SubmitPromptOptionsBase {
  traceContext?: TraceContext;
  abortSignal?: AbortSignal;
  inputId?: string;
  queryId?: QueryId;
  intent?: TurnInputIntentMetadata;
  sharedContextRefs?: TurnInputIntentMetadata["sharedContextRefs"];
  onEvent?: (event: SessionEvent) => void | Promise<void>;
  /** The internal admission observation point: only means the runtime sink saw TurnStarted, not that the projection has applied. */
  onTurnStartedObserved?: (event: SessionEvent) => void;
  /** Removed from the provider tool list for the current turn only; does not permanently change the session runtime. */
  toolDisallowlist?: readonly string[];
  /** App-read-only provider-only IAB environment state; does not enter the UI transcript. */
  browserAmbientContext?: ExecuteTurnOptions["browserAmbientContext"];
  /** The single-execution constraint of a standard Selection; does not enter the Session Selection or persistence. */
  modelExecution?: ModelExecutionContext;
}

export type SubmitPromptOptions = SubmitPromptOptionsBase &
  import("@spark/contracts").TurnBackgroundAttribution;

export type PrepareUserExecutionBoundary = (
  options?: Pick<SubmitPromptOptions, "abortSignal" | "traceContext">,
) => Promise<void>;

export interface SteerTurnOptions {
  inputId?: string;
  queryId?: QueryId;
  expectedTurnId?: TurnId;
  commandKind?: "sendText" | "sendGoalCommand" | "compact";
  /** Delivery semantics: queue = switch to a new turn on consumption; guide = inline into the current turn. Defaults to queue. */
  delivery?: "guide" | "queue";
  intent?: TurnInputIntentMetadata;
  attachments?: TurnAttachment[];
  /** Tool names not exposed to the provider when the current queued/guide input is consumed. */
  toolDisallowlist?: readonly string[];
  onEvent?: (event: SessionEvent) => void | Promise<void>;
  traceContext?: TraceContext;
}

export type SendInputOptions = SubmitPromptOptions & {
  inputId?: string;
  delivery?: InputDelivery;
  /** The sendText product guide/queue intent; busy or not is still judged by Core admission. */
  queueDelivery?: "guide" | "queue";
  /** Inputs like Highspeed that must defer to a standalone turn stay queued even when admission has already turned idle. */
  requireQueue?: boolean;
  requireIdle?: boolean;
  expectedTurnId?: TurnId;
  commandKind?: "sendText" | "sendGoalCommand" | "compact";
};

export interface UserPromptInput {
  text: string;
  attachments?: TurnAttachment[];
}

export type PromptInput = string | UserPromptInput;

export type SendInputResult =
  | {
      /** Core has completed admission; completion is for lifecycle cleanup only, not the ACK wait boundary. */
      completion: Promise<TurnResult>;
      kind: "started_turn";
      turnId: TurnId;
    }
  | TurnSteerResult;

export interface ResumeOptions {
  abortSignal?: AbortSignal;
  traceContext?: TraceContext;
  onEvent?: (event: SessionEvent) => void | Promise<void>;
  /** The call-level already-materialized result of the same cold restore; does not enter the app-lifecycle cache. After a compact repair, refresh by the return value. */
  persistedMessages?: MessageWithParts[];
}

export interface SparkPluginSetResult {
  enabled: boolean;
  path: string;
  plugin: PluginMetadata;
}

export interface SparkPluginUninstallResult {
  // null means that plugin id is not currently installed (an idempotent no-op); the caller reports "not installed" accordingly.
  removed: SparkInstalledPluginData | null;
}

export interface SetLocaleResult {
  configPath: string;
  locale: SupportedLocale;
  previousLocale: SupportedLocale;
  requestedLocale: UiLocale;
  traceId: TraceContext["traceId"];
}

export interface SparkApp {
  readonly sessionId: SessionId;
  readonly traceId: string;
  readonly runtime: AgentRuntime;
  respondWorkspaceHookReview(
    input: RespondWorkspaceHookReviewInput,
  ): Promise<WorkspaceHookReviewCommandResult>;
  toggleWorkspaceHookReviewItem(
    input: ToggleWorkspaceHookReviewItemInput,
  ): Promise<WorkspaceHookReviewCommandResult & { request?: unknown }>;
  revokeWorkspaceHookTrust(
    input: RevokeWorkspaceHookTrustInput,
  ): Promise<WorkspaceHookReviewCommandResult>;
  /** Soft gate: open the audit flow on demand; a safe no-op when there are no pending items. */
  requestWorkspaceHookReview(input: {
    workspaceIdentity: string;
    bundleDigest: string;
  }): Promise<WorkspaceHookReviewCommandResult>;
  /**
   * After the Trust store persists, this-session coordinator
   * in-memory mirror does not update itself (per-session, loaded once at creation). After a taskless Settings
   * pretrust authorization succeeds, the server calls this method workspace by workspace, reloading the file into
   * the coordinator and re-emitting the admission state - otherwise an already-trusted Hook keeps being refused and the banner does not refresh.
   */
  reloadWorkspaceHookTrust(): Promise<void>;
  /** After the settings authorization persists, update the prompt of same-workspace sessions; does not auto-connect. */
  reloadWorkspaceMcpTrust?(): Promise<void>;
  close?(): Promise<void>;
  getMode(): CollaborationMode;
  getModel(): string;
  /** The current-only protocol snapshot reads the current Registry model precisely, avoiding an enumeration of the whole catalog. */
  getCurrentModelOption?(): SparkModelOption | undefined;
  /** Read Registry metadata only; neither requires complete options nor binds an execution model. */
  getModelOption?(selection: ModelSelection): SparkModelOption | undefined;
  getLocale(): SupportedLocale;
  getTheme(): UiThemePreference;
  getDefaultThoughtLevel(): string | undefined;
  getThoughtLevel(): string | undefined;
  loadSessionTranscript(): Promise<SessionTranscriptMessage[]>;
  readSubagents(input?: {
    endedCursor?: string;
    endedLimit?: number;
  }): Promise<import("@spark/shared").SparkSessionSubagentsResult>;
  readSubagentTranscript(
    childSessionId: string,
  ): Promise<import("./subagent-observation.js").SubagentTranscriptSnapshot>;
  readTodos(): Promise<TodoItem[]>;
  readTarget(): Promise<SessionGoal | null>;
  setCustomSessionTitle(input: { title: string; traceContext?: TraceContext }): Promise<void>;
  readToolResultArtifact(uri: string): Promise<ToolArtifactReadResult>;
  /** After the chunk transaction commits, atomically deposit the complete binary into the session artifact store. */
  writePromptAttachment(input: {
    fileName: string;
    mime: string;
    bytes: Uint8Array;
  }): Promise<{ ref: string }>;
  /** Sent image/video previews: read the artifact or the actual path inside the runtime that owns the session. */
  readPromptAttachment(input: {
    ref: string;
    mime: string;
    maxBytes: number;
    messageId?: string;
    attachmentIndex?: number;
  }): Promise<{ bytes: Uint8Array; mediaType: string }>;
  /** The Share selection phase reads only userInput attachment metadata, never the full content. */
  statPromptAttachment?(input: {
    ref: string;
    mime: string;
    messageId?: string;
    attachmentIndex?: number;
  }): Promise<{ totalBytes: number; mediaType: string; mtimeMs?: number }>;
  /** A Desktop-local sent video: resolve the artifact-first local playback source; otherwise keep chunked reads. */
  resolvePromptAttachmentPreviewSource(input: {
    ref: string;
    mime: string;
    messageId?: string;
    attachmentIndex?: number;
  }): Promise<{ kind: "local_path"; path: string; mediaType: string } | { kind: "chunked" }>;
  setTarget(input: {
    objective: string;
    /** The user-submitted raw goal command; target still stores only the objective, and the chat line displays by this text. */
    displayText?: string;
    status?: GoalStatus;
    tokenBudget?: number | null;
    intent?: TurnInputIntentMetadata;
  }): Promise<SessionGoal>;
  updateTargetStatus(status: GoalStatus): Promise<SessionGoal | null>;
  clearTarget(): Promise<boolean>;
  continueActiveTarget(options?: SubmitPromptOptions): Promise<TurnResult | null>;
  recordInputHistory(
    input: PromptInput,
    kind?: InputHistoryKind,
  ): Promise<InputHistoryEntry | null>;
  recallPreviousInputHistory(skip?: number): Promise<InputHistoryEntry | null>;
  listModels(): SparkModelOption[];
  listThoughtLevels(): string[];
  listPlugins(): Promise<PluginLoadOutcome>;
  setPluginEnabled(plugin: string, enabled: boolean): Promise<SparkPluginSetResult>;
  uninstallPlugin(plugin: string): Promise<SparkPluginUninstallResult>;
  /**
   * The Session-frozen Plugin identity catalog.
   * Built once from the resolveStartupPlugins result at App creation, read-only thereafter;
   * when `plugins/referenceCatalog` carries a sessionId, this is the session authority.
   */
  getPluginReferenceCatalog(): PluginReferenceCatalog;
  /** The current-Session AgentRuntime Skill discovery snapshot; rediscovered after a cold restore rebuilds the runtime. */
  getSkillCatalog(): Promise<SkillLoadOutcome>;
  listMcpServers(): Promise<Record<string, McpServerStatus>>;
  connectMcpServer(name: string): Promise<McpServerStatus>;
  /**
   * Plugin UI: UI-initiated resource reads and tool calls
   * walk the session own mcpPort; the attribution check happens in the mcp-ui handler and is not repeated here.
   */
  readMcpResource(
    serverName: string,
    uri: string,
    options?: { signal?: AbortSignal },
  ): Promise<McpReadResourceResult>;
  onMcpAppConnectionInvalidated(serverName: string, listener: () => void): () => void;
  getMcpAppConnectionSnapshot(serverName: string): { identity: string; generation: number } | null;
  waitForMcpAppConnection(
    serverName: string,
  ): Promise<{ identity: string; generation: number } | null>;
  /** When the connection is unavailable before opening an MCP App (e.g. the stdio process crashed), reconnect once and wait within budget; the caller reads the result from the snapshot. */
  reconnectMcpAppConnection(serverName: string): Promise<void>;
  callMcpToolForUi(
    serverName: string,
    toolName: string,
    args: Record<string, unknown> | undefined,
    options?: { signal?: AbortSignal },
  ): Promise<McpToolCallResult>;
  /**
   * Tool visibility given by the tools/list descriptor; returns null when the tool does not exist.
   * mcp-ui uses it to refuse UI calls of model-only tools.
   */
  getMcpToolVisibility(
    serverName: string,
    toolName: string,
  ): Promise<readonly McpAppsToolVisibility[] | null>;
  /**
   * App-Provided Tools: replace this-session App tools wholesale with the given set; the stale-tool cache makes the change visible on the next model request.
   * Definitions colliding with non-App tools are skipped. Returns the actually registered model-side names.
   */
  replaceMcpAppProvidedTools(
    definitions: readonly McpAppProvidedToolDefinition[],
    execute: McpAppProvidedToolExecutor,
  ): string[];
  /** Page-initiated resources/list, resources/templates/list, and subscriptions (subscriber identity given by the caller). */
  listMcpResourcesForUi(
    serverName: string,
    cursor?: string,
    options?: { signal?: AbortSignal },
  ): Promise<McpListResourcesResult>;
  listMcpResourceTemplatesForUi(
    serverName: string,
    cursor?: string,
    options?: { signal?: AbortSignal },
  ): Promise<McpListResourceTemplatesResult>;
  subscribeMcpResourceForUi(
    serverName: string,
    uri: string,
    subscriberKey: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  unsubscribeMcpResourceForUi(
    serverName: string,
    uri: string,
    subscriberKey: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  /** Session close: clear all subscriptions of this session (the subscriberKey prefix). */
  unsubscribeMcpResourcesForUi(subscriberKeyPrefix: string): Promise<number>;
  /** Plugin-page-initiated resources/read; the same port as readMcpResource, with a separate entry for audit and rate limiting. */
  readMcpResourceForUi(
    serverName: string,
    uri: string,
    options?: { signal?: AbortSignal },
  ): Promise<McpReadResourceResult>;
  readBackgroundBashOutput(workId: string, sessionId?: string): Promise<BackgroundBashOutputResult>;
  cancelBackgroundTask?(
    taskId: string,
    options?: { traceContext?: TraceContext },
  ): Promise<BackgroundTaskCancelResult>;
  /**
   * The event-log pagination of a workflow run (the detail-page audit face). Optional capability: when the dwf journal is unavailable, the run service
   * is not constructed at all, this method is absent with it, and the gateway answers a structured capability-unsupported error instead of an empty page -
   * "no events" and "this session does not have this capability" are two different things.
   *
   * cursor = journal sequence (`appendEvent` allocates monotonically), the same ruler as workflowRuns[].lastEventSequence;
   * an out-of-range cursor returns an empty page rather than an error.
   */
  listDynamicWorkflowRunEvents?(input: {
    runId: string;
    afterSequence?: number;
    limit?: number;
    maxBytes?: number;
  }): Promise<DynamicWorkflowRunEventsResult>;
  /**
   * Resume a dwf run. Optional capability; the absence conditions are the same
   * {@link listDynamicWorkflowRunEvents}. Beyond port.resume, the success path also owns **tracking the heavy arm**
   * (runtime.trackResumedDynamicWorkflowRun): missing it, a resumed run cannot be canceled, its completion notification is lost, and
   * the session gets reclaimed by the idle guardrail. Failures return as a structured reason (not a throw) - all five causes are caller-
   * expectable business branches.
   */
  resumeWorkflowRun?(input: {
    workId: string;
    name?: string;
  }): Promise<DynamicWorkflowRunResumeResult>;
  /**
   * The hub directly launches a saved workflow. The GUI creates an
   * empty session in the target project and sends it `startSavedWorkflow`: the agent resolves the saved origin + validates the args + compiles, and when clean,
   * lands the user real action into the session with one controlOnly "launch turn" and `port.submit`s the run (no model round, no
   * `CreateWorkflow` confirmation window - the user click in the hub is the consent). Optional capability; the absence conditions are the same as
   * {@link resumeWorkflowRun} (no dwf port, no registration; the gateway answers a capability-unsupported error). Failures return as a structured `reason`
   * (not a throw) - all six causes are caller-expectable business branches, and `message` carries a human-readable diagnostic for the args-window inline display;
   * (1)(2)-stage failures happen **before any persistence** (no run, no message, no event, no task), so the GUI can `deleteSession`
   * the empty session back, and only a truly started run appears in the transcript.
   */
  startSavedWorkflow?(input: {
    name: string;
    scope?: "project" | "global";
    args?: Record<string, unknown>;
  }): Promise<StartSavedWorkflowRunResult>;
  /**
   * The GUI "configure" changes a run sub-agent model and concurrency ceiling: amends a new run out of the same script, no model round, no confirmation window. Optional capability: not registered when the port is
   * absent or lacks `amend` / `getScript` (the gateway answers a capability-unsupported error). Failures return as a structured `reason`
   * - each one happens before anything is stopped or created.
   */
  amendWorkflowRunSettings?(
    input: Omit<AmendWorkflowRunSettingsInput, "traceContext">,
  ): Promise<AmendWorkflowRunSettingsResult>;
  /**
   * The workflow-run enumeration face (the post-restart discovery query). Optional capability; the absence conditions are the same as
   * {@link listDynamicWorkflowRunEvents}; when the journal has no narrow enumeration query, an empty list is returned (the honest answer -
   * runs in an in-memory journal never outlive the process anyway). `resumable` is computed with the same predicate as the resume gate.
   */
  getWorkflowActivityHistory?(): Promise<import("@spark/contracts").DynamicWorkflowActivityHistory>;
  listDynamicWorkflowRuns?(input: { limit?: number }): Promise<DynamicWorkflowRunSessionSummary[]>;
  /**
   * The workflow-run cold replay: runs under this session, except `excludeRunIds`,
   * replayed from the journal into progress-event payloads, and cold materialization feeds them as in-memory events to the same reducer -
   * the `workflowRuns` projection is thereby consistent across a restart. Optional capability; the absence conditions are the same as {@link listDynamicWorkflowRuns}.
   */
  replayDynamicWorkflowRuns?(input: {
    excludeRunIds: ReadonlySet<string>;
  }): Promise<DynamicWorkflowRunProgressPayload[]>;
  /**
   * The workflow-run **user-facing artifact** read face. The three capabilities
   * register together and are absent together: they are three slices of the same journal read face, and a partial presence would only hand the UI a
   * side panel with cards that cannot open. The absence conditions are the same as {@link listDynamicWorkflowRunEvents}, plus the port three
   * optional members must all be present.
   *
   * Note on terminology: artifact here is the output the script publishes via `artifact.*` for the **user** to see, not the engine-internal
   * same-named term for "the script top-level return value".
   *
   * An unknown runId returns `undefined` (the gateway normalizes to not found); a run without artifacts returns an empty array.
   */
  listDynamicWorkflowRunArtifacts?(input: {
    runId: string;
  }): Promise<readonly DynamicWorkflowRunArtifact[] | undefined>;
  /**
   * The `report` entries fed into a given preset board, paged (cursor = journal sequence, strictly greater than).
   * `limit` and `maxBytes` are fixed by the gateway before being passed down, and honored **precisely** here; `hasMore` is judged by the storage layer.
   * The absence conditions are the same as {@link listDynamicWorkflowRunArtifacts}.
   */
  listDynamicWorkflowRunArtifactItems?(input: {
    runId: string;
    artifactId: string;
    afterSequence?: number;
    limit: number;
    maxBytes: number;
    fields?: readonly string[];
  }): Promise<DynamicWorkflowRunArtifactItemsResult>;
  /**
   * Read **all** bytes of an artifact version; chunking belongs to the gateway (one chunk <= 512 KiB). The authorization chain is on the port implementation side:
   * the run must belong to this session AND the journal must hold a completed row of `(artifactId, version)`, and only then is the
   * **row-own** uri taken to read from the store - any caller-passed id never becomes a path directly.
   * No such version / a preset board (no bytes) / an absent store all return `undefined`.
   * The absence conditions are the same as {@link listDynamicWorkflowRunArtifacts}.
   */
  readDynamicWorkflowRunArtifact?(input: {
    runId: string;
    artifactId: string;
    version: number;
  }): Promise<DynamicWorkflowRunArtifactBytes | undefined>;
  /**
   * The workflow-run workspace transcript: the journal rows of `files.*` /
   * `git.*` / `world.run`; the two register together and are absent together (the listing + one node bounded body).
   * Authorization is on the port implementation side (the run must belong to this session); not-your-run / unknown run both return `undefined`.
   * The absence conditions are the same as {@link listDynamicWorkflowRunArtifacts}.
   */
  listDynamicWorkflowRunWorkspaceNodes?(input: {
    runId: string;
  }): Promise<readonly DynamicWorkflowRunWorkspaceNode[] | undefined>;
  readDynamicWorkflowRunNodeResult?(input: {
    runId: string;
    siteId: string;
    ordinal: number;
    maxBytes: number;
  }): Promise<DynamicWorkflowRunWorkspaceNodeResult | undefined>;
  disconnectMcpServer(name: string): Promise<McpServerStatus | undefined>;
  listCheckpoints(options?: { limit?: number }): Promise<WorkspaceCheckpointSummary[]>;
  forkFromCheckpoint(options?: {
    targetCheckpointId?: string;
    targetMessageId?: string;
    traceContext?: TraceContext;
  }): Promise<WorkspaceForkResult>;
  sampleModel(
    input: Parameters<AgentRuntime["sampleModel"]>[0],
    options: Parameters<AgentRuntime["sampleModel"]>[1],
  ): ReturnType<AgentRuntime["sampleModel"]>;
  generateWorkspaceText(
    input: WorkspaceGenerateTextInput,
    options?: { abortSignal?: AbortSignal; traceContext?: TraceContext },
  ): Promise<{
    text: string;
    selection: WorkspaceGenerateTextInput["selection"];
    finishReason: string;
    usage?: ModelUsage;
    toolCalls?: ModelToolCall[];
  }>;
  testModelConnectivity(
    input: { selection: ModelSelection },
    options?: { abortSignal?: AbortSignal; traceContext?: TraceContext },
  ): Promise<void>;
  expertWorkflowStatus(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    runId?: string;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  workflowStatus?(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    runId?: string;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  validateWorkflowScript?(input: { scriptPath: string }): Promise<ExpertWorkflowCommandResult>;
  runWorkflowScript?(
    input: { args?: unknown; resumeFromRunId?: string; scriptPath: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  resumeWorkflowScript?(
    input: { runId: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  scriptWorkflowStatus?(options?: { runId?: string }): Promise<ExpertWorkflowCommandResult>;
  listScriptWorkflows?(options?: { limit?: number }): Promise<ExpertWorkflowCommandResult>;
  retryWorkflow?(options?: {
    abortSignal?: AbortSignal;
    activityId?: string;
    definitionId?: string;
    nodeId?: string;
    onEvent?: SubmitPromptOptions["onEvent"];
    phase?: string;
    runId?: string;
    traceContext?: TraceContext;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  listExpertWorkflows?(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    limit?: number;
    workflowKind?: string;
  }): Promise<WorkflowRunListItem[]>;
  listWorkflows?(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    limit?: number;
    workflowKind?: string;
  }): Promise<WorkflowRunListItem[]>;
  readExpertWorkflowEvents?(options: {
    abortSignal?: AbortSignal;
    limit?: number;
    runId: string;
  }): Promise<WorkflowEvent[]>;
  readWorkflowEvents?(options: {
    abortSignal?: AbortSignal;
    limit?: number;
    runId: string;
  }): Promise<WorkflowEvent[]>;
  resume(options?: ResumeOptions): Promise<ResumeSessionResult>;
  resumeExpertWorkflow(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    onEvent?: SubmitPromptOptions["onEvent"];
    runId?: string;
    traceContext?: TraceContext;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  resumeWorkflow?(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    onEvent?: SubmitPromptOptions["onEvent"];
    runId?: string;
    traceContext?: TraceContext;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  sendInput(input: PromptInput, options?: SendInputOptions): Promise<SendInputResult>;
  setMode(mode: CollaborationMode): Promise<{
    mode: CollaborationMode;
    previousMode: CollaborationMode;
    traceId: TraceContext["traceId"];
  }>;
  setModelIoFullRetentionEnabled?(enabled: boolean): void;
  setModelIoRecordingEnabled?(enabled: boolean): void;
  setGitContextSharingEnabled?(enabled: boolean): void;
  setModel(
    modelId: string | ModelSelection,
    options?: {
      /**
       * per-turn (off-peak idle plan): true = switch the run state only - no disk model-selection write,
       * no modelChange chat notification. For turn-level temporary switches (apply/restore come in pairs).
       */
      transient?: boolean;
    },
  ): Promise<{
    model: string;
    previousModel: string;
    thoughtLevel?: string;
    traceId: TraceContext["traceId"];
  }>;
  setThoughtLevel(level: string): Promise<{
    previousThoughtLevel?: string;
    thoughtLevel: string;
    traceId: TraceContext["traceId"];
  }>;
  setLocale(locale: UiLocale): Promise<SetLocaleResult>;
  stopExpertWorkflow(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    runId?: string;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  stopWorkflow?(options?: {
    abortSignal?: AbortSignal;
    definitionId?: string;
    runId?: string;
    workflowKind?: string;
  }): Promise<ExpertWorkflowCommandResult>;
  runExpertWorkflowBackground?(
    input: { definitionId?: string; task: string; workflowKind?: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  runWorkflowBackground?(
    input: { definitionId?: string; task: string; workflowKind?: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  /**
   * v4 deferred queue: when busy but without a steerable active turn (a compact / goal verifier /
   * goal continuation boundary), ordinary input must first land TurnSteerQueued and must not vanish from the composer
   * over a runtime.steerTurn(no_active_turn/turn_not_steerable).
   */
  enqueueDeferredInput?(input: string, options?: SteerTurnOptions): Promise<TurnSteerResult>;
  steerTurn(input: string, options?: SteerTurnOptions): Promise<TurnSteerResult>;
  /** v4 queue single-item delete: remove one queued input by pendingInputId. Returns whether it hit. */
  removeQueueItem(
    pendingInputId: string,
    options?: {
      reason?: "user_removed" | "promoted";
      reservationId?: string;
      traceContext?: TraceContext;
    },
  ): Promise<boolean>;
  /** sendQueuedNow atomic promotion: after reserve, ordinary drain/delete must not consume that item. */
  reserveQueueItem(
    pendingInputId: string,
    reservationId: string,
    options?: { traceContext?: TraceContext },
  ): Promise<boolean>;
  markQueueItemPromoting(
    pendingInputId: string,
    reservationId: string,
    options?: { traceContext?: TraceContext },
  ): Promise<boolean>;
  releaseQueueItemReservation(
    pendingInputId: string,
    reservationId: string,
    options?: { traceContext?: TraceContext },
  ): Promise<boolean>;
  /**
   * v4 queue single-item edit: replace the queued input in place by pendingInputId (position kept). When carrying an editorId, the caller must hold the
   * composer edit lock, released within the same call on success (docs/ui/composer-edit-mode.md).
   */
  editQueueItem(
    pendingInputId: string,
    /** undefined = keep the original input, change only the config. */
    newText: string | undefined,
    options?: Omit<EditPendingInputOptions, "pendingInputId" | "newText"> & {
      traceContext?: TraceContext;
    },
  ): Promise<EditPendingInputResult>;
  /** The composer edit state freezes a queued item; the lock and a sendQueuedNow reservation are mutually exclusive. */
  lockQueueItemEdit(
    pendingInputId: string,
    editLock: PendingInputEditLock,
    options?: { traceContext?: TraceContext },
  ): Promise<LockPendingInputEditResult>;
  /** Release the edit lock; returns false when no lock is held. */
  releaseQueueItemEdit(
    pendingInputId: string,
    options?: { traceContext?: TraceContext },
  ): Promise<boolean>;
  /** v4 queue reorder: move pendingInputId before beforePendingInputId (null = the tail). */
  reorderQueueItem(
    pendingInputId: string,
    beforePendingInputId: string | null,
    options?: { traceContext?: TraceContext },
  ): Promise<boolean>;
  /** v4 heldQueueDisposition=clearQueueAndSend: clear all queued inputs, returning the discarded count. */
  clearQueueItems(options?: { traceContext?: TraceContext }): Promise<number>;
  /** v4 setAutoDrain: flip the queue autoDrain authorization bit (session-level config). */
  setQueueAutoDrain(autoDrain: boolean, options?: { traceContext?: TraceContext }): Promise<void>;
  /** The paused queue has been consumed to empty by the CLI outer layer: restore core inline drain of the running queue that follows. */
  completeExternalQueueDrain(): void;
  /** v4 setFollowupMode: flip the followup routing mode (queue/guide, session-level config). */
  setFollowupMode(
    mode: "queue" | "guide",
    options?: { traceContext?: TraceContext },
  ): Promise<void>;
  runExpertWorkflow(
    input: { definitionId?: string; task: string; workflowKind?: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  runWorkflow?(
    input: { definitionId?: string; task: string; workflowKind?: string },
    options?: SubmitPromptOptions,
  ): Promise<ExpertWorkflowCommandResult>;
  submitPrompt(prompt: PromptInput, options?: SubmitPromptOptions): Promise<TurnResult>;
}

export interface ResolveLatestSessionOptions {
  directory: string;
  env?: NodeJS.ProcessEnv;
  sessionStore?: SessionStorePort;
}

export interface RunForgeProtocolAgentOptions {
  /** The entry owns the exit deadline; bootstrap only orchestrates cancellation and resource cleanup, never exits the process directly. */
  lifecycle?: {
    readonly signal: AbortSignal;
    readonly deadlineAt: number | undefined;
    requestShutdown(error?: Error): void;
  };
  /** A Desktop-internal command: run only the original storage preparation, then exit. */
  prepareStorageOnly?: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  presentationSurface?: PresentationSurface;
  providerEndpointRoutingPort?: ProviderEndpointRoutingPort;
  version?: string;
}

export interface ListSparkSessionsOptions {
  directory?: string;
  env?: NodeJS.ProcessEnv;
  limit?: number;
  sessionStore?: SessionStorePort;
}

export type { WorkflowAgentRunner };
