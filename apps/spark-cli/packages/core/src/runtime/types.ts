import type { ToolSearchExecutionContext, ToolSearchMode } from "@spark/contracts";
import type { SessionControlBinding } from "../tool/session-control/contract.js";
import type { ExecutionState, RequestVerificationReason } from "@spark/shared";
import type { GetAgentDefinitions, LoadAgentDefinitions } from "../subagent/definitions.js";
import type { RuntimeInputPresentation, TurnExecutionModelFallbackReason } from "@spark/contracts";
/* eslint-disable max-lines -- the Runtime types carry the outward structures of core/runtime in one place, and splitting needs a separate migration. */
import { PermissionService, ToolScheduler } from "./deps.js";
import type {
  JsonSchema,
  AgentExecutionTelemetryPort,
  AgentTelemetryCausation,
  BackgroundResultOriginMeta,
  ContextUsageBreakdownItem,
  CoordinatorResponsePort,
  ForkCommitBundle,
  ForkChildSessionMetadata,
  ModelRequestAuth,
  ModelRequestDependencies,
  ModelSelection,
  PluginReferenceCatalog,
  ResolvedUserInstructions,
  StableForkGoalBoundaryMetadata,
  StableForkTargetMetadata,
  WorkspaceHookBundleSnapshot,
  ProjectId,
  WorkspaceId,
  PendingTurnAttachment,
  WorktreeCreationFact,
} from "@spark/contracts";
import type { SparkProviderAccountAccess } from "@spark/shared";
import type { EffectiveModelSelectionResult } from "@spark/shared/model-selection";
import type { RuntimeMessageEntry } from "../agent/message-history.js";
import type { ProviderToolRound } from "./provider-tool-rounds/contract.js";
import type {
  CompactPhase,
  CompactReason,
  CompactTrigger,
  CollaborationMode,
  EmbeddedSearchBackend,
  Logger,
  AttachmentStorageMetadata,
  MessageId,
  MessageVisibility,
  FilePartSource,
  ModelRequestAdmission,
  Model,
  ModelNetworkStatusEvent,
  ModelMessageContentBlock,
  ModelReasoningContentBlock,
  ModelTextContentBlock,
  ModelStreamRecoveryStatus,
  ModelToolCall,
  ModelToolContract,
  ModelUsage,
  ModelUsageSummary,
  ModelInputMessage,
  MessageWithParts,
  PendingTurnInput,
  TurnInputIntentMetadata,
  TurnSteerResult,
  PartId,
  PermissionBrokerPort,
  PermissionUpdate,
  QueryId,
  RewindScope,
  RewindStrategy,
  SessionEvent,
  SessionEventSink,
  SessionEventStorePort,
  SessionId,
  SessionTaskType,
  SessionMailboxPort,
  SessionProjection,
  SessionStorePort,
  ContextSourcePort,
  DynamicWorkflowRunPort,
  DynamicWorkflowSnippetPort,
  ModelCatalogPort,
  ExecutionPort,
  BrowserControlPort,
  ExecutionShellSelection,
  AutomationPort,
  OffPeakPort,
  TopicResourcePort,
  PluginDiscoveryPort,
  FileSystemPort,
  HttpClientPort,
  ImageProcessorPort,
  PdfDocumentPort,
  HooksRuntimeConfig,
  SkillPort,
  McpPort,
  McpConfigurationSource,
  McpServerConfig,
  McpToolCatalogPort,
  SubagentPort,
  ToolArtifactStorePort,
  ToolCallId,
  WorkflowPort,
  WorkflowEscalatePort,
  WorkflowWebSearchBudgetPort,
  WorkflowSubmitPort,
  TraceContext,
  TraceId,
  TurnId,
  CheckpointCreatedPayload,
  RewindTargetEvaluation,
  SessionHistoryHydrationResult,
  SyntheticUserMessageSource,
  HookRunner,
  ToolExecutionResult,
  ToolExecutor,
  ToolRegistry,
  ContextBuilder,
  EnvInfo,
  ProjectContext,
  UserInstructionsOptions,
  AutoCompactPolicyConfig,
  ModelAnomalyGuardConfig,
  OutputStylePromptConfig,
} from "./deps.js";
import type { AgentProfile } from "../subagent/profile.js";
import type { RuntimeTaskRegistry } from "../runtime-task/registry.js";
import type { BashTimeoutPolicy } from "../tool/bash-timeout-policy.js";
import type { PresentationSurface } from "../context/types.js";
import type { WorkspaceHookRuntimeAdmissionPort } from "../hooks/workspace-hook-runtime-admission.js";

// -----------------------------------------------
// Agent Runtime
// -----------------------------------------------

export interface AgentRuntimeConfig {
  toolSearch?: { mode?: ToolSearchMode };
  /** shared-host CUA request routing metadata; desktop is the safe default. */
  clientMode?: "desktop-continuous" | "web-remote-replayable";
  deliveryKind?: "desktop-continuous" | "web-remote-replayable";
  remoteSessionId?: string;
  bashTimeoutPolicy?: BashTimeoutPolicy;
  presentationSurface?: PresentationSurface;
  /** Execution Host's output root, independent of the working repository. */
  genUiOutputRoot?: string;
  mode?: CollaborationMode;
  planEnabled?: boolean;
  modelStreaming?: "off" | "on";
  streamingToolExecution?: "off" | "readOnly";
  /** Fixed at Session creation; by default uses the shared default policy of the model context budget. */
  modelContextBudgetStrategy?: "legacy" | "preflight-v1";
  maxTurns?: number;
  permissionTimeoutMs?: number;
  compact?: AutoCompactPolicyConfig;
  targetCompletionVerification?: { enabled?: boolean };
  /** Token budget reminder; fixed when the runtime is created, off by default (loop/meta-user-context.md). */
  totalTokensReminder?: { enabled?: boolean };
  midConversationSystem?: {
    mode?: "auto" | "force";
  };
  subagents?: {
    enabled?: boolean;
    /**
     * The Agent tool always runs in the background (the model-visible input has no run_in_background). Default true; only false goes back to the old form:
     * optional run_in_background, foreground when omitted. Fixed when the runtime is created (07-subagent.md, "Spark current implementation").
     */
    alwaysBackground?: boolean;
    // The maximum silent time of a foreground subagent with no child events at all; by default aligned with the model stream idle timeout.
    inactivityTimeoutMs?: number;
    autoBackgroundMs?: number;
    backgroundBashMaxMs?: number;
    /**
     * When this runtime is a subagent: whether the parent session launched it with a foreground Agent. Fixed at launch, and unchanged if it later moves to the background;
     * when true the background Bash text explains that no more notification will come after the final reply (04-bash.md).
     */
    startedInForeground?: boolean;
    /** How long a background Agent goes without progress before the first reminder to the parent session; after that each interval doubles. Default 15 minutes. */
    backgroundStallNotifyMs?: number;
    /** The maximum interval of the no-progress reminder. Default 4 hours. */
    backgroundStallMaxIntervalMs?: number;
    maxTurns?: number;
    outputRootDir?: string;
    profiles?: readonly AgentProfile[];
    builtInModelSelectionOverrides?: Partial<Record<"general-purpose" | "Explore", ModelSelection>>;
  };
  toolAllowlist?: readonly string[];
  toolDisallowlist?: readonly string[];
  /**
   * Defaults to main. Explore child runtimes use the explore toolset to opt into
   * Allowlist of read-only exploration tools; whether direct Glob/Grep are included is decided by the embedded search branch.
   * In main mode the allowlist only does a direct intersection filter, and the explore subruntime also fills in the default read-only allowlist.
   */
  toolset?: "main" | "explore";
  toolConcurrency?: { maxConcurrency?: number };
  runtimeFeatures?: {
    /**
     * Whether to register the node_repl tool (js).
     * Derived by bootstrap from the Spark official plugin enable/disable, and not self-declared by an ordinary plugin manifest.
     */
    nodeRepl?: boolean;
    /**
     * Whether node_repl may inject agent.browsers. The host must also provide browserControlPort.
     */
    browserUse?: boolean;
    /** Whether to inject the CUA broker credentials into the shared node_repl; does not mean registering a standalone CUA MCP. */
    computerUse?: boolean;
    /**
     * The docs asset directory of the official browser-use plugin. Derived by bootstrap from plugin metadata.rootPath,
     * and not part of the plugin manifest schema.
     */
    browserDocumentationRoot?: string;
  };
  modelAnomalyGuard?: Partial<ModelAnomalyGuardConfig>;
  mcp?: {
    enabled?: boolean;
    servers?: Record<string, McpServerConfig>;
    /**
     * Process-local provenance supplied by bootstrap after resolving bundled
     * official plugins. Never derive this list from serialized MCP config.
     */
    trustedOfficialCuaServerNames?: readonly string[];
  };
  /**
   * The Plugin identity catalog frozen by the Session.
   * Built by bootstrap from the plugin loader result when the App is created; read-only for the runtime,
   * used at turn start to resolve `plugin://` references and intersect with the live inventory.
   */
  pluginReferenceCatalog?: PluginReferenceCatalog;
  hooks?: HooksRuntimeConfig;
  bashShellSelection?: ExecutionShellSelection | undefined;
  embeddedSearchBackend?: EmbeddedSearchBackend;
  /** Fixed when the root Session runtime is created; false turns off only the bfs/ugrep prelude of Bash. */
  nativeSearchEnhancementsEnabled?: boolean;
  memory?: MemoryRuntimeConfig;
  /** History resume allows it to be unbound; only a complete selection can create the Model for this round's execution. */
  modelSelection?: ModelSelection;
  titleGeneration?: {
    enabled?: boolean;
    modelSelection?: ModelSelection;
    timeoutMs?: number;
  };
  parentSessionId?: SessionId;
  taskType?: SessionTaskType;
  /**
   * Dynamic workflow gray gate (docs/dynamic-workflow/launch.md, "Gray release"): decided by the Host and sent via
   * Spark Protocol, and the runtime only consumes it. **Absent means on** (in-process embedders rely on this polarity);
   * the TUI and headless of the standalone CLI explicitly pass true/false per --workflow-mode (default disabled, DWG-04),
   * and workflow_child inherits the parent config.
   * false turns off the ten workflow tools, and does not change the registration policy of other tools.
   */
  dynamicWorkflowEnabled?: boolean;
  /**
   * Gray mode `onDemand` (docs/dynamic-workflow/launch.md, "On demand: activation"): the ten workflow
   * tools are deferred until the session's first `/workflow` (or GUI Resume / Config / direct launch on this session's run, or the record already having
   * a workflow at cold resume) before registering. **Absent means register immediately**, with the same polarity as dynamicWorkflowEnabled; only when the protocol server writes true
   * is the mode sent down by the Host onDemand. The activation state belongs to the runtime (dynamicWorkflowToolsActivated).
   */
  dynamicWorkflowToolsOnDemand?: boolean;

  // Context Builder config
  systemPrompt?: string;
  /**
   * Identity input of a dynamic workflow subagent: when present it makes the
   * context builder take the "base + workflow subagent contract + persona overlay" path, instead of replacing the whole thing with the persona as
   * `systemPrompt`. Mutually exclusive with `systemPrompt` (the builder throws).
   */
  workflowActor?: { name?: string; persona?: string };
  /**
   * Selects the subagent-specific context builder for child runtimes. The
   * builder still receives env/date/model data through the normal runtime
   * context snapshot, but assembles provider-visible system sections with the
   * subagent prompt shape instead of the main ContextBuilder stack.
   */
  subagentContext?: {
    agentPrompt: string;
    userInstructions?: ResolvedUserInstructions;
  };
  outputStyle?: OutputStylePromptConfig;
  agentName?: string; // Default: "spark-agent"
  workingDirectory?: string; // Required for context builder
  /** Additional directories for this run, used only for display in the environment prompt, and not taking part in config discovery or persistence. */
  additionalDirectories?: readonly string[];
  /**
   * The actual workspace path representation passed by the caller, used for session persistence and local identity recovery.
   * File and command execution still use only the normalized workingDirectory.
   */
  workspacePath?: string;
  /** Used only for persistence isolation; file and command execution still use workingDirectory. */
  workspaceIdentity?: WorkspaceId;
  /**
   * The key of the workspace the session belongs to: requests sent to the Host such as the `workspace_key` of MCP tool calls and the official MCP authorization header
   * all use it as identity. A managed worktree session = the project, not equal to the working directory (docs/git/worktree.md section 9.3);
   * by default workspaceIdentity || working directory.
   */
  workspaceKey?: string;
  /**
   * The directory used to derive the project identity (permission project_id, project memory directory). A managed worktree session maps back to the corresponding path
   * in the source repo, the same rule as Hook Trust inheritance (docs/git/worktree.md section 6.6.3); default = the workspace root.
   */
  projectDirectory?: string;
  envInfo?: EnvInfo; // Optional, will be auto-detected if not provided
  /**
   * YYYY-MM-DD, resolved by the adapter by default. Used only for usage stats of the ContextBuilder date section;
   * the date announcement the model sees always takes the runtime clock (inject `now` for a fixed date).
   */
  currentDate?: string;
  userInstructions?: UserInstructionsOptions; // P1: AGENTS.md
  projectContext?: ProjectContext; // P2: auto-detected if not provided
  skillMetadataBudget?: number;
}

export interface ResumeSessionOptions {
  /** Aborts the cold-resume admission wait; does not forge a Workspace Hook review decision. */
  abortSignal?: AbortSignal;
  traceContext?: TraceContext;
  /** Call-level materialized result provided by the cold-resume caller; does not enter the lifecycle cache, and is re-read by the returned value after patching. */
  persistedMessages?: MessageWithParts[];
  /**
   * The mode already resolved for this invocation. Both an explicit --mode and the headless default yolo are call-level overrides,
   * and must take precedence over the historical session mode; an interactive resume leaves it undefined when unspecified, so the historical mode takes effect.
   */
  modeOverride?: CollaborationMode;
  /**
   * The complete execution state (mode and Plan) already computed by the caller, overriding the historical mode and the persisted execution state. Passed in when resuming a child session:
   * the child session mode must be recomputed from the parent session's current state, and must not reuse the mode persisted with the child session.
   */
  executionStateOverride?: ExecutionState;
}

export interface MainTurnCacheHitAggregate {
  requestCount: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalCacheWriteTokens: number;
}

export type BackgroundTaskNotificationSealReason = "subagent_terminal" | "subagent_cancelled";

export interface SealBackgroundTaskNotificationsInput {
  reason: BackgroundTaskNotificationSealReason;
  traceContext?: TraceContext;
}

export interface PendingModelChangeTimeline {
  createdAt: number;
  fromModel?: ModelSelection;
  fromModelLabel?: string;
  requestId: string;
  toModel: ModelSelection;
  toModelLabel: string;
}

export interface EnqueueSubagentMessageInput {
  responseId: string;
  agentId: string;
  agentType: string;
  childSessionId: SessionId;
  childToolCallId: string;
  parentToolCallId?: string;
  summary: string;
  message: string;
  traceContext: TraceContext;
}

export interface MemoryRuntimeConfig {
  cliStorageRoot?: string;
  enabled?: boolean;
  /** Whether to schedule the automatic Extraction after a successful Main turn; treated as true by default. */
  extractionEnabled?: boolean;
  storageRoot?: string;
  use?: boolean;
  workspaceIdentity?: string;
}

export type McpStartupPolicy = "blocking" | "background";

export interface AgentRuntimeDeps {
  /** Read-only directory entry; must read memory synchronously, with no I/O in the request collection phase. */
  getAgentDefinitions?: GetAgentDefinitions;
  /** A new parent context reads it once; a child execution must not inherit this loader. */
  loadAgentDefinitions?: LoadAgentDefinitions;
  agentTelemetry?: AgentExecutionTelemetryPort;
  agentTelemetryCausation?: AgentTelemetryCausation;
  agentTelemetryCausationMode?: "child" | "linked_root";
  appVersion?: string;
  eventStore: SessionEventStorePort;
  sessionStore?: SessionStorePort;
  sessionMailboxPort?: SessionMailboxPort;
  modelFactory: RuntimeModelFactory;
  /** Optional host capability: resolve the explicit intent of future execution; not used to modify an already frozen Model. */
  resolveEffectiveModelSelection?: (selection: ModelSelection) => EffectiveModelSelectionResult;
  modelIoDir?: string;
  providerRuntimeHeadersPort?: ProviderRuntimeHeadersPort;
  /** Reply language source: the Host's reply language setting, injected only into the main thread; null when not set (the runtime sends a clear announcement), and reject on read failure (the runtime skips this announcement). See docs/i18n/agent-reply-language.md. */
  readReplyLanguage?: (input: {
    sessionId: SessionId;
    signal?: AbortSignal;
    traceContext: TraceContext;
  }) => Promise<string | null>;
  permissionService?: PermissionService;
  permissionBroker?: PermissionBrokerPort;
  toolScheduler?: ToolScheduler;
  toolRegistry?: ToolRegistry;
  toolExecutor?: ToolExecutor;
  hookRunner?: HookRunner;
  workspaceHookAdmission?: WorkspaceHookRuntimeAdmissionPort;
  workspaceHookSnapshot?: WorkspaceHookBundleSnapshot;
  executionPort?: ExecutionPort;
  /** browser-use control port; passed through to ToolExecutionContext.browserControlPort for node_repl. */
  browserControlPort?: BrowserControlPort;
  fileSystemPort?: FileSystemPort;
  httpClientPort?: HttpClientPort;
  imageProcessorPort?: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  skillPort?: SkillPort;
  /** The borrowed port returned by the child factory carries its own marker; the historical parentSessionId does not decide connection ownership. */
  mcpPort?: McpPort;
  mcpConfigurationSource?: McpConfigurationSource;
  mcpToolCatalogPort?: McpToolCatalogPort;
  /**
   * MCP startup policy, passed explicitly by the entry, default blocking: the first request waits for all servers to finish starting.
   * background uses only tools from cache hits and already ready servers, and the other servers take effect on the next normal request once ready.
   */
  mcpStartupPolicy?: McpStartupPolicy;
  subagentPort?: SubagentPort;
  coordinatorResponsePort?: CoordinatorResponsePort;
  /** The port through which a workflow actor submits the final result; its presence is the registration gate of the submit_result tool. */
  workflowSubmitPort?: WorkflowSubmitPort;
  /**
   * Typed `submit_result` of a mono subagent: when present, the registered tool declaration is `{ result: <this schema> }` and not
   * arbitrary JSON. It changes only
   * the provider-visible declaration and strict eligibility; handler, permissions, termination semantics are the same as with workflowSubmitPort alone.
   * Ignored when there is no port (the port is the registration gate).
   */
  workflowSubmitSchema?: JsonSchema;
  /**
   * The port through which a workflow actor escalates blocking questions; its presence is the registration gate of the escalate tool. Same injection method and the same gate as workflowSubmitPort.
   */
  workflowEscalatePort?: WorkflowEscalatePort;
  /**
   * The WebSearch budget of each ask of a workflow actor (counting and reset belong to the driver). Absent means no cap,
   * so the main session and Agent subagents are not affected.
   */
  webSearchBudget?: WorkflowWebSearchBudgetPort;
  /**
   * The process-level admission port for model requests: when present,
   * every model request attempt first gets a ticket through it; along the call context to the adapter. The dwf actor runtime gets the driver's per-actor
   * wrapper (subject to the gate), and the main runtime gets the governor's observer (only feeds signals); absent means no gate.
   */
  modelRequestAdmission?: ModelRequestAdmission;
  /**
   * The admission port factory of the main agent's subagent (`Agent` tool): when deriving a subagent it is called with the **current** parent sessionId,
   * and the result serves as the child runtime's `modelRequestAdmission` (subject to the gate, with subagents of the same parent session sharing one queue).
   * When absent the child runtime reuses the parent's `modelRequestAdmission`.
   */
  subagentModelRequestAdmission?: (parentSessionId: string) => ModelRequestAdmission;
  onOffPeakLifecycleEvent?: (
    event: import("./off-peak/lifecycle.js").OffPeakLifecycleEvent,
  ) => void;
  workflowPort?: WorkflowPort;
  /** The submit/observe/cancel port of a workflow run; when present CreateWorkflow really starts, and when absent it returns a placeholder diagnostic. */
  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  dynamicWorkflowSnippetPort?: DynamicWorkflowSnippetPort;
  /** Model catalog port; when absent ListModels reports the capability absent, and the subagent_model of CreateWorkflow is rejected. */
  modelCatalogPort?: ModelCatalogPort;
  runtimeTaskRegistry?: RuntimeTaskRegistry;
  artifactStore?: ToolArtifactStorePort;
  sessionControl?: SessionControlBinding;
  automationPort?: AutomationPort;
  offPeakPort?: OffPeakPort;
  topicResourcePort?: TopicResourcePort;
  pluginDiscoveryPort?: PluginDiscoveryPort;
  contextSourcePort?: ContextSourcePort;
  eventSink?: SessionEventSink;
  logger?: Logger;
  traceContext?: TraceContext;
  contextBuilder?: ContextBuilder; // Optional, will be created from config
  now?: () => Date;
  isRemoteWorkspace?: () => boolean;
  memoryRoot?: string;
}

export interface RuntimeModelFactoryInput {
  selection: ModelSelection;
  /** Bound only to the Model created this time, and does not enter the public ModelRequest or Session persistence. */
  requestDependencies?: ModelRequestDependencies;
}

export type RuntimeModelFactory = (input: RuntimeModelFactoryInput) => Model;

/**
 * The provider runtime headers port facing protocol clients.
 *
 * The sessionId passed in must be routable to a session held by the client. The ledger identity of a child runtime cannot
 * be used directly for client requests, otherwise the client cannot find the session to return a response, and the first model request would wait forever.
 * A child runtime derives ports through deriveChildClientPorts, routing requests to the client session bound to the parent port.
 */
export interface ProviderRuntimeHeadersPort {
  shouldRefreshBeforeModelRequest?(input: { providerId: string; modelId: string }): boolean;
  refreshBeforeModelRequest(input: {
    accountAccess?: SparkProviderAccountAccess;
    expectedAccountScope?: string;
    rejectedProjectTokenFingerprint?: string;
    abortSignal?: AbortSignal;
    modelId: string;
    providerId: string;
    reason: RequestVerificationReason;
    sessionId: SessionId;
    traceContext: TraceContext;
    turnId?: TurnId;
  }): Promise<{
    headersApplied: boolean;
    requestAuth?: ModelRequestAuth;
  }>;
}

export interface TurnResult {
  response: string;
  turnId: TurnId;
  traceId: TraceId;
  usage?: ModelUsageSummary;
  events: SessionEvent[];
  projection: SessionProjection;
}

/**
 * Execution-time constraints of the standard Submission Selection. It carries no static Provider/Model facts,
 * and does not become a second source of the Session Selection.
 */
export interface ModelExecutionContext {
  offPeak?: { executionId: string; ticketId: string; providerErrorCode: string };
  /** Skip the automatic Project Memory Extraction for the current Turn only; does not modify the Session Memory config. */
  memoryExtraction?: "skip";
  selectionScope: "execution";
  /** The Session candidate fixed before admitting accelerated input; passed with this command in memory only. */
  highspeedFallbackSelection?: ModelSelection;
  requestDependencies?: ModelRequestDependencies;
  subagents?: {
    foregroundModel: "submission";
    background: "deny" | "allow";
  };
  /**
   * When this execution's Selection fails, fall back to the original model within the same Turn to finish running (keeping the committed history, replacing only the model of later
   * requests), instead of failing the whole round directly. The trigger condition must be declared by the initiator: `providerId` restricts matching to the provider the execution
   * Selection of this round points to, `rules` are matched in declared order and the first hit decides the fallback reason, and `providerErrorCode` when omitted
   * means any failure of that provider. core does not hard-code provider ids, model names or error text.
   * The fallback target takes `target` first (the committed selection when the initiator drew, i.e. the session's original model), then the resident Session Selection copied before this round's admission;
   * when neither resolves there is nowhere to fall back, and it fails with the real error.
   */
  selectionFallback?: {
    providerId: string;
    rules: Array<{
      reason: TurnExecutionModelFallbackReason;
      providerErrorCode?: string;
    }>;
    target?: ModelSelection;
  };
}

export interface ExecuteTurnOptionsBase {
  /** In-memory background command ownership; does not enter the canonical intent or persisted model defaults. */
  offPeakExecutionId?: string;
  executionSelection?: ModelSelection;
  abortSignal?: AbortSignal;
  browserAmbientContext?: {
    tabCount: number;
    currentUrl?: string;
  };
  continueActiveTargetAfterTurn?: boolean;
  displayInput?: string;
  /**
   * `input` from this index on is engine text appended by the caller (dwf ask trailer / nudge). Goes only into TurnStarted and the user
   * message metadata for GUI folding; the model history and the persisted text part are still the full text (the transcript copy of amend-resume needs the full text).
   */
  epilogueStart?: number;
  inputId?: string;
  intent?: TurnInputIntentMetadata;
  sharedContextRefs?: TurnInputIntentMetadata["sharedContextRefs"];
  queryId?: QueryId;
  inputSource?: SyntheticUserMessageSource;
  inputPresentation?: RuntimeInputPresentation;
  inputVisibility?: MessageVisibility;
  originMeta?: BackgroundResultOriginMeta;
  /** Used only to freeze the causal source of a whole background notification batch, not for display. */
  backgroundSource?: BackgroundResultOriginMeta["backgroundSource"];
  /** Computed by the runtime command drain, meaning this round consumed subagent background results. */
  backgroundSubagentResultConsumed?: boolean;
  /** Computed by the runtime command drain, meaning this round consumed notifications of a dynamic-workflow run (completion / question). */
  workflowResultConsumed?: boolean;
  recordedInputMessageId?: MessageId;
  skipInputRecord?: boolean;
  skipUserPromptSubmitHooks?: boolean;
  targetId?: string;
  /** Tools hidden from the provider for the current turn only; does not modify the persistent tool surface of the session runtime. */
  toolDisallowlist?: readonly string[];
  traceContext?: TraceContext;
  /** The Selection of the current Submission is used only for this execution, and may bind per-request dependencies. */
  modelExecution?: ModelExecutionContext;
}

export type ExecuteTurnOptions = ExecuteTurnOptionsBase &
  import("@spark/contracts").TurnBackgroundAttribution;

/**
 * Call params of Core prompt admission. Bootstrap provides only input facts and the expected delivery semantics,
 * and the choice of start/queue is made atomically by the AgentRuntime that holds the session state.
 */
export type PromptAdmissionOptions = ExecuteTurnOptions & {
  commandKind?: "sendText" | "sendGoalCommand" | "compact";
  delivery?: "auto" | "start_turn" | "steer_active_turn";
  expectedTurnId?: TurnId;
  /** Product queue semantics when busy; with attachments or when it cannot steer, Core falls back to queue. */
  queueDelivery?: "guide" | "queue";
  /** Force into the FIFO; used to carry a temporary run model that can only be installed in a future independent turn. */
  requireQueue?: boolean;
  /** Internal calls such as queue promotion require admission to be idle, otherwise they are rejected directly. */
  requireIdle?: boolean;
};

/** Composer edit-state write-back to a queued item (docs/ui/composer-edit-mode.md); an omitted optional field = keep the original value. */
export interface EditPendingInputOptions {
  pendingInputId: string;
  /**
   * Omitted = keep the original input and change only the config (applyQueueItemsConfig). The caller must not backfill it with the projection text:
   * the projection text goes through genUi normalization, and writing it back would lose the context in the input.
   */
  newText?: string;
  /** When carried, the lock of that editor must be held; on success the same call releases the lock. */
  editorId?: string;
  attachmentRefs?: NonNullable<TurnInputIntentMetadata["attachmentRefs"]>;
  attachments?: PendingTurnAttachment[];
  conversationQuotes?: TurnInputIntentMetadata["conversationQuotes"];
  modelSelection?: ModelSelection;
  mode?: TurnInputIntentMetadata["mode"];
  planEnabled?: boolean;
  /** The user changed the model: the Highspeed card frozen at enqueue time must not override the user's new choice. */
  dropHighspeed?: boolean;
}

/** editLocked = the item is locked by someone else and the caller does not hold the lock; lockLost = the lock the caller declared is gone. */
export type EditPendingInputResult = "edited" | "missing" | "editLocked" | "lockLost";

export type LockPendingInputEditResult = "locked" | "missing" | "reserved" | "lockedByOther";

export type PromptAdmissionReceipt =
  | {
      kind: "started";
      completion: Promise<TurnResult>;
      turnId: TurnId;
    }
  | TurnSteerResult;

export type ActiveTargetLoopTrigger = "manual" | "user-prompt" | "task-notification";

export interface ContinueActiveTargetLoopOptions {
  abortSignal?: AbortSignal;
  inputId?: string;
  intent?: TurnInputIntentMetadata;
  traceContext?: TraceContext;
  trigger: ActiveTargetLoopTrigger;
  verifyBeforeFirstContinue?: boolean;
}

export interface ActiveForegroundExecutionState {
  controller: AbortController;
  disposeParentAbort: () => void;
  foregroundExecutionId: string;
  preserveQueueAutoDrainOnCancel: boolean;
}

export interface StopActiveForegroundExecutionOptions {
  expectedForegroundExecutionId?: string;
  preserveQueueAutoDrainOnCancel?: boolean;
  reason?: string;
}

export type StopActiveForegroundExecutionResult =
  | { kind: "stopped"; foregroundExecutionId: string }
  | { kind: "idle" }
  | { kind: "mismatch"; activeForegroundExecutionId: string };

export type ForegroundPromotionLeaseMode = "after-current" | "idle-only";

export interface ForegroundPromotionLeaseState {
  leaseId: string;
  promotedInputId: string;
}

export type AcquireForegroundPromotionLeaseResult =
  | { kind: "acquired"; leaseId: string }
  | { kind: "busy" }
  | { kind: "conflict"; leaseId: string };

export interface ActiveTurnInfo {
  kind: ActiveTurnKind;
  /** The inputId of this round (the same value as TurnStarted.inputId); the launch anchor of a workflow run is taken from here. */
  inputId?: string;
  queueLength: number;
  steerable: boolean;
  turnId: TurnId;
}

export interface WorkspaceRewindRestoredFile {
  action: "delete" | "restore";
  bytesWritten?: number;
  path: string;
}

export interface WorkspaceRewindResult {
  checkpoint?: CheckpointCreatedPayload;
  evaluation?: RewindTargetEvaluation;
  restoredFiles: WorkspaceRewindRestoredFile[];
  response: string;
  rewindId: string;
  strategy: RewindStrategy;
}

export type WorkspaceFileRewindAction = "restore" | "delete";

export type WorkspaceFileRewindUnsafeReason =
  | "checkpoint_missing"
  | "checkpoint_unreadable"
  | "external_modified"
  | "file_read_failed"
  | "unsupported_checkpoint";

export interface WorkspaceFileRewindSafeFile {
  action: WorkspaceFileRewindAction;
  operationCount: number;
  path: string;
  toolNames: string[];
}

export interface WorkspaceFileRewindUnsafeFile {
  currentHash?: string;
  expectedHash?: string;
  message?: string;
  operationCount: number;
  path: string;
  reason: WorkspaceFileRewindUnsafeReason;
  toolNames: string[];
}

export interface WorkspaceFileRewindIgnoredFile {
  operationCount: number;
  path: string;
  reason: "bash_ignored";
  toolNames: string[];
}

export interface WorkspaceFileRewindCheckpoint {
  checkpointId: string;
  messageId: string;
  toolMessageId?: string;
  toolName: string;
  fileCount: number;
}

export interface WorkspaceFileRewindPreview {
  canApply: boolean;
  ignoredFiles: WorkspaceFileRewindIgnoredFile[];
  safeFiles: WorkspaceFileRewindSafeFile[];
  unsafeFiles: WorkspaceFileRewindUnsafeFile[];
  // v120: the turn's restorable checkpoints in chronological order (readable artifacts only), for per-action restore.
  checkpoints?: WorkspaceFileRewindCheckpoint[];
}

export interface WorkspaceFileRewindApplyResult {
  applied: boolean;
  preview: WorkspaceFileRewindPreview;
  response: string;
  /** v126: the first undone user message after a files-and-chat restore, for the run / edit / skip card. */
  rewoundPrompt?: string;
}

export interface ConversationRewindResult {
  branchGeneration?: number;
  evaluation?: RewindTargetEvaluation;
  keptMessageCount: number;
  response: string;
  rewindId: string;
  strategy: RewindStrategy;
  targetMessageId: MessageId;
}

export interface WorkspaceForkResult {
  checkpoint?: CheckpointCreatedPayload;
  copiedMessageCount: number;
  forkedSessionId: SessionId;
  parentSessionId: SessionId;
  targetMessageId: MessageId;
  targetCheckpointId?: string;
  restoredFiles: WorkspaceRewindRestoredFile[];
  response: string;
}

/** The target product turn raw transcript segment already fixed by the V4 resolver. */
export type StableConversationForkTarget = StableForkTargetMetadata;

/** Explicit none or the complete fork point goal/verifier snapshot; undefined is not new data. */
export type StableConversationForkGoalBoundary = StableForkGoalBoundaryMetadata;

export type StableConversationForkChildMetadata = ForkChildSessionMetadata;

/**
 * An explicit forkAssistant places the child session in another cwd under the same workspace (managed worktree,
 * docs/git/worktree.md section 8.2). bootstrap is responsible for resolving and validating; core only writes it into the child session.
 */
export interface StableConversationForkTargetCwd {
  /** The child session cwd, also written to session.directory / path. workspaceID follows the parent session (empty locally). */
  directory: string;
  /** The project ID used by permissions and memory: derived by mapping cwd back to the source repo path (section 6.6.3), and by cwd when the mapping fails. */
  projectID: ProjectId;
  /** The "worktree created" timeline fact appended after the copied history. */
  worktreeCreation: WorktreeCreationFact;
}

export interface StableConversationForkOptions {
  forkedSessionId?: SessionId;
  /** Default = the parent session cwd (original behavior). */
  targetCwd?: StableConversationForkTargetCwd;
  modelSelection?: ModelSelection;
  goalBoundary: StableConversationForkGoalBoundary;
  sourceCommandId: string;
  revisionAtDecision?: number;
  target: StableConversationForkTarget;
  traceContext?: TraceContext;
}

/** Create a hidden side-screen child from the parent session's stable persistence boundary; does not copy goal/queue/blocking runtime state. */
export interface SelectionSideChatCreateOptions {
  modelSelection?: ModelSelection;
  sourceCommandId: string;
  revisionAtDecision?: number;
  traceContext?: TraceContext;
}

export interface ConversationBeforeInputForkOptions {
  modelSelection?: ModelSelection;
  forkedSessionId?: SessionId;
  goalBoundary: StableConversationForkGoalBoundary;
  sourceCommandId: string;
  targetMessageId: MessageId;
  targetProductTurnId: string;
  targetTranscriptTurnId: string;
  initialInput: ForkCommitBundle["initialInput"];
  commandFact: ForkCommitBundle["commandFact"];
  traceContext?: TraceContext;
}

export interface WorkspaceCheckpointSummary {
  checkpointId: string;
  compactBoundaryId?: string;
  coveredByCompact?: boolean;
  createdAt: Date;
  diffRef?: string;
  fileCount?: number;
  messageId: MessageId;
  targetMessageId?: MessageId;
  toolMessageId?: MessageId;
  preview?: string;
  scope: RewindScope;
  snapshotRef: string;
}

export interface RuntimeTurnFileChangeEntry {
  afterContent?: string;
  beforeContent: string | null;
  fallbackAdditions: number;
  fallbackDeletions: number;
  path: string;
  toolNames: Set<string>;
  writeCount: number;
}

export type RuntimeTurnFileChangeMap = Map<string, RuntimeTurnFileChangeEntry>;

export interface CompactTimelineContext {
  operationId: string;
  messageId: MessageId;
  partId: PartId;
  trigger: CompactTrigger;
  phase: CompactPhase;
  compactReason: CompactReason;
  sourceCommandId?: string;
  startedAt: number;
  preCompactTokenCount?: number;
}

export interface ResumeSessionResult extends SessionHistoryHydrationResult {
  directory: string;
  /** The current resume candidate: allows only a valid model identity for the UI to pick the level, and does not mean the Runtime is already bound. */
  modelSelection?: ModelSelection;
  /** Whether resume wrote back compact patch facts that the current materialization cannot fully reflect. */
  persistedMessagesReloadRequired: boolean;
  readFileStateRestoredCount: number;
  readFileStateSkippedUnreadableEditCount: number;
  traceId: TraceId;
}

export interface PermissionDecisionResult {
  allowed: boolean;
  reason?: string;
  modifiedInput?: unknown;
  permissionUpdates?: PermissionUpdate[];
}

export interface ExecuteToolsOptions {
  toolSearch?: ToolSearchExecutionContext;
  pluginDiscoveryUi?: boolean;
  /** The assistant reply that produced this batch of calls; the wait budget for unregistered MCP tools is shared by it. */
  responseId?: string;
  automationTurn?: boolean;
  automationId?: string;
  offPeakTurn?: boolean;
  signal?: AbortSignal;
  traceContext?: TraceContext;
  /** Passed through only to the Agent child that the current turn waits for synchronously. */
  subagentModelOverride?: import("@spark/contracts").SubagentRunOptions["modelOverride"];
  model?: Model;
  onBatchStart?: (toolCallIds: string[]) => Promise<void>;
}

export interface ExecuteToolsResult {
  results: ToolExecutionResult[];
  events: SessionEvent[];
}

export type ActiveTurnKind = "regular" | "compact" | "rewind";

export const INLINE_TEXT_ATTACHMENT_MAX_BYTES = 64 * 1024;

export const INLINE_MEDIA_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;

export const MAX_IMAGE_ATTACHMENT_DIMENSION = 2000;

export interface ResolvedTurnAttachment {
  contentBlock: ModelMessageContentBlock;
  filename?: string;
  metadata: AttachmentStorageMetadata;
  mime: string;
  source?: FilePartSource;
  url: string;
}

export interface PreparedImageData {
  dataUrl: string;
  mediaType: string;
  metadata?: AttachmentStorageMetadata["image"];
}

export interface ActiveTurnSteeringState {
  kind: ActiveTurnKind;
  // When an active turn is stopped, the goal reminder must not be inserted into tool results that are not yet closed.
  // deferral opens only inside the regular model/tool loop, and when leaving the loop close it first and then materialize pending.
  goalStateChangeReminderDeferralOpen: boolean;
  pendingGoalStateChangeReminder?: {
    text: string;
  };
  pendingInputs: PendingTurnInput[];
  steerable: boolean;
  traceContext: TraceContext;
  turnId: TurnId;
  /** The inputId of this round (the same source as TurnStarted.inputId); a regular turn records it at beginActiveTurn. */
  inputId?: string;
}

export interface ActiveTurnStartReservation {
  kind: ActiveTurnKind;
  traceContext: TraceContext;
  turnId: TurnId;
}

export interface DrainedPendingInputDiagnostics {
  pluginDiscoveryUi?: boolean;
  injectedMessageIds: MessageId[];
  /** The atomic Submission config carried by the inline Guide itself; consumed at the next model-step boundary. */
  intent?: TurnInputIntentMetadata;
  latestMessageId: MessageId | undefined;
  pendingInputIds: string[];
  queryIds?: QueryId[];
  /** Immutable entries of the canonical history committed by this drain, for the turn-local query to advance synchronously. */
  runtimeEntries: readonly RuntimeMessageEntry[];
  /** The tool hide list attached to the input injected by this drain, which must keep taking effect for the next provider request. */
  toolDisallowlist?: readonly string[];
  /** At least one of the inputs taken this time was steered by the user by hand (`user_steer`); mailbox, tool follow-ups and coordinators do not count. */
  userSteered: boolean;
}

export interface ProviderContextUsageSnapshot {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  contextUsageTokens?: number;
  inputTokens: number;
  messageCount: number;
  model: { providerId: Model["providerId"]; modelId: Model["modelId"] };
  outputTokens?: number;
  recordedAt: number;
  traceId: TraceId;
  turnId?: TurnId;
}

export interface RunModelTextRequestOptions {
  toolSearchEnabled?: boolean;
  abortSignal?: AbortSignal;
  assistantMessageId: MessageId;
  events: SessionEvent[];
  maxOutputTokens?: number;
  latestRealUserMessageIndex?: number;
  messages: ModelInputMessage[];
  /** The canonical sources matching messages by index, used only for local usage stats. */
  sourceEntries?: readonly (RuntimeMessageEntry | undefined)[];
  /** All source entries (including attachment) matching messages by index, used only for context composition stats. */
  originEntries?: readonly (readonly RuntimeMessageEntry[])[];
  model: Model;
  onStreamSnapshot?: (snapshot: RuntimeModelStreamSnapshot) => void;
  onStreamReasoningDelta?: (text: string) => void;
  onStreamTextDelta?: (text: string) => void;
  onStreamToolCall?: (toolCall: ModelToolCall) => void;
  onModelNetworkStatus?: (event: ModelNetworkStatusEvent) => void;
  streamRecovery?: ModelStreamRecoveryStatus;
  tools: ModelToolContract[];
  traceContext: TraceContext;
}

export interface RuntimeModelStreamSnapshot {
  /** Content of the current round (after the last server built-in tool); earlier rounds are in providerToolRounds. */
  reasoning: ModelReasoningContentBlock[];
  text: string;
  /** Text blocks of the current round in arrival order; `text` is their direct concatenation. */
  textBlocks?: ModelTextContentBlock[];
  providerToolRounds?: readonly ProviderToolRound[];
}

export interface StreamedToolExecutionResult {
  input: Record<string, unknown>;
  ledgerRecorded?: boolean;
  partID: PartId;
  result: ToolExecutionResult;
  toolCallId: ToolCallId;
}

export interface RuntimeModelTextResult {
  contextUsageBreakdown?: ContextUsageBreakdownItem[];
  finishReason: string;
  providerMetadata?: Record<string, unknown>;
  reasoning?: ModelReasoningContentBlock[];
  text: string;
  /** Text blocks of the last round in arrival order; `text` is their direct concatenation. When missing, written and replayed as old data. */
  textBlocks?: ModelTextContentBlock[];
  toolCalls?: ModelToolCall[];
  /** Earlier rounds cut out by server built-in tools; text/reasoning keep only the last round. */
  providerToolRounds?: ProviderToolRound[];
  usage: ModelUsage;
  /** The result comes from a retry after signature repair, and signedReasoningReset must be recorded when committing the assistant. */
  signedReasoningReset?: boolean;
}

export type ParsedRewindCommand =
  | {
      action: "apply";
      targetCheckpointId?: string;
    }
  | {
      action: "fork";
      targetCheckpointId?: string;
    }
  | {
      action: "cascade-message";
      scope: RewindScope;
      targetMessageId: MessageId;
    }
  | {
      action: "message";
      scope: RewindScope;
      targetMessageId: MessageId;
    }
  | {
      action: "status";
    };

export type ContextUsageTokenMethod = "estimated" | "provider_count" | "proportional_estimate";

export type ContextUsageConfidence = "high" | "medium" | "low";

export interface ContextUsageMetric {
  chars: number;
  confidence: ContextUsageConfidence;
  tokenMethod: ContextUsageTokenMethod;
  tokenizer: string;
  tokens: number;
}

export interface ContextUsageCategory extends ContextUsageMetric {
  name: string;
  percentTokens: number;
  source:
    | "system_prompt"
    | "meta_user_context"
    | "skills"
    | "tool_prompt"
    | "system_tool_schemas"
    | "mcp_tool_schemas"
    | "messages";
}

export interface ContextUsageToolDetail extends ContextUsageMetric {
  name: string;
  readOnly?: boolean;
  serverName?: string;
  sideEffectScope?: string;
  source: "system_tool" | "mcp_tool";
}

export interface ContextUsageSkillDetail extends ContextUsageMetric {
  name: string;
  path: string;
  scope: string;
  source: string;
}

export interface ContextUsageMessageRoleBreakdown extends ContextUsageMetric {
  count: number;
  role: string;
}
