import type {
  V4SessionDeletionParams,
  V4SessionDeletionExecuteParams,
  V4SessionDeletionPreview,
  V4SessionDeletionPreviewBatchParams,
  V4SessionDeletionPreviewBatchResult,
  V4SessionDeletionResult,
} from "@spark/shared/zcode-protocol-v4";
import type { PluginUiToolResultNotification } from "@spark/shared/mcp-apps";
import type {
  ContextComposition,
  ContextCompositionChangedEvent,
  ModelRequestMetricsFact,
} from "@spark/shared/zcode-protocol-v4";
import type { SparkAgentContextCompositionParams } from "#src/spark-agent/contextCompositionClient.js";
import type {
  SparkAgentPluginMentionItemsParams,
  SparkAgentPluginMentionItemsResult,
} from "#src/spark-agent/pluginHostQueriesClient.js";
import type {
  BackgroundBashOutputResult,
  SessionDebugSnapshot,
  SparkSessionContentProfile,
} from "@spark/shared";
/* eslint-disable max-lines -- the Spark agent service interface declares protocol/session/workspace methods in one place; splitting would raise the service descriptor migration cost. */
import type { RemoteConversationTelemetryEvent } from "@spark/shared/conversation-telemetry";
import type { Event, IDisposable } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type { AppUsageRange, AppUsageSnapshot, SparkTaskTokenUsageResult } from "@spark/shared";
import type { DynamicWorkflowMode } from "@spark/shared";
import type { SparkAutomation, SparkAutomationRun } from "@spark/shared";
import type {
  SparkStorageStartupState,
  SparkDeliveryKind,
  SparkAgentMcpServer,
  SparkBackgroundTurnAttribution,
  TraceId,
  SparkSessionCompactResult,
  SparkSessionGoalAction,
  SparkSessionGoalResult,
  SparkMessageWithParts,
  ModelSelection,
  SparkSessionImportHistory,
  SparkPermissionRequestParams,
  AgentLaneResourceSample,
  SparkMcpTelemetryEvent,
  SparkMcpResourceSample,
  SparkToolExecResource,
  SparkProcessChildProcess,
  SparkMcpListResult,
  WorkspaceMcpTrustDecision,
  SparkWorkspaceMcpTrustResult,
  SparkPluginsListResult,
  SparkPluginsOverviewResult,
  SparkPluginsMarketplaceMutationResult,
  SparkPluginsInstallResult,
  SparkPluginsReferenceCatalogResult,
  SparkSkillsReferenceCatalogResult,
  SparkMcpReadResourceResult,
  SparkMcpUiCallToolResult,
  SparkMcpUiCancelCallResult,
  SparkMcpUiReadResourceResult,
  SparkMcpUiListResourcesResult,
  SparkMcpUiAppToolAcceptedResult,
  SparkMcpUiRegisterAppToolsResult,
  SparkMcpUiUnregisterAppToolsResult,
  SparkMcpUiListResourceTemplatesResult,
  SparkPluginsListUiSurfacesResult,
  SparkWorkflowsDeleteResult,
  SparkWorkflowsForRunResult,
  SparkWorkflowsGetResult,
  SparkWorkflowsListResult,
  SparkWorkflowsMoveResult,
  SparkWorkflowsRunsResult,
  SparkWorkflowsSaveResult,
  SparkWorkflowsUpdateMetaResult,
  SparkPluginsUninstallResult,
  SparkPluginsRestoreBuiltinResult,
  SparkPluginsConfigureResult,
  SparkPluginsDescribeResult,
  SparkPluginsValidateResult,
  SparkPluginsSetEnabledResult,
  SparkPluginsWorkspaceTrustResult,
  SparkPluginsCancelOperationResult,
  SparkPluginOperationProgressNotification,
  SparkProviderRuntimeHeadersRequestParams,
  RequestVerificationConfig,
  SparkProviderRuntimeHeadersCancelled,
  SparkProviderTestModelConnectivityParams,
  SparkProviderTestModelConnectivityResult,
  SparkUserInputRequestParams,
  SparkUserInputResponse,
  SparkSessionEvent,
  SparkSessionInfo,
  SparkSessionMode,
  SparkSessionPersistence,
  SparkSessionSendResult,
  SparkSessionRequestRuntimePreferencesParams,
  SparkSessionRuntimePreferencesResult,
  SparkSessionStateSnapshot,
  SparkSessionSubagentsResult,
  SparkStateUpdatedNotification,
  SparkTaskClientMode,
  SparkBrowserAmbientContext,
  SparkWorkspacePresentation,
  SparkWorkspaceGenerateTextResult,
  SparkWorkspaceGenerateTextParams,
  SparkWorkspaceHookTrustGrantResult,
  SparkAutomationBotDeliveryTarget,
} from "@spark/shared";
import type {
  ClientHello,
  CommandAck,
  CommandEnvelope,
  CommandKey,
  CommandsQueryResult,
  ConversationTopicWireCandidate,
  ConversationTelemetryInput,
  CuaPermissionObservation,
  ConversationRowTarget,
  HelloMessage,
  SessionsIndexTopicWireCandidate,
  SessionsIndexReconcileResult,
  V4AttachmentBeginResult,
  V4AttachmentChunkResult,
  V4AttachmentCommitResult,
  V4AttachmentPreviewSourceResult,
  V4AttachmentReadResult,
  V4ConversationAttachmentReadResult,
  V4ConversationAttachmentStatResult,
  V4ConnectionFlowState,
  V4ConversationFileChangesResult,
  V4ConversationFileRewindPreviewResult,
  V4ConversationInputPredictionResult,
  V4ConversationPlansResult,
  V4ConversationWorkflowRunEventsResult,
  V4ConversationWorkflowRunArtifactDataResult,
  V4ConversationWorkflowRunArtifactReadResult,
  V4ConversationWorkflowRunArtifactsResult,
  V4ConversationWorkflowRunNodeResultResult,
  V4ConversationWorkflowRunWorkspaceResult,
  V4ConversationWorkflowRunsResult,
  V4ConversationRowsRangeResult,
  V4ConversationResyncResult,
  V4ConversationSubscribeResult,
  V4SessionsIndexSubscribeResult,
  V4WorkspaceConfigSubscribeResult,
  WorkspaceConfigTopicWireCandidate,
} from "@spark/shared/zcode-protocol-v4";
import type {
  V4SessionDataMeasureResult,
  V4SessionDataParams,
  V4SessionDataPurgeResult,
  V4SessionRestoreParams,
  V4SessionRestoreResult,
} from "@spark/shared/zcode-protocol-v4";
import { createServiceDescriptor } from "../descriptors.js";

export * from "./sparkAgentPluginParams.js";
export * from "./sparkAgentWorkflowParams.js";
export type { SparkAgentContextCompositionParams } from "#src/spark-agent/contextCompositionClient.js";
export type {
  SparkAgentPluginMentionItemsParams,
  SparkAgentPluginMentionItemsResult,
} from "#src/spark-agent/pluginHostQueriesClient.js";
import type {
  SparkAgentAddPluginMarketplaceParams,
  SparkAgentAutomationIdParams,
  SparkAgentCancelPluginOperationParams,
  SparkAgentConfigurePluginParams,
  SparkAgentResetPluginConfigParams,
  SparkAgentCreateAutomationParams,
  SparkAgentDeleteAutomationRunParams,
  SparkAgentDescribePluginParams,
  SparkAgentInstallPluginParams,
  SparkAgentListMcpServerStatusesParams,
  SparkAgentPluginViewParams,
  SparkAgentPluginReferenceCatalogParams,
  SparkAgentSkillReferenceCatalogParams,
  SparkAgentReadMcpResourceParams,
  SparkAgentReadMcpResourceForUiParams,
  SparkAgentListMcpResourcesForUiParams,
  SparkAgentAppToolCallForUiParams,
  SparkAgentAppToolInstanceForUiParams,
  SparkAgentRegisterAppToolsForUiParams,
  SparkAgentResolveAppToolCallForUiParams,
  SparkAgentMcpResourceSubscriptionForUiParams,
  SparkAgentCallMcpToolForUiParams,
  SparkAgentCancelMcpToolCallForUiParams,
  SparkAgentResolveSuggestedPluginReferenceParams,
  SparkAgentRemovePluginMarketplaceParams,
  SparkAgentRestoreBuiltinPluginParams,
  SparkAgentSetPluginEnabledParams,
  SparkAgentSetWorkspacePluginTrustParams,
  SparkAgentSetAutomationEnabledParams,
  SparkAgentUninstallPluginParams,
  SparkAgentUpdatePluginMarketplaceParams,
  SparkAgentUpdatePluginParams,
  SparkAgentUpdateAutomationParams,
  SparkAgentValidatePluginParams,
  SparkAgentWorkspaceTarget,
} from "./sparkAgentPluginParams.js";
import type {
  SparkAgentDeleteSavedWorkflowParams,
  SparkAgentFindSavedWorkflowForRunParams,
  SparkAgentGetSavedWorkflowParams,
  SparkAgentListSavedWorkflowRunsParams,
  SparkAgentListSavedWorkflowsParams,
  SparkAgentMoveSavedWorkflowParams,
  SparkAgentSaveSavedWorkflowFromRunParams,
  SparkAgentUpdateSavedWorkflowMetaParams,
} from "./sparkAgentWorkflowParams.js";

export interface SparkAgentSessionTarget extends SparkAgentWorkspaceTarget {
  sessionId: string;
}

export interface SparkAgentResumeSessionParams extends SparkAgentSessionTarget {
  additionalDirectories?: string[];
  model?: ModelSelection;
  thoughtLevel?: string;
  mcpServers?: SparkAgentMcpServer[];
  // Cold recovery rebuilds the runtime, and tool-surface isolation must keep the same security boundary as create (CUA lets through only zcode-cua tools and
  // forbids Bash etc.). Otherwise after resume the model-visible tool surface/execution permission would be wider than at creation.
  toolAllowlist?: string[];
  toolDenylist?: string[];
}

export interface SparkAgentInitializeResult {
  available: boolean;
  workspaceKey: string;
  protocolName?: string;
  protocolVersion?: number;
  transportKind?: "stdio" | "websocket";
  reason?: string;
  reasonCode?: "provider_not_ready";
}

export interface SparkAgentRunAutomationNowResult {
  status: "queued" | "duplicate";
}

export interface SparkAgentWorkspaceRuntimeIdentity {
  generation: number;
  identity: string;
  processId?: number;
  workspaceKey: string;
}

export const SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE = "SPARK_AGENT_RUNTIME_UNAVAILABLE";

export type SparkAgentRuntimePolicy = "start-if-needed" | "existing-only";

export interface SparkAgentRuntimeLifecycleEvent extends SparkAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: SparkAgentWorkspaceRuntimeIdentity;
  state: "available" | "unavailable";
}

/**
 * The runtime process exited unexpectedly (later than the same process's unavailable, with a known exit code). Used only to explain the reason to the user;
 * the close-out of turns and subagents is given by the CLI projection after reconnect, and the UI does not rewrite session state from this.
 */
export interface SparkAgentRuntimeExitedEvent extends SparkAgentWorkspaceTarget {
  workspaceKey: string;
  runtimeIdentity: SparkAgentWorkspaceRuntimeIdentity;
  exitCode: number | null;
  signal: string | null;
  /** `native_out_of_memory`: Windows 0xE0000008, system committable memory exhausted. */
  cause?: "native_out_of_memory";
  exitedAt: number;
}

export type SparkAgentCuaPermissionObservation = CuaPermissionObservation &
  SparkAgentWorkspaceTarget;

export interface SparkAgentCreateSessionParams extends SparkAgentWorkspaceTarget {
  projectId?: string | null;
  additionalDirectories?: string[];
  sessionId?: string;
  sessionTraceId?: TraceId;
  parentSessionId?: string;
  mode?: SparkSessionMode;
  model?: ModelSelection;
  persistence?: SparkSessionPersistence;
  thoughtLevel?: string;
  /** An automation execution session turns off secondary model naming, keeping the first user query as the stable title. */
  titleGenerationEnabled?: boolean;
  mcpServers?: SparkAgentMcpServer[];
  toolAllowlist?: string[];
  toolDenylist?: string[];
  importedHistory?: SparkSessionImportHistory;
}

export interface SparkAgentListSessionsParams extends SparkAgentWorkspaceTarget {
  sessionIds?: string[];
  runtimePolicy?: SparkAgentRuntimePolicy;
  limit?: number;
}

export interface SparkAgentListSessionSubagentsParams extends SparkAgentSessionTarget {
  endedCursor?: string;
  endedLimit?: number;
  /** The host connection identity of a remote workspace; used only to select an existing Host, and does not enter the CLI wire query. */
  remoteSessionId?: string;
}

export interface SparkAgentAppUsageParams {
  range: AppUsageRange;
  timeZone?: string;
}

export interface SparkAgentTaskTokenUsageParams extends SparkAgentSessionTarget {}

export interface SparkAgentReadSessionParams extends SparkAgentSessionTarget {
  deliveryKind?: SparkDeliveryKind;
  messageLimit?: number;
  afterSeq?: number;
  /** A passive indexer/observer may only read the existing runtime and is forbidden from starting a session just to read a snapshot. */
  runtimePolicy?: SparkAgentRuntimePolicy;
  /** "index" is for the task index only: returns a same-shape snapshot with large payloads stripped, and is forbidden from writing back UI state. */
  contentProfile?: SparkSessionContentProfile;
}

export interface SparkAgentReadSessionMessagesParams extends SparkAgentSessionTarget {
  afterMessageId?: string;
  limit?: number;
  direction?: "forward" | "backward";
}

export interface SparkAgentReadSessionEventsParams extends SparkAgentSessionTarget {
  afterSeq?: number;
  limit?: number;
  /** The App's background state read only observes the existing CLI and does not restart because the runtime disappeared. */
  runtimePolicy?: SparkAgentRuntimePolicy;
}

export type SparkAgentReadWorkspacePresentationParams = SparkAgentWorkspaceTarget;

export interface SparkAgentGrantWorkspaceHookTrustParams extends SparkAgentWorkspaceTarget {
  bundleDigest: string;
  hookDeclarationDigest: string;
}

export interface SparkAgentSendPromptParamsBase extends SparkAgentSessionTarget {
  modelSelection?: ModelSelection;
  modelSelectionBasis?: ModelSelection;
  modelExecution?: import("@spark/shared/zcode-protocol-v4").CommandPayloadMap["sendText"]["modelExecution"];
  inputId?: string;
  queryId?: string;
  messageId?: string;
  sessionTraceId?: TraceId;
  content: string;
  attachments?: Record<string, unknown>[];
  /** Provider-only current IAB state; UI/session persistence still uses the content original. */
  browserAmbientContext?: SparkBrowserAmbientContext;
  clientMode?: SparkTaskClientMode;
  expectedRevision?: number;
  expectedProviderRevision?: string;
  runtimeProviderHeaders?: Record<string, string>;
  toolDenylist?: string[];
  /** The stable push-back address of a Bot-sourced turn; readable by CronCreate only within the current turn. */
  botDeliveryTarget?: SparkAutomationBotDeliveryTarget;
}

export type SparkAgentSendPromptParams = SparkAgentSendPromptParamsBase &
  SparkBackgroundTurnAttribution;

export interface SparkAgentCompactParams extends SparkAgentSessionTarget {
  inputId?: string;
  instructions?: string;
  expectedRevision?: number;
}

export interface SparkAgentGoalParams extends SparkAgentSessionTarget {
  inputId?: string;
  action: SparkSessionGoalAction;
  objective?: string;
  expectedRevision?: number;
}

export interface SparkAgentSetModelParams extends SparkAgentSessionTarget {
  model: ModelSelection;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface SparkAgentSetThoughtLevelParams extends SparkAgentSessionTarget {
  thoughtLevel?: string;
  expectedRevision?: number;
  persistAsWorkspaceLastUsed?: boolean;
}

export interface SparkAgentSetModeParams extends SparkAgentSessionTarget {
  mode: SparkSessionMode;
  expectedRevision?: number;
}

/** v128: one staged AI comment awaiting Chasin's in-app review. */
export interface SparkAgentStagedAiComment {
  id: string;
  path: string;
  comment: { line: number; kind: "act" | "answer"; text: string; key: string };
  stagedAt: number;
}

export interface SparkAgentListStagedAiCommentsParams extends SparkAgentWorkspaceTarget {
  root: string;
}

export interface SparkAgentResolveStagedAiCommentParams extends SparkAgentWorkspaceTarget {
  root: string;
  id: string;
  action: "approve" | "dismiss";
}

export interface SparkAgentResolveStagedAiCommentResult {
  outcome: "sent" | "queued" | "dismissed" | "rejected" | "unknown";
}

export interface SparkAgentGenerateWorkspaceTextParams extends SparkAgentWorkspaceTarget {
  selection: SparkWorkspaceGenerateTextParams["selection"];
  prompt?: string;
  messages?: SparkWorkspaceGenerateTextParams["messages"];
  tools?: SparkWorkspaceGenerateTextParams["tools"];
  querySource: string;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /**
   * Protocol-layer RPC timeout. A long request of a thinking model exceeds the protocol client's default
   * 3 minutes; the caller must pass its own deadline through to here, otherwise the default timeout fires first
   * and onRequestTimeout would also misjudge it as stale and kill the process.
   */
  requestTimeoutMs?: number;
}

export interface SparkAgentTestModelConnectivityParams extends SparkAgentWorkspaceTarget {
  selection: SparkProviderTestModelConnectivityParams["selection"];
  signal?: AbortSignal;
}

// The merge once mixed in the Agent's complete auth response; the UI may send back only request validation, and account auth must be synthesized by the Host.
export type ProviderRuntimeHeadersUiResponse =
  | { headersApplied: true; runtimeProviderHeaders: Record<string, string>; errorMessage?: string }
  | { headersApplied: false; errorMessage?: string };

export interface SparkAgentRespondProviderRuntimeHeadersParams extends SparkAgentSessionTarget {
  requestId: string;
  response: ProviderRuntimeHeadersUiResponse;
}

export interface SparkAgentSessionRuntimePreferencesRequest extends SparkSessionRequestRuntimePreferencesParams {
  requestId: string;
}

export interface SparkAgentRespondSessionRuntimePreferencesParams {
  requestId: string;
  resolution:
    | { status: "resolved"; preferences: SparkSessionRuntimePreferencesResult }
    | { status: "failed"; message: string };
}

export interface SparkAgentSessionSubscribeParams extends SparkAgentSessionTarget {
  deliveryKind: SparkDeliveryKind;
  afterSeq?: number;
  includeSnapshot?: boolean;
  eventCoalescing?: {
    mode: "background-summary";
    intervalMs?: number;
  };
}

// -- v4 conversation channel (vertical slice) --
// The host only forwards: subscribe/unsubscribe/command are passed through to the CLI v4 gateway,
// and v4/conversation/frame notifications are fanned out to the renderer by workspace.

export interface SparkAgentConversationSubscribeParams extends SparkAgentSessionTarget {
  retryInitialization?: string;
  /** Watermark invariant: may be carried only when the client really holds state consistent at that moment. */
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
}

export interface SparkAgentConversationUnsubscribeParams extends SparkAgentWorkspaceTarget {
  subscriptionId: string;
  runtimePolicy?: SparkAgentRuntimePolicy;
}

export interface SparkAgentConversationResyncParams extends SparkAgentWorkspaceTarget {
  subscriptionId: string;
  base: { logEpoch: string; seq: number } | null;
  forceSnapshot?: boolean;
  runtimePolicy?: SparkAgentRuntimePolicy;
}

/** Row-paging query (rows/range): fetch a window of history rows upward by cursor. */
export interface SparkAgentConversationRowsRangeParams extends SparkAgentSessionTarget {
  /** Fetch rows with rowId < beforeRowId; absent = from the current tail going backward. */
  beforeRowId?: number;
  /** 1..rowsRangeMaxLimit（200）。 */
  limit: number;
  /**
   * Phone preload: read hot sessions only. If the workspace CLI is not running, the executing end does not support it, or the session is not in memory, all report
   * proto.sessionNotResident, without starting a process or cold-recovering.
   */
  residency?: "resident-only";
}

/** The catalog of terminal ExitPlanMode entries in the currently effective branch. */
export type SparkAgentConversationPlansParams = SparkAgentSessionTarget;

/** Phone remote-control input prediction (ghost hint); wire format see docs/web-remote-control/mobile-input-prediction.md. */
export interface SparkAgentConversationInputPredictionParams extends SparkAgentSessionTarget {
  /** The session revision the phone currently sees; takes part in the CLI-side cache key, and the reply uses it to drop stale results. */
  revision: number;
  /** The current draft; absent/empty = predict the next input, non-empty = continue the draft. */
  draft?: string;
  /** The phone-side request id, echoed back as is, used to drop stale replies. */
  requestId?: string;
}

/** Paging of the workflow run's event log (audit surface of the detail page); cursor = journal sequence. */
export interface SparkAgentConversationWorkflowRunEventsParams extends SparkAgentSessionTarget {
  runId: string;
  afterSequence?: number;
  limit?: number;
}

/** Enumeration of dwf runs (discovery query after a restart). */
export interface SparkAgentConversationWorkflowRunsParams extends SparkAgentSessionTarget {
  limit?: number;
}

// -- dwf user-facing artifacts --
// WARNING terminology: artifact = output the script publishes via `artifact.*` for the **user** to see (files / markdown / preset dashboards),
// not the run's top-level return value (the engine's internal name for the latter is the same).

/** Artifact manifest; the durable read for UI cold recovery and hub detail. */
export interface SparkAgentConversationWorkflowRunArtifactsParams extends SparkAgentSessionTarget {
  runId: string;
}

/** The data-fetch surface of preset dashboards; cursor = journal sequence (strictly greater than). */
export interface SparkAgentConversationWorkflowRunArtifactDataParams extends SparkAgentSessionTarget {
  runId: string;
  artifactId: string;
  afterSequence?: number;
  limit?: number;
}

/** Bytes of a content artifact, one chunk at a time (<= 512 KiB, shape verbatim as attachmentRead). */
export interface SparkAgentConversationWorkflowRunArtifactReadParams extends SparkAgentSessionTarget {
  runId: string;
  artifactId: string;
  version: number;
  offset: number;
  limit: number;
}

// -- dwf workspace transcript --
/** Light-row manifest: a run's files.* / git.* / world.run rows, without body. */
export interface SparkAgentConversationWorkflowRunWorkspaceParams extends SparkAgentSessionTarget {
  runId: string;
}

/** The body of a workspace node, shape-preserving bounded by maxBytes (default and cap are on the CLI gateway side). */
export interface SparkAgentConversationWorkflowRunNodeResultParams extends SparkAgentSessionTarget {
  runId: string;
  siteId: string;
  ordinal: number;
  maxBytes?: number;
}

export interface SparkAgentBackgroundBashOutputParams extends SparkAgentSessionTarget {
  workId: string;
}

export interface SparkAgentConversationFileChangesParams extends SparkAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

export interface SparkAgentConversationFileRewindPreviewParams extends SparkAgentSessionTarget {
  target: ConversationRowTarget;
  baseRevision: number;
  baseLogEpoch: string;
}

/**
 * A marker set when the Host in-process managed worktree service sends commands. Only commands with this marker may carry
 * createSession.cwd / worktreeCreation and forkAssistant.targetCwd; a Symbol key cannot be forged through RPC serialization.
 */
export const HOST_WORKTREE_COMMAND: unique symbol = Symbol("zcode.hostWorktreeCommand");

export interface SparkAgentConversationCommandParams extends SparkAgentWorkspaceTarget {
  /** Consumed by the Host only; an explicit NULL means a global task, and no project concept is sent to the CLI. */
  projectId?: string | null;
  envelope: CommandEnvelope;
  /** Set only by the Host in-process managed worktree service (see HOST_WORKTREE_COMMAND). */
  [HOST_WORKTREE_COMMAND]?: true;
  /** Used only inside the host for the Browser Use runtime boundary, and does not enter the v4 wire envelope. */
  clientMode?: SparkTaskClientMode;
}

export interface SparkAgentCommandsQueryParams extends SparkAgentWorkspaceTarget {
  clock?: true;
  commands: CommandKey[];
}

/** The UI does not carry connectionId; the connection scope injects the wire identity via the trusted carrier. */
export interface SparkAgentAttachmentBeginParams extends SparkAgentSessionTarget {
  uploadId: string;
  fileName: string;
  mime: string;
  totalBytes: number;
  totalChunks: number;
  checksum: string;
}

export interface SparkAgentAttachmentChunkParams extends SparkAgentSessionTarget {
  uploadId: string;
  chunkIndex: number;
  dataBase64: string;
}

export interface SparkAgentAttachmentTerminalParams extends SparkAgentSessionTarget {
  uploadId: string;
}

export interface SparkAgentAttachmentReadParams extends SparkAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
  offset: number;
  limit: number;
}

export interface SparkAgentConversationAttachmentReadParams extends SparkAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
  offset: number;
  limit: number;
}

export interface SparkAgentConversationAttachmentStatParams extends SparkAgentSessionTarget {
  ref: string;
  target: ConversationRowTarget;
  attachmentIndex: number;
}

export interface SparkAgentAttachmentPreviewSourceParams extends SparkAgentSessionTarget {
  ref: string;
  target?: ConversationRowTarget;
  attachmentIndex?: number;
}

/** Host-scope-internal transport control plane; connectionId can only be injected via the trusted carrier. */
export interface SparkAgentConnectionFlowParams extends SparkAgentWorkspaceTarget {
  state: V4ConnectionFlowState;
}

/** sessions-index: workspace-level list subscription (no sessionId dimension). */
export interface SparkAgentSessionsIndexSubscribeParams extends SparkAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  /**
   * Subscriber scope suffix: CLI-side resubscribe replacement is decided by (connectionId, topic),
   * and when several independent in-process host consumers (renderer sidebar / task-index syncer) subscribe to the same topic
   * they must use different connectionIds, or they replace each other's subscription generation. Defaults to the shared host connection id.
   */
  subscriberScope?: string;
  /**
   * Passive observers such as task-list must use existing-only; when the runtime does not exist return a stable unavailable,
   * and starting an Agent just to establish a list subscription is forbidden. The default keeps the old behavior of an explicit session entry.
   */
  runtimePolicy?: SparkAgentRuntimePolicy;
}

/** workspace-config: workspace-level config catalog subscription (config options + slash catalog). */
export interface SparkAgentWorkspaceConfigSubscribeParams extends SparkAgentWorkspaceTarget {
  base?: { logEpoch: string; seq: number };
  visibility?: "foreground" | "background";
  subscriberScope?: string;
  runtimePolicy?: SparkAgentRuntimePolicy;
}

/** The current config the Host binds for the App responder; does not extend the Agent wire protocol. */
export type SparkAgentProviderRuntimeHeadersRequest = SparkProviderRuntimeHeadersRequestParams & {
  requestVerificationConfig?: RequestVerificationConfig;
};

export type SparkAgentServiceEvent =
  | { type: "session.event"; event: SparkSessionEvent }
  | { type: "state.updated"; notification: SparkStateUpdatedNotification }
  | { type: "permission.request"; request: SparkPermissionRequestParams }
  | { type: "userInput.request"; request: SparkUserInputRequestParams }
  | {
      type: "userInput.response";
      requestId: string;
      response: SparkUserInputResponse;
    }
  | { type: "providerRuntimeHeaders.request"; request: SparkAgentProviderRuntimeHeadersRequest }
  | { type: "snapshot"; snapshot: SparkSessionStateSnapshot };

export interface SparkAgentAppRuntimePreferences {
  askUserQuestionAutoResolutionEnabled: boolean;
  modelIoFullRetentionEnabled?: boolean;
  modelIoRecordingEnabled?: boolean;
  gitContextSharingEnabled?: boolean;
  pluginAutoRecommendationEnabled?: boolean;
}

export interface SparkAgentLocalRuntimeChildProcesses {
  pid: number;
  provider: string;
  workspacePath: string;
  lane?: string;
  children: SparkProcessChildProcess[];
}

export interface SparkAgentStorageStartupSnapshot {
  generation: number;
  state: SparkStorageStartupState | null;
}

export interface ISparkAgentService {
  /** The control plane needs no account or model and sends no ordinary protocol requests. */
  prepareStorage(params: SparkAgentWorkspaceTarget): Promise<void>;
  getStorageStartupState(
    params: SparkAgentWorkspaceTarget,
  ): Promise<SparkAgentStorageStartupSnapshot | null>;
  onDynamicStorageStartupState(
    params: SparkAgentWorkspaceTarget,
  ): Event<SparkAgentStorageStartupSnapshot>;
  initialize(params: SparkAgentWorkspaceTarget): Promise<SparkAgentInitializeResult>;
  /**
   * Sync the App's global runtime preferences to all already-active workspaces; starting an idle Agent for this is not allowed.
   */
  syncAppRuntimePreferences(preferences: SparkAgentAppRuntimePreferences): Promise<void>;
  /**
   * Signal that the dynamic-workflow user choice changed (docs/dynamic-workflow/launch.md "The user's choice"): the Host recomputes
   * the effective mode and re-sends workspace/updateDynamicWorkflowPolicy serially. A Host with local settings authority follows the settings file;
   * a desktop-attached remote Host follows the passed-in value (absent = follow the server). Starting an idle Agent for this is not allowed.
   * The Host records the choice and returns immediately without waiting for the CLI reply; the availability snapshot re-read after return is already in the new mode.
   */
  syncDynamicWorkflowUserMode(params: { mode?: DynamicWorkflowMode }): Promise<void>;
  getWorkspaceRuntimeIdentity(
    params: SparkAgentWorkspaceTarget,
  ): Promise<SparkAgentWorkspaceRuntimeIdentity>;
  createSession(params: SparkAgentCreateSessionParams): Promise<SparkSessionStateSnapshot>;
  resumeSession(params: SparkAgentResumeSessionParams): Promise<SparkSessionStateSnapshot>;
  listSessions(params: SparkAgentListSessionsParams): Promise<SparkSessionInfo[]>;
  listSessionSubagents(
    params: SparkAgentListSessionSubagentsParams,
  ): Promise<SparkSessionSubagentsResult>;
  getAppUsageStats(params: SparkAgentAppUsageParams): Promise<AppUsageSnapshot>;
  previewSessionDeletion?(params: V4SessionDeletionParams): Promise<V4SessionDeletionPreview>;
  /** Batch pre-check: grouped by workspace, one CLI scan per whole group; results are returned item by item in items order. */
  previewSessionDeletions?(
    params: V4SessionDeletionPreviewBatchParams,
  ): Promise<V4SessionDeletionPreviewBatchResult>;
  executeSessionDeletion?(params: V4SessionDeletionExecuteParams): Promise<V4SessionDeletionResult>;
  /** Measurement before project data deletion: read-only, using the local existing runtime or the management-plane process, without starting an Agent for a project. */
  measureSessionData?(params: V4SessionDataParams): Promise<V4SessionDataMeasureResult>;
  /**
   * Thoroughly delete sessions and directory memory. When the workspace already has an Agent process, hand it to that process (it holds the session runtime state, can tell whether it is running
   * and release loaded sessions); otherwise hand it to the management-plane process. For the local machine only.
   */
  purgeSessionData?(
    params: V4SessionDataParams & { workspace: SparkAgentWorkspaceTarget },
  ): Promise<V4SessionDataPurgeResult>;
  /** Spark: undo a soft delete in the CLI session store (clears the mark only). Local only. */
  restoreSessions?(
    params: V4SessionRestoreParams & { workspace: SparkAgentWorkspaceTarget },
  ): Promise<V4SessionRestoreResult>;
  /** Whether this workspace's CLI declares worktreeCwd in runtime/capabilities (for in-process Host calls only). */
  supportsWorktreeCwd?(target: SparkAgentWorkspaceTarget): Promise<boolean>;
  /**
   * Whether this workspace's CLI declares extensionInputSource in runtime/capabilities (for in-process Host calls only).
   * It must be confirmed before sending a message on behalf of an extension; when false the caller reports unavailable and does not strip the source and send
   * （apps/spark-cli/docs/design/v2/conversation-input-source.md §7）。
   */
  supportsExtensionInputSource?(target: SparkAgentWorkspaceTarget): Promise<boolean>;
  /**
   * Whether this workspace's CLI declares conversationQuoteComment in runtime/capabilities.
   * The renderer uses it to decide whether to offer a selection "comment" entry; not implemented (old Host / remote) is treated as unsupported.
   */
  supportsConversationQuoteComment?(target: SparkAgentWorkspaceTarget): Promise<boolean>;
  getTaskTokenUsage(params: SparkAgentTaskTokenUsageParams): Promise<SparkTaskTokenUsageResult>;
  readSession(params: SparkAgentReadSessionParams): Promise<SparkSessionStateSnapshot>;
  readSessionMessages(
    params: SparkAgentReadSessionMessagesParams,
  ): Promise<SparkMessageWithParts[]>;
  readSessionDebug(params: SparkAgentSessionTarget): Promise<SessionDebugSnapshot>;
  readSessionEvents(params: SparkAgentReadSessionEventsParams): Promise<SparkSessionEvent[]>;
  readWorkspacePresentation(
    params: SparkAgentReadWorkspacePresentationParams,
  ): Promise<SparkWorkspacePresentation>;
  /** Settings pre-trust with no task/session; the Agent re-discovers and validates the canonical snapshot. */
  grantWorkspaceHookTrust(
    params: SparkAgentGrantWorkspaceHookTrustParams,
  ): Promise<SparkWorkspaceHookTrustGrantResult>;
  setWorkspaceMcpTrust(params: WorkspaceMcpTrustDecision): Promise<SparkWorkspaceMcpTrustResult>;
  listMcpServerStatuses(params: SparkAgentListMcpServerStatusesParams): Promise<SparkMcpListResult>;
  listPlugins(params: SparkAgentPluginViewParams): Promise<SparkPluginsListResult>;
  /**
   * Plugin conversation reference catalog: a session-scoped read-only projection.
   * Goes through the workspace-level agent client (session records exist only in that process), not the standalone plugin management process.
   */
  getPluginReferenceCatalog(
    params: SparkAgentPluginReferenceCatalogParams,
  ): Promise<SparkPluginsReferenceCatalogResult>;
  /** Composer Skill reference catalog; with a sessionId it reads that runtime's frozen snapshot. */
  getSkillReferenceCatalog(
    params: SparkAgentSkillReferenceCatalogParams,
  ): Promise<SparkSkillsReferenceCatalogResult>;
  /** Plugin UI: read the plugin MCP's `ui://` resource; goes through the workspace agent process the session lives in. */
  openMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPrepareSandboxParams & {
      accountContext?: string;
    },
  ): Promise<import("@spark/shared/mcp-apps").McpAppInstance>;
  validateMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  recycleMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<boolean>;
  closeMcpUiInstance(
    params: import("../plugin-ui-bridge/contract.js").PluginUiPluginScope,
  ): Promise<void>;
  readMcpResource(params: SparkAgentReadMcpResourceParams): Promise<SparkMcpReadResourceResult>;
  /** Plugin UI: a UI-initiated tool call; reuses the existing permission approval and produces no transcript row. */
  sampleMcpApp(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiSamplingParams,
  ): Promise<import("@spark/shared/mcp-apps").McpAppsSamplingResult>;
  cancelMcpAppSampling(
    params: import("../plugin-ui-bridge/samplingContract.js").PluginUiCancelSamplingParams,
  ): Promise<{ cancelled: boolean }>;
  callMcpToolForUi(params: SparkAgentCallMcpToolForUiParams): Promise<SparkMcpUiCallToolResult>;
  /** Plugin UI cancels an in-flight UI tool call that has a callId; the agent side aborts to the MCP client. */
  cancelMcpToolCallForUi(
    params: SparkAgentCancelMcpToolCallForUiParams,
  ): Promise<SparkMcpUiCancelCallResult>;
  /** A `resources/read` initiated by a plugin UI page; the agent side limits it to the same plugin server, 8 MiB and the mimeType allowlist. */
  readMcpResourceForUi(
    params: SparkAgentReadMcpResourceForUiParams,
  ): Promise<SparkMcpUiReadResourceResult>;
  /** Proxy for resources/list, resources/templates/list, subscribe and unsubscribe initiated by a plugin UI page. */
  listMcpResourcesForUi(
    params: SparkAgentListMcpResourcesForUiParams,
  ): Promise<SparkMcpUiListResourcesResult>;
  listMcpResourceTemplatesForUi(
    params: SparkAgentListMcpResourcesForUiParams,
  ): Promise<SparkMcpUiListResourceTemplatesResult>;
  subscribeMcpResourceForUi(params: SparkAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  unsubscribeMcpResourceForUi(params: SparkAgentMcpResourceSubscriptionForUiParams): Promise<void>;
  /** App-Provided Tools: page tool register / unregister and claim / return of model calls (mailbox delivery goes via v4 live increments). */
  registerAppToolsForUi(
    params: SparkAgentRegisterAppToolsForUiParams,
  ): Promise<SparkMcpUiRegisterAppToolsResult>;
  unregisterAppToolsForUi(
    params: SparkAgentAppToolInstanceForUiParams,
  ): Promise<SparkMcpUiUnregisterAppToolsResult>;
  claimAppToolCallForUi(
    params: SparkAgentAppToolCallForUiParams,
  ): Promise<SparkMcpUiAppToolAcceptedResult>;
  resolveAppToolCallForUi(
    params: SparkAgentResolveAppToolCallForUiParams,
  ): Promise<SparkMcpUiAppToolAcceptedResult>;
  /** Plugin UI workspace-level panel entries (the enabled plugins' manifest `ui.surfaces[]`). */
  listPluginUiSurfaces(
    params: SparkAgentWorkspaceTarget,
  ): Promise<SparkPluginsListUiSurfacesResult>;
  // The GUI hub of saved workflows: workspace-level, no session, scanning `<cwd>/.spark/workflows/` fresh on every call.
  // For the global tier pass `scope: "global"`: with a workspace it is used as the carrier, otherwise the services layer picks a local carrier runtime itself.
  listSavedWorkflows(params: SparkAgentListSavedWorkflowsParams): Promise<SparkWorkflowsListResult>;
  getSavedWorkflow(params: SparkAgentGetSavedWorkflowParams): Promise<SparkWorkflowsGetResult>;
  updateSavedWorkflowMeta(
    params: SparkAgentUpdateSavedWorkflowMetaParams,
  ): Promise<SparkWorkflowsUpdateMetaResult>;
  deleteSavedWorkflow(
    params: SparkAgentDeleteSavedWorkflowParams,
  ): Promise<SparkWorkflowsDeleteResult>;
  listSavedWorkflowRuns(
    params: SparkAgentListSavedWorkflowRunsParams,
  ): Promise<SparkWorkflowsRunsResult>;
  // Move a same-named file between the project tier / global tier:
  // `workspace` is the carrier (pass the target project when moving to a project, the source project when moving to global), `to` is the destination tier; an existing target is not overwritten.
  moveSavedWorkflow(params: SparkAgentMoveSavedWorkflowParams): Promise<SparkWorkflowsMoveResult>;
  // The completion card's "Save directly" (docs/dynamic-workflow/transcript-and-notifications.md): by runId, take from
  // the journal the script this run actually ran and persist it, without going through a model turn. Both must carry workspace (the journal lives there).
  saveSavedWorkflowFromRun(
    params: SparkAgentSaveSavedWorkflowFromRunParams,
  ): Promise<SparkWorkflowsSaveResult>;
  /** Which saved workflow this run corresponds to (derived, not remembered); also returns the run's arguments to prefill "run again". */
  findSavedWorkflowForRun(
    params: SparkAgentFindSavedWorkflowForRunParams,
  ): Promise<SparkWorkflowsForRunResult>;
  resolveSuggestedPluginReference(
    params: SparkAgentResolveSuggestedPluginReferenceParams,
  ): Promise<import("@spark/shared").SparkPluginsResolveSuggestedReferenceResult>;
  /** The operation-scoped refresh progress after the first local check of a recommended Plugin finds it missing. */
  onDynamicPluginOperationProgress(
    operationId: string,
  ): Event<SparkPluginOperationProgressNotification>;
  getPluginsOverview(params: SparkAgentPluginViewParams): Promise<SparkPluginsOverviewResult>;
  /**
   * Resource manager: enumerate all local Agent processes in this Host (including the plugin / mcp-status lanes),
   * and request `process/childProcesses` from every live runtime; a single runtime failure only makes its children empty.
   */
  collectLocalRuntimeChildProcesses(
    signal?: AbortSignal,
  ): Promise<SparkAgentLocalRuntimeChildProcesses[]>;
  addPluginMarketplace(
    params: SparkAgentAddPluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  removePluginMarketplace(
    params: SparkAgentRemovePluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  updatePluginMarketplace(
    params: SparkAgentUpdatePluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  installPlugin(params: SparkAgentInstallPluginParams): Promise<SparkPluginsInstallResult>;
  cancelPluginOperation(
    params: SparkAgentCancelPluginOperationParams,
  ): Promise<SparkPluginsCancelOperationResult>;
  uninstallPlugin(params: SparkAgentUninstallPluginParams): Promise<SparkPluginsUninstallResult>;
  updatePlugin(params: SparkAgentUpdatePluginParams): Promise<SparkPluginsInstallResult>;
  restoreBuiltinPlugin(
    params: SparkAgentRestoreBuiltinPluginParams,
  ): Promise<SparkPluginsRestoreBuiltinResult>;
  configurePlugin(params: SparkAgentConfigurePluginParams): Promise<SparkPluginsConfigureResult>;
  resetPluginConfig(
    params: SparkAgentResetPluginConfigParams,
  ): Promise<SparkPluginsConfigureResult>;
  validatePlugin(params: SparkAgentValidatePluginParams): Promise<SparkPluginsValidateResult>;
  describePlugin(params: SparkAgentDescribePluginParams): Promise<SparkPluginsDescribeResult>;
  setPluginEnabled(params: SparkAgentSetPluginEnabledParams): Promise<SparkPluginsSetEnabledResult>;
  setWorkspacePluginTrust(
    params: SparkAgentSetWorkspacePluginTrustParams,
  ): Promise<SparkPluginsWorkspaceTrustResult>;
  // ---- scheduled task (automation) management ----
  listAutomations(params: SparkAgentWorkspaceTarget): Promise<SparkAutomation[]>;
  listAllAutomations(): Promise<SparkAutomation[]>;
  createAutomation(params: SparkAgentCreateAutomationParams): Promise<SparkAutomation>;
  updateAutomation(params: SparkAgentUpdateAutomationParams): Promise<SparkAutomation | null>;
  deleteAutomation(params: SparkAgentAutomationIdParams): Promise<void>;
  setAutomationEnabled(params: SparkAgentSetAutomationEnabledParams): Promise<void>;
  restartAutomation(params: SparkAgentAutomationIdParams): Promise<void>;
  runAutomationNow(params: SparkAgentAutomationIdParams): Promise<SparkAgentRunAutomationNowResult>;
  listAutomationRuns(params: SparkAgentAutomationIdParams): Promise<SparkAutomationRun[]>;
  deleteAutomationRun(params: SparkAgentDeleteAutomationRunParams): Promise<void>;
  generateWorkspaceText(
    params: SparkAgentGenerateWorkspaceTextParams,
  ): Promise<SparkWorkspaceGenerateTextResult>;
  testModelConnectivity(
    params: SparkAgentTestModelConnectivityParams,
  ): Promise<SparkProviderTestModelConnectivityResult>;
  /**
   * @deprecated: the main send path has converged on the v4 sendText command. Only two consumers remain --
   * the adapter's attachment-input fallback (to be removed once the attachment command surface lands) and the sparkSessionService
   * pass-through; new code is forbidden from reusing it.
   */
  sendPrompt(params: SparkAgentSendPromptParams): Promise<SparkSessionSendResult>;
  compactSession(params: SparkAgentCompactParams): Promise<SparkSessionCompactResult>;
  goalSession(params: SparkAgentGoalParams): Promise<SparkSessionGoalResult>;
  closeSession(
    params: SparkAgentSessionTarget & { expectedPersistence?: "deferred" | "immediate" },
  ): Promise<boolean>;
  /**
   * Unload all resident sessions whose cwd is inside directory (session/releaseUnderDirectory, docs/git/worktree.md §8.3).
   * Session selection and busy/idle are judged by the CLI; if any session is busy none is unloaded. Only existing processes are used; with no process there is no resident session.
   */
  releaseSessionsUnderDirectory?(
    params: SparkAgentWorkspaceTarget & { directory: string },
  ): Promise<{ released: string[]; busy: string[] }>;
  /**
   * Query the CLI's ruling on a command by commandId (commands/query); used inside the Host to confirm whether a failed session command
   * was actually executed (docs/git/worktree.md §3.5). Returns "unknown" when the CLI has no record.
   */
  queryCommandResult?(
    params: SparkAgentWorkspaceTarget & { key: CommandKey },
  ): Promise<CommandAck | "unknown">;
  setModel(params: SparkAgentSetModelParams): Promise<SparkSessionStateSnapshot>;
  setThoughtLevel(params: SparkAgentSetThoughtLevelParams): Promise<SparkSessionStateSnapshot>;
  setMode(params: SparkAgentSetModeParams): Promise<SparkSessionStateSnapshot>;
  /** v128: staged AI comments for the in-app review card (empty when the root is not watched). */
  listStagedAiComments(
    params: SparkAgentListStagedAiCommentsParams,
  ): Promise<SparkAgentStagedAiComment[]>;
  /** v128: Chasin's explicit per-comment decision; approve is the only path that sends. */
  resolveStagedAiComment(
    params: SparkAgentResolveStagedAiCommentParams,
  ): Promise<SparkAgentResolveStagedAiCommentResult>;
  respondProviderRuntimeHeaders(
    params: SparkAgentRespondProviderRuntimeHeadersParams,
  ): Promise<void>;
  respondSessionRuntimePreferences(
    params: SparkAgentRespondSessionRuntimePreferencesParams,
  ): Promise<void>;
  /**
   * The v4 UI's Start Plan runtime-auth bridge needs only local pending request events,
   * and must not additionally open the old `session/subscribe` for this, or the old replay/continuous read path
   * would be brought back into the v4 pane.
   */
  onDynamicProviderRuntimeHeadersRequest(
    params: SparkAgentSessionTarget,
  ): Event<SparkAgentProviderRuntimeHeadersRequest>;
  /**
   * The workspace-level subscription entry for Start Plan runtime headers (used by the production responder).
   * Bug cause (2026-08-16 web remote-control hang): the session-level entry subscribes only as the desktop pane mounts,
   * a web-remote-created session has no pane on the desktop and no responder on the web side, so the request-validation request stayed pending,
   * and the task stayed "working" forever. The desktop window uses this entry to keep a resident responder for every open workspace tab;
   * on subscribe, the live listener is registered first and then pending is replayed by workspaceKey prefix, with the same semantics as the session level.
   */
  onDynamicWorkspaceProviderRuntimeHeadersRequest(
    params: SparkAgentWorkspaceTarget,
  ): Event<SparkAgentProviderRuntimeHeadersRequest>;
  /** Delivers only this workspace's validation cancellations; not part of the conversation stream. */
  onDynamicWorkspaceProviderRuntimeHeadersCancelled(
    params: SparkAgentWorkspaceTarget,
  ): Event<SparkProviderRuntimeHeadersCancelled>;
  onDynamicSessionRuntimePreferencesRequest(): Event<SparkAgentSessionRuntimePreferencesRequest>;
  /**
   * CLI process-level resource samples, with a lane label stamped by services (the CLI itself does not know the lane).
   * Uses a dynamic event so the RPC service does not buffer periodic events when nobody subscribes;
   * this event is not part of session/conversation continuous or replayable state.
   */
  onDynamicProcessResourceSample(): Event<AgentLaneResourceSample>;
  /** Workspace hint for a plugin start timeout; on subscribe the current process's degradation fact is replayed. */
  onDynamicPluginStartupDegraded(params: SparkAgentWorkspaceTarget): Event<void>;
  /** MCP process lifecycle and low-frequency memory events, reported to ARMS only by the trusted Host relay. */
  /** Subscribed only by the trusted Host relay; phone statistics do not depend on the renderer lifecycle. */
  onDynamicRemoteConversationTelemetry(): Event<RemoteConversationTelemetryEvent>;

  onDynamicMcpTelemetry(): Event<SparkMcpTelemetryEvent>;
  /** MCP process-tree resource facts, aggregated and reported only by the trusted Host. */
  onDynamicMcpResourceSamples(): Event<SparkMcpResourceSample[]>;
  /** Bash completion facts, subscribed only via the trusted Host resource side channel. */
  onDynamicToolExecResource(): Event<SparkToolExecResource>;
  /**
   * @deprecated The old protocol subscription surface (session/subscribe + session/event + state.updated).
   * The task-index syncer has migrated to v4 sessions-index/workspace-config frames;
   * only sparkTaskServiceAdapter.onDynamicTaskEvent (the replayable read path) still consumes it.
   * The write path has converged on the v4 command surface; this subscription is the read-path projection source.
   */
  onDynamicSessionEvent(params: SparkAgentSessionSubscribeParams): Event<SparkAgentServiceEvent>;
  // -- v4 conversation channel (vertical slice) --
  /** After the RPC attachment is established, first read the host's trusted hello. */
  helloConversationV4(): Promise<HelloMessage>;
  /** After the hello is verified, send back clientHello; metadata cannot override connection mode/profile. */
  initializeConversationV4(clientHello: ClientHello): Promise<void>;
  /** For the trusted host relay/facade only; a terminal RPC caller must be rejected by the connection scope. */
  setConnectionFlowStateV4(params: SparkAgentConnectionFlowParams): Promise<void>;
  subscribeConversationV4(
    params: SparkAgentConversationSubscribeParams,
  ): Promise<V4ConversationSubscribeResult>;
  resyncConversationV4(
    params: SparkAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeConversationV4(params: SparkAgentConversationUnsubscribeParams): Promise<void>;
  /** rows/range row-paging query (loadOlder cursor fills in history upward). */
  conversationRowsRangeV4(
    params: SparkAgentConversationRowsRangeParams,
  ): Promise<V4ConversationRowsRangeResult>;
  conversationPlansV4(
    params: SparkAgentConversationPlansParams,
  ): Promise<V4ConversationPlansResult>;
  /** Input prediction: read-only, stateless; when the Host switch is off / there is no runtime / on failure, always return an empty result without throwing. */
  conversationInputPredictionV4(
    params: SparkAgentConversationInputPredictionParams,
  ): Promise<V4ConversationInputPredictionResult>;
  /** Workflow run event-log paging; the same family as plans (read-only, stateless, safe to resend on timeout). */
  conversationWorkflowRunEventsV4(
    params: SparkAgentConversationWorkflowRunEventsParams,
  ): Promise<V4ConversationWorkflowRunEventsResult>;
  /** Workflow run enumeration; a journal-backed discovery surface after a restart. */
  conversationWorkflowRunsV4(
    params: SparkAgentConversationWorkflowRunsParams,
  ): Promise<V4ConversationWorkflowRunsResult>;
  /** The workflow run's user-facing artifact manifest; the same family as plans (read-only, stateless, safe to resend on timeout). */
  conversationWorkflowRunArtifactsV4(
    params: SparkAgentConversationWorkflowRunArtifactsParams,
  ): Promise<V4ConversationWorkflowRunArtifactsResult>;
  /** Item paging of preset dashboards; the hook pulls increments using an itemCount change as the signal. */
  conversationWorkflowRunArtifactDataV4(
    params: SparkAgentConversationWorkflowRunArtifactDataParams,
  ): Promise<V4ConversationWorkflowRunArtifactDataResult>;
  /** Bytes of a content artifact, one chunk at a time; authorization is on the CLI side (the journal row is the basis for fetching bytes). */
  conversationWorkflowRunArtifactReadV4(
    params: SparkAgentConversationWorkflowRunArtifactReadParams,
  ): Promise<V4ConversationWorkflowRunArtifactReadResult>;
  /** Manifest of the dwf workspace transcript. */
  conversationWorkflowRunWorkspaceV4(
    params: SparkAgentConversationWorkflowRunWorkspaceParams,
  ): Promise<V4ConversationWorkflowRunWorkspaceResult>;
  /** The bounded body of a workspace node. */
  conversationWorkflowRunNodeResultV4(
    params: SparkAgentConversationWorkflowRunNodeResultParams,
  ): Promise<V4ConversationWorkflowRunNodeResultResult>;
  backgroundBashOutputV4(
    params: SparkAgentBackgroundBashOutputParams,
  ): Promise<BackgroundBashOutputResult>;
  conversationFileChangesV4(
    params: SparkAgentConversationFileChangesParams,
  ): Promise<V4ConversationFileChangesResult>;
  conversationFileRewindPreviewV4(
    params: SparkAgentConversationFileRewindPreviewParams,
  ): Promise<V4ConversationFileRewindPreviewResult>;
  sendConversationCommandV4(params: SparkAgentConversationCommandParams): Promise<CommandAck>;
  queryConversationCommandsV4(params: SparkAgentCommandsQueryParams): Promise<CommandsQueryResult>;
  attachmentBeginV4(params: SparkAgentAttachmentBeginParams): Promise<V4AttachmentBeginResult>;
  attachmentChunkV4(params: SparkAgentAttachmentChunkParams): Promise<V4AttachmentChunkResult>;
  attachmentCommitV4(params: SparkAgentAttachmentTerminalParams): Promise<V4AttachmentCommitResult>;
  attachmentAbortV4(params: SparkAgentAttachmentTerminalParams): Promise<void>;
  /** Desktop local sent-video source query; remote and Web return chunked. */
  attachmentPreviewSourceV4(
    params: SparkAgentAttachmentPreviewSourceParams,
  ): Promise<V4AttachmentPreviewSourceResult>;
  /** Read-only chunked query for sent image/video; the connection scope injects the trusted workspace connection. */
  attachmentReadV4(params: SparkAgentAttachmentReadParams): Promise<V4AttachmentReadResult>;
  /** Share reads userInput attachments, allowing non-media types such as text/plain. */
  conversationAttachmentReadV4(
    params: SparkAgentConversationAttachmentReadParams,
  ): Promise<V4ConversationAttachmentReadResult>;
  /** The Share selection phase reads only userInput attachment metadata, not the full content. */
  conversationAttachmentStatV4(
    params: SparkAgentConversationAttachmentStatParams,
  ): Promise<V4ConversationAttachmentStatResult>;
  getSessionLifecycle(
    params: SparkAgentSessionTarget,
  ): Promise<import("@spark/shared").SessionLifecycleSnapshot | null>;
  ensureSessionReady(params: SparkAgentSessionTarget): Promise<void>;
  stopSessionRuntime(params: SparkAgentSessionTarget): Promise<void>;
  restartSessionRuntime(params: SparkAgentSessionTarget): Promise<void>;
  /** Lifecycle facts independent of the conversation publisher, which can be released. */
  onDynamicSessionLifecycle(
    params: SparkAgentWorkspaceTarget,
  ): Event<import("@spark/shared").SessionLifecycleSnapshot>;
  /** Workspace-level downstream frame stream (v4/conversation/frame); the renderer side routes by topic itself. */
  onDynamicConversationFrame(
    params: SparkAgentWorkspaceTarget,
  ): Event<ConversationTopicWireCandidate>;
  /** Workspace-level live telemetry facts; the connection facade exposes them only to the trusted desktop-continuous downstream. */
  onDynamicLocalTtftFacts(
    params: SparkAgentWorkspaceTarget,
  ): Event<import("@spark/shared").LocalTtftFacts>;
  onDynamicConversationTelemetryFact(
    params: SparkAgentWorkspaceTarget,
  ): Event<ConversationTelemetryInput>;
  /**
   * Context composition (apps/spark-cli/docs/design/v2/model/context-composition.md §3.6).
   * existing-only: when the workspace has no running CLI, the session is not in memory, or the CLI is old (method-not-found), all return null and no CLI is started.
   */
  getContextComposition?(
    params: SparkAgentContextCompositionParams,
  ): Promise<ContextComposition | null>;
  // Note: readPluginUserOptions, which reads this plugin's user-layer settings (including sensitive values), is deliberately not on this interface. This service's whole
  // SparkAgent channel is exposed via RPC (desktop Renderer; the phone remote-control allowlist also includes it), and hanging it here would let any client call it.
  // The Window Host obtains it in-process via node.ts's getPluginUserOptionsReader(services) (see pluginHostQueriesClient.ts).
  /**
   * Candidates for the `tool` target of the input box `@` panel (docs/plugins/extension-host.md §16.6). existing-only:
   * with no running CLI it throws runtime-unavailable; when the session is not in CLI memory it throws -32004; for other failures `data.code` is
   * `plugin_mention_*`. Tool calls go through the session's MCP App authorization chain, and the first one may wait in the session for user approval.
   * Old CLI (method-not-found) -> `{ supported: false }`. Cancellation is not designed; the caller adopts only the latest result.
   */
  getPluginMentionItems?(
    params: SparkAgentPluginMentionItemsParams,
  ): Promise<SparkAgentPluginMentionItemsResult>;
  /** Context composition change: carries only a revision number, live-only; after receiving it, call getContextComposition as needed. */
  onDynamicContextCompositionChanged?(
    target: SparkAgentWorkspaceTarget,
  ): Event<ContextCompositionChangedEvent>;
  /**
   * Model request metrics (docs/monitoring/conversation-telemetry-v4.md "Model request metrics"): one entry per completed request,
   * with usage and time-to-first-content; the main turn and side channels are distinguished by querySource. Not sent by old CLIs.
   */
  onDynamicModelRequestMetrics?(target: SparkAgentWorkspaceTarget): Event<ModelRequestMetricsFact>;
  /** The Host consumes the resident CLI's idle lifecycle; it takes no part in chat snapshot recovery. */
  onDynamicOffPeakLifecycle(
    params: SparkAgentWorkspaceTarget,
  ): Event<import("@spark/shared").OffPeakLifecycleNotification>;
  controlOffPeakExecutionV4(
    params: SparkAgentWorkspaceTarget & { control: import("@spark/shared").OffPeakControlParams },
  ): Promise<import("@spark/shared").OffPeakControlResult>;
  /** CUA permission observation of all local live tasks in the current window; history, remote and replayable are not on this event surface. */
  onDynamicCuaPermissionObservation(): Event<SparkAgentCuaPermissionObservation>;
  /** A local desktop window creates a plugin page, without depending on a conversation subscription. */
  onDynamicPluginUiToolResult(): Event<
    PluginUiToolResultNotification & { workspacePath: string; workspaceIdentity?: string }
  >;
  /** Reads only CLI persisted facts; does not restore a session runtime instance. An old remote may not provide this capability. */
  reconcileSessionsIndexV4?(
    params: SparkAgentWorkspaceTarget & { sessionIds: string[] },
  ): Promise<SessionsIndexReconcileResult>;
  // -- M5 sessions-index channel (list liveness) --
  subscribeSessionsIndexV4(
    params: SparkAgentSessionsIndexSubscribeParams,
  ): Promise<V4SessionsIndexSubscribeResult>;
  resyncSessionsIndexV4(
    params: SparkAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeSessionsIndexV4(params: SparkAgentConversationUnsubscribeParams): Promise<void>;
  /** Workspace-level sessions-index downstream frame stream (the same notification as conversation, split by topic prefix). */
  onDynamicSessionsIndexFrame(
    params: SparkAgentWorkspaceTarget,
  ): Event<SessionsIndexTopicWireCandidate>;
  // -- workspace-config channel (config catalog liveness; consumed by the task-index syncer) --
  subscribeWorkspaceConfigV4(
    params: SparkAgentWorkspaceConfigSubscribeParams,
  ): Promise<V4WorkspaceConfigSubscribeResult>;
  resyncWorkspaceConfigV4(
    params: SparkAgentConversationResyncParams,
  ): Promise<V4ConversationResyncResult>;
  unsubscribeWorkspaceConfigV4(params: SparkAgentConversationUnsubscribeParams): Promise<void>;
  /** Workspace-level workspace-config downstream frame stream (the same notification as conversation, split by topic prefix). */
  onDynamicWorkspaceConfigFrame(
    params: SparkAgentWorkspaceTarget,
  ): Event<WorkspaceConfigTopicWireCandidate>;
  /**
   * (CLI reconnect resubscribe): agent process generation-change notification (re-launch after timeout reclamation/crash).
   * The v4 subscription lives in the CLI process memory and is invalidated by a generation change; the subscriber (task-index syncer etc.)
   * must re-send subscribe for that workspaceKey after receiving it, or the frame stream silently breaks.
   */
  onAgentRuntimeRestarted(listener: (event: { workspaceKey: string }) => void): IDisposable;
  /**
   * The Agent client publishes available after completing registration inside the service, and unavailable after the current client closes.
   * This is the sole lifecycle signal for a passive observer's attach/detach, and does not express a user usage lease.
   */
  onAgentRuntimeLifecycle?: (
    listener: (event: SparkAgentRuntimeLifecycleEvent) => void,
  ) => IDisposable;
  /** The current runtime process exited unexpectedly; the UI uses this to show the reason and offer reconnect. */
  onAgentRuntimeExited?: (listener: (event: SparkAgentRuntimeExitedEvent) => void) => IDisposable;
  /** Whether the current desktop-local CUA turn is still executing, used so Helper recovery does not reclaim the Agent mid-way. */
  hasActiveCuaOperationTurn(): boolean;
  disposeWorkspace(
    params: SparkAgentWorkspaceTarget & { releasePreparation?: boolean },
  ): Promise<void>;
  disposeAll(): void;
}

export const ISparkAgentService = createServiceDescriptor<ISparkAgentService>(
  ServiceChannels.SparkAgent,
);
