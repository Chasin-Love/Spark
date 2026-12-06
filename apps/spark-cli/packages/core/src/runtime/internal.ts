import type { AgentRuntime } from "./agent-runtime.js";
import type { McpSession } from "../mcp/runtime/session.js";
import { PermissionService, ToolScheduler } from "./deps.js";
import type { ModelRequestSessionFeature, ToolSearchMcpState } from "@spark/contracts";
import type { PromptSnapshot } from "./helpers/prompt-snapshot.js";
import type { TotalTokensBudgetState } from "./helpers/total-tokens-budget.js";
import type { InstructionRefreshReason } from "../context/types.js";
import type { McpServerClass } from "../mcp/runtime/session.js";
import type {
  Logger,
  ModelSelection,
  EventReducer,
  MessageId,
  TurnId,
  ModelToolContract,
  PermissionBrokerPort,
  SessionEventSink,
  SessionEventStorePort,
  SessionId,
  SessionMailboxPort,
  SessionStorePort,
  ContextSourcePort,
  ContextSourceSnapshot,
  ExecutionPort,
  FileSystemPort,
  HookRunner,
  ImageProcessorPort,
  PdfDocumentPort,
  SkillLoadOutcome,
  SkillPort,
  McpPort,
  DynamicWorkflowRunPort,
  ModelCatalogPort,
  SubagentPort,
  ToolArtifactStorePort,
  TraceContext,
  MessageHistory,
  ReadFileStateMap,
  ToolExecutor,
  ToolRegistry,
  ContextBuilder,
  ContextBuildResult,
  PendingInputEditLock,
} from "./deps.js";
import type {
  ActiveTurnSteeringState,
  ActiveTurnStartReservation,
  ActiveForegroundExecutionState,
  ForegroundPromotionLeaseState,
  AgentRuntimeConfig,
  AgentRuntimeDeps,
  BackgroundTaskNotificationSealReason,
  PendingModelChangeTimeline,
  ProviderRuntimeHeadersPort,
  MainTurnCacheHitAggregate,
  McpStartupPolicy,
  RuntimeTurnFileChangeMap,
} from "./types.js";
import type { RuntimeCommandQueue } from "./command-queue.js";
import type { RuntimeTaskRegistry } from "../runtime-task/registry.js";
import type { WorkflowBlockedReminderClock } from "../runtime-task/workflow-blocked-reminder.js";
import type { BackgroundSubagentStallClock } from "../subagent/background-stall.js";
import type { DynamicWorkflowActivationSource } from "./methods/dynamic-workflow-activation.js";
import type { AgentRuntimeCoreMethods } from "./internal-methods.js";
import type { AgentRuntimeTurnMethods } from "./internal-turn-methods.js";
import type { AgentRuntimeHookMethods } from "./internal-hook-methods.js";
import type { MemoryRecallState } from "../memory/recall/index.js";
import type { ProjectMemoryRecallPrefetch } from "./helpers/project-memory-recall.js";
import type { ProjectMemoryExtractionScheduler } from "./helpers/project-memory-extraction.js";
import type { ProjectMemoryUpdate } from "./helpers/project-memory-dream.js";
import type { RuntimeTelemetryFacade } from "../telemetry/runtime-telemetry.js";
import type { WorkspaceHookRuntimeAdmissionPort } from "../hooks/workspace-hook-runtime-admission.js";

/**
 * State facts: pending / needsAuth / failed are written into the announcement metadata; sources and deniedTools are in memory only
 * for computing the revocation reason, and are not persisted.
 */
export type McpServerStatusFacts = ToolSearchMcpState & {
  needsAuth: string[];
  sources: Record<string, McpServerClass>;
  deniedTools?: string[];
};

export interface AgentRuntimeInternal
  extends AgentRuntimeCoreMethods, AgentRuntimeTurnMethods, AgentRuntimeHookMethods {
  sessionId: SessionId;
  turnNumber: number;
  config: AgentRuntimeConfig;
  permissionService: PermissionService;
  permissionBroker: PermissionBrokerPort;
  toolScheduler: ToolScheduler;
  eventReducer: EventReducer;
  eventStore: SessionEventStorePort;
  rootTraceContext: TraceContext;
  appVersion: string;
  logger?: Logger;
  eventSinks: Set<SessionEventSink>;
  now: () => Date;
  isRemoteWorkspace: () => boolean;
  createChildMcpAccess: AgentRuntime["createChildMcpAccess"];
  registry: ToolRegistry;
  executor: ToolExecutor;
  hookRunner?: HookRunner;
  workspaceHookAdmission?: WorkspaceHookRuntimeAdmissionPort;
  modelFactory: AgentRuntimeDeps["modelFactory"];
  modelIoDir?: string;
  providerRuntimeHeadersPort?: ProviderRuntimeHeadersPort;
  readReplyLanguage?: AgentRuntimeDeps["readReplyLanguage"];
  browserControlPort?: AgentRuntimeDeps["browserControlPort"];
  modelRequestAdmission?: AgentRuntimeDeps["modelRequestAdmission"];
  sessionModelSelection: ModelSelection | undefined;
  messageHistory: MessageHistory;
  readFileState: ReadFileStateMap;
  cachedTools: ModelToolContract[] | null;
  /** The session tool run location chosen at first assembly; branch refresh reuses it, and must not fall back to the other implementation. */
  sessionControlKind?: "cli" | "app";
  /** Whether the workflow tool surface is registered (launch.md, "On demand: activation"); a non-onDemand session is born true. */
  dynamicWorkflowToolsActivated: boolean;
  dynamicWorkflowActivationSource?: DynamicWorkflowActivationSource;
  /** Capability labels this session has used (the session-features module is the only writer); only grows, never shrinks. */
  sessionFeatures: Set<ModelRequestSessionFeature>;
  /** The tail of the session-features entry write queue; written serially, to avoid an old set overwriting a new set. */
  sessionFeaturesWrite: Promise<void>;
  contextBuilder: ContextBuilder | null;
  contextInitialized: boolean;
  contextSourceSnapshot?: ContextSourceSnapshot;
  // The Git just read when a new session initialized has not yet been used for announcement; clear it after the first judgment, and a resumed session does not set it.
  sessionStartGitPrefetch?: boolean;
  // Directories this runtime has confirmed are not Git repos; the same directory is not checked again (after git init in the directory a new runtime discovers it).
  nonGitDirectories?: Set<string>;
  // A runtime resumed from storage has not read whether it is a repo itself; the first environment announcement reads once and then clears it.
  repositoryRecheckPending?: boolean;
  latestContextBuildResult?: ContextBuildResult;
  // The reason of the instruction delta: session_start when unset; changed to compaction after compaction commits a re-read, and never changed back.
  instructionRefreshReason?: InstructionRefreshReason;
  // The instruction file and Memory index paths that could not be read at the last read (written at startup and when compaction adopts a re-read); not counted as deletions.
  unreadableInstructionPaths?: ReadonlySet<string>;
  // The prompt snapshot of the main session (helpers/prompt-snapshot.ts is the only writer); undefined means none, null means cleared.
  promptSnapshot?: PromptSnapshot | null;
  memoryRoot?: string;
  memoryIndexContent?: string;
  memoryRecallState: MemoryRecallState;
  memoryRecallPrefetch?: ProjectMemoryRecallPrefetch;
  memoryExtractionScheduler?: ProjectMemoryExtractionScheduler;
  memoryDreamLastScanAtMs: number;
  pendingMemoryUpdate?: ProjectMemoryUpdate;
  contextSourcePort?: ContextSourcePort;
  skillPort?: SkillPort;
  mcpPort?: McpPort;
  mcpSession?: McpSession;
  mcpStartupPolicy: McpStartupPolicy;
  /** MCP initialization has read the workspace admission once; after that a real new input triggers a re-read. */
  mcpTrustAdmissionRead: boolean;
  residencyBlockingWorkCount: number;
  residencyBlockingWork: Set<Promise<unknown>>;
  /** The MCP tool names and set signature registered at initialization / the last refresh. */
  registeredMcpToolNames?: string[];
  /** MCP tool name -> server name that this session has offered to the model; used to explain the reason after a tool leaves the catalog. */
  offeredMcpTools: Map<string, string>;
  /** The main agent request has already sent WaitForMcpServers: provided from then on (latched, in memory only). */
  mcpServerWaitDeclared: boolean;
  /** assistant reply id -> milliseconds of wait already used by unregistered tools; calls within the same reply share the budget. */
  mcpPendingToolWaitByResponse: Map<string, number>;
  /** server name -> the connection that already waited out the budget (updatedAt of the connection state); the same connection is not waited for again. */
  mcpPendingToolWaitExhausted: Map<string, string>;
  mcpToolsSignature?: string;
  /** The server state classification at the last snapshot application; the ToolSearch announcement and the request tool projection read it. */
  mcpServerStatusFacts?: McpServerStatusFacts;
  subagentPort?: SubagentPort;
  getAgentDefinitions: NonNullable<AgentRuntimeDeps["getAgentDefinitions"]>;
  prepareAgentDefinitions: (input: {
    signal: AbortSignal;
    traceContext: TraceContext;
  }) => Promise<void>;

  dynamicWorkflowRunPort?: DynamicWorkflowRunPort;
  modelCatalogPort?: ModelCatalogPort;
  runtimeTaskRegistry: RuntimeTaskRegistry;
  /**
   * The reminder clock for "a run still owes a decision while the main agent is idle" (methods/dynamic-workflow-blocked-reminder.ts). Always
   * present on a real runtime; optional only so hand-written partial runtime stubs need not carry it.
   */
  workflowBlockedReminder?: WorkflowBlockedReminderClock;
  /** Background Agent no-progress reminder (subagent/background-stall.ts). */
  subagentStallReminder?: BackgroundSubagentStallClock;
  branchGeneration: number;
  artifactStore?: ToolArtifactStorePort;
  executionPort?: ExecutionPort;
  fileSystemPort?: FileSystemPort;
  imageProcessorPort?: ImageProcessorPort;
  pdfDocumentPort?: PdfDocumentPort;
  skillLoadOutcome?: SkillLoadOutcome;
  workingDirectory: string;
  workspaceRoot: string;
  /** Idea 1: the session's workspace orientation map, built once at context initialization and rendered by the context builder. */
  repoMapText?: string;
  sessionStore?: SessionStorePort;
  sessionMailboxPort?: SessionMailboxPort;
  sessionPersisted: boolean;
  needsPlanModeExitReminder: boolean;
  /** The reminder for "background Agents interrupted when the previous runtime exited" reconciled at resume, persisted before the next request and then cleared. */
  pendingPreviousRuntimeAgentNotice?: string;
  /** agentId -> subagent output file built from the parent transcript at resume; after a cold resume SendMessage finds metadata.json by it. */
  transcriptAgentOutputFiles: Map<string, string>;
  latestConversationMessageId?: MessageId;
  latestAssistantMessageId?: MessageId;
  latestAssistantTurnId?: TurnId;
  mainTurnCacheHitAggregate: MainTurnCacheHitAggregate;
  /** The counter of the token budget countdown; in memory only, and restarts at resume. */
  totalTokensBudget: TotalTokensBudgetState;
  currentTurnFileChanges: RuntimeTurnFileChangeMap;
  lastAssistantCompletedAtMs?: number;
  autoCompactConsecutiveFailures: number;
  runtimeCommandQueue: RuntimeCommandQueue;
  runtimeCommandDrainActive: boolean;
  activeForegroundExecution?: ActiveForegroundExecutionState;
  foregroundPromotionLease?: ForegroundPromotionLeaseState;
  activeTurn?: ActiveTurnSteeringState;
  activeTurnStartReservation?: ActiveTurnStartReservation;
  pendingInputSequence: number;
  pendingInputReservations: Map<string, string>;
  pendingInputEditLocks: Map<string, PendingInputEditLock>;
  permissionFullAccessPending?: boolean;
  pendingInputDrains?: number;
  lastPermissionGrantId?: string;
  queueAutoDrain: boolean;
  queueExternalDrainActive: boolean;
  shuttingDown: boolean;
  readonly shutdownSignal: AbortSignal;
  workChanged: Set<() => void>;
  backgroundTaskNotificationsSealed: boolean;
  backgroundTaskNotificationSealReason?: BackgroundTaskNotificationSealReason;
  pendingModelChangeTimeline?: PendingModelChangeTimeline;
  pendingWorktreeCreation?: import("@spark/contracts").WorktreeCreationFact;
  sessionStartHookRan: boolean;
  sessionTitleGenerationAttempted: boolean;
  agentTelemetry: RuntimeTelemetryFacade;
}
