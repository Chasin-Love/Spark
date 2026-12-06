import {
  V4_SESSION_DELETION_PREVIEW_BATCH_MAX,
  v4SessionDeletionPreviewSchema,
  v4SessionDeletionPreviewBatchResultSchema,
  v4SessionDeletionResultSchema,
  type V4SessionDeletionPreviewBatchItem,
} from "@spark/shared/zcode-protocol-v4";
import { sessionLifecycleSnapshotSchema, type SessionLifecycleSnapshot } from "@spark/shared";
import { credentialCipherRequestSchema } from "@spark/shared";
import {
  executeCredentialCipherRequest,
  type CredentialCipher,
} from "@spark/shared/credential-security";
import {
  getNetworkErrorCodes,
  isNetworkFailure,
} from "#src/providers/api/networkErrorClassifier.js";
import {
  isProjectTokenTransportFailureCode,
  SPARK_PROVIDER_CONFIG_NETWORK_ERROR,
  SPARK_PROVIDER_PROJECT_TOKEN_NETWORK_ERROR,
  sparkProviderRuntimeHeadersErrorCode,
} from "@spark/shared";
import { RemoteConversationTelemetry } from "#src/conversation-telemetry/remoteConversationTelemetry.js";
import { toAgentPluginDiscoveryTelemetry } from "#src/plugins/pluginManagementService.js";
import {
  remoteConversationTelemetryEventSchema,
  type RemoteConversationTelemetryEvent,
} from "@spark/shared/conversation-telemetry";
import { resolveWorkspaceTelemetryDetail, type RendererTelemetryEventPayload } from "@spark/shared";
import { isAuxiliarySessionKind } from "@spark/shared";
import { createAppControlReverseRpc } from "#src/app-control/index.js";
import type { AppControlService } from "#src/app-control/contract.js";
import { SessionControlError } from "@spark/session-control/contracts";
import {
  pluginUiToolResultNotificationSchema,
  type PluginUiToolResultNotification,
} from "@spark/shared/mcp-apps";
import {
  supportsHistoryFirst,
  supportsPluginDiscoveryUi,
  supportsPluginExtensionSummary,
  ensureGenUiContextSupport,
  supportsHighspeedCardOwner,
} from "./independentPlanSupport.js";
import { supportsResidentRowsRange } from "./resident-rows-range/contract.js";
import {
  offPeakControlParamsSchema,
  offPeakControlResultSchema,
  offPeakLifecycleNotificationSchema,
  type OffPeakLifecycleNotification,
  type OffPeakControlParams,
} from "@spark/shared";
import {
  requiresRequestVerification,
  type RequestVerificationConfig,
  allowRequestVerificationHeaders,
  requestVerificationInteractionAvailable,
} from "@spark/shared";
import { sparkMcpUiSamplingResultSchema } from "@spark/shared";
import { MCP_APPS_SAMPLING_TRANSPORT_TIMEOUT_MS } from "@spark/shared/mcp-apps";
import {
  channelReplyRequestSchema,
  type ChannelReplyHostRequest,
  type ChannelReplyResult,
} from "@spark/shared";
import { requestPluginReferenceCatalog } from "#src/spark-agent/pluginReferenceCatalogRequest.js";
import {
  localTtftFactsSchema,
  sessionDebugSnapshotSchema,
  type LocalTtftFacts,
} from "@spark/shared";
/* oxlint-disable eslint(max-lines) -- Spark Protocol transport, notification wiring and app-facing session methods must share the same client/emitter context.*/
import { ensureIndependentPlanSupport } from "./independentPlanSupport.js";
import { isRemoteInputPredictionEnabled } from "./inputPredictionSwitch.js";
import { randomUUID } from "node:crypto";
import { createTopicResourceBridge } from "./topicResourceBridge.js";
import { uploadTopicResourceToClient } from "./topicResourceUpload.js";
import {
  sparkTopicResourceCancelParamsSchema,
  type SparkTopicResourceReadParams,
  type ZCodeProtocolTrace,
  type SparkPromptAttachment,
} from "@spark/shared";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { Emitter } from "@spark/rpc";
import type { IDisposable } from "@spark/rpc";
import type {
  AccountProviderConfigSnapshot,
  ModelSelectionView,
  ProviderSource,
} from "@spark/provider";
import { completeNewModelSelection } from "@spark/provider";
import type { OffPeakClientConfig } from "#src/coding-plan-subscription/codingPlanSubscription.js";
import {
  subagentRuntimeConfigSchema,
  sparkSubagentsReadRuntimeConfigParamsSchema,
  sparkSessionReadReplyLanguageParamsSchema,
  type SubagentRuntimeConfig,
  SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
  formatLogPrefix,
  resolveWorkspaceKey,
  type TraceId,
  SPARK_AGENT_PROVIDER,
  SPARK_AGENT_PROVIDER_NOT_READY_CODE,
  SPARK_AGENT_PROVIDER_NOT_READY_REASON,
  SPARK_MODEL_REASONING_SEPARATOR,
  isRemoteWorkspaceIdentity,
  SPARK_PROTOCOL_NAME,
  SPARK_PROTOCOL_VERSION,
  sparkMcpListResultSchema,
  sparkWorkspaceMcpTrustResultSchema,
  sparkPermissionRequestParamsSchema,
  sparkBrowserListParamsSchema,
  sparkBrowserExecuteParamsSchema,
  sparkPluginsConfigureResultSchema,
  sparkPluginsInstallResultSchema,
  sparkPluginsListResultSchema,
  sparkPluginsMarketplaceMutationResultSchema,
  sparkPluginsOverviewResultSchema,
  sparkProcessChildProcessesResultSchema,
  type SparkProcessChildProcess,
  zcodeSkillsReferenceCatalogResultSchema,
  sparkMcpReadResourceResultSchema,
  sparkMcpUiCallToolResultSchema,
  sparkMcpUiCancelCallResultSchema,
  sparkMcpUiReadResourceResultSchema,
  sparkMcpUiListResourcesResultSchema,
  sparkMcpUiAppToolAcceptedResultSchema,
  sparkMcpUiRegisterAppToolsResultSchema,
  sparkMcpUiUnregisterAppToolsResultSchema,
  sparkMcpUiListResourceTemplatesResultSchema,
  sparkMcpUiResourceSubscriptionResultSchema,
  sparkPluginsListUiSurfacesResultSchema,
  sparkWorkflowsDeleteResultSchema,
  sparkWorkflowsForRunResultSchema,
  sparkWorkflowsGetResultSchema,
  sparkWorkflowsListResultSchema,
  sparkWorkflowsMoveResultSchema,
  sparkWorkflowsRunsResultSchema,
  sparkWorkflowsSaveResultSchema,
  sparkWorkflowsUpdateMetaResultSchema,
  sparkPluginsResolveSuggestedReferenceResultSchema,
  sparkPluginOperationProgressNotificationSchema,
  sparkPluginsRestoreBuiltinResultSchema,
  sparkPluginsSetEnabledResultSchema,
  sparkPluginsWorkspaceTrustResultSchema,
  sparkPluginsCancelOperationResultSchema,
  sparkPluginsUninstallResultSchema,
  sparkPluginsValidateResultSchema,
  sparkPluginsDescribeResultSchema,
  sparkAutomationCheckTaskBindingParamsSchema,
  sparkAutomationCreateParamsSchema,
  sparkAutomationDeleteParamsSchema,
  sparkAutomationPauseParamsSchema,
  sparkAutomationListParamsSchema,
  sparkAutomationUpdateParamsSchema,
  sparkOffPeakCreateParamsSchema,
  sparkOffPeakListParamsSchema,
  OFF_PEAK_PROVIDER_IDS,
  sparkComputerUseOperationEventSchema,
  sparkProviderRuntimeHeadersCancelledSchema,
  sparkProviderRuntimeHeadersRequestParamsSchema,
  sparkProviderRefreshRegistryResultSchema,
  sparkProviderTestModelConnectivityResultSchema,
  sparkOfficialMcpAuthHeadersRequestParamsSchema,
  type OfficialAuthConsumerKind,
  summarizeOfficialMcpIdentityHeaders,
  zcodeProtocolEmptyResultSchema,
  zcodeProtocolMethods,
  zcodeProtocolNotifications,
  sparkMcpTelemetryEventSchema,
  sparkMcpResourceSamplesSchema,
  sparkToolExecResourceSchema,
  zcodeProcessResourceSampleSchema,
  sparkSessionCloseResultSchema,
  sparkSessionReleaseUnderDirectoryResultSchema,
  sparkSessionCompactResultSchema,
  sparkSessionEventsResultSchema,
  sparkSessionGoalResultSchema,
  sparkSessionListResultSchema,
  sparkSessionSubagentsResultSchema,
  sparkSessionMessagesResultSchema,
  sparkSessionEventSchema,
  sparkSessionSendResultSchema,
  sparkSessionRequestRuntimePreferencesParamsSchema,
  sparkRuntimeCapabilitiesSchema,
  sparkSessionRuntimePreferencesResultSchema,
  sparkSessionStateSnapshotSchema,
  sparkSessionSubscribeResultSchema,
  sparkStateUpdatedNotificationSchema,
  sparkUserInputRequestParamsSchema,
  sparkWorkspacePresentationSchema,
  sparkWorkspaceCancelGenerateTextResultSchema,
  sparkWorkspaceGenerateTextResultSchema,
  sparkWorkspaceHookTrustGrantResultSchema,
  sparkWorkspaceUpdateInteractionPreferencesResultSchema,
  sparkWorkspaceUpdateModelIoPreferencesResultSchema,
  sparkProviderUpdateAccountConfigResultSchema,
  type SparkSessionStateSnapshot,
  type SparkAutomation,
  type SparkAutomationRun,
  sparkWorkspaceUpdateOffPeakToolPolicyResultSchema,
  sparkWorkspaceUpdateDynamicWorkflowPolicyResultSchema,
  type DynamicWorkflowClientConfig,
  type DynamicWorkflowMode,
  applyDynamicWorkflowUserMode,
  createDynamicWorkflowClientConfig,
  DEFAULT_DYNAMIC_WORKFLOW_MODE,
  DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE,
  isDynamicWorkflowModeEnabled,
  normalizeDynamicWorkflowMode,
  type AgentLaneResourceSample,
  type ProcessResourceCliLane,
  type SparkMcpTelemetryEvent,
  type SparkMcpResourceSample,
  type SparkToolExecResource,
  type SparkPluginOperationProgressNotification,
  type SparkTaskMode,
} from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { createOfficialMcpIssuanceAudit } from "#src/official-mcp/officialMcpIssuanceAudit.js";
import type {
  AccountRequestAuthMaterial,
  IAccountRequestAuthService,
} from "#src/model-provider/accountRequestAuthService.js";
import {
  mergeAutomationMutationToolDenylist,
  mergeOffPeakMutationToolDenylist,
} from "#src/spark-agent/automationToolPolicy.js";
import { SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE } from "./sparkAgent.js";
import { createContextCompositionClient } from "#src/spark-agent/contextCompositionClient.js";
import {
  createPluginHostQueriesClient,
  type PluginUserOptionsReader,
} from "#src/spark-agent/pluginHostQueriesClient.js";
import type {
  ZCodeProtocolRequestId,
  ModelSelection,
  SparkProviderRuntimeHeadersRequestParams,
  SparkProviderRuntimeHeadersCancelled,
  SparkSessionEvent,
  SparkSessionRuntimePreferencesScope,
  SparkSavedWorkflowScope,
  SparkStateUpdatedNotification,
  SparkWorkspacePresentation,
  SparkWorkspaceRef,
  SparkSessionRuntimePreferencesResult,
} from "@spark/shared";
import type {
  ISparkAgentService,
  SparkAgentBackgroundBashOutputParams,
  SparkAgentAppRuntimePreferences,
  SparkAgentRuntimeExitedEvent,
  SparkAgentRuntimeLifecycleEvent,
  SparkAgentAddPluginMarketplaceParams,
  SparkAgentAppUsageParams,
  SparkAgentCancelPluginOperationParams,
  SparkAgentCompactParams,
  SparkAgentConfigurePluginParams,
  SparkAgentResetPluginConfigParams,
  SparkAgentCreateSessionParams,
  SparkAgentInstallPluginParams,
  SparkAgentGenerateWorkspaceTextParams,
  SparkAgentTestModelConnectivityParams,
  SparkAgentGoalParams,
  SparkAgentGrantWorkspaceHookTrustParams,
  SparkAgentInitializeResult,
  SparkAgentListSessionsParams,
  SparkAgentListSessionSubagentsParams,
  SparkAgentReadWorkspacePresentationParams,
  SparkAgentReadSessionEventsParams,
  SparkAgentReadSessionMessagesParams,
  SparkAgentReadSessionParams,
  SparkAgentRemovePluginMarketplaceParams,
  SparkAgentRespondProviderRuntimeHeadersParams,
  SparkAgentRespondSessionRuntimePreferencesParams,
  SparkAgentResumeSessionParams,
  SparkAgentSendPromptParams,
  SparkAgentServiceEvent,
  SparkAgentProviderRuntimeHeadersRequest,
  SparkAgentSessionSubscribeParams,
  SparkAgentSessionTarget,
  SparkAgentSessionRuntimePreferencesRequest,
  SparkAgentTaskTokenUsageParams,
  SparkAgentSetModeParams,
  SparkAgentListStagedAiCommentsParams,
  SparkAgentResolveStagedAiCommentParams,
  SparkAgentStagedAiComment,
  SparkAgentResolveStagedAiCommentResult,
  SparkAgentSetModelParams,
  SparkAgentSetPluginEnabledParams,
  SparkAgentSetWorkspacePluginTrustParams,
  SparkAgentSetThoughtLevelParams,
  SparkAgentPluginReferenceCatalogParams,
  SparkAgentSkillReferenceCatalogParams,
  SparkAgentReadMcpResourceParams,
  SparkAgentCallMcpToolForUiParams,
  SparkAgentCancelMcpToolCallForUiParams,
  SparkAgentReadMcpResourceForUiParams,
  SparkAgentListMcpResourcesForUiParams,
  SparkAgentAppToolCallForUiParams,
  SparkAgentAppToolInstanceForUiParams,
  SparkAgentRegisterAppToolsForUiParams,
  SparkAgentResolveAppToolCallForUiParams,
  SparkAgentMcpResourceSubscriptionForUiParams,
  SparkAgentDeleteSavedWorkflowParams,
  SparkAgentFindSavedWorkflowForRunParams,
  SparkAgentGetSavedWorkflowParams,
  SparkAgentListSavedWorkflowRunsParams,
  SparkAgentListSavedWorkflowsParams,
  SparkAgentMoveSavedWorkflowParams,
  SparkAgentSaveSavedWorkflowFromRunParams,
  SparkAgentSavedWorkflowTarget,
  SparkAgentUpdateSavedWorkflowMetaParams,
  SparkAgentResolveSuggestedPluginReferenceParams,
  SparkAgentPluginViewParams,
  SparkAgentUninstallPluginParams,
  SparkAgentUpdatePluginParams,
  SparkAgentRestoreBuiltinPluginParams,
  SparkAgentUpdatePluginMarketplaceParams,
  SparkAgentValidatePluginParams,
  SparkAgentDescribePluginParams,
  SparkAgentListMcpServerStatusesParams,
  SparkAgentWorkspaceTarget,
  SparkAgentCuaPermissionObservation,
  SparkAgentCreateAutomationParams,
  SparkAgentUpdateAutomationParams,
  SparkAgentAutomationIdParams,
  SparkAgentSetAutomationEnabledParams,
  SparkAgentDeleteAutomationRunParams,
  SparkAgentAttachmentBeginParams,
  SparkAgentAttachmentChunkParams,
  SparkAgentAttachmentReadParams,
  SparkAgentConversationAttachmentReadParams,
  SparkAgentConversationAttachmentStatParams,
  SparkAgentAttachmentPreviewSourceParams,
  SparkAgentAttachmentTerminalParams,
  SparkAgentConversationCommandParams,
  SparkAgentCommandsQueryParams,
  SparkAgentConversationFileChangesParams,
  SparkAgentConversationFileRewindPreviewParams,
  SparkAgentConversationRowsRangeParams,
  SparkAgentConversationPlansParams,
  SparkAgentConversationInputPredictionParams,
  SparkAgentConversationWorkflowRunEventsParams,
  SparkAgentConversationWorkflowRunArtifactDataParams,
  SparkAgentConversationWorkflowRunArtifactReadParams,
  SparkAgentConversationWorkflowRunArtifactsParams,
  SparkAgentConversationWorkflowRunNodeResultParams,
  SparkAgentConversationWorkflowRunWorkspaceParams,
  SparkAgentConversationWorkflowRunsParams,
  SparkAgentConversationResyncParams,
  SparkAgentConversationSubscribeParams,
  SparkAgentConversationUnsubscribeParams,
  SparkAgentConnectionFlowParams,
  SparkAgentSessionsIndexSubscribeParams,
  SparkAgentWorkspaceConfigSubscribeParams,
} from "./sparkAgent.js";
import { HOST_WORKTREE_COMMAND } from "./sparkAgent.js";
import {
  backgroundBashOutputResultSchema,
  v4BackgroundBashOutputParamsSchema,
  V4_WIRE_PROTOCOL_VERSION,
  PROTOCOL_V4_LIMITS,
  clientHelloSchema,
  commandAckSchema,
  commandPayloadSchemas,
  commandsQueryParamsSchema,
  commandsQueryResultSchema,
  conversationTopic,
  parseConversationTopic,
  parseSessionsIndexTopic,
  parseWorkspaceConfigTopic,
  conversationTopicWireCandidateSchema,
  conversationTelemetryFactSchema,
  turnAdmissionTelemetrySchema,
  cuaPermissionObservationSchema,
  sessionsIndexTopic,
  sessionsIndexReconcileResultSchema,
  sessionsIndexTopicWireCandidateSchema,
  MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE,
  V4_METHODS,
  V4_NOTIFICATIONS,
  v4AttachmentAbortResultSchema,
  v4AttachmentBeginResultSchema,
  v4AttachmentChunkResultSchema,
  v4AttachmentCommitResultSchema,
  v4AttachmentPreviewSourceParamsSchema,
  v4AttachmentPreviewSourceResultSchema,
  v4AttachmentReadParamsSchema,
  v4AttachmentReadResultSchema,
  v4ConversationAttachmentReadParamsSchema,
  v4ConversationAttachmentReadResultSchema,
  v4ConversationAttachmentStatParamsSchema,
  v4ConversationAttachmentStatResultSchema,
  v4ConnectionFlowResultSchema,
  v4ConversationFileChangesResultSchema,
  v4ConversationFileRewindPreviewResultSchema,
  v4ConversationRowsRangeResultSchema,
  v4ConversationPlansResultSchema,
  v4ConversationInputPredictionResultSchema,
  emptyInputPredictionResult,
  v4ConversationWorkflowRunEventsResultSchema,
  v4ConversationWorkflowRunArtifactDataResultSchema,
  v4ConversationWorkflowRunArtifactReadResultSchema,
  v4ConversationWorkflowRunArtifactsResultSchema,
  v4ConversationWorkflowRunNodeResultResultSchema,
  v4ConversationWorkflowRunWorkspaceResultSchema,
  v4ConversationWorkflowRunsResultSchema,
  v4ConversationResyncResultSchema,
  v4ConversationSubscribeResultSchema,
  v4ConversationUsageResultSchema,
  v4SessionsIndexSubscribeResultSchema,
  v4UsageStatsResultSchema,
  v4SessionDataMeasureResultSchema,
  v4SessionDataPurgeResultSchema,
  v4SessionRestoreResultSchema,
  v4WorkspaceConfigSubscribeResultSchema,
  workspaceConfigTopic,
  workspaceConfigTopicWireCandidateSchema,
  utf8JsonByteLength,
  SPARK_ATTACHMENT_FAULT_CODES,
  SparkAttachmentFaultError,
  type CommandAck,
  type ConversationTopicWireCandidate,
  type ConversationTelemetryInput,
  type SessionsIndexTopicWireCandidate,
  type WorkspaceConfigTopicWireCandidate,
  type CommandEnvelope,
} from "@spark/shared/zcode-protocol-v4";
import {
  readTrustedSparkAgentV4Connection,
  readTrustedSparkAgentV4UnsubscribeRoute,
  type SparkAgentV4ConnectionContext,
} from "./sparkAgentConnectionScope.js";
import { createBackgroundSessionEventCoalescer } from "#src/spark-agent/sparkSessionEventCoalescer.js";
import { AutomationService } from "#src/session/automationService.js";
import { AutomationRepo } from "#src/session/automationRepo.js";
import { TaskIndexRepo } from "#src/session/taskIndexRepo.js";
import {
  SparkAgentModelSelectionBasisUnsupportedError,
  SparkAgentMcpStatusModeUnsupportedError,
} from "#src/spark-agent/sparkAgentErrors.js";
import { SparkAgentProcessManager } from "./sparkAgentProcessManager.js";
import type { SparkAgentProcessManagerOptions } from "./sparkAgentProcessManager.js";
import type { IOffPeakTaskService } from "#src/session/offPeakTask.js";
import {
  ZCodeProtocolRequestTimeoutError,
  type ZCodeProtocolClient,
} from "./zcodeProtocolClient.js";
import { getDataBaseDir } from "../paths.js";
import {
  collectBrowserAmbientContext,
  type BrowserAmbientContextExecutor,
} from "./sparkAgentBrowserAmbientContext.js";
import {
  createCuaOperationTurnTracker,
  type CuaOperationWorkspaceTarget,
  type CuaOperationStateReporter,
} from "./cuaOperationTurnTracker.js";
import type { PipSessionEvent } from "@spark/cua/pip-session";
import { registerMemoryDiagnosticsProvider } from "#src/memoryDiagnostics.js";

import {
  sparkMcpUiResourceSubscriptionResultSchema as mcpUiEmptyResultSchema,
  sparkMcpUiCloseInstanceResultSchema,
  sparkMcpUiOpenInstanceResultSchema,
} from "@spark/shared";
const logger = createServiceLogger("spark-agent-service");
const cuaOperationLogger = createServiceLogger("cua-operation-turn");
const PLUGIN_MANAGEMENT_WORKSPACE_DIR_NAME = "plugin-workspace";
// After a status probe completes, release the idle MCP child processes; this acts only on the control plane and does not reclaim session processes.
const MCP_STATUS_LANE_IDLE_TIMEOUT_MS = 5 * 60_000;
// First-time onboarding of the official Claude marketplace needs to clone/copy a GitHub repository, and the 30s default protocol timeout would kill a healthy agent.
// Plugin marketplace management is a low-frequency network I/O operation, with its own relaxed timeout, not affecting the real-time failure boundary of ordinary session messages.
const PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS = 5 * 60_000;
/** The resource manager refreshes every second; the child-process mapping is a pure in-memory request, and on timeout treat it as no mapping this round, and it must not slow the sampling beat. */
const CHILD_PROCESSES_REQUEST_TIMEOUT_MS = 800;
const PLUGIN_OPERATION_CANCEL_REQUEST_TIMEOUT_MS = 5_000;
const SESSION_COMPACT_REQUEST_TIMEOUT_MS = 5 * 60_000;

interface PendingPermissionRequest {
  client: ZCodeProtocolClient;
  protocolRequestId: ZCodeProtocolRequestId;
}

interface PendingProviderRuntimeHeadersRequest extends PendingPermissionRequest {
  request: SparkAgentProviderRuntimeHeadersRequest;
  interactionRequired?: boolean;
  responding?: boolean;
}

interface PendingSessionRuntimePreferencesRequest extends PendingPermissionRequest {
  workspace: SparkAgentWorkspaceTarget;
  request: SparkAgentSessionRuntimePreferencesRequest;
  timeout: ReturnType<typeof setTimeout>;
  workspaceKey: string;
}

type SessionCreateCompatField =
  | "persistence"
  | "thoughtLevel"
  | "mcpServers"
  | "toolAllowlist"
  | "toolDenylist"
  | "offPeakToolEnabled"
  | "dynamicWorkflowEnabled"
  | "dynamicWorkflowMode";
type SessionResumeCompatField =
  | "thoughtLevel"
  | "mcpServers"
  | "toolAllowlist"
  | "toolDenylist"
  | "offPeakToolEnabled"
  | "dynamicWorkflowEnabled"
  | "dynamicWorkflowMode";
type SessionSendCompatField =
  | "browserAmbientContext"
  | "automationId"
  | "offPeakTaskId"
  | "offPeakRunType"
  | "botDeliveryTarget"
  | "toolDenylist";

const SESSION_CREATE_OPTIONAL_COMPAT_FIELDS = new Set<SessionCreateCompatField>([
  "persistence",
  "thoughtLevel",
  "mcpServers",
  // CUA tool isolation is new: buildSessionCreateParams carries toolAllowlist/toolDenylist. If an old app-server's
  // .strict() schema does not recognize them, it must be able to degrade and retry rather than hard-fail the whole createSession.
  "toolAllowlist",
  "toolDenylist",
  // The Off-Peak tool-surface flag is likewise a degradable field; when an old app-server does not recognize it, omit it and retry (the tools are then not registered, fail-closed).
  "offPeakToolEnabled",
  // The dynamic workflow gray-release flag is the same: when an old CLI does not recognize it,
  // omit it and retry, the workflow tool cluster is then not registered, and the whole create never hard-fails.
  "dynamicWorkflowEnabled",
  // Gray-release mode (launch.md 'On demand: activation'): a CLI that recognizes only booleans acts as alwaysOn after the field is omitted.
  "dynamicWorkflowMode",
]);
const SESSION_RESUME_OPTIONAL_COMPAT_FIELDS = new Set<SessionResumeCompatField>([
  "thoughtLevel",
  "mcpServers",
  // Cold recovery also carries the tool-surface constraints; when an old app-server does not recognize them, degrade and retry rather than hard-fail (consistent with create).
  "toolAllowlist",
  "toolDenylist",
  "offPeakToolEnabled",
  "dynamicWorkflowEnabled",
  "dynamicWorkflowMode",
]);
const SESSION_SEND_OPTIONAL_COMPAT_FIELDS = new Set<SessionSendCompatField>([
  "browserAmbientContext",
  "automationId",
  "offPeakTaskId",
  "offPeakRunType",
  "botDeliveryTarget",
  "toolDenylist",
]);
// When onDynamicSessionEvent establishes the upstream subscription, if getClient / sessionSubscribe fails transiently
// (the agent process has just started, the runtime throws a 'Session is not active' race, transport jitter),
// a bare .catch(() => {}) that swallows it silently without retry would make callers (including the syncer shadow subscription) cache
// emitter.event as 'subscription succeeded' and never rebuild it -- the terminal event of that session would never arrive again,
// sqlite would stay in the old state and the sidebar spinner would spin forever. Here it is changed to a bounded exponential backoff retry, covering the transient failure window.
const SESSION_SUBSCRIBE_RETRY_BASE_DELAY_MS = 500;
const SESSION_SUBSCRIBE_RETRY_MAX_DELAY_MS = 5_000;
const SESSION_SUBSCRIBE_MAX_ATTEMPTS = 8;
const MAX_TRACKED_SESSION_EVENT_IDS = 10_000;
const SSH_REMOTE_WORKSPACE_IDENTITY_PREFIX = "remote:ssh:";
const WSL_REMOTE_WORKSPACE_IDENTITY_PREFIX = "remote:wsl:";

export function supportsLegacyRemoteTaskAllowlist(workspaceIdentity: string | undefined): boolean {
  return Boolean(
    workspaceIdentity?.startsWith(SSH_REMOTE_WORKSPACE_IDENTITY_PREFIX) ||
    workspaceIdentity?.startsWith(WSL_REMOTE_WORKSPACE_IDENTITY_PREFIX),
  );
}

function isClosedStdioTransportError(error: unknown): boolean {
  return error instanceof Error && error.message === "Spark agent stdio transport is closed";
}

interface SessionEventSequenceState {
  assignedSeqByEventId: Map<string, number>;
  assignedSeqEventIds: string[];
  liveEventIds: Set<string>;
  liveEventIdOrder: string[];
  lastAssignedSeq: number;
}

function isProtocolMethodNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === -32601
  );
}

function buildWorkspaceRef(params: SparkAgentWorkspaceTarget): SparkWorkspaceRef {
  return {
    workspacePath: params.workspacePath,
    workspaceIdentity: params.workspaceIdentity,
    remoteSessionId: params.remoteSessionId,
    workspaceKey: resolveWorkspaceKey(params),
  };
}

/**
 * V4 queries and command envelopes that trigger cold recovery carry the current attachment's workspace (docs/git/worktree.md section 9.3).
 * Reason for the fix: only subscribe carried it; after a runtime unload, queries that arrive first such as plan directory, row pagination and attachments make the CLI rebuild identity from the stored
 * cwd, the key of a managed worktree session becomes the worktree path, and later reverse requests are judged 'not belonging to this CLI',
 * so the task cannot be opened or sent. Inject only for local workspaces: a remote Source Server may be an old version that does not recognize this field
 * (some schemas are strict), and worktree is supported only locally.
 */
function coldResumeWorkspace(params: SparkAgentWorkspaceTarget): {
  workspace?: SparkWorkspaceRef;
} {
  return params.workspaceIdentity?.trim() || params.remoteSessionId
    ? {}
    : { workspace: buildWorkspaceRef(params) };
}

// Whether the target of a saved workflow carries a workspace: project-level entries, and
// actions in a GUI project group that explicitly say `scope:"global"` all carry workspacePath; global group actions that give only `{ scope: "global" }`
// do not, and leave it to services to choose the carrier.
function savedWorkflowTargetHasWorkspace(
  params: SparkAgentSavedWorkflowTarget,
): params is SparkAgentWorkspaceTarget & { scope?: SparkSavedWorkflowScope } {
  return typeof (params as Partial<SparkAgentWorkspaceTarget>).workspacePath === "string";
}

// Push down into RPC params only when `scope` is defined: a project-level entry that gives no scope keeps an on-the-wire shape verbatim identical to today.
function savedWorkflowScopeParam(params: SparkAgentSavedWorkflowTarget): {
  scope?: SparkSavedWorkflowScope;
} {
  return params.scope === undefined ? {} : { scope: params.scope };
}

function ensurePluginManagementWorkspacePath(): string {
  const workspacePath = join(getDataBaseDir(), ".spark", PLUGIN_MANAGEMENT_WORKSPACE_DIR_NAME);
  // Plugin management is a control-plane capability and must not reuse a session process that may EPIPE because the real workspace was deleted.
  // Here it is given a fixed internal cwd; the real workspace is still passed to the CLI through protocol parameters for workspace-scope judgment.
  mkdirSync(workspacePath, { recursive: true });
  return workspacePath;
}

// NOTE: this counts ONLY the per-session MCP servers passed through the Spark Protocol
// session/create params (the app→protocol channel). It is deliberately independent of the
// CLI/bootstrap MCP servers configured in ~/.spark/cli/config.json (mcp.servers), which the agent
// runtime connects separately and reports via the `mcp.server.connected`/toolCount events. So a
// createSession log line with mcpServerCount:0 is EXPECTED when zcode-cua is a CLI-config MCP server
// (e.g. the product Helper broker path injected through the gated bootstrap env): the model still receives those
// tools — the two numbers describe different channels, not a missing tool set. Verified on-machine:
// real kimi-k2.6 turns call mcp__zcode-cua__* tools (get_app_state/type/open_application, status
// completed) in sessions whose createSession logged mcpServerCount:0.
function getMcpServerCount(params: { mcpServers?: readonly unknown[] }): number {
  return params.mcpServers?.length ?? 0;
}

function getMcpServerNames(params: { mcpServers?: readonly { name: string }[] }): string[] {
  return params.mcpServers?.map((server) => server.name) ?? [];
}

function parseInvalidParamsIssues(error: unknown): unknown[] {
  const errorLike = error as {
    code?: unknown;
    data?: unknown;
    message?: unknown;
  };
  const message = errorLike.message;
  if (
    errorLike.code !== -32602 ||
    typeof message !== "string" ||
    (message !== "Invalid params" && !message.startsWith("Invalid params — "))
  ) {
    return [];
  }
  const data = errorLike.data;
  if (!data || typeof data !== "object") {
    return [];
  }
  // The new Agent attaches a Zod summary to the top-level message, while the old compat parsing accepts only strict equality with
  // "Invalid params", so when the App/Agent versions are misaligned it cannot omit the newly added field and retry. Field judgment still trusts only
  // the structured issues in data, and must not guess field names from a mutable human-readable summary.
  const serializedIssues = (data as { message?: unknown }).message;
  if (typeof serializedIssues !== "string") {
    return [];
  }
  try {
    const parsed = JSON.parse(serializedIssues) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function getUnrecognizedTopLevelKeys(error: unknown): string[] {
  const keys = new Set<string>();
  for (const issue of parseInvalidParamsIssues(error)) {
    if (!issue || typeof issue !== "object") {
      continue;
    }
    const issueLike = issue as {
      code?: unknown;
      keys?: unknown;
      path?: unknown;
    };
    if (
      issueLike.code !== "unrecognized_keys" ||
      (Array.isArray(issueLike.path) && issueLike.path.length > 0) ||
      !Array.isArray(issueLike.keys)
    ) {
      continue;
    }
    for (const key of issueLike.keys) {
      if (typeof key === "string") {
        keys.add(key);
      }
    }
  }
  return [...keys];
}

function getSessionCreateCompatFields(error: unknown): SessionCreateCompatField[] {
  const keys = getUnrecognizedTopLevelKeys(error);
  if (keys.length === 0) {
    return [];
  }
  if (
    !keys.every((key): key is SessionCreateCompatField =>
      SESSION_CREATE_OPTIONAL_COMPAT_FIELDS.has(key as SessionCreateCompatField),
    )
  ) {
    return [];
  }
  return keys;
}

function getSessionResumeCompatFields(error: unknown): SessionResumeCompatField[] {
  const keys = getUnrecognizedTopLevelKeys(error);
  if (keys.length === 0) {
    return [];
  }
  if (
    !keys.every((key): key is SessionResumeCompatField =>
      SESSION_RESUME_OPTIONAL_COMPAT_FIELDS.has(key as SessionResumeCompatField),
    )
  ) {
    return [];
  }
  return keys;
}

function getSessionSendCompatFields(error: unknown): SessionSendCompatField[] {
  const keys = getUnrecognizedTopLevelKeys(error);
  if (keys.length === 0) {
    return [];
  }
  if (
    !keys.every((key): key is SessionSendCompatField =>
      SESSION_SEND_OPTIONAL_COMPAT_FIELDS.has(key as SessionSendCompatField),
    )
  ) {
    return [];
  }
  return keys;
}

function isProtocolRequestTimeout(error: unknown, method: string): boolean {
  if (error instanceof ZCodeProtocolRequestTimeoutError) {
    return error.method === method;
  }
  return error instanceof Error && error.message === `ZCode Protocol request timed out: ${method}`;
}

function assertV4AttachmentNdjsonEnvelope(method: string, params: unknown): void {
  // The actual CLI request id is an increasing integer; here a wider 32-char id is used for a conservative exact-JSON meter.
  const bytes = utf8JsonByteLength({ id: "9".repeat(32), method, params }) + 1; // NDJSON newline
  if (bytes > PROTOCOL_V4_LIMITS.maxFrameBytes) {
    throw new Error("proto.frameTooLarge");
  }
}

function buildSessionCreateParams(
  params: SparkAgentCreateSessionParams & {
    offPeakToolEnabled?: boolean;
    dynamicWorkflowEnabled?: boolean;
    dynamicWorkflowMode?: DynamicWorkflowMode;
  },
  omittedFields: ReadonlySet<SessionCreateCompatField> = new Set(),
) {
  // The workspace source is a permission boundary; when an old Agent does not support it, it cannot be omitted and then run the local config automatically.
  if (
    omittedFields.has("mcpServers") &&
    params.mcpServers?.some((server) => server.scope === "workspace")
  ) {
    throw new Error("workspace_mcp_trust_unavailable");
  }
  return {
    sessionId: params.sessionId,
    additionalDirectories: params.additionalDirectories,
    workspace: buildWorkspaceRef(params),
    parentSessionId: params.parentSessionId,
    mode: params.mode,
    model: params.model,
    ...(params.persistence !== undefined && !omittedFields.has("persistence")
      ? { persistence: params.persistence }
      : {}),
    ...(params.thoughtLevel !== undefined && !omittedFields.has("thoughtLevel")
      ? { thoughtLevel: params.thoughtLevel }
      : {}),
    ...(params.titleGenerationEnabled !== undefined
      ? { titleGenerationEnabled: params.titleGenerationEnabled }
      : {}),
    // desktop-continuous first send/resume goes through the session service, not the legacy task adapter.
    // Before, the MCP already resolved by the UI was not brought into the strict protocol params here, so runtimeConfig saw an empty MCP.
    // MCP is runtime startup-time config and must be passed explicitly at the create/resume request boundary; a later sendPrompt cannot add it.
    ...(params.mcpServers !== undefined && !omittedFields.has("mcpServers")
      ? { mcpServers: params.mcpServers }
      : {}),
    // The CUA tool isolation fields are degradable: if an old app-server's .strict() schema does not recognize them, the compat retry puts them into
    // omittedFields, omits them and retries (rather than hard-failing). So here it must likewise be gated by omittedFields.
    ...(params.toolAllowlist !== undefined && !omittedFields.has("toolAllowlist")
      ? { toolAllowlist: params.toolAllowlist }
      : {}),
    ...(params.toolDenylist !== undefined && !omittedFields.has("toolDenylist")
      ? { toolDenylist: params.toolDenylist }
      : {}),
    // importedHistory is the integrity boundary of imported history, and cannot be omitted in the old-protocol compat retry
    // like thoughtLevel/persistence, otherwise an empty session with a switchable model but no history content would be created.
    ...(params.importedHistory !== undefined ? { importedHistory: params.importedHistory } : {}),
    // Send true only when the gray release hits (the field is not sent by default); when an old CLI's strict schema does not recognize it, it is omitted through compat.
    ...(params.offPeakToolEnabled === true && !omittedFields.has("offPeakToolEnabled")
      ? { offPeakToolEnabled: true }
      : {}),
    // Dynamic workflow gray release: the same send shape as Off-Peak,
    // no field is written when off -- the CLI's default is not to register those nine tools.
    ...(params.dynamicWorkflowEnabled === true && !omittedFields.has("dynamicWorkflowEnabled")
      ? { dynamicWorkflowEnabled: true }
      : {}),
    ...buildDynamicWorkflowModeField(params, omittedFields),
  };
}

/**
 * The gray-release mode goes on the same line as the boolean (launch.md 'On demand: activation'): written only when on, and only when the boolean is also being
 * written -- mode alone is meaningless to the CLI. When an old CLI's strict schema does not recognize it, it is omitted through compat and acts as alwaysOn.
 */
function buildDynamicWorkflowModeField(
  params: { dynamicWorkflowEnabled?: boolean; dynamicWorkflowMode?: DynamicWorkflowMode },
  omittedFields: ReadonlySet<SessionCreateCompatField | SessionResumeCompatField>,
): { dynamicWorkflowMode?: DynamicWorkflowMode } {
  return params.dynamicWorkflowEnabled === true &&
    params.dynamicWorkflowMode !== undefined &&
    !omittedFields.has("dynamicWorkflowEnabled") &&
    !omittedFields.has("dynamicWorkflowMode")
    ? { dynamicWorkflowMode: params.dynamicWorkflowMode }
    : {};
}

function buildSessionResumeParams(
  params: SparkAgentResumeSessionParams & {
    offPeakToolEnabled?: boolean;
    dynamicWorkflowEnabled?: boolean;
    dynamicWorkflowMode?: DynamicWorkflowMode;
  },
  omittedFields: ReadonlySet<SessionResumeCompatField> = new Set(),
) {
  // The workspace source is a permission boundary; when an old Agent does not support it, it cannot be omitted and then run the local config automatically.
  if (
    omittedFields.has("mcpServers") &&
    params.mcpServers?.some((server) => server.scope === "workspace")
  ) {
    throw new Error("workspace_mcp_trust_unavailable");
  }
  return {
    sessionId: params.sessionId,
    additionalDirectories: params.additionalDirectories,
    workspace: buildWorkspaceRef(params),
    ...(params.thoughtLevel !== undefined && !omittedFields.has("thoughtLevel")
      ? { thoughtLevel: params.thoughtLevel }
      : {}),
    // When a session is cold-recovered the app-server may recreate the runtime; MCP likewise needs to be sent along with the resume request.
    ...(params.mcpServers !== undefined && !omittedFields.has("mcpServers")
      ? { mcpServers: params.mcpServers }
      : {}),
    // The tool-surface constraints must be sent with resume consistently with the create path, otherwise after cold recovery rebuilds the runtime the allow/deny
    // isolation would be lost (a CUA session would see banned tools such as Bash again). When an old app-server does not recognize them, degrade through omittedFields.
    ...(params.toolAllowlist !== undefined && !omittedFields.has("toolAllowlist")
      ? { toolAllowlist: params.toolAllowlist }
      : {}),
    ...(params.toolDenylist !== undefined && !omittedFields.has("toolDenylist")
      ? { toolDenylist: params.toolDenylist }
      : {}),
    // Without this flag on resume, cold recovery would lose the Off-Peak tool surface (same cause as toolAllowlist).
    ...(params.offPeakToolEnabled === true && !omittedFields.has("offPeakToolEnabled")
      ? { offPeakToolEnabled: true }
      : {}),
    // Same cause: without this flag on resume, cold recovery would lose the workflow tool cluster.
    ...(params.dynamicWorkflowEnabled === true && !omittedFields.has("dynamicWorkflowEnabled")
      ? { dynamicWorkflowEnabled: true }
      : {}),
    ...buildDynamicWorkflowModeField(params, omittedFields),
  };
}

function buildSessionSendParams(
  params: SparkAgentSendPromptParams,
  omittedFields: ReadonlySet<SessionSendCompatField> = new Set(),
) {
  return {
    sessionId: params.sessionId,
    // Execution identity/constraints are not ignorable compat fields; when an old Worker does not support them it must fail, and must not silently strip them.
    ...(params.modelSelection ? { modelSelection: params.modelSelection } : {}),
    ...(params.modelSelectionBasis ? { modelSelectionBasis: params.modelSelectionBasis } : {}),
    ...(params.modelExecution ? { modelExecution: params.modelExecution } : {}),
    inputId: params.inputId,
    queryId: params.queryId,
    content: params.content,
    attachments: params.attachments,
    ...(params.browserAmbientContext !== undefined && !omittedFields.has("browserAmbientContext")
      ? { browserAmbientContext: params.browserAmbientContext }
      : {}),
    expectedRevision: params.expectedRevision,
    expectedProviderRevision: params.expectedProviderRevision,
    ...(params.automationId !== undefined && !omittedFields.has("automationId")
      ? { automationId: params.automationId }
      : {}),
    ...(params.offPeakTaskId !== undefined && !omittedFields.has("offPeakTaskId")
      ? { offPeakTaskId: params.offPeakTaskId }
      : {}),
    ...(params.offPeakRunType !== undefined && !omittedFields.has("offPeakRunType")
      ? { offPeakRunType: params.offPeakRunType }
      : {}),
    ...(params.botDeliveryTarget !== undefined && !omittedFields.has("botDeliveryTarget")
      ? { botDeliveryTarget: params.botDeliveryTarget }
      : {}),
    ...(params.toolDenylist !== undefined && !omittedFields.has("toolDenylist")
      ? { toolDenylist: params.toolDenylist }
      : {}),
  };
}

function buildSessionCompactParams(params: SparkAgentCompactParams) {
  return {
    sessionId: params.sessionId,
    inputId: params.inputId,
    instructions: params.instructions,
    expectedRevision: params.expectedRevision,
  };
}

function formatModelSelectionForLog(ref: ModelSelection | undefined): string | null {
  if (!ref) {
    return null;
  }

  const base = `${ref.providerId}/${ref.modelId}`;
  const reasoningLevel = ref.options?.reasoningLevel;
  return reasoningLevel ? `${base}${SPARK_MODEL_REASONING_SEPARATOR}${reasoningLevel}` : base;
}

function sessionEventKey(params: SparkAgentSessionTarget): string {
  return `${resolveWorkspaceKey(params)}\u0000${params.sessionId}`;
}

function rememberBoundedEventId(ids: Set<string>, order: string[], eventId: string): boolean {
  if (ids.has(eventId)) {
    return false;
  }
  ids.add(eventId);
  order.push(eventId);
  while (order.length > MAX_TRACKED_SESSION_EVENT_IDS) {
    const removed = order.shift();
    if (removed) {
      ids.delete(removed);
    }
  }
  return true;
}

function permissionRequestKey(params: SparkAgentSessionTarget & { requestId: string }): string {
  return `${sessionEventKey(params)}\u0000${params.requestId}`;
}

function userInputRequestKey(params: SparkAgentSessionTarget & { requestId: string }): string {
  return `${sessionEventKey(params)}\u0000${params.requestId}`;
}

function providerRuntimeHeadersRequestKey(
  params: SparkAgentSessionTarget & { requestId: string },
): string {
  return `${sessionEventKey(params)}\u0000${params.requestId}`;
}

/**
 * The read-only selection projection of the process-level Provider Registry.
 *
 * The local Worker holds the full Registry itself; the Host uses this projection only to judge whether model execution may start,
 * and must not expand it into runtimeModel and overwrite the Worker's execution source of truth.
 */
interface ModelSelectionReadinessSource {
  getView(): Promise<ModelSelectionView>;
  onDidChange?: (listener: (view: ModelSelectionView) => void) => IDisposable;
}

interface SparkAgentProviderReadinessSnapshot {
  readonly providerCount: number;
  readonly revision: string;
  readonly readiness: {
    readonly ready: boolean;
    readonly providerId?: string;
    readonly modelId?: string;
  };
}

function createProviderReadinessSnapshotFromSelectionView(
  view: ModelSelectionView,
): SparkAgentProviderReadinessSnapshot {
  for (const provider of view.providers) {
    const model = provider.models[0];
    if (!model) continue;
    return {
      providerCount: view.providers.length,
      revision: `model-selection:${view.revision}`,
      readiness: {
        ready: true,
        providerId: provider.providerId,
        modelId: model.modelId,
      },
    };
  }
  return {
    providerCount: view.providers.length,
    revision: `model-selection:${view.revision}`,
    readiness: { ready: false },
  };
}

interface WaitingWorkspaceStartup {
  cancelled: boolean;
  lastLoggedRevision?: string;
  starting?: Promise<ZCodeProtocolClient>;
  workspace: SparkAgentWorkspaceTarget;
}

interface ActiveWorkspaceClient {
  client: ZCodeProtocolClient;
  interactionPreferencesReady?: Promise<void>;
  /**
   * Records only whether the provider/model startup gate was ever passed during this process's lifetime.
   * A read-only topic may start the CLI first, but that must not let later create/command bypass the gate.
   */
  modelExecutionEnabled: boolean;
  workspace: SparkAgentWorkspaceTarget;
  /**
   * The dynamic workflow policy currently held by this CLI process (launch.md 'The user's choice'). Off by default when the CLI starts,
   * updated only after workspace/updateDynamicWorkflowPolicy succeeds; resync uses it to skip unchanged requests.
   */
  dynamicWorkflowPolicyMode: DynamicWorkflowMode;
}

function requiresProviderRegistryRefresh(commandType: string): boolean {
  // Bug cause: a model switch missed the refresh barrier, and would validate the newly sent Provider against the old Registry of an existing Worker.
  // Reuse the same refresh queue, send the switch command only after success, and reject this switch directly on failure.
  switch (commandType) {
    case "createSession":
    case "createSelectionSideSession":
    case "sendText":
    case "sendGoalCommand":
    case "compact":
    case "forkAssistant":
    case "editUserQuery":
    case "retryTurn":
    case "sendQueuedNow":
    case "switchModelConfig":
      return true;
    default:
      return false;
  }
}

/** The same reasonCode text as the CLI's V4SessionNotResidentError; the phone recognizes 'not in memory, skip' by it. */
function sessionNotResidentError(sessionId: string): Error {
  return new Error(`session is not resident: ${sessionId} (proto.sessionNotResident)`);
}

function createRuntimeUnavailableError(params: SparkAgentWorkspaceTarget): Error & {
  code: typeof SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE;
  workspaceKey: string;
} {
  const error = new Error("Spark Agent runtime is not running.") as Error & {
    code: typeof SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE;
    workspaceKey: string;
  };
  error.code = SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE;
  error.workspaceKey = resolveWorkspaceKey(params);
  return error;
}

// The config GET has not yet sent a model request; recover only from provable temporary network/service unavailability, and do not treat auth or bad config as being offline.
function isTemporaryVerificationConfigFailure(error: unknown): boolean {
  const failure = error as { status?: number; cause?: unknown } | null;
  // A 200 only says the response headers succeeded; reading the body may still break the stream, so the structured transport error must still be checked.
  if (typeof failure?.status === "number" && failure.status >= 400) {
    return failure.status === 408 || failure.status === 429 || failure.status >= 500;
  }
  if (isNetworkFailure(error)) return true;
  if (
    getNetworkErrorCodes(error).some((code) =>
      ["UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "EAI_AGAIN"].includes(
        code,
      ),
    )
  )
    return true;
  // The config read port does not accept the user's AbortSignal, so the AbortError here comes from that GET's transport timeout.
  return (
    failure?.cause instanceof Error && ["AbortError", "TimeoutError"].includes(failure.cause.name)
  );
}

/**
 * A config read failure must be locatable in the log, but the raw exception text must not be written: the message of the underlying ApiError carries
 * the full URL, query and remote response body. Only the type, HTTP status and length are kept here for troubleshooting classification.
 */
function describeVerificationConfigError(cause: unknown): {
  name: string;
  status?: number;
  messageLength?: number;
} {
  const error = cause instanceof Error ? cause : undefined;
  const status = (error as { status?: unknown } | undefined)?.status;
  return {
    name: error?.name ?? typeof cause,
    ...(typeof status === "number" ? { status } : {}),
    ...(error ? { messageLength: error.message.length } : {}),
  };
}

// Account auth first uses the config snapshot to decide whether Start Plan needs UI verification; injecting only the service would make every
// Start Plan request fail at runtime with no assembly-time hint, so the two must be injected as a pair.
type AccountRequestAuthOptions =
  | { accountRequestAuthService?: undefined; readRequestVerificationConfig?: undefined }
  | {
      accountRequestAuthService: IAccountRequestAuthService;
      readRequestVerificationConfig: () => Promise<RequestVerificationConfig | null>;
    };

type CreateSparkAgentServiceOptions = CreateSparkAgentServiceBaseOptions &
  AccountRequestAuthOptions;

interface CreateSparkAgentServiceBaseOptions extends Omit<
  SparkAgentProcessManagerOptions,
  "idleTimeoutMs"
> {
  /** Only for the MCP status probe process; idle reclaim must not be passed on to chat. */
  mcpStatusIdleTimeoutMs?: number;
  /** Injected by the Desktop Host: the Agent plugin recommendation facts are converted into plugin business telemetry at this single point. */
  reportPluginTelemetryEvent?: (event: RendererTelemetryEventPayload) => void;
  accountProviderConfigSource?: ProviderSource<AccountProviderConfigSnapshot>;
  /** The Desktop Host asks Main to register the exact local video path the Agent has authorized. */
  authorizeLocalMediaPreviewPath?: (path: string) => Promise<string>;
  modelSelectionReadinessSource?: ModelSelectionReadinessSource;
  prepareRuntimeWorkspace?: (workspace: SparkAgentWorkspaceTarget) => Promise<void>;
  readSubagentRuntimeConfig?: (workspace: {
    workspacePath: string;
    workspaceIdentity?: string;
  }) => Promise<SubagentRuntimeConfig>;
  /**
   * Agent reply language (synchronous, read-only memory, null means unset), answering the CLI's session/readReplyLanguage.
   * Injected only by the Desktop Host (the value is held and pushed by Main); a Host without injection (remote, Web) answers null.
   */
  resolveReplyLanguage?: () => string | null;
  sessionRuntimePreferencesAuthority?: "local" | "external";
  prepareProjectExecution?: (
    projectId: string,
  ) => Promise<import("@spark/shared").ProjectExecutionSnapshot>;
  prepareSessionCreation?: (
    target: Omit<SparkAgentSessionTarget, "sessionId"> & {
      sessionId?: string;
      projectId: string | null;
      creationCommand?: { clientId: string; commandId: string };
      additionalDirectories?: string[];
    },
  ) => Promise<{ sessionId: string; additionalDirectories: string[] }>;
  /** Complete the Host ownership handoff after the fork commit and before the ACK returns; a duplicate replay must be idempotent. */
  prepareForkCreation?: (
    target: SparkAgentSessionTarget & { parentSessionId: string },
  ) => Promise<void>;
  resolveSessionDirectories?: (target: SparkAgentSessionTarget) => Promise<string[]>;
  /**
   * Session operation gate (managed worktree delete lease, docs/git/worktree.md section 8.3): session commands and cold subscriptions run through it,
   * and are rejected when the session cwd is in a worktree being deleted. Provided by the managed worktree service.
   */
  runSessionOperation?: <T>(
    target: SparkAgentSessionTarget,
    operation: () => Promise<T>,
  ) => Promise<T>;
  resolveSessionRuntimePreferences?: (
    scope: SparkSessionRuntimePreferencesScope,
  ) => Promise<SparkSessionRuntimePreferencesResult>;
  /** After a manual run is persisted, the current host dispatches it directly; on return the prompt must already be accepted by the session. */
  onAutomationManualRunRequested?: (params: {
    automation: SparkAutomation;
    run: SparkAutomationRun;
  }) => Promise<void>;
  /**
   * Created inside an Off-Peak session. config serves both as the exposure gate (enabled && Selection View non-empty ->
   * session create/resume sends offPeakToolEnabled) and as default resolution (model = last item of the whitelist /
   * thoughtLevel = the highest tier); service is called by the offPeak/create and offPeak/list protocol handlers.
   * If either is absent the whole thing is off (a pure CLI / desktop-attached-remote assembly does not pass them).
   */
  resolveOffPeakClientConfig?: () => Promise<OffPeakClientConfig | undefined>;
  /**
   * Dynamic workflow gray-release snapshot. The Host is the sole arbiter:
   * the result is both sent to the CLI as a workspace-level fact, and decides whether session create/resume/v4 carry
   * dynamicWorkflowEnabled. Not passed by default (pure CLI assembly) = always off, consistent with the CLI default.
   */
  resolveDynamicWorkflowClientConfig?: () => Promise<DynamicWorkflowClientConfig | undefined>;
  /**
   * The read point of the user's choice (launch.md 'The user's choice'): injected by the Host that owns settings authority, and reads
   * the settings file on every use. A desktop-attached remote Host does not inject it and uses the value pushed from desktop instead (syncDynamicWorkflowUserMode).
   */
  resolveDynamicWorkflowUserMode?: () => Promise<DynamicWorkflowMode | undefined>;
  /** After the user's choice is synced, it is handed to the assembly layer to forward (the Desktop Host pushes it to the remote Host of this window); the value comes from local settings. */
  forwardDynamicWorkflowUserMode?: (mode: DynamicWorkflowMode | undefined) => void;
  resolveOffPeakTaskService?: () =>
    | Pick<IOffPeakTaskService, "createTask" | "list" | "getCodingPlanSupport">
    | undefined;
  /**
   * browser-use execution bridge: forwards the agent's interaction/browserExecute reverse request to main
   * (WebContentsView + CDP). Injected at desktop host assembly; when absent (pure CLI / remote control with no main)
   * browser commands return backend_unavailable, without affecting other features.
   */
  browserControlExecutor?: BrowserAmbientContextExecutor;
  /** App tools are assembled only on a trusted Host; the handler does not accept permissions self-reported by the model. */
  resolveAppControlService?: () => AppControlService | undefined;
  appControlSourceServerId?: string;
  channelReplyExecutor?: (request: ChannelReplyHostRequest) => Promise<ChannelReplyResult>;
  topicResourceExecutor?: (
    request: SparkTopicResourceReadParams &
      SparkAgentWorkspaceTarget & { trace?: ZCodeProtocolTrace },
    signal: AbortSignal,
  ) => Promise<SparkPromptAttachment>;
  topicResourceValidator?: (
    request: SparkTopicResourceReadParams &
      SparkAgentWorkspaceTarget & { trace?: ZCodeProtocolTrace },
    signal: AbortSignal,
  ) => Promise<void>;
  /**
   * Official Server MCP identity header resolver. The Agent process does not hold identity authority,
   * and asks the host for this request's identity headers through interaction/requestOfficialMcpAuthHeaders.
   *
   * When absent, the request always returns official_auth_unavailable, never degrading to an anonymous request --
   * for example the scenario of a standalone CLI that has no host auth port.
   */
  officialMcpAuthHeadersResolver?: {
    resolveHeaders(request: {
      /** plugin-command is resolved as 'plan optional': with no plan it returns only the Spark login identity. */
      consumer: OfficialAuthConsumerKind;
      mcpKey: string;
      pluginId: string;
      targetOrigin: string;
      workspace: { workspaceIdentity?: string; workspaceKey: string; workspacePath: string };
    }): Promise<
      | { ok: true; headers: Record<string, string> }
      | { ok: false; reason: "official_auth_unavailable" | "official_auth_plan_required" }
    >;
  };
  /**
   * Official MCP trusted Origin validator. **The host is the identity authority boundary**, so
   * the targetOrigin validation must be performed here and cannot rely only on the agent adapter's fetch wrapper -- that would be letting
   * the party under review act as its own reviewer. In the desktop-attached remote scenario the agent runs remotely while the host holds the local user identity.
   *
   * This check constrains the target origin of credential requests and does not provide per-plugin permission control.
   * HTTP auth is injected by the host fetch wrapper, while stdio auth hands credentials to the plugin process; the latter
   * must be managed as trusted executable code. The server must still verify the identity, permissions and quota of every call.
   *
   * When absent, always reject (fail closed), and do not degrade into 'sending credentials after only a schema check'.
   */
  officialMcpTrustedOrigins?: {
    isTrusted(input: { pluginId: string; mcpKey: string; origin: string }): Promise<{
      detail?: string;
      trusted: boolean;
    }>;
  };
  /** A connected built-in CLI reuses the host's encryption/decryption and does not directly access the desktop system keychain. */
  credentialCipherProvider?: CredentialCipher;
  /** Injected by the desktop-local Host; consumes only validated, deduplicated live session events. */
  cuaOperationStateReporter?: CuaOperationStateReporter;
  onCuaPipSessionLifecycle?: (
    workspace: CuaOperationWorkspaceTarget,
    event: Exclude<PipSessionEvent, { kind: "focus-changed" }>,
  ) => void;
}

function toProtocolAutomation(automation: SparkAutomation) {
  return {
    automationId: automation.automationId,
    title: automation.title,
    cronExpr: automation.cronExpr,
    prompt: automation.prompt,
    modelSelection: automation.modelSelection,
    mode: automation.mode,
    targetTaskId: automation.targetTaskId,
    enabled: automation.enabled,
    lifecycleStatus: automation.lifecycleStatus,
    nextRunAt: automation.nextRunAt,
    lastRunAt: automation.lastRunAt,
    runCount: automation.runCount,
    recurring: automation.recurring,
    maxRuns: automation.maxRuns,
    // Pass through the authoritative scheduleRule; the session card must read this field to show the real interval that cron cannot express
    // (such as every 50 hours, every 40 days), otherwise only a wrong display like 'minute 00 of every hour' could be inferred from the compat cronExpr.
    scheduleRule: automation.scheduleRule,
  };
}

export function toProtocolOffPeakTaskSnapshot(task: {
  offPeakTaskId: string;
  title: string;
  status: "queued" | "paused" | "running" | "completed" | "failed" | "cancelled";
  queuePosition?: number;
  sessionId?: string;
  createdAt: number;
}) {
  // Minimal protocol surface: does not expose serverTicketId / providerName / workspace details.
  return {
    offPeakTaskId: task.offPeakTaskId,
    title: task.title,
    status: task.status,
    ...(typeof task.queuePosition === "number" && task.queuePosition > 0
      ? { queuePosition: task.queuePosition }
      : {}),
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    createdAt: task.createdAt,
  };
}

export const OFF_PEAK_INTERNAL_ERROR_CODE = "offpeak_internal_error";
export const OFF_PEAK_INTERNAL_ERROR_MESSAGE = "Internal off-peak service error";

/**
 * The fallback catch of offPeak/create and offPeak/list must not return cross-layer exception text (SQLite/file paths/
 * upstream response fragments) as is to the protocol -- it would enter the CLI log and model-visible errors. The raw error goes only to the server log,
 * and outward a fixed stable error code + generic wording is used; business failure classification still goes through respond({ok:false}) and does not pass here.
 */
async function respondOffPeakInternalError(
  client: Pick<ZCodeProtocolClient, "respondError">,
  request: { id: ZCodeProtocolRequestId; method: string },
  workspace: SparkAgentWorkspaceTarget,
  error: unknown,
): Promise<void> {
  logger.warn(undefined, "Off-peak protocol request handling failed", {
    method: request.method,
    workspaceKey: resolveWorkspaceKey(workspace),
    errorName: error instanceof Error ? error.name : typeof error,
    message: error instanceof Error ? error.message : String(error),
  });
  await client.respondError(request.id, {
    code: -32603,
    message: OFF_PEAK_INTERNAL_ERROR_MESSAGE,
    data: { errorCode: OFF_PEAK_INTERNAL_ERROR_CODE },
  });
}

/** D49-8/SG-02: only a gray release that is effectively on with a non-empty whitelist counts as 'creatable'; everything else is treated as off (empty array). */
export function resolveOffPeakAllowedModels(
  grayConfig: OffPeakClientConfig | undefined,
  providerId?: string,
): readonly string[] {
  if (grayConfig?.enabled !== true) return [];
  return grayConfig.modelSelectionView.providers
    .filter((provider) => providerId === undefined || provider.providerId === providerId)
    .flatMap((provider) => provider.models.map((model) => model.modelId));
}

/**
 * model resolution: omitted -> last item of the whitelist (last in server order = roughly newest and strongest); explicit -> trim + case-insensitive match,
 * a hit returns the whitelist's original spelling, a miss returns null (the caller replies model_not_allowed).
 */
export function resolveOffPeakCreateModel(
  allowedModels: readonly string[],
  requested: string | undefined,
): string | null {
  const wanted = requested?.trim();
  if (!wanted) return allowedModels[allowedModels.length - 1] ?? null;
  const lower = wanted.toLowerCase();
  return allowedModels.find((model) => model.trim().toLowerCase() === lower) ?? null;
}

/**
 * New tool tasks reuse the public highest-tier completion; the old metadata/model special-casing would deviate from the semantic order of values.
 * An explicit tier is left to createTask's existing validation, and is not changed unilaterally at the entry.
 */
export function resolveOffPeakToolSelection(
  view: ModelSelectionView,
  providerId: string,
  modelId: string,
  thoughtLevel?: string,
): ModelSelection | undefined {
  const selection = completeNewModelSelection(view, { providerId, modelId });
  if (!selection) return undefined;
  return thoughtLevel === undefined
    ? selection
    : { ...selection, options: { reasoningLevel: thoughtLevel } };
}
function isHostWorktreeCommand(params: SparkAgentConversationCommandParams): boolean {
  return (params as { [HOST_WORKTREE_COMMAND]?: unknown })[HOST_WORKTREE_COMMAND] === true;
}

function assertNoHostOnlyWorktreeFields(envelope: CommandEnvelope): void {
  const payload = (envelope.payload ?? {}) as Record<string, unknown>;
  const forbidden =
    envelope.type === "createSession"
      ? payload.cwd !== undefined || payload.worktreeCreation !== undefined
      : envelope.type === "forkAssistant" && payload.targetCwd !== undefined;
  if (forbidden) throw new Error("worktree.host-only-field");
}

export function createSparkAgentService(
  options?: CreateSparkAgentServiceOptions,
): ISparkAgentService & { disposeAllAndWait(): Promise<void> } {
  const processManager = new SparkAgentProcessManager(options);
  // The Windows indicator and the macOS producer lifecycle client share validated, deduplicated sideband facts.
  const cuaOperationTurnTracker =
    options?.cuaOperationStateReporter || options?.onCuaPipSessionLifecycle
      ? createCuaOperationTurnTracker({
          ...(options?.cuaOperationStateReporter
            ? { reporter: options.cuaOperationStateReporter }
            : {}),
          ...(options?.onCuaPipSessionLifecycle
            ? { onPipSessionLifecycle: options.onCuaPipSessionLifecycle }
            : {}),
          logger: {
            debug: (message) => cuaOperationLogger.debug(undefined, message),
            info: (message) => cuaOperationLogger.info(undefined, message),
            warn: (message) => cuaOperationLogger.warn(undefined, message),
          },
        })
      : undefined;
  // AutomationRepo also holds a tasks-index.sqlite connection, and disposeAll must close it together (see the disposeAll comment below)
  const automationRepo = new AutomationRepo();
  const automationService = new AutomationService(automationRepo, options?.prepareProjectExecution);
  const automationTaskIndexRepo = new TaskIndexRepo();
  const pluginProcessManager = new SparkAgentProcessManager({
    commandResolver: options?.commandResolver,
    presentationSurface: options?.presentationSurface,
    requestTimeoutMs: options?.requestTimeoutMs,
    resolveSpawnEnv: options?.resolveSpawnEnv,
    waitForSpawnAdmission: options?.waitForSpawnAdmission,
  });
  // The independent process was removed by mistake during a merge: the slow handshake of mcp/list blocks the serial stdio queue and in turn stalls plugin uninstall.
  // A dedicated recovery control-plane process and idle reclaim; the workspace path is shared, but not the request queue or watchdog.
  const mcpStatusProcessManager = new SparkAgentProcessManager({
    commandResolver: options?.commandResolver,
    presentationSurface: options?.presentationSurface,
    processLifecycleReporter: options?.processLifecycleReporter,
    requestTimeoutMs: options?.requestTimeoutMs,
    resolveSpawnEnv: options?.resolveSpawnEnv,
    waitForSpawnAdmission: options?.waitForSpawnAdmission,
    lane: "mcp-status",
    idleTimeoutMs: options?.mcpStatusIdleTimeoutMs ?? MCP_STATUS_LANE_IDLE_TIMEOUT_MS,
  });
  const sessionEmitters = new Map<string, Emitter<SparkAgentServiceEvent>>();
  /**
   * The (pluginId, mcpKey, workspaceKey) triples that already have the 'first grant of official identity headers' audit log recorded.
   *
   * Reason for existing: the success path cannot log only at debug -- the lowest level of a production build is Info, and afterwards we could not answer
   * 'which plugin took the credentials'. But every initialize / tools\_list / tools\_call triggers a grant,
   * and logging everything at info would be message-volume log bloat. Compromise: each triple logs one info only at its first grant within this process,
   * and goes to debug afterwards. The audit trail reaches the granularity of 'which plugin, which workspace, when it first took it'.
   */
  const officialMcpIssuanceAudit = createOfficialMcpIssuanceAudit();
  const providerRuntimeHeadersWorkspaceEmitters = new Map<
    string,
    Emitter<SparkAgentProviderRuntimeHeadersRequest>
  >();
  const providerRuntimeHeadersCancelledEmitters = new Map<
    string,
    Emitter<SparkProviderRuntimeHeadersCancelled>
  >();
  function cancelProviderRuntimeHeaders(
    key: string,
    pending: PendingProviderRuntimeHeadersRequest,
  ): void {
    pendingProviderRuntimeHeaders.delete(key);
    const { requestId, sessionId, workspace } = pending.request;
    // Delete first and then deliver, to ensure a late subscriber does not restart the validation of an already cancelled request.
    providerRuntimeHeadersCancelledEmitters
      .get(resolveWorkspaceKey(workspace))
      ?.fire({ requestId, sessionId, workspace });
    logger.info(undefined, "The request check was canceled", {
      requestId,
      sessionId,
      workspaceKey: resolveWorkspaceKey(workspace),
    });
  }
  const sessionRuntimePreferencesRequestEmitter =
    new Emitter<SparkAgentSessionRuntimePreferencesRequest>();
  const processResourceSampleEmitter = new Emitter<AgentLaneResourceSample>();
  const pluginStartupDegradedEmitter = new Emitter<{
    workspaceKey: string;
    client: ZCodeProtocolClient;
  }>();
  const toolExecResourceEmitter = new Emitter<SparkToolExecResource>();
  const mcpResourceSamplesEmitter = new Emitter<SparkMcpResourceSample[]>();
  const mcpTelemetryEmitter = new Emitter<SparkMcpTelemetryEvent>();
  const pluginOperationProgressEmitters = new Map<
    string,
    Emitter<SparkPluginOperationProgressNotification>
  >();
  // v4 conversation frame fan-out: a workspace-level emitter, and the renderer side routes by topic itself.
  const sessionLifecycleEmitter = new Emitter<{
    workspaceKey: string;
    snapshot: SessionLifecycleSnapshot;
  }>();
  const conversationFrameEmitters = new Map<string, Emitter<ConversationTopicWireCandidate>>();
  const localTtftFactsEmitter = new Emitter<{ workspaceKey: string; facts: LocalTtftFacts }>();
  const conversationTelemetryFactEmitters = new Map<string, Emitter<ConversationTelemetryInput>>();
  const contextComposition = createContextCompositionClient({
    onModelRequestMetrics: (workspace, fact) => {
      if (!collectRemoteConversationFact(workspace, fact))
        getConversationTelemetryFactEmitter(workspace).fire(fact);
    },
    getExistingClient: (target) => getReadOnlyClient(target, "existing-only"),
    isRuntimeUnavailableError: (error) =>
      error instanceof Error &&
      "code" in error &&
      error.code === SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE,
    resolveWorkspaceKey,
    logger,
  });
  // Plugin host queries: user-level settings go to the plugin management plane process; `@` candidates go to the workspace CLI that holds the session (existing-only).
  const pluginHostQueries = createPluginHostQueriesClient({
    getPluginManagementClient: () => getPluginManagementClient(),
    getExistingClient: (target) => getReadOnlyClient(target, "existing-only"),
  });
  const remoteConversationTelemetryEmitter = new Emitter<RemoteConversationTelemetryEvent>();
  const remoteConversationTelemetry = new Map<string, RemoteConversationTelemetry>();
  function collectRemoteConversationFact(
    workspace: SparkAgentWorkspaceTarget,
    fact: ConversationTelemetryInput,
  ): boolean {
    const key = resolveWorkspaceKey(workspace);
    let collector = remoteConversationTelemetry.get(key);
    if (!collector) {
      collector = new RemoteConversationTelemetry({
        workspaceScopeKey: `${v4ConnectionId}\0${key}`,
        workspaceTelemetryDetail: resolveWorkspaceTelemetryDetail(workspace),
        report: async (event) =>
          remoteConversationTelemetryEmitter.fire(
            remoteConversationTelemetryEventSchema.parse(event),
          ),
      });
      remoteConversationTelemetry.set(key, collector);
    }
    return collector.acceptFact(fact);
  }

  const offPeakLifecycleEmitters = new Map<string, Emitter<OffPeakLifecycleNotification>>();
  const pluginUiToolResultEmitter = new Emitter<
    PluginUiToolResultNotification & SparkAgentWorkspaceTarget
  >();
  const cuaPermissionObservationEmitter = new Emitter<SparkAgentCuaPermissionObservation>();
  // sessions-index frame fan-out: the same conversationFrame notification as conversation, split by topic prefix to this emitter.
  const sessionsIndexFrameEmitters = new Map<string, Emitter<SessionsIndexTopicWireCandidate>>();
  // workspace-config frame fan-out: config catalog liveness (consumed by the task-index syncer), the same notification split by prefix.
  const workspaceConfigFrameEmitters = new Map<
    string,
    Emitter<WorkspaceConfigTopicWireCandidate>
  >();
  // v4 subscription replacement is judged by (connectionId, topic); each host process serves one
  // renderer window, and a stable connectionId lets a resubscribe naturally replace the old subscription.
  const v4ConnectionId = `host-${randomUUID()}`;
  interface V4SubscriptionRoute {
    workspaceKey: string;
    topic: string;
    subscriptionId: string;
    connectionId: string;
  }
  const v4SubscriptionRoutes = new Map<string, V4SubscriptionRoute>();
  const v4RouteKeyByOwnership = new Map<string, string>();
  const v4RouteRuntimeRestartDisposable = processManager.onRuntimeRestarted(({ workspaceKey }) => {
    clearV4SubscriptionRoutes(workspaceKey);
    cuaOperationTurnTracker?.clearWorkspaceKey(workspaceKey);
  });
  const sessionEventSequenceStates = new Map<string, SessionEventSequenceState>();
  const wiredClients = new WeakSet<ZCodeProtocolClient>();
  const clientWorkspaces = new WeakMap<
    ZCodeProtocolClient,
    Map<string, SparkAgentWorkspaceTarget>
  >();
  const clientSessions = new WeakMap<ZCodeProtocolClient, Map<string, string>>();

  function rememberClientTarget(
    client: ZCodeProtocolClient,
    target: SparkAgentWorkspaceTarget,
    sessionId?: string,
  ): void {
    let workspaces = clientWorkspaces.get(client);
    if (!workspaces) clientWorkspaces.set(client, (workspaces = new Map()));
    const key = resolveWorkspaceKey(target);
    // Run ownership stores only the address, so a long-lived shared connection does not retain the first-send envelope and the full message content.
    workspaces.set(key, {
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      ...(target.remoteSessionId ? { remoteSessionId: target.remoteSessionId } : {}),
    });
    const request = target as SparkAgentWorkspaceTarget & {
      sessionId?: string;
      envelope?: { sessionId?: string | null };
    };
    const id = sessionId ?? request.sessionId ?? request.envelope?.sessionId;
    if (!id) return;
    let sessions = clientSessions.get(client);
    if (!sessions) clientSessions.set(client, (sessions = new Map()));
    const previous = sessions.get(id);
    if (previous && previous !== key)
      throw new Error("Session workspace does not match its runtime owner");
    sessions.set(id, key);
  }

  function routeClientMessage(
    client: ZCodeProtocolClient,
    value: unknown,
  ): SparkAgentWorkspaceTarget | undefined {
    const workspaces = clientWorkspaces.get(client);
    if (!workspaces) return undefined;
    const data = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    let key: string | undefined;
    if (data.workspace && typeof data.workspace === "object") {
      const ref = data.workspace as {
        workspaceKey?: unknown;
        workspacePath?: unknown;
        workspaceIdentity?: unknown;
      };
      // Bug root cause: in a worktree task's ref, workspacePath is the session cwd (the worktree), and workspaceKey is the
      // owning workspace (the project, docs/git/worktree.md section 1.1). Recomputing by identity || path would yield the
      // worktree path, and wrongly reject the project CLI's reverse request as 'not belonging to this CLI'. The workspaceKey carried by the ref is the only identity.
      if (typeof ref.workspaceKey === "string" && ref.workspaceKey.trim()) key = ref.workspaceKey;
      else if (typeof ref.workspacePath === "string")
        key =
          (typeof ref.workspaceIdentity === "string" && ref.workspaceIdentity.trim()) ||
          ref.workspacePath;
    }
    if (!key && typeof data.workspacePath === "string") {
      key =
        (typeof data.workspaceIdentity === "string" && data.workspaceIdentity.trim()) ||
        data.workspacePath;
    }
    if (typeof data.topic === "string")
      key ??=
        parseSessionsIndexTopic(data.topic) ?? parseWorkspaceConfigTopic(data.topic) ?? undefined;
    const sessionId =
      typeof data.sessionId === "string"
        ? data.sessionId
        : typeof data.taskId === "string"
          ? data.taskId
          : typeof data.targetTaskId === "string"
            ? data.targetTaskId
            : typeof data.boundSessionId === "string"
              ? data.boundSessionId
              : typeof data.topic === "string"
                ? (parseConversationTopic(data.topic) ?? undefined)
                : undefined;
    const sessionWorkspaceKey = sessionId ? clientSessions.get(client)?.get(sessionId) : undefined;
    if (key && sessionWorkspaceKey && key !== sessionWorkspaceKey) return undefined;
    key ??= sessionWorkspaceKey;
    if (!key && typeof data.directorySessionId === "string")
      key = clientSessions.get(client)?.get(data.directorySessionId);
    // A single workspace is compatible with an old CLI; when a shared connection has clear ownership but it cannot be resolved, borrowing the first connection's directory is forbidden.
    if (!key && workspaces.size === 1) key = workspaces.keys().next().value;
    if (!key) return undefined;
    const target = workspaces.get(key);
    if (!target) return undefined;
    const current = activeClientsByWorkspaceKey.get(key);
    if (current && current.client !== client) return undefined;
    const workspace = current?.workspace ?? target;
    if (sessionId) rememberClientTarget(client, workspace, sessionId);
    return workspace;
  }

  const clientDisposables = new WeakMap<ZCodeProtocolClient, IDisposable[]>();
  const pendingPermissions = new Map<string, PendingPermissionRequest>();
  const pendingUserInputs = new Map<string, PendingPermissionRequest>();
  // Memory diagnostic counters: read only the size of each per-session mirror table.
  const memoryDiagnostics = registerMemoryDiagnosticsProvider("agent", () => ({
    sessionEmitters: sessionEmitters.size,
    seqStates: sessionEventSequenceStates.size,
    pendingPermissions: pendingPermissions.size,
    pendingUserInputs: pendingUserInputs.size,
  }));
  const pendingProviderRuntimeHeaders = new Map<string, PendingProviderRuntimeHeadersRequest>();
  const pendingSessionRuntimePreferences = new Map<
    string,
    PendingSessionRuntimePreferencesRequest
  >();
  const activeClientsByWorkspaceKey = new Map<string, ActiveWorkspaceClient>();
  const interactionPreferenceSyncByClient = new WeakMap<ZCodeProtocolClient, Promise<void>>();
  let latestAppRuntimePreferences: SparkAgentAppRuntimePreferences | undefined;
  /** A single in-process read 'provided' by the server; see the comment of resolveDynamicWorkflowGate. */
  let dynamicWorkflowOffer: Promise<DynamicWorkflowClientConfig | undefined> | undefined;
  /** The user's choice pushed from desktop; used only when there is no local settings authority (resolveDynamicWorkflowUserMode not injected). */
  let pushedDynamicWorkflowUserMode: DynamicWorkflowMode | undefined;
  /** The policy sync chain of each physical CLI: a step queued later reads the effective mode and sends only after the previous step lands. */
  const dynamicWorkflowPolicySyncByClient = new WeakMap<ZCodeProtocolClient, Promise<void>>();
  const waitingWorkspaceStartups = new Map<string, WaitingWorkspaceStartup>();
  /** CLI connections that declare worktreeCwd in runtime/capabilities (docs/git/worktree.md section 9.3). */
  const worktreeCwdClients = new WeakSet<ZCodeProtocolClient>();
  /**
   * CLI connections that declare extensionInputSource in runtime/capabilities
   * （apps/spark-cli/docs/design/v2/conversation-input-source.md §7）。
   */
  const extensionInputSourceClients = new WeakSet<ZCodeProtocolClient>();
  /** CLI connections that declare conversationQuoteComment in runtime/capabilities (selection annotation). */
  const conversationQuoteCommentClients = new WeakSet<ZCodeProtocolClient>();
  function cancelWaitingWorkspaceStartup(workspaceKey: string): void {
    const waiting = waitingWorkspaceStartups.get(workspaceKey);
    if (waiting) {
      waiting.cancelled = true;
      waitingWorkspaceStartups.delete(workspaceKey);
    }
  }
  function cancelAllWaitingWorkspaceStartups(): void {
    for (const waiting of waitingWorkspaceStartups.values()) {
      waiting.cancelled = true;
    }
    waitingWorkspaceStartups.clear();
  }
  const accountConfigSyncByClient = new WeakMap<ZCodeProtocolClient, Promise<void>>();
  // This cache only deduplicates account snapshots already delivered, and does not mean the Worker's Registry has applied that version.
  const accountConfigReceivedRevisionByClient = new WeakMap<ZCodeProtocolClient, string>();
  const sessionTraceIdBySessionKey = new Map<string, TraceId>();
  const accountRequestAuthService = options?.accountRequestAuthService;
  const accountProviderConfigSource = options?.accountProviderConfigSource;
  const modelSelectionReadinessSource = options?.modelSelectionReadinessSource;
  const sessionRuntimePreferencesAuthority = options?.sessionRuntimePreferencesAuthority ?? "local";
  const resolveSessionRuntimePreferences = options?.resolveSessionRuntimePreferences;

  function invalidateWorkspaceClient(workspaceKey: string, client: ZCodeProtocolClient): void {
    for (const [key, pending] of pendingPermissions) {
      if (pending.client === client) {
        pendingPermissions.delete(key);
      }
    }
    for (const [key, pending] of pendingUserInputs) {
      if (pending.client === client) {
        pendingUserInputs.delete(key);
      }
    }
    for (const [key, pending] of pendingProviderRuntimeHeaders) {
      if (pending.client === client) {
        cancelProviderRuntimeHeaders(key, pending);
      }
    }
    for (const [key, pending] of pendingSessionRuntimePreferences) {
      if (pending.client === client) {
        clearTimeout(pending.timeout);
        pendingSessionRuntimePreferences.delete(key);
      }
    }
    for (const disposable of clientDisposables.get(client) ?? []) {
      disposable.dispose();
    }
    clientDisposables.delete(client);

    const active = activeClientsByWorkspaceKey.get(workspaceKey);
    if (active?.client !== client) {
      // A Runtime lifecycle event may interleave with the next generation's startup; the late cleanup of an old client may release only
      // its own binding, and must never delete the new client and new runtime state already registered for the same workspace.
      return;
    }
    activeClientsByWorkspaceKey.delete(workspaceKey);
    // Interaction preference is CLI in-process memory state; after a runtime generation change, even if the app revision
    // has not changed it must be re-synced, and the old client's completion Promise cannot be reused.
  }

  const runtimeLifecycleDisposable = processManager.onRuntimeLifecycle((event) => {
    if (event.state !== "unavailable") return;
    // On a protocol close, process crash or request timeout, the runtime may no longer send turn-failed/
    // session-closed, and may not be able to start the next-generation runtime successfully either. The CUA tracker must be cleared at the authoritative
    // lifecycle boundary of unavailable, otherwise the Windows top banner and the Helper recovery gate would remain forever.
    cuaOperationTurnTracker?.clearWorkspaceKey(event.workspaceKey);
    const active = activeClientsByWorkspaceKey.get(event.workspaceKey);
    if (!active) return;
    // The Process manager publishes unavailable only for the current available runtime; here the current
    // active client is bound as a second layer of identity guard, so a late reclaim of an old runtime does not hurt the post-generation-change result.
    invalidateWorkspaceClient(event.workspaceKey, active.client);
  });

  async function resolveAccountRequestAuth(
    request: SparkProviderRuntimeHeadersRequestParams,
  ): Promise<AccountRequestAuthMaterial | undefined> {
    if (!request.accountAccess || !accountRequestAuthService) {
      return undefined;
    }
    return accountRequestAuthService.resolveCurrent({
      providerId: request.providerId,
      modelId: request.modelSelection.modelId,
      accountAccess: request.accountAccess,
      expectedAccountScope: request.expectedAccountScope,
      rejectedProjectTokenFingerprint: request.rejectedProjectTokenFingerprint,
      reason: request.reason,
    });
  }

  async function respondAccountRequestAuthWithoutInteraction(params: {
    key: string;
    pending: PendingProviderRuntimeHeadersRequest;
  }): Promise<void> {
    params.pending.responding = true;
    try {
      const requestAuth = await resolveAccountRequestAuth(params.pending.request);
      // Account resolution is asynchronous IO; after cancellation/process exit, late material must not be sent to a revoked request.
      if (pendingProviderRuntimeHeaders.get(params.key) !== params.pending) return;
      if (!requestAuth) {
        throw new Error("Account request auth resolver returned no material");
      }
      await params.pending.client.respond(params.pending.protocolRequestId, {
        headersApplied: true,
        requestAuth,
      });
      logger.info(undefined, "The Spark provider runtime headers were applied", {
        modelId: params.pending.request.modelSelection.modelId,
        providerId: params.pending.request.providerId,
        requestId: params.pending.request.requestId,
        sessionId: params.pending.request.sessionId,
        workspaceKey: resolveWorkspaceKey(params.pending.request.workspace),
      });
    } catch (error) {
      if (pendingProviderRuntimeHeaders.get(params.key) !== params.pending) return;
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.warn(undefined, "Failed to apply the Spark provider runtime headers", {
        modelId: params.pending.request.modelSelection.modelId,
        providerId: params.pending.request.providerId,
        requestId: params.pending.request.requestId,
        sessionId: params.pending.request.sessionId,
        error: errorMessage,
        workspaceKey: resolveWorkspaceKey(params.pending.request.workspace),
      });
      // Bug cause (ZCT-2122890271808978944 etc.): when a cold-cache certificate exchange met network loss/timeout, it used to return, like other failures,
      // headersApplied:false, the Agent treated it as non-retryable, and the whole round ended before the first model attempt. The exchange client throws only fixed codes
      // (see ProjectAccessTokenClient), and here only these two transport fault codes switch to structured RPC error codes,
      // handed to the Agent's network_error budget; other failure codes and response shapes stay unchanged.
      if (isProjectTokenTransportFailureCode(errorMessage)) {
        await params.pending.client.respondError(params.pending.protocolRequestId, {
          code: SPARK_PROVIDER_PROJECT_TOKEN_NETWORK_ERROR,
          message: errorMessage,
        });
        return;
      }
      await params.pending.client.respond(params.pending.protocolRequestId, {
        headersApplied: false,
        errorMessage,
      });
    } finally {
      if (pendingProviderRuntimeHeaders.get(params.key) === params.pending) {
        pendingProviderRuntimeHeaders.delete(params.key);
      }
    }
  }

  async function routeProviderRuntimeHeadersRequest(
    key: string,
    pending: PendingProviderRuntimeHeadersRequest,
    workspace: SparkAgentWorkspaceTarget,
  ): Promise<void> {
    let configFailureCode:
      | (typeof sparkProviderRuntimeHeadersErrorCode)[keyof typeof sparkProviderRuntimeHeadersErrorCode]
      | undefined;
    try {
      const access = pending.request.accountAccess;
      if (requiresRequestVerification(access)) {
        let config: RequestVerificationConfig | null;
        try {
          config = (await options?.readRequestVerificationConfig?.()) ?? null;
        } catch (error) {
          // Root cause: the underlying fetch/remote error body must not enter the errorMessage visible to the Agent and the UI.
          // Stable wording lets the Agent still tell 'read failure' from 'credential missing', and the raw exception goes only into the Host log along with cause.
          configFailureCode = isTemporaryVerificationConfigFailure(error)
            ? sparkProviderRuntimeHeadersErrorCode.configNetwork
            : sparkProviderRuntimeHeadersErrorCode.configInvalid;
          throw new Error(
            configFailureCode === sparkProviderRuntimeHeadersErrorCode.configNetwork
              ? "Request verification configuration read failed"
              : "Request verification configuration is invalid",
            { cause: error },
          );
        }
        if (pendingProviderRuntimeHeaders.get(key) !== pending) return;
        if (!config) {
          configFailureCode = sparkProviderRuntimeHeadersErrorCode.configInvalid;
          throw new Error("Request verification configuration is invalid");
        }
        // Root cause: the off switch used to be judged by the Renderer, and a background UI delay could also exhaust the auth RPC time limit.
        // The Host binds the same snapshot before deciding whether to deliver; when skipped it reuses account auth directly, without waiting for the UI.
        pending.request = { ...pending.request, requestVerificationConfig: config };
      }
      if (
        accountRequestAuthService &&
        access &&
        !requiresRequestVerification(access, pending.request.requestVerificationConfig)
      ) {
        await respondAccountRequestAuthWithoutInteraction({ key, pending });
        return;
      }
      if (!requestVerificationInteractionAvailable)
        throw new Error("Provider request auth is unavailable");
      // Open re-delivery only after the decision is complete; a late subscriber during config IO cannot start UI verification ahead of it.
      pending.interactionRequired = true;
      emitSessionEvent(workspace, pending.request.sessionId, {
        type: "providerRuntimeHeaders.request",
        request: pending.request,
      });
      // A session listener may reply or cancel synchronously, so a revoked request must not be delivered to the workspace again.
      if (pendingProviderRuntimeHeaders.get(key) !== pending || pending.responding) return;
      providerRuntimeHeadersWorkspaceEmitters
        .get(resolveWorkspaceKey(workspace))
        ?.fire(pending.request);
    } catch (error) {
      if (pendingProviderRuntimeHeaders.get(key) !== pending) return;
      pendingProviderRuntimeHeaders.delete(key);
      const errorMessage = error instanceof Error ? error.message : String(error);
      // The original text of a config read exception comes from the underlying HTTP layer and may carry a URL, query, token or response body;
      // logs are written to disk and collected, so only safely classifiable fields are kept, and the user-visible errorMessage uses stable wording.
      const cause = error instanceof Error ? error.cause : undefined;
      const loggedError =
        cause === undefined ? errorMessage : describeVerificationConfigError(cause);
      logger.warn(undefined, "Failed to apply the Spark provider runtime headers", {
        modelId: pending.request.modelSelection.modelId,
        providerId: pending.request.providerId,
        requestId: pending.request.requestId,
        sessionId: pending.request.sessionId,
        error: loggedError,
        workspaceKey: resolveWorkspaceKey(pending.request.workspace),
      });
      if (configFailureCode === sparkProviderRuntimeHeadersErrorCode.configNetwork) {
        await pending.client.respondError(pending.protocolRequestId, {
          code: SPARK_PROVIDER_CONFIG_NETWORK_ERROR,
          message: errorMessage,
        });
        return;
      }
      await pending.client.respond(pending.protocolRequestId, {
        headersApplied: false,
        errorMessage,
      });
    }
  }

  function takePendingSessionRuntimePreferences(
    requestId: string,
  ): PendingSessionRuntimePreferencesRequest | undefined {
    const pending = pendingSessionRuntimePreferences.get(requestId);
    if (!pending) {
      return undefined;
    }
    pendingSessionRuntimePreferences.delete(requestId);
    clearTimeout(pending.timeout);
    return pending;
  }

  function expireSessionRuntimePreferencesRequest(requestId: string): void {
    const pending = takePendingSessionRuntimePreferences(requestId);
    if (!pending) {
      return;
    }
    // When the remote Host transport is still alive but the settings responder does not return, the old pending
    // has no termination condition and would block the Session lifecycle. A timeout ends only this request, with no retry or degradation.
    logger.warn(undefined, "The runtime preference request timed out waiting for the Host response", {
      event: "zcode_agent.runtime_preferences.host_response_timeout",
      module: "services.zcode_agent",
      requestId,
      scope: pending.request.scope,
      sessionId: pending.request.sessionId,
      timeoutMs: SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
      workspaceKey: pending.workspaceKey,
    });
    void pending.client
      .respondError(pending.protocolRequestId, {
        code: -32022,
        message: "Session runtime preferences request timed out",
        data: {
          timeoutMs: SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
        },
      })
      .catch((error: unknown) => {
        logger.debug(undefined, "Failed to send the runtime preference timeout response", {
          error: error instanceof Error ? error.message : String(error),
          requestId,
          scope: pending.request.scope,
          sessionId: pending.request.sessionId,
        });
      });
  }

  let modelSelectionSubscription = modelSelectionReadinessSource?.onDidChange?.((view) => {
    void handleProviderReadinessChanged({
      reason: "model_selection_changed",
      snapshot: createProviderReadinessSnapshotFromSelectionView(view),
    }).catch((error) => {
      logger.warn(undefined, "The model selection readiness hot sync failed", {
        message: error instanceof Error ? error.message : String(error),
      });
    });
  });
  let accountProviderConfigUnsubscribe = accountProviderConfigSource?.onDidChange((reason) => {
    void handleAccountProviderConfigChanged(reason).catch((error) => {
      logger.warn(undefined, "The account provider config hot sync failed", {
        message: error instanceof Error ? error.message : String(error),
        reason,
      });
    });
  });

  async function syncAccountProviderConfigToClient(params: {
    client: ZCodeProtocolClient;
    reason: string;
    refreshRegistry?: boolean;
  }): Promise<void> {
    if (!accountProviderConfigSource) return;
    const previous = accountConfigSyncByClient.get(params.client) ?? Promise.resolve();
    const current = previous
      .catch(() => {
        // A previous failure must not block a later, newer Account Config; the current call tries again.
      })
      .then(async () => {
        // An asynchronous read before queueing may return late, ordering an old result after a new one. Reading and delivery
        // share the existing Client serial queue; no new send barrier is added, and no guess is made about time order from the content revision.
        const snapshot = await accountProviderConfigSource.read();
        if (accountConfigReceivedRevisionByClient.get(params.client) !== snapshot.revision) {
          const result = await params.client.request(
            zcodeProtocolMethods.providerUpdateAccountConfig,
            {
              revision: snapshot.revision,
              basedOnSparkBuiltinRevision: snapshot.basedOnSparkBuiltinRevision,
              // Account is a runtime fact envelope, not a collection of on-disk Provider rules; keep the original protocol dictionary.
              providers: Object.fromEntries(
                [...snapshot.providers.entries()].map(([providerId, config]) => [
                  providerId,
                  config.toJSON(),
                ]),
              ),
              states: snapshot.states ?? {},
            },
            sparkProviderUpdateAccountConfigResultSchema,
          );
          if (result.receivedRevision !== snapshot.revision) {
            throw new Error("The Account Config receipt version does not match the delivered version");
          }
          accountConfigReceivedRevisionByClient.set(params.client, result.receivedRevision);
          logger.info(undefined, "The account provider config was delivered to the Spark agent", {
            providerCount: result.providerCount,
            reason: params.reason,
            receivedRevision: result.receivedRevision,
            status: result.status,
          });
        }
        if (params.refreshRegistry) {
          await params.client.request(
            zcodeProtocolMethods.providerRefreshRegistry,
            { reason: params.reason },
            sparkProviderRefreshRegistryResultSchema,
          );
        }
      });
    accountConfigSyncByClient.set(params.client, current);
    try {
      await current;
    } finally {
      if (accountConfigSyncByClient.get(params.client) === current) {
        accountConfigSyncByClient.delete(params.client);
      }
    }
  }

  async function ensureAccountProviderConfigSynced(params: {
    client: ZCodeProtocolClient;
    reason: string;
    workspace: SparkAgentWorkspaceTarget;
    refreshRegistry?: boolean;
  }): Promise<void> {
    await syncAccountProviderConfigToClient({
      client: params.client,
      reason: params.reason,
      refreshRegistry: params.refreshRegistry,
    });
  }

  async function handleAccountProviderConfigChanged(reason: string): Promise<void> {
    await Promise.all(
      Array.from(activeClientsByWorkspaceKey.values()).map(async (active) => {
        await syncAccountProviderConfigToClient({
          client: active.client,
          reason,
        });
      }),
    );
  }

  function enqueueInteractionPreferenceSync(params: {
    client: ZCodeProtocolClient;
    preferences: SparkAgentAppRuntimePreferences;
    workspace: SparkAgentWorkspaceTarget;
  }): Promise<void> {
    // Global preferences on the same physical connection must be serialized, to prevent an old workspace snapshot from overwriting a new setting.
    const previous = interactionPreferenceSyncByClient.get(params.client) ?? Promise.resolve();
    const current = previous
      .catch(() => {
        // A previous failure must not disturb the order of later switch submissions; the current snapshot must still keep trying.
      })
      .then(async () => {
        await params.client.request(
          zcodeProtocolMethods.workspaceUpdateInteractionPreferences,
          {
            workspace: buildWorkspaceRef(params.workspace),
            preferences: {
              askUserQuestionAutoResolutionEnabled:
                params.preferences.askUserQuestionAutoResolutionEnabled,
            },
          },
          sparkWorkspaceUpdateInteractionPreferencesResultSchema,
        );
        try {
          await params.client.request(
            zcodeProtocolMethods.workspaceUpdateModelIoPreferences,
            {
              workspace: buildWorkspaceRef(params.workspace),
              preferences: {
                fullRetentionEnabled: params.preferences.modelIoFullRetentionEnabled === true,
                recordingEnabled: params.preferences.modelIoRecordingEnabled === true,
                gitContextEnabled: params.preferences.gitContextSharingEnabled !== false,
              },
            },
            sparkWorkspaceUpdateModelIoPreferencesResultSchema,
          );
        } catch (error) {
          // A new Host stays compatible with a not-yet-upgraded CLI: only method-not-found may degrade, and other sync failures must still be thrown upward.
          if (!isProtocolMethodNotFoundError(error)) throw error;
        }
      });
    interactionPreferenceSyncByClient.set(params.client, current);
    void current.then(
      () => {
        if (interactionPreferenceSyncByClient.get(params.client) === current) {
          interactionPreferenceSyncByClient.delete(params.client);
        }
      },
      () => {
        if (interactionPreferenceSyncByClient.get(params.client) === current) {
          interactionPreferenceSyncByClient.delete(params.client);
        }
      },
    );
    return current;
  }

  async function handleProviderReadinessChanged(event: {
    reason: string;
    snapshot: SparkAgentProviderReadinessSnapshot;
  }): Promise<void> {
    if (event.snapshot.readiness.ready) {
      await Promise.allSettled(
        Array.from(waitingWorkspaceStartups.entries()).map(async ([workspaceKey, waiting]) => {
          // A ready event may arrive before the old readiness read returns. Close out the old attempt first, then read the new state,
          // to avoid the event reusing a Promise that is about to fail with provider-not-ready and losing the only ready notification.
          try {
            await waiting.starting;
          } catch (error) {
            if (!isProviderNotReadyError(error)) throw error;
          }
          // Bug root cause: the provider-ready event first snapshots the waiting list and then starts asynchronously; after a workspace is
          // removed during the await, the old snapshot would still pull up an already released Agent. Only the generation corresponding to the current
          // waiting identity may continue, and callbacks after deletion or a generation change must be invalidated.
          if (waiting.cancelled || waitingWorkspaceStartups.get(workspaceKey) !== waiting) {
            return;
          }
          const { workspace } = waiting;
          const client = await getClient(workspace);
          await ensureAccountProviderConfigSynced({
            client,
            reason: `startup_ready:${event.reason}`,
            workspace,
            refreshRegistry: true,
          });
          logger.info(undefined, "Started the waiting Spark agent after the provider/model became ready", {
            providerCount: event.snapshot.providerCount,
            reason: event.reason,
            revision: event.snapshot.revision,
            workspaceKey: resolveWorkspaceKey(workspace),
            workspacePath: workspace.workspacePath,
          });
        }),
      );
    }
  }

  function getSessionEmitter(params: SparkAgentSessionTarget) {
    const key = sessionEventKey(params);
    const existing = sessionEmitters.get(key);
    if (existing) {
      return existing;
    }
    const created = new Emitter<SparkAgentServiceEvent>();
    sessionEmitters.set(key, created);
    return created;
  }

  function getPluginOperationProgressEmitter(operationId: string) {
    const existing = pluginOperationProgressEmitters.get(operationId);
    if (existing) return existing;
    let created: Emitter<SparkPluginOperationProgressNotification>;
    created = new Emitter({
      onDidRemoveLastListener: () => {
        if (pluginOperationProgressEmitters.get(operationId) !== created) return;
        pluginOperationProgressEmitters.delete(operationId);
        created.dispose();
      },
    });
    pluginOperationProgressEmitters.set(operationId, created);
    return created;
  }

  function getConversationFrameEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    const existing = conversationFrameEmitters.get(key);
    if (existing) {
      return existing;
    }
    const created = new Emitter<ConversationTopicWireCandidate>();
    conversationFrameEmitters.set(key, created);
    return created;
  }

  function getProviderRuntimeHeadersWorkspaceEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    const existing = providerRuntimeHeadersWorkspaceEmitters.get(key);
    if (existing) {
      return existing;
    }
    const created = new Emitter<SparkAgentProviderRuntimeHeadersRequest>();
    providerRuntimeHeadersWorkspaceEmitters.set(key, created);
    return created;
  }

  function getConversationTelemetryFactEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    const existing = conversationTelemetryFactEmitters.get(key);
    if (existing) return existing;
    const created = new Emitter<ConversationTelemetryInput>();
    conversationTelemetryFactEmitters.set(key, created);
    return created;
  }

  function getOffPeakLifecycleEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    let emitter = offPeakLifecycleEmitters.get(key);
    if (!emitter) {
      emitter = new Emitter<OffPeakLifecycleNotification>();
      offPeakLifecycleEmitters.set(key, emitter);
    }
    return emitter;
  }

  function getSessionsIndexFrameEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    const existing = sessionsIndexFrameEmitters.get(key);
    if (existing) {
      return existing;
    }
    const created = new Emitter<SessionsIndexTopicWireCandidate>();
    sessionsIndexFrameEmitters.set(key, created);
    return created;
  }

  function getWorkspaceConfigFrameEmitter(workspace: SparkAgentWorkspaceTarget) {
    const key = resolveWorkspaceKey(workspace);
    const existing = workspaceConfigFrameEmitters.get(key);
    if (existing) {
      return existing;
    }
    const created = new Emitter<WorkspaceConfigTopicWireCandidate>();
    workspaceConfigFrameEmitters.set(key, created);
    return created;
  }

  /** v4 subscription connectionId: multiple independent consumers (renderer/syncer) in the same host process are told apart by a scope suffix. */
  function v4ConnectionIdFor(subscriberScope?: string): string {
    return subscriberScope ? `${v4ConnectionId}#${subscriberScope}` : v4ConnectionId;
  }

  function resolveV4Connection(
    params: unknown,
    fallbackConnectionId: string = v4ConnectionId,
  ): SparkAgentV4ConnectionContext {
    return (
      readTrustedSparkAgentV4Connection(params) ?? {
        // With no trusted carrier it is a direct call inside the host: subscribe as an old consumer (whole-key patch), and do not guess capabilities.
        connectionId: fallbackConnectionId,
        clientMode: "desktop-continuous" as const,
      }
    );
  }

  function v4SubscriptionRouteKey(route: V4SubscriptionRoute): string {
    return `${route.workspaceKey}\0${route.topic}\0${route.subscriptionId}\0${route.connectionId}`;
  }

  function v4SubscriptionOwnershipKey(route: V4SubscriptionRoute): string {
    return `${route.workspaceKey}\0${route.topic}\0${route.connectionId}`;
  }

  function rememberV4SubscriptionRoute(
    workspace: SparkAgentWorkspaceTarget,
    topic: string,
    subscriptionId: string,
    connectionId: string,
  ): void {
    const route: V4SubscriptionRoute = {
      workspaceKey: resolveWorkspaceKey(workspace),
      topic,
      subscriptionId,
      connectionId,
    };
    const ownershipKey = v4SubscriptionOwnershipKey(route);
    const previous = v4RouteKeyByOwnership.get(ownershipKey);
    if (previous) v4SubscriptionRoutes.delete(previous);
    const routeKey = v4SubscriptionRouteKey(route);
    v4RouteKeyByOwnership.set(ownershipKey, routeKey);
    v4SubscriptionRoutes.set(routeKey, route);
  }

  function forgetV4SubscriptionRoute(route: V4SubscriptionRoute): void {
    const routeKey = v4SubscriptionRouteKey(route);
    v4SubscriptionRoutes.delete(routeKey);
    const ownershipKey = v4SubscriptionOwnershipKey(route);
    if (v4RouteKeyByOwnership.get(ownershipKey) === routeKey) {
      v4RouteKeyByOwnership.delete(ownershipKey);
    }
  }

  function isCurrentV4SubscriptionRoute(route: V4SubscriptionRoute): boolean {
    return v4SubscriptionRoutes.get(v4SubscriptionRouteKey(route)) === route;
  }

  function clearV4SubscriptionRoutes(workspaceKey?: string): void {
    for (const route of v4SubscriptionRoutes.values()) {
      if (workspaceKey !== undefined && route.workspaceKey !== workspaceKey) {
        continue;
      }
      forgetV4SubscriptionRoute(route);
    }
  }

  function resolveV4UnsubscribeRoute(
    params: SparkAgentConversationUnsubscribeParams | SparkAgentConversationResyncParams,
    topicPrefix: string,
  ): V4SubscriptionRoute | null {
    const expectedWorkspaceKey = resolveWorkspaceKey(params);
    const trusted = readTrustedSparkAgentV4UnsubscribeRoute(params);
    if (trusted) {
      if (!trusted.topic.startsWith(topicPrefix)) return null;
      const route: V4SubscriptionRoute = {
        workspaceKey: expectedWorkspaceKey,
        topic: trusted.topic,
        subscriptionId: params.subscriptionId,
        connectionId: trusted.connectionId,
      };
      return v4SubscriptionRoutes.get(v4SubscriptionRouteKey(route)) ?? null;
    }
    // An internal direct consumer of the base service has no facade carrier; it is compatible only when it matches uniquely within the method topic domain,
    // on a collision it refuses to guess, and certainly must not broadcast a delete from multiple publishers.
    const matches = [...v4SubscriptionRoutes.values()].filter(
      (route) =>
        route.workspaceKey === expectedWorkspaceKey &&
        route.subscriptionId === params.subscriptionId &&
        route.topic.startsWith(topicPrefix),
    );
    return matches.length === 1 ? matches[0]! : null;
  }

  async function unsubscribeV4Route(
    params: SparkAgentConversationUnsubscribeParams,
    topicPrefix: string,
  ): Promise<void> {
    const route = resolveV4UnsubscribeRoute(params, topicPrefix);
    if (!route) return;
    const client = await getReadOnlyClient(params, params.runtimePolicy);
    // getReadOnlyClient may start a new runtime during an await; the restart listener has already cleared the old route, and the new
    // runtime may reuse the same key/subId. It must be re-checked by object identity, and a stale local route cannot be sent to the new CLI.
    if (!isCurrentV4SubscriptionRoute(route)) return;
    await client.request(
      V4_METHODS.conversationUnsubscribe,
      {
        topic: route.topic,
        subscriptionId: route.subscriptionId,
        connectionId: route.connectionId,
      },
      zcodeProtocolEmptyResultSchema,
    );
    // While a request is in flight, a runtime restart/resubscribe may establish a new object with the same route key;
    // a late old response may clear only its own generation, and must not delete the new route by the composite key.
    if (isCurrentV4SubscriptionRoute(route)) forgetV4SubscriptionRoute(route);
  }

  async function resyncV4Route(params: SparkAgentConversationResyncParams, topicPrefix: string) {
    const route = resolveV4UnsubscribeRoute(params, topicPrefix);
    if (!route) throw new Error("fault.subscription.notOwned");
    const client = await getReadOnlyClient(params, params.runtimePolicy);
    if (!isCurrentV4SubscriptionRoute(route)) {
      throw new Error("fault.subscription.notOwned");
    }
    const result = await client.request(
      V4_METHODS.conversationResync,
      {
        topic: route.topic,
        connectionId: route.connectionId,
        subscriptionId: route.subscriptionId,
        base: params.base,
        ...(params.forceSnapshot !== undefined ? { forceSnapshot: params.forceSnapshot } : {}),
      },
      v4ConversationResyncResultSchema,
    );
    // A resync ACK is valid only for the route generation at initiation. If a restart/resubscribe happened during the await,
    // returning a stale success would make the consumer treat the old recovery as the recovery result of the new subscription.
    if (!isCurrentV4SubscriptionRoute(route)) {
      throw new Error("fault.subscription.notOwned");
    }
    return result;
  }

  function emitSessionEvent(
    workspace: SparkAgentWorkspaceTarget,
    sessionId: string,
    event: SparkAgentServiceEvent,
  ): void {
    sessionEmitters.get(sessionEventKey({ ...workspace, sessionId }))?.fire(event);
  }

  function emitWorkspaceEvent(
    workspace: SparkAgentWorkspaceTarget,
    event: SparkAgentServiceEvent,
  ): void {
    const workspaceKey = resolveWorkspaceKey(workspace);
    for (const [key, emitter] of sessionEmitters) {
      if (key.startsWith(`${workspaceKey}\u0000`)) {
        emitter.fire(event);
      }
    }
  }

  function getSessionEventSequenceState(
    workspace: SparkAgentWorkspaceTarget,
    sessionId: string,
  ): SessionEventSequenceState {
    const key = sessionEventKey({ ...workspace, sessionId });
    const existing = sessionEventSequenceStates.get(key);
    if (existing) {
      return existing;
    }
    const created: SessionEventSequenceState = {
      assignedSeqByEventId: new Map<string, number>(),
      assignedSeqEventIds: [],
      liveEventIds: new Set<string>(),
      liveEventIdOrder: [],
      lastAssignedSeq: 0,
    };
    sessionEventSequenceStates.set(key, created);
    return created;
  }

  function normalizeSessionEventSeq(
    workspace: SparkAgentWorkspaceTarget,
    event: SparkSessionEvent,
  ): SparkSessionEvent {
    const state = getSessionEventSequenceState(workspace, event.sessionId);
    if (event.seq > 0) {
      state.lastAssignedSeq = Math.max(state.lastAssignedSeq, event.seq);
      return event;
    }

    const assignedSeq = state.assignedSeqByEventId.get(event.eventId);
    if (assignedSeq !== undefined) {
      return { ...event, seq: assignedSeq };
    }

    const nextSeq = state.lastAssignedSeq + 1;
    state.lastAssignedSeq = nextSeq;
    state.assignedSeqByEventId.set(event.eventId, nextSeq);
    state.assignedSeqEventIds.push(event.eventId);
    while (state.assignedSeqEventIds.length > MAX_TRACKED_SESSION_EVENT_IDS) {
      const removed = state.assignedSeqEventIds.shift();
      if (removed) {
        state.assignedSeqByEventId.delete(removed);
      }
    }
    // The old agent live sink sends createSessionEvent's default seq=0 directly to the app,
    // while replay/read assigns numbers only after going through the event store. This is only old-version compatibility; the new runtime's ordering source of truth is still the event store.
    return { ...event, seq: nextSeq };
  }

  function shouldDeliverLiveSessionEvent(
    workspace: SparkAgentWorkspaceTarget,
    event: SparkSessionEvent,
  ): boolean {
    const state = getSessionEventSequenceState(workspace, event.sessionId);
    return rememberBoundedEventId(state.liveEventIds, state.liveEventIdOrder, event.eventId);
  }

  function handleSessionEvent(
    workspace: SparkAgentWorkspaceTarget,
    event: SparkSessionEvent,
  ): void {
    const normalizedEvent = normalizeSessionEventSeq(workspace, event);
    if (!shouldDeliverLiveSessionEvent(workspace, normalizedEvent)) {
      return;
    }
    emitSessionEvent(workspace, normalizedEvent.sessionId, {
      type: "session.event",
      event: normalizedEvent,
    });
  }

  function handleStateUpdated(
    workspace: SparkAgentWorkspaceTarget,
    notification: SparkStateUpdatedNotification,
  ): void {
    if (notification.sessionId) {
      emitSessionEvent(workspace, notification.sessionId, {
        type: "state.updated",
        notification,
      });
      return;
    }
    emitWorkspaceEvent(workspace, { type: "state.updated", notification });
  }

  function wireClient(
    client: ZCodeProtocolClient,
    initialWorkspace: SparkAgentWorkspaceTarget,
    /**
     * The process lane this client belongs to. The CLI process does not know which process manager started it,
     * so the lane of a resource sample can only be filled in here by the caller.
     */
    lane: ProcessResourceCliLane,
  ): void {
    rememberClientTarget(client, initialWorkspace);
    if (wiredClients.has(client)) {
      return;
    }
    wiredClients.add(client);
    const topicResources = new Map<string, ReturnType<typeof createTopicResourceBridge>>();
    const getTopicResources = (workspace: SparkAgentWorkspaceTarget) => {
      const key = resolveWorkspaceKey(workspace);
      const existing = topicResources.get(key);
      if (existing) return existing;
      // Each logical workspace has an independent cancellation domain; the physical connection installs only one set of listeners.
      const bridge = createTopicResourceBridge(() => {
        const active = activeClientsByWorkspaceKey.get(key);
        const resourceWorkspace = active?.client === client ? active.workspace : workspace;
        return {
          validate: (request, signal, trace) => {
            if (!options?.topicResourceValidator)
              throw new Error("Topic resource authorization is unavailable");
            return options.topicResourceValidator(
              { ...request, ...resourceWorkspace, trace },
              signal,
            );
          },
          read: (request, signal, trace) => {
            if (!options?.topicResourceExecutor)
              throw new Error("Topic attachment retrieval is unavailable on this host");
            return options.topicResourceExecutor(
              { ...request, ...resourceWorkspace, trace },
              signal,
            );
          },
          upload: (request, attachment, signal, trace) =>
            uploadTopicResourceToClient(
              client,
              v4ConnectionId,
              { ...resourceWorkspace, sessionId: request.taskId },
              attachment,
              signal,
              trace,
            ),
        };
      });
      topicResources.set(key, bridge);
      return bridge;
    };
    const appControlConnectionId = `app-control:${randomUUID()}`;
    const appControl = createAppControlReverseRpc({
      client,
      service: () => options?.resolveAppControlService?.(),
      onResponseError: (error) =>
        // This is the only place that records the pre-wrapping cause; debug is a no-op in production builds, and when troubleshooting a cold-session read failure the cause
        // was completely invisible (the 2026-11-03 incident). The failure is a recoverable single call, so warn is used to keep the cause.
        logger.warn(undefined, "App control response failed", { error: String(error) }),
      bind: async ({ callerSessionId, callId, turnId, trace, signal }) => {
        // A shared CLI carries multiple workspaces, and the first connection directory no longer represents the caller.
        // Route only by the session -> workspace ownership already registered by the Host, and then still re-check with persistent session facts.
        const callerWorkspace = routeClientMessage(client, { sessionId: callerSessionId });
        if (!callerWorkspace)
          throw new SessionControlError(
            "forbidden",
            "App caller workspace is not owned by this CLI",
          );
        const callerWorkspaceKey = resolveWorkspaceKey(callerWorkspace);
        const assertCurrent = () => {
          const active = activeClientsByWorkspaceKey.get(callerWorkspaceKey);
          if (active?.client !== client || client.isDisposed || signal.aborted)
            throw new SessionControlError("forbidden", "App caller connection is no longer active");
        };
        assertCurrent();
        const currentWorkspace = activeClientsByWorkspaceKey.get(callerWorkspaceKey)!.workspace;
        // callerSessionId comes from the CLI tool run context, but must still be checked against the persistent facts of the same actual connection.
        // Model parameters cannot be trusted, nor can an unknown root be downgraded to an arbitrary session in the current path.
        const { sessions } = await client.request(
          zcodeProtocolMethods.sessionList,
          { workspace: buildWorkspaceRef(currentWorkspace), sessionIds: [callerSessionId] },
          sparkSessionListResultSchema,
        );
        const session = sessions.find((item) => item.sessionId === callerSessionId);
        if (
          !session ||
          isAuxiliarySessionKind(session.sessionKind) ||
          session.workspace.workspacePath !== currentWorkspace.workspacePath ||
          resolveWorkspaceKey(session.workspace) !== resolveWorkspaceKey(currentWorkspace)
        )
          throw new SessionControlError(
            "forbidden",
            "App caller is not a bound product root session",
          );
        assertCurrent();
        return {
          workspacePath: currentWorkspace.workspacePath,
          workspaceIdentity: currentWorkspace.workspaceIdentity,
          remoteSessionId: currentWorkspace.remoteSessionId,
          callerSessionId,
          callId,
          turnId,
          trace,
          signal,
          assertCurrent,
          sourceServerId: options?.appControlSourceServerId ?? "local",
          connectionId: appControlConnectionId,
        };
      },
    });
    const disposables = [
      {
        dispose() {
          for (const bridge of topicResources.values()) bridge.dispose();
          topicResources.clear();
        },
      },
      appControl,
      client.onNotification((message) => {
        const routed = routeClientMessage(client, message.params);
        const data = message.params as {
          sessionId?: unknown;
          taskId?: unknown;
          topic?: unknown;
          workspace?: unknown;
        } | null;
        if (!routed && (data?.sessionId || data?.taskId || data?.topic || data?.workspace)) return;
        const workspace = routed ?? initialWorkspace;
        if (message.method === zcodeProtocolMethods.sessionLifecycleChanged) {
          if (activeClientsByWorkspaceKey.get(resolveWorkspaceKey(workspace))?.client !== client)
            return;
          const parsed = sessionLifecycleSnapshotSchema.safeParse(message.params);
          if (parsed.success)
            sessionLifecycleEmitter.fire({
              workspaceKey: resolveWorkspaceKey(workspace),
              snapshot: parsed.data,
            });
          return;
        }
        if (message.method === zcodeProtocolNotifications.pluginStartupDegraded) {
          if (client.pluginStartupDegraded && !client.isDisposed)
            pluginStartupDegradedEmitter.fire({
              workspaceKey: resolveWorkspaceKey(workspace),
              client,
            });
          return;
        }
        if (message.method === zcodeProtocolNotifications.providerRuntimeHeadersCancelled) {
          const parsed = sparkProviderRuntimeHeadersCancelledSchema.safeParse(message.params);
          if (
            !parsed.success ||
            resolveWorkspaceKey(parsed.data.workspace) !== resolveWorkspaceKey(workspace)
          )
            return;
          const key = providerRuntimeHeadersRequestKey({
            ...workspace,
            sessionId: parsed.data.sessionId,
            requestId: parsed.data.requestId,
          });
          const pending = pendingProviderRuntimeHeaders.get(key);
          // A cancellation from an old client or from a different identity at the same path must not delete requests of the new runtime/other workspaces.
          if (pending?.client === client) cancelProviderRuntimeHeaders(key, pending);
          return;
        }
        if (message.method === zcodeProtocolNotifications.processResourceSample) {
          const parsed = zcodeProcessResourceSampleSchema.safeParse(message.params);
          if (parsed.success) {
            processResourceSampleEmitter.fire({ ...parsed.data, lane });
          } else {
            logger.debug(undefined, "Dropped an invalid Spark CLI resource sample", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                path: issue.path.join("."),
              })),
            });
          }
          return;
        }

        if (message.method === zcodeProtocolNotifications.toolExecResource) {
          const parsed = sparkToolExecResourceSchema.safeParse(message.params);
          if (parsed.success) toolExecResourceEmitter.fire(parsed.data);
          return;
        }
        if (message.method === zcodeProtocolNotifications.mcpResourceSamples) {
          const parsed = sparkMcpResourceSamplesSchema.safeParse(message.params);
          if (parsed.success) mcpResourceSamplesEmitter.fire(parsed.data);
          else logger.debug(undefined, "Dropped an invalid MCP resource sample");
          return;
        }

        if (message.method === zcodeProtocolNotifications.mcpTelemetry) {
          const parsed = sparkMcpTelemetryEventSchema.safeParse(message.params);
          if (parsed.success) {
            mcpTelemetryEmitter.fire(parsed.data);
          } else {
            logger.debug(undefined, "Dropped an invalid Spark CLI MCP telemetry event", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                path: issue.path.join("."),
              })),
            });
          }
          return;
        }

        if (message.method === zcodeProtocolNotifications.pluginOperationProgress) {
          const parsed = sparkPluginOperationProgressNotificationSchema.safeParse(message.params);
          if (parsed.success) {
            pluginOperationProgressEmitters.get(parsed.data.operationId)?.fire(parsed.data);
          } else {
            logger.warn(undefined, "Dropped an invalid ZCode Protocol plugin operation progress", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                message: issue.message,
                path: issue.path.join("."),
              })),
            });
          }
          return;
        }

        if (message.method === zcodeProtocolMethods.computerUseOperationEvent) {
          const parsed = sparkComputerUseOperationEventSchema.safeParse(message.params);
          if (parsed.success) {
            // A v4 session does not project legacy session/event, and the CUA hint must consume the runtime sideband directly,
            // to avoid mixing the sequenceNumber/seq of two independent event streams into one ordering domain.
            cuaOperationTurnTracker?.accept(workspace, parsed.data);
          } else {
            logger.warn(undefined, "Dropped an invalid ZCode Protocol Computer Use operation event", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                message: issue.message,
                path: issue.path.join("."),
              })),
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          }
          return;
        }

        if (message.method === "session/event") {
          const parsed = sparkSessionEventSchema.safeParse(message.params);
          if (parsed.success) {
            handleSessionEvent(workspace, parsed.data);
          } else {
            const rawParams =
              typeof message.params === "object" && message.params !== null
                ? (message.params as Record<string, unknown>)
                : {};
            logger.warn(
              typeof rawParams.traceId === "string" ? rawParams.traceId : undefined,
              "Dropped an invalid ZCode Protocol session event",
              {
                eventId: rawParams.eventId,
                issues: parsed.error.issues.map((issue) => ({
                  code: issue.code,
                  message: issue.message,
                  path: issue.path.join("."),
                })),
                sessionId: rawParams.sessionId,
                type: rawParams.type,
              },
            );
          }
          return;
        }

        if (message.method === "state.updated") {
          const parsed = sparkStateUpdatedNotificationSchema.safeParse(message.params);
          if (parsed.success) {
            handleStateUpdated(workspace, parsed.data);
          }
          return;
        }

        if (message.method === V4_NOTIFICATIONS.localTtftFacts) {
          const parsed = localTtftFactsSchema.safeParse(message.params);
          if (parsed.success && !workspace.remoteSessionId && !workspace.workspaceIdentity?.trim())
            localTtftFactsEmitter.fire({
              workspaceKey: resolveWorkspaceKey(workspace),
              facts: parsed.data,
            });
          return;
        }
        if (message.method === V4_NOTIFICATIONS.turnAdmissionTelemetry) {
          const parsed = turnAdmissionTelemetrySchema.safeParse(message.params);
          if (parsed.success) {
            if (!collectRemoteConversationFact(workspace, parsed.data))
              getConversationTelemetryFactEmitter(workspace).fire(parsed.data);
          } else logger.debug(undefined, "Dropped an invalid session admission telemetry notice");
          return;
        }
        if (contextComposition.handleNotification(workspace, message)) return;
        if (message.method === V4_NOTIFICATIONS.conversationTelemetryFact) {
          const parsed = conversationTelemetryFactSchema.safeParse(message.params);
          if (parsed.success && parsed.data.kind === "plugin.discovery") {
            // Plugin recommendation facts are reported only once on the Host, and do not enter the renderer / remote-control engine, avoiding double counting across multiple windows or phones.
            try {
              options?.reportPluginTelemetryEvent?.(
                toAgentPluginDiscoveryTelemetry(parsed.data, workspace),
              );
            } catch {
              /* Observer-side failures are isolated from the session main chain.*/
            }
          } else if (parsed.success) {
            // Remote-control facts are owned exclusively by the executing service, to avoid double counting steps when the desktop has the session open at the same time.
            if (!collectRemoteConversationFact(workspace, parsed.data))
              getConversationTelemetryFactEmitter(workspace).fire(parsed.data);
          } else {
            // Strictly drop unknown fields, to avoid new CLI runtime fields penetrating to the renderer reporter without audit.
            logger.warn(undefined, "Dropped an invalid v4 conversation telemetry fact", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                message: issue.message,
                path: issue.path.join("."),
              })),
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          }
          return;
        }
        if (message.method === V4_NOTIFICATIONS.offPeakLifecycle) {
          const parsed = offPeakLifecycleNotificationSchema.safeParse(message.params);
          if (parsed.success) getOffPeakLifecycleEmitter(workspace).fire(parsed.data);
          else
            logger.warn(undefined, "Dropped an invalid off-peak lifecycle notice", {
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          return;
        }

        if (message.method === V4_NOTIFICATIONS.pluginUiToolResult) {
          const parsed = pluginUiToolResultNotificationSchema.safeParse(message.params);
          // Accept only the current local runtime; late results from an old process and remote clients cannot create UI in this window.
          if (
            parsed.success &&
            !workspace.remoteSessionId &&
            !isRemoteWorkspaceIdentity(workspace.workspaceIdentity ?? "") &&
            activeClientsByWorkspaceKey.get(resolveWorkspaceKey(workspace))?.client === client
          ) {
            pluginUiToolResultEmitter.fire({
              ...parsed.data,
              workspacePath: workspace.workspacePath,
              ...(workspace.workspaceIdentity
                ? { workspaceIdentity: workspace.workspaceIdentity }
                : {}),
            });
          }
          return;
        }
        if (message.method === V4_NOTIFICATIONS.cuaPermissionObservation) {
          const parsed = cuaPermissionObservationSchema.safeParse(message.params);
          if (
            parsed.success &&
            !workspace.remoteSessionId &&
            !(workspace.workspaceIdentity && isRemoteWorkspaceIdentity(workspace.workspaceIdentity))
          ) {
            cuaPermissionObservationEmitter.fire({
              ...parsed.data,
              workspacePath: workspace.workspacePath,
              ...(workspace.workspaceIdentity
                ? { workspaceIdentity: workspace.workspaceIdentity }
                : {}),
            });
          } else if (!parsed.success) {
            // Reason: permission observation triggers renderer side effects, so unknown fields must fail closed and must not be passed through loosely.
            logger.warn(undefined, "Dropped an invalid v4 CUA permission observation", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                message: issue.message,
                path: issue.path.join("."),
              })),
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          }
          return;
        }

        if (message.method === V4_NOTIFICATIONS.conversationFrame) {
          // The same notification also carries sessions-index frames, split by topic prefix to the list emitter
          // (otherwise they would be dropped by the conversation schema validation).
          const topic = (message.params as { topic?: unknown } | null)?.topic;
          if (typeof topic === "string" && topic.startsWith("sessions-index/")) {
            const indexParsed = sessionsIndexTopicWireCandidateSchema.safeParse(message.params);
            if (indexParsed.success) {
              getSessionsIndexFrameEmitter(workspace).fire(indexParsed.data);
            } else {
              logger.warn(undefined, "Dropped an invalid v4 sessions-index frame", {
                issues: indexParsed.error.issues.map((issue) => ({
                  code: issue.code,
                  message: issue.message,
                  path: issue.path.join("."),
                })),
                workspaceKey: resolveWorkspaceKey(workspace),
              });
            }
            return;
          }
          if (typeof topic === "string" && topic.startsWith("workspace-config/")) {
            const configParsed = workspaceConfigTopicWireCandidateSchema.safeParse(message.params);
            if (configParsed.success) {
              getWorkspaceConfigFrameEmitter(workspace).fire(configParsed.data);
            } else {
              logger.warn(undefined, "Dropped an invalid v4 workspace-config frame", {
                issues: configParsed.error.issues.map((issue) => ({
                  code: issue.code,
                  message: issue.message,
                  path: issue.path.join("."),
                })),
                workspaceKey: resolveWorkspaceKey(workspace),
              });
            }
            return;
          }
          const parsed = conversationTopicWireCandidateSchema.safeParse(message.params);
          if (parsed.success) {
            getConversationFrameEmitter(workspace).fire(parsed.data);
          } else {
            logger.warn(undefined, "Dropped an invalid v4 conversation frame", {
              issues: parsed.error.issues.map((issue) => ({
                code: issue.code,
                message: issue.message,
                path: issue.path.join("."),
              })),
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          }
          return;
        }
      }),
      client.onRequest((request) => {
        if (request.method === zcodeProtocolMethods.interactionRequestCredentialCipher) {
          const parsed = credentialCipherRequestSchema.safeParse(request.params);
          if (!parsed.success || !options?.credentialCipherProvider) {
            void client
              .respondError(request.id, {
                code: -32602,
                message: "Credential cipher is unavailable",
              })
              .catch(() => {});
            return;
          }
          // This private capability belongs to the established stdio process connection, is not forwarded to the UI, and its payload is not logged.
          void executeCredentialCipherRequest(options.credentialCipherProvider, parsed.data)
            .then((reply) => client.respond(request.id, reply))
            .catch(() => {});
          return;
        }
        // The reply language is a Host-level value and is not routed by workspace; it sits after the guard, otherwise a CLI serving multiple workspaces
        // would be wrongly rejected. Answer synchronously from memory, with no IO (docs/i18n/agent-reply-language.md).
        if (request.method === zcodeProtocolMethods.sessionReadReplyLanguage) {
          if (!sparkSessionReadReplyLanguageParamsSchema.safeParse(request.params).success) {
            void client
              .respondError(request.id, {
                code: -32602,
                message: "Invalid reply language request",
              })
              .catch(() => {});
            return;
          }
          // The injected value was already validated by replyLanguageSchema when the Host received the message, and is not repeated here.
          void client
            .respond(request.id, { language: options?.resolveReplyLanguage?.() ?? null })
            .catch(() => {});
          return;
        }
        // An App control reverse request carries no top-level sessionId/workspace field; the shared CLI's routing guard would wrongly reject it.
        // It is routed separately by caller session in bind, so it must be handled before the guard.
        if (appControl.handle(request)) return;
        const mcpStatusAuth =
          lane === "mcp-status" &&
          request.method === zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders
            ? sparkOfficialMcpAuthHeadersRequestParamsSchema.safeParse(request.params)
            : undefined;
        // The settings probe has its own CLI and is not the project's chat owner. Only a legitimate MCP authorization callback may use
        // the target registered by the Host before outbound; it cannot be rejected just because a chat runtime exists, nor can the callback build ownership itself.
        const routed = mcpStatusAuth
          ? mcpStatusAuth.success && (mcpStatusAuth.data.consumer ?? "mcp-server") === "mcp-server"
            ? clientWorkspaces.get(client)?.get(resolveWorkspaceKey(mcpStatusAuth.data.workspace))
            : undefined
          : routeClientMessage(client, request.params);
        const data = request.params as {
          sessionId?: unknown;
          taskId?: unknown;
          workspace?: unknown;
        } | null;
        if (
          !routed &&
          (mcpStatusAuth ||
            (clientWorkspaces.get(client)?.size ?? 0) > 1 ||
            data?.sessionId ||
            data?.taskId ||
            data?.workspace)
        ) {
          if (request.method === zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders) {
            logger.warn(request.trace?.traceId, "The official MCP identity header request did not pass the workspace routing", {
              lane,
              stage: "workspace-routing",
              code: -32602,
              protocolRequestId: request.id,
              registeredWorkspaceCount: clientWorkspaces.get(client)?.size ?? 0,
            });
          }
          void client.respondError(request.id, {
            code: -32602,
            message: "Request workspace is not owned by this CLI",
          });
          return;
        }
        const workspace = routed ?? initialWorkspace;
        if (request.method === zcodeProtocolMethods.subagentsReadRuntimeConfig) {
          void (async () => {
            const parsed = sparkSubagentsReadRuntimeConfigParamsSchema.safeParse(request.params);
            if (!parsed.success) {
              await client.respondError(request.id, {
                code: -32602,
                message: "Invalid subagent runtime config request",
              });
              return;
            }
            let configuration: SubagentRuntimeConfig;
            try {
              if (!options?.readSubagentRuntimeConfig)
                throw new Error("Subagent runtime config is unavailable on this Host");
              configuration = subagentRuntimeConfigSchema.parse(
                await options.readSubagentRuntimeConfig(workspace),
              );
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
              return;
            }
            await client.respond(request.id, configuration);
          })().catch((error) =>
            logger.debug(undefined, "Failed to send the Subagent config response", { error: String(error) }),
          );
          return;
        }
        if (request.method === zcodeProtocolMethods.channelReply) {
          void (async () => {
            const params = channelReplyRequestSchema.parse(request.params);
            if (!options?.channelReplyExecutor) throw new Error("Channel reply unavailable");
            const active = activeClientsByWorkspaceKey.get(resolveWorkspaceKey(workspace));
            if (active?.client !== client)
              throw new Error("Channel reply client is no longer active");
            const currentWorkspace = active.workspace;
            const result = await options.channelReplyExecutor({
              ...params,
              // An active connection also carries internal fields such as the V4 envelope; the cross-reply contract may project only the workspace identity, and must not expand the whole object.
              workspacePath: currentWorkspace.workspacePath,
              workspaceIdentity: currentWorkspace.workspaceIdentity,
              remoteSessionId: currentWorkspace.remoteSessionId,
              trace: request.trace,
            });
            await client.respond(request.id, result);
          })().catch((error: unknown) =>
            client.respondError(request.id, {
              code: -32603,
              message: error instanceof Error ? error.message : "Channel reply failed",
            }),
          );
          return;
        }
        if (request.method === zcodeProtocolMethods.topicResourceRead) {
          void getTopicResources(workspace)
            .read(request.params, request.trace)
            .then((result) => client.respond(request.id, result))
            .catch((error: unknown) =>
              client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : "Topic resource read failed",
              }),
            );
          return;
        }
        if (request.method === zcodeProtocolMethods.topicResourceCancel) {
          const parsed = sparkTopicResourceCancelParamsSchema.safeParse(request.params);
          void client.respond(request.id, {
            cancelled:
              parsed.success &&
              (topicResources.get(resolveWorkspaceKey(workspace))?.cancel(parsed.data) ?? false),
          });
          return;
        }
        if (request.method === zcodeProtocolMethods.sessionRequestRuntimePreferences) {
          const reportResponseFailure = (error: unknown): void => {
            logger.debug(undefined, "Failed to send the runtime preference response", {
              error: error instanceof Error ? error.message : String(error),
              workspaceKey: resolveWorkspaceKey(workspace),
            });
          };
          const parsed = sparkSessionRequestRuntimePreferencesParamsSchema.safeParse(
            request.params,
          );
          if (!parsed.success) {
            void client
              .respondError(request.id, {
                code: -32602,
                message: "Invalid session runtime preferences request params",
                data: parsed.error.flatten(),
              })
              .catch(reportResponseFailure);
            return;
          }
          if (sessionRuntimePreferencesAuthority === "local") {
            void (async () => {
              let preferences: SparkSessionRuntimePreferencesResult;
              try {
                preferences = sparkSessionRuntimePreferencesResultSchema.parse(
                  // The same RPC carries two moments, runtime creation and first execution; it must keep passing
                  // the validated scope, so the first execution does not wait for the remote client config again because of Shell.
                  (await resolveSessionRuntimePreferences?.(parsed.data.scope)) ?? {
                    askUserQuestionAutoResolutionEnabled: false,
                    nativeSearchEnhancementsEnabled: true,
                    memoryEnabled: false,
                  },
                );
                if (
                  parsed.data.scope === "runtime-materialization" &&
                  options?.resolveSessionDirectories
                ) {
                  preferences.additionalDirectories = await resolveSessionDirectories(
                    { ...workspace, sessionId: parsed.data.sessionId },
                    parsed.data.directorySessionId,
                  );
                }
                // Fix: this used to exclude remote by workspace identity. The R3 remote Core also takes this branch, and all its workspaces are remote identities,
                // so the subagent snapshot was never handed to the CLI, and subagents pushed or newly created in the remote settings page needed a new task to be usable.
                // The CLI is started on this machine by this Host and reads local files, so whether to provide it depends only on whether this Host holds the snapshot.
                preferences.subagentRuntimeConfigEnabled = Boolean(
                  options?.readSubagentRuntimeConfig,
                );
                preferences.appControlEnabled = Boolean(options?.resolveAppControlService?.());
              } catch (error) {
                await client.respondError(request.id, {
                  code: -32603,
                  message: error instanceof Error ? error.message : String(error),
                });
                return;
              }
              // A response send failure means the transport has closed, and it can no longer be treated as a settings read failure
              // and trigger sending a second error response.
              await client.respond(request.id, preferences);
            })().catch(reportResponseFailure);
            return;
          }

          const requestId = randomUUID();
          const dynamicRequest: SparkAgentSessionRuntimePreferencesRequest = {
            ...parsed.data,
            requestId,
          };
          pendingSessionRuntimePreferences.set(requestId, {
            client,
            protocolRequestId: request.id,
            request: dynamicRequest,
            workspace,
            timeout: setTimeout(
              () => expireSessionRuntimePreferencesRequest(requestId),
              SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS,
            ),
            workspaceKey: resolveWorkspaceKey(workspace),
          });
          logger.info(undefined, "The runtime preference request was forwarded to the Host", {
            event: "zcode_agent.runtime_preferences.host_request_dispatched",
            module: "services.zcode_agent",
            requestId,
            scope: dynamicRequest.scope,
            sessionId: dynamicRequest.sessionId,
            workspaceKey: resolveWorkspaceKey(workspace),
          });
          sessionRuntimePreferencesRequestEmitter.fire(dynamicRequest);
          return;
        }

        if (request.method === zcodeProtocolMethods.interactionRequestPermission) {
          const parsed = sparkPermissionRequestParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid permission request params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const key = permissionRequestKey({
            ...workspace,
            sessionId: parsed.data.sessionId,
            requestId: parsed.data.requestId,
          });
          const wasPending = pendingPermissions.has(key);
          pendingPermissions.set(key, {
            client,
            protocolRequestId: request.id,
          });
          if (!wasPending) {
            emitSessionEvent(workspace, parsed.data.sessionId, {
              type: "permission.request",
              request: parsed.data,
            });
          }
          return;
        }

        if (request.method === zcodeProtocolMethods.interactionRequestUserInput) {
          const parsed = sparkUserInputRequestParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid user input request params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const key = userInputRequestKey({
            ...workspace,
            sessionId: parsed.data.sessionId,
            requestId: parsed.data.requestId,
          });
          const wasPending = pendingUserInputs.has(key);
          pendingUserInputs.set(key, { client, protocolRequestId: request.id });
          if (!wasPending) {
            // To recover a lost protocol id, the agent re-sends the same business requestId.
            // The host needs to refresh the answerable protocolRequestId, but must not broadcast it to the UI again,
            // otherwise a multi-question AskUserQuestion would be reset back to the first page when the user flips to later questions.
            emitSessionEvent(workspace, parsed.data.sessionId, {
              type: "userInput.request",
              request: parsed.data,
            });
          }
          return;
        }

        if (request.method === zcodeProtocolMethods.interactionRequestProviderRuntimeHeaders) {
          const parsed = sparkProviderRuntimeHeadersRequestParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid provider runtime headers request params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const pendingKey = providerRuntimeHeadersRequestKey({
            ...workspace,
            sessionId: parsed.data.sessionId,
            requestId: parsed.data.requestId,
          });
          const pending = {
            client,
            protocolRequestId: request.id,
            request: parsed.data,
          };
          pendingProviderRuntimeHeaders.set(pendingKey, pending);
          logger.info(request.trace?.traceId, "Received a Spark provider runtime headers request", {
            modelId: parsed.data.modelSelection.modelId,
            providerId: parsed.data.providerId,
            requestId: parsed.data.requestId,
            sessionId: parsed.data.sessionId,
            turnId: parsed.data.turnId ?? null,
            workspaceKey: resolveWorkspaceKey(workspace),
            workspacePath: workspace.workspacePath,
          });
          // Root cause: on a routing failure the catch must await the failure response, and a closed transport or write failure makes
          // respond reject, which a void call turns into an unhandled rejection. Pending was already deleted before the rejection, so here we only
          // log, and must not send a second response.
          void routeProviderRuntimeHeadersRequest(pendingKey, pending, workspace).catch(
            (error: unknown) => {
              logger.warn(undefined, "Failed to send the Spark provider runtime headers response", {
                modelId: parsed.data.modelSelection.modelId,
                providerId: parsed.data.providerId,
                requestId: parsed.data.requestId,
                sessionId: parsed.data.sessionId,
                error: error instanceof Error ? error.message : String(error),
                workspaceKey: resolveWorkspaceKey(workspace),
              });
            },
          );
          return;
        }

        // Official Server MCP identity headers: a pure RPC relay, which the host resolves and answers automatically.
        // No emitSessionEvent and no entry into the pending map -- this request has no UI semantics, and the renderer does not take part.
        if (request.method === zcodeProtocolMethods.interactionRequestOfficialMcpAuthHeaders) {
          const parsed =
            mcpStatusAuth ??
            sparkOfficialMcpAuthHeadersRequestParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid interaction/requestOfficialMcpAuthHeaders params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const authWorkspace = mcpStatusAuth
            ? buildWorkspaceRef(workspace)
            : parsed.data.workspace;
          // A command process (plugin-command) has no MCP: mcpKey is left empty and only pluginId is used for ownership;
          // the trust decision does not look at these two fields, only at targetOrigin.
          const consumer = parsed.data.consumer ?? "mcp-server";
          const mcpKey = parsed.data.mcpKey ?? "";
          // The host-side second check must happen **before the credentials are read**: on a miss it returns, resolveHeaders is not called,
          // so no credential is read into memory.
          void (async () => {
            const trustedOrigins = options?.officialMcpTrustedOrigins;
            const trust = trustedOrigins
              ? await trustedOrigins
                  .isTrusted({
                    mcpKey,
                    origin: parsed.data.targetOrigin,
                    pluginId: parsed.data.pluginId,
                  })
                  // An exception in the judgment itself is also treated as untrusted, and a validation failure never lets the request through.
                  .catch(() => ({ detail: "validator_error", trusted: false }))
              : { detail: "validator_missing", trusted: false };
            if (!trust.trusted) {
              // Only non-sensitive request context is logged; credentials were not read, so naturally there is nothing to leak.
              logger.warn(request.trace?.traceId, "The official MCP identity header request did not pass the host-side trust check", {
                detail: trust.detail ?? "unknown",
                mcpKey,
                consumer,
                pluginId: parsed.data.pluginId,
                requestId: parsed.data.requestId,
                targetOrigin: parsed.data.targetOrigin,
                workspaceKey: authWorkspace.workspaceKey,
              });
              void client.respond(request.id, {
                ok: false,
                reason: "official_mcp_origin_untrusted",
              });
              return;
            }
            const resolver = options?.officialMcpAuthHeadersResolver;
            if (!resolver) {
              void client.respond(request.id, {
                ok: false,
                reason: "official_auth_unavailable",
              });
              return;
            }
            try {
              const resolveStartedAt = Date.now();
              const result = await resolver.resolveHeaders({
                mcpKey,
                consumer,
                pluginId: parsed.data.pluginId,
                targetOrigin: parsed.data.targetOrigin,
                workspace: authWorkspace,
              });
              // The host side cannot leave a log only on failure; a fully silent success path could not answer 'which headers were actually sent'.
              // Log only header names and the plan dimension: credential values never enter logs (log retention periods are not under control).
              if (result.ok) {
                const firstIssuance = officialMcpIssuanceAudit.markFirst(
                  parsed.data.pluginId,
                  mcpKey,
                  authWorkspace.workspaceKey,
                );
                const logIssuance = firstIssuance ? logger.info : logger.debug;
                logIssuance(request.trace?.traceId, "The official MCP identity header was resolved", {
                  lane,
                  firstIssuance,
                  ...summarizeOfficialMcpIdentityHeaders(result.headers),
                  mcpKey,
                  consumer,
                  pluginId: parsed.data.pluginId,
                  requestId: parsed.data.requestId,
                  resolveDurationMs: Date.now() - resolveStartedAt,
                  targetOrigin: parsed.data.targetOrigin,
                });
              } else {
                logger.info(request.trace?.traceId, "The official MCP identity header is unavailable", {
                  mcpKey,
                  consumer,
                  pluginId: parsed.data.pluginId,
                  reason: result.reason,
                  requestId: parsed.data.requestId,
                  resolveDurationMs: Date.now() - resolveStartedAt,
                  targetOrigin: parsed.data.targetOrigin,
                });
              }
              void client.respond(request.id, result);
            } catch (error: unknown) {
              // A resolution exception is returned as unavailable rather than respondError: the adapter branches only by an enumerable reason,
              // and here MCP must never degrade into an anonymous request. The raw credential text does not enter logs.
              logger.warn(request.trace?.traceId, "Failed to resolve the official MCP identity header", {
                error: error instanceof Error ? error.message : String(error),
                mcpKey,
                consumer,
                pluginId: parsed.data.pluginId,
                requestId: parsed.data.requestId,
                targetOrigin: parsed.data.targetOrigin,
              });
              void client.respond(request.id, {
                ok: false,
                reason: "official_auth_unavailable",
              });
            }
          })();
          return;
        }

        // browser-use discovery: backend online status and whether plugin/skill is exposed are two layers of state.
        // When the executor is absent, return an empty list, and the facade is forbidden to fake IAB available.
        if (request.method === zcodeProtocolMethods.interactionBrowserList) {
          const parsed = sparkBrowserListParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid interaction/browserList params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const executor = options?.browserControlExecutor;
          if (!executor) {
            void client.respond(request.id, { browsers: [] });
            return;
          }
          void executor
            .list(parsed.data)
            .then((browsers) => client.respond(request.id, { browsers }))
            .catch((error: unknown) => {
              void client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            });
          return;
        }

        // browser-use: the agent's agent.browsers.* reaches here through interaction/browserExecute.
        // A pure RPC relay -- forward to main (WebContentsView + CDP) to execute and then respondResult, with no emitSessionEvent,
        // and no entry into the pending map (unlike the UI-blocking semantics of permission). When the executor is absent, backend_unavailable.
        if (request.method === zcodeProtocolMethods.interactionBrowserExecute) {
          const parsed = sparkBrowserExecuteParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid interaction/browserExecute params",
              data: parsed.error.flatten(),
            });
            return;
          }
          const executor = options?.browserControlExecutor;
          if (!executor) {
            void client.respond(request.id, {
              ...(parsed.data.command.method === "openScope" && parsed.data.controlScopeId
                ? { scope: { id: parsed.data.controlScopeId, state: "rejected" } }
                : {}),
              ok: false,
              error: {
                code: "backend_unavailable",
                message: "browser control not available",
              },
              elapsedMs: 0,
            });
            return;
          }
          void executor
            .execute({
              requestId: parsed.data.requestId,
              controlScopeId: parsed.data.controlScopeId,
              ...(parsed.data.browserId ? { browserId: parsed.data.browserId } : {}),
              ...(parsed.data.browserGeneration !== undefined
                ? { browserGeneration: parsed.data.browserGeneration }
                : {}),
              sessionId: parsed.data.sessionId,
              ...(parsed.data.turnId ? { turnId: parsed.data.turnId } : {}),
              workspaceKey: parsed.data.workspaceKey ?? resolveWorkspaceKey(workspace),
              workspacePath: parsed.data.workspacePath ?? workspace.workspacePath,
              ...((parsed.data.workspaceIdentity ?? workspace.workspaceIdentity)
                ? {
                    workspaceIdentity: parsed.data.workspaceIdentity ?? workspace.workspaceIdentity,
                  }
                : {}),
              ...(parsed.data.remoteSessionId
                ? { remoteSessionId: parsed.data.remoteSessionId }
                : {}),
              clientMode: parsed.data.clientMode ?? "desktop-continuous",
              sessionContext: parsed.data.sessionContext ?? "live",
              command: parsed.data.command,
            })
            .then((result) => client.respond(request.id, result))
            .catch((error: unknown) => {
              void client.respond(request.id, {
                ok: false,
                error: {
                  code: "execution_error",
                  message: error instanceof Error ? error.message : String(error),
                },
                elapsedMs: 0,
              });
            });
          return;
        }

        if (request.method === zcodeProtocolMethods.automationCreate) {
          const parsed = sparkAutomationCreateParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation create params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const automation = await automationService.create({
                title: parsed.data.title ?? "",
                cronExpr: parsed.data.cronExpr,
                relativeDelayMinutes: parsed.data.relativeDelayMinutes,
                // The session-side long-interval carrier (intervalUnit+interval) is passed through to the service to normalize into the authoritative scheduleRule.
                intervalUnit: parsed.data.intervalUnit,
                interval: parsed.data.interval,
                prompt: parsed.data.prompt,
                modelSelection: parsed.data.modelSelection,
                mode: parsed.data.mode,
                targetTaskId: parsed.data.targetTaskId,
                botDeliveryTarget: parsed.data.botDeliveryTarget,
                workspacePath: workspace.workspacePath,
                workspaceIdentity: workspace.workspaceIdentity,
                recurring: parsed.data.recurring ?? true,
                maxRuns: parsed.data.maxRuns,
              });
              if (automation.targetTaskId) {
                const taskMeta = await automationTaskIndexRepo
                  .getTaskMeta({
                    workspacePath: automation.workspacePath,
                    workspaceIdentity: automation.workspaceIdentity,
                    taskId: automation.targetTaskId,
                  })
                  .catch(() => null);
                if (taskMeta) {
                  await automationTaskIndexRepo.updateTaskPresentation({
                    ...taskMeta,
                    presentation: {
                      // An automation created inside a session reuses the current session; the marker is written explicitly for the V4 sidebar to display.
                      cronAutomationId: automation.automationId,
                    },
                  });
                }
              }
              await client.respond(request.id, {
                automation: toProtocolAutomation(automation),
              });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.offPeakCreate) {
          const parsed = sparkOffPeakCreateParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid off-peak create params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const offPeakTaskService = options?.resolveOffPeakTaskService?.();
              if (!offPeakTaskService) {
                await client.respondError(request.id, {
                  code: -32601,
                  message: "Off-peak task service is unavailable on this host",
                });
                return;
              }
              const grayConfig = await options
                ?.resolveOffPeakClientConfig?.()
                .catch(() => undefined);
              // When the gray release is turned off after the tools are registered / config resolution fails, the 'whitelist is empty' derivation must not continue
              // (an explicit model would wrongly report model_not_allowed, and an omitted model would be persisted with an empty model); return a stable classification directly.
              // A model view may contain both domains; ownership must be confirmed with an existing support snapshot, and cannot be guessed from the first Provider.
              const support =
                resolveOffPeakAllowedModels(grayConfig).length > 0
                  ? await offPeakTaskService.getCodingPlanSupport()
                  : undefined;
              const providerId = support?.supported
                ? OFF_PEAK_PROVIDER_IDS[support.providerFamily]
                : undefined;
              const allowedModels = providerId
                ? resolveOffPeakAllowedModels(grayConfig, providerId)
                : [];
              if (allowedModels.length === 0) {
                await client.respond(request.id, {
                  ok: false,
                  failureStage: "client_validation",
                  errorCategory: "client_validation",
                  errorCode: "offpeak_disabled",
                });
                return;
              }
              // Model whitelist pre-check: an explicit input not in the whitelist returns a stable classification,
              // reusing the client_validation classification + a dedicated errorCode, without expanding the classification enum.
              // Matching has the same semantics as thoughtLevel/UI (trim + case-insensitive), and on a hit the whitelist's original spelling is written back.
              const model = resolveOffPeakCreateModel(allowedModels, parsed.data.model);
              if (model === null) {
                await client.respond(request.id, {
                  ok: false,
                  failureStage: "client_validation",
                  errorCategory: "client_validation",
                  errorCode: "model_not_allowed",
                });
                return;
              }
              const modelSelection =
                grayConfig && providerId
                  ? resolveOffPeakToolSelection(
                      grayConfig.modelSelectionView,
                      providerId,
                      model,
                      parsed.data.thoughtLevel,
                    )
                  : undefined;
              if (!modelSelection) {
                await client.respond(request.id, {
                  ok: false,
                  failureStage: "client_validation",
                  errorCategory: "client_validation",
                  errorCode: "model_not_allowed",
                });
                return;
              }
              const result = await offPeakTaskService.createTask({
                title: parsed.data.title,
                prompt: parsed.data.prompt,
                permissionMode: parsed.data.permissionMode ?? "guarded",
                modelSelection,
                // A creation inside a session binds the current session, and on dispatch that session is resumed to execute.
                ...(parsed.data.boundSessionId
                  ? { boundSessionId: parsed.data.boundSessionId }
                  : {}),
                // The workspace is injected by the host from the current session (symmetric with automation/create), and does not enter protocol parameters.
                workspacePath: workspace.workspacePath,
                ...(workspace.workspaceIdentity
                  ? { workspaceIdentity: workspace.workspaceIdentity }
                  : {}),
              });
              if (!result.ok) {
                // The failure classification passes through the protocol as is (no respondError), for the CLI handler to translate into a stable error.
                await client.respond(request.id, {
                  ok: false,
                  failureStage: result.failureStage,
                  errorCategory: result.errorCategory,
                  errorCode: result.errorCode,
                });
                return;
              }
              await client.respond(request.id, {
                ok: true,
                task: toProtocolOffPeakTaskSnapshot(result.task),
              });
            } catch (error) {
              await respondOffPeakInternalError(client, request, workspace, error);
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.offPeakList) {
          const parsed = sparkOffPeakListParamsSchema.safeParse(request.params ?? {});
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid off-peak list params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const offPeakTaskService = options?.resolveOffPeakTaskService?.();
              if (!offPeakTaskService) {
                await client.respondError(request.id, {
                  code: -32601,
                  message: "Off-peak task service is unavailable on this host",
                });
                return;
              }
              const workspaceKey = resolveWorkspaceKey(workspace);
              const tasks = (await offPeakTaskService.list())
                .filter((task) => task.workspaceKey === workspaceKey)
                .sort((a, b) => b.createdAt - a.createdAt)
                .slice(0, 20);
              await client.respond(request.id, {
                tasks: tasks.map(toProtocolOffPeakTaskSnapshot),
              });
            } catch (error) {
              await respondOffPeakInternalError(client, request, workspace, error);
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.automationList) {
          const parsed = sparkAutomationListParamsSchema.safeParse(request.params ?? {});
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation list params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const automations = await automationService.list(workspace);
              await client.respond(request.id, {
                automations: automations.map(toProtocolAutomation),
              });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.automationCheckTaskBinding) {
          const parsed = sparkAutomationCheckTaskBindingParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation task binding params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const bound = await automationService.hasTaskBinding({
                workspacePath: workspace.workspacePath,
                workspaceIdentity: workspace.workspaceIdentity,
                targetTaskId: parsed.data.targetTaskId,
              });
              await client.respond(request.id, { bound });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.automationUpdate) {
          const parsed = sparkAutomationUpdateParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation update params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const automation = await automationService.update(
                parsed.data.automationId,
                {
                  title: parsed.data.title,
                  cronExpr: parsed.data.cronExpr,
                  prompt: parsed.data.prompt,
                  recurring: parsed.data.recurring,
                  maxRuns: parsed.data.maxRuns,
                  // The session-side long-interval carrier (intervalUnit+interval) is passed through to the service to normalize into the authoritative scheduleRule.
                  intervalUnit: parsed.data.intervalUnit,
                  interval: parsed.data.interval,
                },
                workspace,
              );
              if (!automation) {
                throw new Error("Scheduled task not found in the current workspace.");
              }
              await client.respond(request.id, {
                automation: toProtocolAutomation(automation),
              });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.automationDelete) {
          const parsed = sparkAutomationDeleteParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation delete params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              const deleted = await automationService.delete(parsed.data.automationId, workspace);
              await client.respond(request.id, { deleted });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        if (request.method === zcodeProtocolMethods.automationPause) {
          const parsed = sparkAutomationPauseParamsSchema.safeParse(request.params);
          if (!parsed.success) {
            void client.respondError(request.id, {
              code: -32602,
              message: "Invalid automation pause params",
              data: parsed.error.flatten(),
            });
            return;
          }
          void (async () => {
            try {
              // The target of CronPauseSelf comes from this round's automationId in the CLI loop; the Host only does a conditional pause within
              // the current workspace, and a nonexistent / non-active task returns paused=false instead of an error.
              const paused = await automationService.pause(parsed.data.automationId, workspace);
              await client.respond(request.id, { paused });
            } catch (error) {
              await client.respondError(request.id, {
                code: -32603,
                message: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          return;
        }

        void client.respondError(request.id, {
          code: -32601,
          message: `Unsupported ZCode Protocol request: ${request.method}`,
        });
      }),
      client.onClose(() => {
        for (const key of clientWorkspaces.get(client)?.keys() ?? [])
          invalidateWorkspaceClient(key, client);
        clientWorkspaces.delete(client);
        clientSessions.delete(client);
      }),
    ];
    clientDisposables.set(client, disposables);
  }

  function rememberSessionTrace(
    target: SparkAgentSessionTarget,
    snapshot: SparkSessionStateSnapshot,
  ): TraceId | undefined {
    const traceId = snapshot.session.traceId as TraceId | undefined;
    if (traceId) {
      sessionTraceIdBySessionKey.set(sessionEventKey(target), traceId);
    }
    return traceId;
  }

  function getSessionTraceId(target: SparkAgentSessionTarget): TraceId | undefined {
    return sessionTraceIdBySessionKey.get(sessionEventKey(target));
  }

  function createProviderNotReadyError(params: {
    snapshot?: SparkAgentProviderReadinessSnapshot;
    workspace: SparkAgentWorkspaceTarget;
  }): Error & {
    code: typeof SPARK_AGENT_PROVIDER_NOT_READY_CODE;
    data: {
      providerCount: number;
      reason: typeof SPARK_AGENT_PROVIDER_NOT_READY_REASON;
      revision: string | null;
      workspaceKey: string;
      workspacePath: string;
    };
  } {
    const workspaceKey = resolveWorkspaceKey(params.workspace);
    const error = new Error("No model provider and model is available. Sign in or configure an API key first.") as Error & {
      code: typeof SPARK_AGENT_PROVIDER_NOT_READY_CODE;
      data: {
        providerCount: number;
        reason: typeof SPARK_AGENT_PROVIDER_NOT_READY_REASON;
        revision: string | null;
        workspaceKey: string;
        workspacePath: string;
      };
    };
    error.code = SPARK_AGENT_PROVIDER_NOT_READY_CODE;
    error.data = {
      providerCount: params.snapshot?.providerCount ?? 0,
      reason: SPARK_AGENT_PROVIDER_NOT_READY_REASON,
      revision: params.snapshot?.revision ?? null,
      workspaceKey,
      workspacePath: params.workspace.workspacePath,
    };
    return error;
  }

  function isProviderNotReadyError(
    error: unknown,
  ): error is Error & { code: typeof SPARK_AGENT_PROVIDER_NOT_READY_CODE } {
    return (
      error instanceof Error &&
      (error as { code?: unknown }).code === SPARK_AGENT_PROVIDER_NOT_READY_CODE
    );
  }

  async function resolveStartupReadiness(): Promise<
    SparkAgentProviderReadinessSnapshot | undefined
  > {
    if (modelSelectionReadinessSource) {
      return createProviderReadinessSnapshotFromSelectionView(
        await modelSelectionReadinessSource.getView(),
      );
    }
    return undefined;
  }

  /**
   * A stop/cancel RPC timeout or the watchdog reclaims the client/process, but the process exits asynchronously,
   * and before client.onClose fires, activeClientsByWorkspaceKey still points to the disposed client.
   * Every path that reuses an active entry must go through this check first; when disposed, clean up the stale entry and return false,
   * so the caller restarts the process (start-if-needed) or handles it as 'no runtime' (existing-only).
   */
  function isReusableActiveClientEntry(
    params: SparkAgentWorkspaceTarget,
    active: ActiveWorkspaceClient | undefined,
  ): boolean {
    if (!active) {
      return false;
    }
    if (!active.client.isDisposed) {
      return true;
    }
    const workspaceKey = resolveWorkspaceKey(params);
    activeClientsByWorkspaceKey.delete(workspaceKey);
    logger.warn(undefined, "The reused ZCode Protocol client was already disposed, cleaning the stale entry", {
      workspaceKey,
      workspacePath: params.workspacePath,
    });
    return false;
  }

  async function resolveSessionDirectories(
    target: SparkAgentSessionTarget,
    directorySessionId = target.sessionId,
  ): Promise<string[] | undefined> {
    return options?.resolveSessionDirectories?.({ ...target, sessionId: directorySessionId });
  }

  async function readSessionDirectories(
    client: ZCodeProtocolClient,
    params: SparkAgentSessionTarget,
  ): Promise<string[] | undefined> {
    let directorySessionId = params.sessionId;
    if (options?.resolveSessionDirectories) {
      // A child session by design does not enter the main task index; querying a child's project directly would be rejected by the remote required-project validation.
      // An old child index also cannot prove main-task identity; trust only the Agent's persisted parent chain, then run the original project validation.
      const visited = new Set<string>();
      while (true) {
        if (visited.has(directorySessionId)) throw new Error("project.session-lineage-invalid");
        visited.add(directorySessionId);
        const { sessions } = await client.request(
          zcodeProtocolMethods.sessionList,
          { workspace: buildWorkspaceRef(params), sessionIds: [directorySessionId] },
          sparkSessionListResultSchema,
        );
        const session = sessions.find((entry) => entry.sessionId === directorySessionId);
        if (!session) {
          if (directorySessionId !== params.sessionId)
            throw new Error("project.session-lineage-invalid");
          break;
        }
        if (
          resolveWorkspaceKey(session.workspace) !== resolveWorkspaceKey(params) ||
          session.workspace.workspacePath !== params.workspacePath
        )
          throw new Error("project.session-lineage-invalid");
        if (session.directorySessionId) {
          directorySessionId = session.directorySessionId;
          break;
        }
        // When an old CLI has not negotiated the directory source, keep the original query contract; a newer one trusts only the CLI's persisted parent chain result.
        if (!isAuxiliarySessionKind(session.sessionKind)) break;
        if (!session.parentSessionId) throw new Error("project.session-lineage-invalid");
        directorySessionId = session.parentSessionId;
      }
    }
    return resolveSessionDirectories(params, directorySessionId);
  }

  async function getOrStartReadOnlyClient(
    params: SparkAgentWorkspaceTarget,
    existingClient?: ZCodeProtocolClient,
  ): Promise<ActiveWorkspaceClient> {
    const workspaceKey = resolveWorkspaceKey(params);
    const active = activeClientsByWorkspaceKey.get(workspaceKey);
    if (active && isReusableActiveClientEntry(params, active)) {
      active.workspace = params;
      await active.interactionPreferencesReady;
      return active;
    }

    const client = existingClient ?? (await processManager.getClient(params));
    wireClient(client, params, "chat");

    // processManager single-flights concurrent starts by workspaceKey. If during an await another
    // read/write path has already registered the same client, the existing entry must be reused, and an already promoted write capability must not be lowered back to false.
    const concurrent = activeClientsByWorkspaceKey.get(workspaceKey);
    if (concurrent && isReusableActiveClientEntry(params, concurrent)) {
      concurrent.workspace = params;
      await concurrent.interactionPreferencesReady;
      return concurrent;
    }

    const entry: ActiveWorkspaceClient = {
      client,
      modelExecutionEnabled: false,
      workspace: params,
      dynamicWorkflowPolicyMode: "disabled",
    };
    activeClientsByWorkspaceKey.set(workspaceKey, entry);
    const interactionPreferencesReady = (async () => {
      let appliedSnapshot: SparkAgentAppRuntimePreferences | undefined;
      while (latestAppRuntimePreferences && latestAppRuntimePreferences !== appliedSnapshot) {
        const snapshot = latestAppRuntimePreferences;
        await enqueueInteractionPreferenceSync({
          client,
          preferences: { ...snapshot },
          workspace: params,
        });
        appliedSnapshot = snapshot;
      }
    })();
    // The Off-Peak local support capability is a workspace-level fact, synced to the CLI before any session work is allowed,
    // so v4 cold recovery (which has no per-request flag channel) can also get the tool surface. An old CLI's method-not-found degrades and is ignored.
    // The CLI default is false; the shared pool contains only local workspaces, with consistent support conditions. When the gate is off no request is sent (zero disturbance to old CLIs/test fake clients
    // that do not implement the method).
    const offPeakToolPolicyReady = (async () => {
      if (!isOffPeakToolSupported(params)) return;
      try {
        await client.request(
          zcodeProtocolMethods.workspaceUpdateOffPeakToolPolicy,
          { workspace: buildWorkspaceRef(params), enabled: true },
          sparkWorkspaceUpdateOffPeakToolPolicyResultSchema,
        );
      } catch (error) {
        // Policy sync is best-effort capability distribution, with a fail-closed failure direction (the CLI by default registers no tools),
        // a timeout/transient IPC error must not block client readiness; -32601 is the normal degradation of an old CLI.
        if (!isProtocolMethodNotFoundError(error)) {
          logger.warn(undefined, "Failed to sync the Off-Peak tool policy, the CLI stays at its default off", {
            workspaceKey,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
    // Dynamic workflow gray-release gate: the same as Off-Peak
    // mode of workspace-level fact, synced to the CLI before any session work is allowed, so v4 cold recovery can also get the tool surface.
    // When the effective mode is off no request is sent (the CLI default is off, zero disturbance to old CLIs/test fake clients); afterwards when the user changes the choice
    // it is re-sent through the same workspace serial chain (launch.md 'The user's choice').
    const dynamicWorkflowPolicyReady = enqueueDynamicWorkflowPolicySync(entry);
    // Reuse the startup barrier: callbacks and metadata carry the directory source only after both sides confirm the capability, and an old Host does not receive the new field.
    const directorySourceReady = (async () => {
      try {
        const capabilities = await client.request(
          zcodeProtocolMethods.runtimeCapabilities,
          {
            hostCapabilities: {
              sessionDirectorySource: Boolean(options?.resolveSessionDirectories),
            },
          },
          sparkRuntimeCapabilitiesSchema,
        );
        // A worktree task is enabled only when the CLI declares the capability: an old CLI silently drops cwd / targetCwd,
        // and builds the session in the workspace directory (docs/git/worktree.md section 9.3), so the Host cannot send blindly.
        if (capabilities.worktreeCwd === true) worktreeCwdClients.add(client);
        // The extension source is sent only to a CLI that declares the capability: an old CLI rejects sendText entirely, and for createSession.firstInput
        // silently strips the source, so the message would be treated as typed by the user in person.
        if (capabilities.extensionInputSource === true) extensionInputSourceClients.add(client);
        // An old CLI silently strips the comment / agent on a quote: the user sees the annotation but the model does not receive it, so the entry is open only to those that declare it.
        if (capabilities.conversationQuoteComment === true) {
          conversationQuoteCommentClients.add(client);
        }
        if (capabilities.sessionWorkspaceRouting) {
          await client.request(
            zcodeProtocolMethods.runtimeCapabilities,
            { hostCapabilities: { sessionWorkspaceRouting: true } },
            sparkRuntimeCapabilitiesSchema,
          );
        } else if (processManager.isSharedRuntime(params)) {
          throw new Error("This Agent version does not support shared task workspace routing");
        }
      } catch (error) {
        if (processManager.isSharedRuntime(params) || !isProtocolMethodNotFoundError(error))
          throw error;
      }
    })();
    entry.interactionPreferencesReady = Promise.all([
      // The process cwd of a shared CLI does not represent the task directory; each logical workspace must first prepare its own config snapshot.
      options?.prepareRuntimeWorkspace?.(params),
      directorySourceReady,
      interactionPreferencesReady,
      offPeakToolPolicyReady,
      dynamicWorkflowPolicyReady,
    ]).then(() => undefined);
    try {
      // A newly created or restarted runtime catches up the cache before any session work is allowed; a new switch during sync
      // enters the same workspace serial queue because the entry is already registered, so the submission order is not lost.
      await entry.interactionPreferencesReady;
    } catch (error) {
      if (activeClientsByWorkspaceKey.get(workspaceKey) === entry) {
        activeClientsByWorkspaceKey.delete(workspaceKey);
      }
      throw error;
    } finally {
      delete entry.interactionPreferencesReady;
    }
    logger.info(undefined, "Starting the Spark agent for the read-only session control plane", {
      workspaceKey,
      workspacePath: params.workspacePath,
    });
    return entry;
  }

  async function getClient(params: SparkAgentWorkspaceTarget) {
    const client = await getExecutionClient(params);
    rememberClientTarget(client, params);
    return client;
  }

  async function getExecutionClient(params: SparkAgentWorkspaceTarget) {
    const workspaceKey = resolveWorkspaceKey(params);
    const active = activeClientsByWorkspaceKey.get(workspaceKey);
    if (active?.modelExecutionEnabled && isReusableActiveClientEntry(params, active)) {
      active.workspace = params;
      return active.client;
    }

    const waiting: WaitingWorkspaceStartup = waitingWorkspaceStartups.get(workspaceKey) ?? {
      cancelled: false,
      workspace: params,
    };
    waiting.workspace = params;
    waitingWorkspaceStartups.set(workspaceKey, waiting);

    // Bug root cause: concurrent calls each await readiness, and the one that succeeds first deletes the waiting record, so a late call
    // misjudges the success as the workspace having been released. Share the whole startup Promise, with cancellation still controlled by the waiting identity.
    const starting = (waiting.starting ??= startModelExecutionClient(params, waiting));
    try {
      return await starting;
    } finally {
      if (waiting.starting === starting) delete waiting.starting;
    }
  }

  async function startModelExecutionClient(
    params: SparkAgentWorkspaceTarget,
    waiting: WaitingWorkspaceStartup,
  ): Promise<ZCodeProtocolClient> {
    const workspaceKey = resolveWorkspaceKey(params);
    const active = activeClientsByWorkspaceKey.get(workspaceKey);

    const readinessSnapshot = await resolveStartupReadiness();
    // A readiness read may interleave with a workspace release; after release deletes the waiting identity,
    // the old continuation must not create a new process. Reopening the same path in the future gets a new identity, and they do not hurt each other.
    if (waiting.cancelled || waitingWorkspaceStartups.get(workspaceKey) !== waiting) {
      throw createRuntimeUnavailableError(params);
    }
    const readiness = readinessSnapshot?.readiness;
    if (!readinessSnapshot || !readiness?.ready) {
      const revision = readinessSnapshot?.revision ?? "missing";
      if (waiting.lastLoggedRevision !== revision) {
        waiting.lastLoggedRevision = revision;
        logger.info(
          undefined,
          active
            ? "provider/model is not ready, the Spark agent stays read-only"
            : "provider/model is not ready, the Spark agent stays unstarted",
          {
            providerCount: readinessSnapshot?.providerCount ?? 0,
            revision: readinessSnapshot?.revision ?? null,
            workspaceKey,
            workspacePath: params.workspacePath,
          },
        );
      }
      throw createProviderNotReadyError({ snapshot: readinessSnapshot, workspace: params });
    }

    const entry = await getOrStartReadOnlyClient(params);
    if (waiting.cancelled) {
      throw createRuntimeUnavailableError(params);
    }
    entry.modelExecutionEnabled = true;
    processManager.markReady(params, entry.client);
    entry.workspace = params;
    waitingWorkspaceStartups.delete(workspaceKey);
    logger.info(undefined, "provider/model is ready, allowing Spark agent model execution", {
      modelId: readiness.modelId,
      providerId: readiness.providerId,
      revision: readinessSnapshot.revision,
      workspaceKey,
      workspacePath: params.workspacePath,
    });
    return entry.client;
  }

  /**
   * rowsRange of a read-only hot session: reuse only an already running workspace CLI (existing-only), and the executing side must also know residency;
   * if either is unmet, report proto.sessionNotResident, and the caller (phone preload) skips, never starting a process for preloading.
   */
  async function getResidentRowsClient(params: SparkAgentConversationRowsRangeParams) {
    let client: ZCodeProtocolClient;
    try {
      client = await getReadOnlyClient(params, "existing-only");
    } catch {
      throw sessionNotResidentError(params.sessionId);
    }
    if (!(await supportsResidentRowsRange(client))) throw sessionNotResidentError(params.sessionId);
    return client;
  }

  async function getReadOnlyClient(
    params: SparkAgentWorkspaceTarget,
    runtimePolicy: "start-if-needed" | "existing-only" = "start-if-needed",
  ) {
    const client = await getReadOnlyRuntimeClient(params, runtimePolicy);
    rememberClientTarget(client, params);
    return client;
  }

  async function getReadOnlyRuntimeClient(
    params: SparkAgentWorkspaceTarget,
    runtimePolicy: "start-if-needed" | "existing-only" = "start-if-needed",
  ) {
    if (runtimePolicy === "existing-only") {
      const workspaceKey = resolveWorkspaceKey(params);
      const active = activeClientsByWorkspaceKey.get(workspaceKey);
      // The observer path must likewise reject a disposed stale entry; after cleanup treat it as 'no runtime',
      // and never start a new process for an observer (keeping existing-only semantics).
      if (active && isReusableActiveClientEntry(params, active)) {
        active.workspace = params;
        return active.client;
      }
      // runtime available may arrive before the await continuation of the original start call. Here it is allowed to
      // promote a client already registered by the process manager to the service active entry, but never create a new process.
      const existingClient = processManager.getExistingClient(params);
      if (!existingClient) {
        throw createRuntimeUnavailableError(params);
      }
      // A shared-process available event may trigger a subscription first; reuse the same preparation barrier, and do not register an uninitialized workspace.
      return (await getOrStartReadOnlyClient(params, existingClient)).client;
    }
    return (await getOrStartReadOnlyClient(params)).client;
  }

  async function getPluginManagementClient(): Promise<ZCodeProtocolClient> {
    const workspace = { workspacePath: ensurePluginManagementWorkspacePath() };
    const client = await pluginProcessManager.getClient(workspace);
    wireClient(client, workspace, "plugin");
    return client;
  }

  // Carrier runtime selection for global workflows:
  // when the caller gives only `{ scope: "global" }` with no workspace, first reuse any already active **local** runtime
  // (existing-only semantics: look only at activeClientsByWorkspaceKey, never starting a new process for this), otherwise fall back to
  // the management-plane workspace -- following the getPluginManagementClient precedent, use the dedicated pluginProcessManager to start a control-plane
  // runtime. The reason to choose it over getOrStartReadOnlyClient: workflows/* are sessionless workspace-level methods that do not depend on provider/model
  // readiness, and the management-plane process is exactly prepared for such control-plane capabilities that do not 'live inside a real project', and it will not be
  // reclaimed by the watchdog because of a real workspace's lifecycle; getOrStartReadOnlyClient would instead stuff this synthetic workspace
  // into activeClientsByWorkspaceKey and run an interaction-preference sync, polluting the session client map. Both paths are on this machine,
  // and homedir() is the user's home directory, so the global root `~/.spark/workflows/` resolves to the real directory.
  // The home of a remote runtime (an SSH/WSL identity or one with remoteSessionId) is not this machine, and it is never chosen as the carrier.
  function isLocalActiveWorkspaceClient(workspace: SparkAgentWorkspaceTarget): boolean {
    return (
      !workspace.remoteSessionId &&
      !(workspace.workspaceIdentity && isRemoteWorkspaceIdentity(workspace.workspaceIdentity))
    );
  }

  /** The CLI carrier for permanent archive deletion: on this machine prefer an existing runtime, and use the management-plane process if there is none; for remote use only an existing connection. */
  async function sessionDeletionClient(
    workspace: SparkAgentWorkspaceTarget,
  ): Promise<ZCodeProtocolClient> {
    return isLocalActiveWorkspaceClient(workspace)
      ? await getReadOnlyClient(workspace, "existing-only").catch(() => getPluginManagementClient())
      : await getReadOnlyClient(workspace, "existing-only");
  }

  async function resolveGlobalSavedWorkflowCarrier(): Promise<{
    client: ZCodeProtocolClient;
    workspace: SparkWorkspaceRef;
  }> {
    for (const active of activeClientsByWorkspaceKey.values()) {
      if (!isLocalActiveWorkspaceClient(active.workspace)) {
        continue;
      }
      // The cleanup semantics of a disposed / stale entry are consistent with getReadOnlyClient(existing-only):
      // isReusableActiveClientEntry cleans out an already reclaimed entry along the way, and then we skip it and keep looking.
      if (!isReusableActiveClientEntry(active.workspace, active)) {
        continue;
      }
      return { client: active.client, workspace: buildWorkspaceRef(active.workspace) };
    }
    const managementWorkspace = { workspacePath: ensurePluginManagementWorkspacePath() };
    const client = await getPluginManagementClient();
    return { client, workspace: buildWorkspaceRef(managementWorkspace) };
  }

  // Carrier of the five workflows/* methods: with a workspace go straight through (project-level, or an action that explicitly states scope in a GUI project group),
  // with only `scope:"global"` leave it to services to choose a local carrier.
  async function resolveSavedWorkflowCarrier(
    params: SparkAgentSavedWorkflowTarget,
  ): Promise<{ client: ZCodeProtocolClient; workspace: SparkWorkspaceRef }> {
    if (savedWorkflowTargetHasWorkspace(params)) {
      return { client: await getReadOnlyClient(params), workspace: buildWorkspaceRef(params) };
    }
    return resolveGlobalSavedWorkflowCarrier();
  }

  // For mcp/list only: a process isolated from plugin management commands, see the note at mcpStatusProcessManager.
  async function getMcpStatusClient(): Promise<ZCodeProtocolClient> {
    const workspace = { workspacePath: ensurePluginManagementWorkspacePath() };
    const client = await mcpStatusProcessManager.getClient(workspace);
    wireClient(client, workspace, "mcp-status");
    return client;
  }

  function disposeLocalState(): void {
    accountProviderConfigUnsubscribe?.();
    accountProviderConfigUnsubscribe = undefined;
    modelSelectionSubscription?.dispose();
    modelSelectionSubscription = undefined;
    memoryDiagnostics.dispose();
    for (const emitter of sessionEmitters.values()) {
      emitter.dispose();
    }
    sessionEmitters.clear();
    for (const emitter of providerRuntimeHeadersWorkspaceEmitters.values()) {
      emitter.dispose();
    }
    providerRuntimeHeadersWorkspaceEmitters.clear();
    for (const emitter of providerRuntimeHeadersCancelledEmitters.values()) emitter.dispose();
    providerRuntimeHeadersCancelledEmitters.clear();
    sessionRuntimePreferencesRequestEmitter.dispose();
    processResourceSampleEmitter.dispose();
    mcpTelemetryEmitter.dispose();
    toolExecResourceEmitter.dispose();
    mcpResourceSamplesEmitter.dispose();
    pluginStartupDegradedEmitter.dispose();
    for (const emitter of pluginOperationProgressEmitters.values()) {
      emitter.dispose();
    }
    pluginOperationProgressEmitters.clear();
    for (const emitter of conversationFrameEmitters.values()) {
      emitter.dispose();
    }
    conversationFrameEmitters.clear();
    sessionLifecycleEmitter.dispose();
    for (const emitter of conversationTelemetryFactEmitters.values()) {
      emitter.dispose();
    }
    conversationTelemetryFactEmitters.clear();
    contextComposition.dispose();
    for (const collector of remoteConversationTelemetry.values()) collector.dispose();
    remoteConversationTelemetry.clear();
    remoteConversationTelemetryEmitter.dispose();
    for (const emitter of offPeakLifecycleEmitters.values()) emitter.dispose();
    offPeakLifecycleEmitters.clear();
    localTtftFactsEmitter.dispose();
    cuaPermissionObservationEmitter.dispose();
    pluginUiToolResultEmitter.dispose();
    for (const emitter of workspaceConfigFrameEmitters.values()) {
      emitter.dispose();
    }
    workspaceConfigFrameEmitters.clear();
    for (const emitter of sessionsIndexFrameEmitters.values()) {
      emitter.dispose();
    }
    sessionsIndexFrameEmitters.clear();
    sessionEventSequenceStates.clear();
    pendingPermissions.clear();
    pendingUserInputs.clear();
    pendingProviderRuntimeHeaders.clear();
    for (const pending of pendingSessionRuntimePreferences.values()) {
      clearTimeout(pending.timeout);
    }
    pendingSessionRuntimePreferences.clear();
    activeClientsByWorkspaceKey.clear();
    cancelAllWaitingWorkspaceStartups();
    cuaOperationTurnTracker?.clearAll();
    clearV4SubscriptionRoutes();
    v4RouteRuntimeRestartDisposable.dispose();
    runtimeLifecycleDisposable.dispose();
  }

  // 3.12.2: the remote gray-release read cannot go into client readiness and the create command: a serial retry on failure would block ordinary chat.
  // Registration judges only local support capability; gray release, plan and model admission are still validated by the offPeak/create handler before taking a ticket.
  function isOffPeakToolSupported(params: {
    workspaceIdentity?: string;
    remoteSessionId?: string;
  }): boolean {
    if (!options?.resolveOffPeakClientConfig || !options.resolveOffPeakTaskService) return false;
    if (params.remoteSessionId) return false;
    return !params.workspaceIdentity || !isRemoteWorkspaceIdentity(params.workspaceIdentity);
  }

  /**
   * Server 'provides' (docs/dynamic-workflow/launch.md 'Gray release'): the Host reads once and fixes it within this process.
   * Three reasons:
   *   1. The decision sits on the client readiness path and cannot wait for the remote on every session creation -- 3.12.2 already regressed once because of this;
   *   2. A read failure loads on demand (DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE = onDemand), latches and is not retried,
   *      avoiding every create paying a request timeout while offline; the cost is that a Host started offline stays onDemand until restart;
   *   3. A server-side gray-release flip takes effect by design in the next Host process (the provider side also has a 1h snapshot and forceRefresh).
   * Unlike Off-Peak: a remote workspace is equally usable, so workspaceIdentity / remoteSessionId are not looked at here.
   */
  function resolveDynamicWorkflowOffer(): Promise<DynamicWorkflowClientConfig | undefined> {
    const resolve = options?.resolveDynamicWorkflowClientConfig;
    if (!resolve) return Promise.resolve(undefined);
    dynamicWorkflowOffer ??= (async () => {
      try {
        return await resolve();
      } catch (error) {
        // A read throwing says nothing about the server's intent, and gets the same ruling as the provider's request failure: provide on-demand loading.
        // It used to return undefined and then fall back to disabled in the gate, so a Host started offline would turn off the workflow entry and tools;
        // alwaysOn is not used because it makes every new session register ten workflow tools in its first round, taking too much context.
        logger.warn(undefined, "Failed to read the dynamic workflow rollout, loading on demand", {
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        return createDynamicWorkflowClientConfig(DYNAMIC_WORKFLOW_MODE_ON_FETCH_FAILURE, "default");
      }
    })();
    return dynamicWorkflowOffer;
  }

  /** The user's choice (launch.md 'The user's choice'): a local settings authority is read fresh each time; otherwise use the value pushed from desktop. */
  async function resolveDynamicWorkflowUserMode(): Promise<DynamicWorkflowMode | undefined> {
    const read = options?.resolveDynamicWorkflowUserMode;
    if (!read) return pushedDynamicWorkflowUserMode;
    try {
      return normalizeDynamicWorkflowMode(await read());
    } catch (error) {
      // A settings read failure must neither turn the feature off nor block session creation: treat it as 'follow the server'.
      logger.warn(undefined, "Failed to read the dynamic workflow user choice, following the server", {
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
  }

  /**
   * Effective mode = the latched 'offer' + the user's choice at this moment. Policy sync and the three create paths call the same source, so there is no
   * 'policy says on, create says off' gap; the choice is not latched, and after a settings change the next session creation gets the new value immediately.
   * `onDemand` is sent to the CLI as is: it decides whether the ten tools register on the first request or wait for the first `/workflow`.
   *
   * The user's choice always takes effect (launch.md 'The user's choice'): when the offer read fails, treat as onDemand (see
   * resolveDynamicWorkflowOffer), when the resolver gives no value use the default disabled, then apply the user's choice.
   * A Host without an assembled resolver does not take this feature, and the choice has no effect.
   */
  async function resolveDynamicWorkflowGate(): Promise<DynamicWorkflowMode> {
    if (!options?.resolveDynamicWorkflowClientConfig) return "disabled";
    const offer =
      (await resolveDynamicWorkflowOffer()) ??
      createDynamicWorkflowClientConfig(DEFAULT_DYNAMIC_WORKFLOW_MODE, "default");
    return applyDynamicWorkflowUserMode(offer, await resolveDynamicWorkflowUserMode()).mode;
  }

  /**
   * Sync the effective mode to one workspace's CLI (launch.md 'The user's choice'). Serial per CLI:
   * each step reads the effective mode only when it runs, so a step queued later necessarily reads the newer choice, and a slow request does not land after a newer conclusion.
   * Not sent if the same as the policy the CLI already holds; when off, send enabled:false so the online CLI's slash catalog drops workflow.
   */
  function enqueueDynamicWorkflowPolicySync(entry: ActiveWorkspaceClient): Promise<void> {
    const workspaceKey = resolveWorkspaceKey(entry.workspace);
    const previous = dynamicWorkflowPolicySyncByClient.get(entry.client) ?? Promise.resolve();
    const current = previous.then(async () => {
      const mode = await resolveDynamicWorkflowGate();
      if (mode === entry.dynamicWorkflowPolicyMode) return;
      const enabled = isDynamicWorkflowModeEnabled(mode);
      try {
        await entry.client.request(
          zcodeProtocolMethods.workspaceUpdateDynamicWorkflowPolicy,
          // mode goes on the same line as the boolean (launch.md 'On demand: activation'); the strict
          // schema of an old CLI that recognizes only booleans rejects mode and goes to the warn branch below, keeping the default off -- judged the same as other non--32601 errors.
          { workspace: buildWorkspaceRef(entry.workspace), enabled, ...(enabled ? { mode } : {}) },
          sparkWorkspaceUpdateDynamicWorkflowPolicyResultSchema,
        );
        entry.dynamicWorkflowPolicyMode = mode;
      } catch (error) {
        // The same criterion as Off-Peak: -32601 is the normal degradation of an old CLI (its z.object also drops the session flag,
        // falling back to disabled as a whole); other errors only log a warn and do not block client readiness.
        if (!isProtocolMethodNotFoundError(error)) {
          logger.warn(undefined, "Failed to sync the dynamic workflow policy, the CLI keeps its policy", {
            workspaceKey,
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        }
      }
    });
    dynamicWorkflowPolicySyncByClient.set(entry.client, current);
    return current;
  }

  /** Shared by the three create paths: the send pair of boolean + mode (both absent when off). */
  async function resolveDynamicWorkflowSessionFlags(): Promise<{
    dynamicWorkflowEnabled: boolean;
    dynamicWorkflowMode?: DynamicWorkflowMode;
  }> {
    const mode = await resolveDynamicWorkflowGate();
    return isDynamicWorkflowModeEnabled(mode)
      ? { dynamicWorkflowEnabled: true, dynamicWorkflowMode: mode }
      : { dynamicWorkflowEnabled: false };
  }

  async function buildConversationCommandEnvelope(
    params: SparkAgentConversationCommandParams,
  ): Promise<CommandEnvelope> {
    const envelope = params.envelope;
    // cwd / worktreeCreation / targetCwd may be set only by the Host's worktree service (docs/git/worktree.md section 5.1):
    // the JSON the renderer and phone send over RPC cannot carry Symbol keys, so they cannot be forged.
    if (!isHostWorktreeCommand(params)) assertNoHostOnlyWorktreeFields(envelope);
    if (envelope.type === "createSession") {
      const { dynamicWorkflowEnabled, dynamicWorkflowMode } =
        await resolveDynamicWorkflowSessionFlags();
      const payload = commandPayloadSchemas.createSession.parse(envelope.payload);
      if (params.projectId !== undefined && !options?.prepareSessionCreation)
        throw new Error("project.creation-unavailable");
      // An old request lacks an ID, and it must be allocated atomically and remembered by the Host that holds the database; CLI deduplication happens after the reservation.
      const prepared = await options?.prepareSessionCreation?.({
        ...params,
        sessionId: payload.sessionId,
        projectId: params.projectId ?? null,
        creationCommand: { clientId: envelope.clientId, commandId: envelope.commandId },
        additionalDirectories: payload.additionalDirectories,
      });
      const sessionId = prepared?.sessionId ?? payload.sessionId;
      const additionalDirectories =
        prepared?.additionalDirectories ?? payload.additionalDirectories;
      const offPeakToolEnabled = isOffPeakToolSupported(params);
      return {
        ...envelope,
        payload: {
          ...payload,
          ...(dynamicWorkflowEnabled ? { dynamicWorkflowEnabled: true, dynamicWorkflowMode } : {}),
          ...(sessionId ? { sessionId } : {}),
          ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
          ...(offPeakToolEnabled ? { offPeakToolEnabled: true } : {}),
        },
      };
    }
    if (envelope.type !== "sendText") return envelope;

    const payload = commandPayloadSchemas.sendText.parse(envelope.payload);
    // After reading a persisted cronAutomationId, the whole bound session must not be permanently treated as an automation
    // execution context. The user's later active input would thereby lose CronUpdate/CronDelete. Here only the identity the Host scheduler explicitly injects in
    // this round's payload is recognized; runId/inputId are tracing fields, and the CLI must not use them to restore an authorization identity.
    if (payload.automationId) {
      // The automation dispatch of desktop continuous does not necessarily go through the task adapter; merge this round's
      // denylist at the protocol envelope, without overriding the caller's existing policy.
      return {
        ...envelope,
        payload: {
          ...payload,
          toolDisallowlist: mergeAutomationMutationToolDenylist(payload.toolDisallowlist ?? []),
        },
      };
    }
    if (payload.offPeakTaskId) {
      // The off-peak dispatch round gets the same kind of defense in depth -- only deny OffPeakCreate (OffPeakList is read-only and kept).
      return {
        ...envelope,
        payload: {
          ...payload,
          toolDisallowlist: mergeOffPeakMutationToolDenylist(payload.toolDisallowlist ?? []),
        },
      };
    }
    return envelope;
  }

  const service: ISparkAgentService & { disposeAllAndWait(): Promise<void> } = {
    async prepareStorage(params) {
      const client = await processManager.getClient(params);
      wireClient(client, params, "chat");
      await client.storageStartup.wait();
    },
    async getStorageStartupState(params) {
      return processManager.getStorageStartupState(params);
    },
    onDynamicStorageStartupState(params) {
      const workspaceKey = resolveWorkspaceKey(params);
      return (listener) =>
        processManager.onStorageStartupChanged((event) => {
          if (event.workspaceKey === workspaceKey) listener(event.snapshot);
        });
    },
    hasActiveCuaOperationTurn(): boolean {
      return cuaOperationTurnTracker?.hasActiveTurn() ?? false;
    },
    async initialize(params: SparkAgentWorkspaceTarget): Promise<SparkAgentInitializeResult> {
      const workspaceKey = resolveWorkspaceKey(params);
      const startedAt = Date.now();
      logger.info(undefined, "Started initializing the Spark agent", {
        workspaceKey,
        workspacePath: params.workspacePath,
      });
      try {
        const client = await getClient(params);
        logger.info(undefined, "Spark agent initialization finished", {
          durationMs: Date.now() - startedAt,
          transportKind: client.transportKind === "websocket" ? "websocket" : "stdio",
          workspaceKey,
          workspacePath: params.workspacePath,
        });
        return {
          available: true,
          workspaceKey,
          protocolName: SPARK_PROTOCOL_NAME,
          protocolVersion: SPARK_PROTOCOL_VERSION,
          transportKind: client.transportKind === "websocket" ? "websocket" : "stdio",
        };
      } catch (error) {
        const providerNotReady = isProviderNotReadyError(error);
        logger[providerNotReady ? "info" : "warn"](
          undefined,
          providerNotReady ? "The Spark agent is waiting for the provider/model to be ready" : "Spark agent initialization failed",
          {
            durationMs: Date.now() - startedAt,
            message: error instanceof Error ? error.message : String(error),
            workspaceKey,
            workspacePath: params.workspacePath,
          },
        );
        // initialize now takes on the host startup warmup duty, but the first screen must not crash outright because the agent is missing.
        // Keep the available=false result, so the UI/callers follow the existing recoverable error path.
        return {
          available: false,
          workspaceKey,
          protocolName: SPARK_PROTOCOL_NAME,
          protocolVersion: SPARK_PROTOCOL_VERSION,
          reason: error instanceof Error ? error.message : String(error),
          ...(providerNotReady ? { reasonCode: SPARK_AGENT_PROVIDER_NOT_READY_REASON } : {}),
        };
      }
    },

    async syncDynamicWorkflowUserMode(params: { mode?: DynamicWorkflowMode }): Promise<void> {
      // launch.md 'The user's choice': when the local machine has settings authority, the passed value is only a change signal and the settings file prevails;
      // a desktop-attached remote Host has no local settings, and the pushed value is the choice.
      pushedDynamicWorkflowUserMode = normalizeDynamicWorkflowMode(params.mode);
      options?.forwardDynamicWorkflowUserMode?.(await resolveDynamicWorkflowUserMode());
      // Reason for the fix: this used to await the policy reply of every online CLI. When a CLI is busy (such as an in-flight readPresentation)
      // or still starting, the call does not return for a long time, and the renderer's availability snapshot stayed on the old mode -- after the user chose 'off'
      // the automation page still showed the 'Workflow' label (DWG-23). The snapshot is computed only from the Host's server offer and the user's choice, and has nothing to do with the CLI,
      // so the choice is recorded and returns at once; the CLI resend still goes through each one's serial chain and does not wait for it.
      for (const entry of activeClientsByWorkspaceKey.values()) {
        enqueueDynamicWorkflowPolicySync(entry).catch((error: unknown) => {
          logger.warn(undefined, "Failed to resend the dynamic workflow policy", {
            workspaceKey: resolveWorkspaceKey(entry.workspace),
            errorMessage: error instanceof Error ? error.message : String(error),
          });
        });
      }
    },

    async syncAppRuntimePreferences(preferences: SparkAgentAppRuntimePreferences): Promise<void> {
      const normalizedPreferences: SparkAgentAppRuntimePreferences = {
        ...preferences,
        modelIoFullRetentionEnabled: preferences.modelIoFullRetentionEnabled === true,
        modelIoRecordingEnabled: preferences.modelIoRecordingEnabled === true,
        gitContextSharingEnabled: preferences.gitContextSharingEnabled !== false,
        pluginAutoRecommendationEnabled: preferences.pluginAutoRecommendationEnabled === true,
      };
      latestAppRuntimePreferences = normalizedPreferences;
      const activeClients = [...activeClientsByWorkspaceKey.values()];
      await Promise.all(
        activeClients.map((entry) =>
          enqueueInteractionPreferenceSync({
            client: entry.client,
            preferences: { ...normalizedPreferences },
            workspace: entry.workspace,
          }),
        ),
      );
    },

    async getWorkspaceRuntimeIdentity(params: SparkAgentWorkspaceTarget) {
      // Querying the runtime identity may only observe an existing process, and must not turn a dormant workspace into an active process.
      await getReadOnlyClient(params, "existing-only");
      return await processManager.getRuntimeIdentity(params);
    },

    async createSession(params: SparkAgentCreateSessionParams) {
      if (options?.prepareSessionCreation) {
        const prepared = await options.prepareSessionCreation({
          ...params,
          projectId: params.projectId ?? null,
        });
        params = {
          ...params,
          sessionId: prepared.sessionId,
          additionalDirectories: params.additionalDirectories ?? prepared.additionalDirectories,
        };
      } else if (params.projectId !== undefined) {
        throw new Error("project.creation-unavailable");
      }
      const startedAt = Date.now();
      const client = await getClient(params);
      await ensureAccountProviderConfigSynced({
        client,
        reason: "session_create",
        workspace: params,
        refreshRegistry: true,
      });
      const sessionTraceId = params.sessionTraceId;
      logger.info(sessionTraceId, "Started requesting ZCode Protocol session/create", {
        hasInitialModel: params.model !== undefined,
        hasInitialThoughtLevel: params.thoughtLevel !== undefined,
        initialModel: formatModelSelectionForLog(params.model),
        mcpServerCount: getMcpServerCount(params),
        mcpServerNames: getMcpServerNames(params),
        persistence: params.persistence,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      const offPeakToolEnabled = isOffPeakToolSupported(params);
      // The gray release was already decided at client readiness, and here it is a second await of an in-process resolved promise (no remote call).
      const dynamicWorkflowFlags = await resolveDynamicWorkflowSessionFlags();
      try {
        const snapshot = await client.request(
          zcodeProtocolMethods.sessionCreate,
          buildSessionCreateParams({ ...params, offPeakToolEnabled, ...dynamicWorkflowFlags }),
          sparkSessionStateSnapshotSchema,
          sessionTraceId ? { trace: { traceId: sessionTraceId } } : undefined,
        );
        rememberSessionTrace({ ...params, sessionId: snapshot.session.sessionId }, snapshot);
        logger.info(sessionTraceId, "ZCode Protocol session/create finished", {
          durationMs: Date.now() - startedAt,
          messageCount: snapshot.messages.length,
          modelCurrent: formatModelSelectionForLog(snapshot.settings.model.current),
          mcpServerCount: getMcpServerCount(params),
          persistence: params.persistence,
          sessionId: snapshot.session.sessionId,
          snapshotTraceId: snapshot.session.traceId ?? null,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return snapshot;
      } catch (error) {
        const compatFields = getSessionCreateCompatFields(error);
        if (compatFields.length === 0) {
          logger.warn(sessionTraceId, "ZCode Protocol session/create failed", {
            durationMs: Date.now() - startedAt,
            message: error instanceof Error ? error.message : String(error),
            persistence: params.persistence,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          throw error;
        }
        logger.warn(sessionTraceId, "ZCode Protocol session/create hit the old/new protocol compatibility retry", {
          compatFields,
          durationMs: Date.now() - startedAt,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        // The host/UI may already send the new session/create optional fields, but locally packaged,
        // remotely deployed or still-alive old app-servers still use the old strict schema. Degrade and retry only for known
        // optional fields, to avoid a thoughtLevel/persistence version gap blocking first-send creation.
        const snapshot = await client.request(
          zcodeProtocolMethods.sessionCreate,
          buildSessionCreateParams(
            { ...params, offPeakToolEnabled, ...dynamicWorkflowFlags },
            new Set(compatFields),
          ),
          sparkSessionStateSnapshotSchema,
          sessionTraceId ? { trace: { traceId: sessionTraceId } } : undefined,
        );
        rememberSessionTrace({ ...params, sessionId: snapshot.session.sessionId }, snapshot);
        if (!compatFields.includes("thoughtLevel") || !params.thoughtLevel) {
          logger.info(sessionTraceId, "The ZCode Protocol session/create compatibility retry finished", {
            durationMs: Date.now() - startedAt,
            sessionId: snapshot.session.sessionId,
            snapshotTraceId: snapshot.session.traceId ?? null,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          return snapshot;
        }
        // When the old create schema does not recognize thoughtLevel, after creation go through the old protocol's existing
        // session/setThoughtLevel, ensuring the first-round prompt still uses the reasoning strength the user chose in the toolbar.
        const snapshotWithThoughtLevel = await client.request(
          zcodeProtocolMethods.sessionSetThoughtLevel,
          {
            sessionId: snapshot.session.sessionId,
            thoughtLevel: params.thoughtLevel,
            persistAsWorkspaceLastUsed: true,
          },
          sparkSessionStateSnapshotSchema,
          sessionTraceId ? { trace: { traceId: sessionTraceId } } : undefined,
        );
        rememberSessionTrace(
          { ...params, sessionId: snapshotWithThoughtLevel.session.sessionId },
          snapshotWithThoughtLevel,
        );
        logger.info(
          sessionTraceId,
          "Setting thoughtLevel after the ZCode Protocol session/create compatibility retry finished",
          {
            durationMs: Date.now() - startedAt,
            sessionId: snapshot.session.sessionId,
            snapshotTraceId: snapshotWithThoughtLevel.session.traceId ?? null,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          },
        );
        return snapshotWithThoughtLevel;
      }
    },

    async resumeSession(params: SparkAgentResumeSessionParams) {
      const client = await getClient(params);
      params = {
        ...params,
        additionalDirectories:
          params.additionalDirectories ?? (await readSessionDirectories(client, params)),
      };
      const startedAt = Date.now();
      await ensureAccountProviderConfigSynced({
        client,
        reason: "session_resume",
        workspace: params,
        refreshRegistry: true,
      });
      const cachedTraceId = getSessionTraceId(params);
      const offPeakToolEnabled = isOffPeakToolSupported(params);
      // Cold recovery likewise sends according to the Host's gray-release decision, otherwise a recovered session would lose the workflow tool cluster.
      const dynamicWorkflowFlags = await resolveDynamicWorkflowSessionFlags();
      logger.info(cachedTraceId, "Started requesting ZCode Protocol session/resume", {
        mcpServerCount: getMcpServerCount(params),
        mcpServerNames: getMcpServerNames(params),
        modelHint: params.model ?? null,
        sessionId: params.sessionId,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        const snapshot = await client.request(
          zcodeProtocolMethods.sessionResume,
          buildSessionResumeParams({ ...params, offPeakToolEnabled, ...dynamicWorkflowFlags }),
          sparkSessionStateSnapshotSchema,
        );
        const sessionTraceId = rememberSessionTrace(params, snapshot) ?? cachedTraceId;
        logger.info(sessionTraceId, "ZCode Protocol session/resume finished", {
          durationMs: Date.now() - startedAt,
          messageCount: snapshot.messages.length,
          modelCurrent: formatModelSelectionForLog(snapshot.settings.model.current),
          mcpServerCount: getMcpServerCount(params),
          sessionId: params.sessionId,
          snapshotTraceId: snapshot.session.traceId ?? null,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return snapshot;
      } catch (error) {
        const compatFields = getSessionResumeCompatFields(error);
        if (compatFields.length === 0) {
          logger.warn(cachedTraceId, "ZCode Protocol session/resume failed", {
            durationMs: Date.now() - startedAt,
            message: error instanceof Error ? error.message : String(error),
            sessionId: params.sessionId,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          throw error;
        }
        logger.warn(cachedTraceId, "ZCode Protocol session/resume hit the old/new protocol compatibility retry", {
          compatFields,
          durationMs: Date.now() - startedAt,
          sessionId: params.sessionId,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        const snapshot = await client.request(
          zcodeProtocolMethods.sessionResume,
          buildSessionResumeParams(
            { ...params, offPeakToolEnabled, ...dynamicWorkflowFlags },
            new Set(compatFields),
          ),
          sparkSessionStateSnapshotSchema,
        );
        const sessionTraceId = rememberSessionTrace(params, snapshot) ?? cachedTraceId;
        logger.info(sessionTraceId, "The ZCode Protocol session/resume compatibility retry finished", {
          durationMs: Date.now() - startedAt,
          sessionId: params.sessionId,
          snapshotTraceId: snapshot.session.traceId ?? null,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return snapshot;
      }
    },

    async listSessions(params: SparkAgentListSessionsParams) {
      const client = await getReadOnlyClient(params, params.runtimePolicy);
      const result = await client.request(
        zcodeProtocolMethods.sessionList,
        {
          workspace: buildWorkspaceRef(params),
          limit: params.limit,
          ...(params.sessionIds ? { sessionIds: params.sessionIds } : {}),
        },
        sparkSessionListResultSchema,
      );
      for (const session of result.sessions) {
        if (session.traceId) {
          sessionTraceIdBySessionKey.set(
            sessionEventKey({ ...params, sessionId: session.sessionId }),
            session.traceId as TraceId,
          );
        }
      }
      return result.sessions;
    },

    async listSessionSubagents(params: SparkAgentListSessionSubagentsParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.sessionSubagents,
        {
          sessionId: params.sessionId,
          endedCursor: params.endedCursor,
          endedLimit: params.endedLimit ?? 20,
        },
        sparkSessionSubagentsResultSchema,
      );
    },

    async getAppUsageStats(params: SparkAgentAppUsageParams) {
      // The usage table is in the global session database; reusing any connected workspace client gets app-wide data.
      const active = activeClientsByWorkspaceKey.values().next().value;
      if (!active) {
        throw new Error("no_active_workspace");
      }
      // usage/stats -> v4/usage/stats (an additive query, the source of truth is in the CLI usage store,
      // same payload shape; old-name consumers are zeroed out, and the CLI's old case stays until the old name is deleted).
      return active.client.request(
        V4_METHODS.usageStats,
        { range: params.range, timeZone: params.timeZone },
        v4UsageStatsResultSchema,
      );
    },

    async previewSessionDeletion(params) {
      const client = await sessionDeletionClient(params.workspace);
      return client.request(
        V4_METHODS.sessionDeletionPreview,
        params,
        v4SessionDeletionPreviewSchema,
      );
    },
    async previewSessionDeletions(params) {
      // Reason for the fix: per-item prechecks make the CLI scan the whole table once per item (N x 13 synchronous scans). Group by the actual CLI client,
      // scan once per batch for the same client; a failure of one group marks only that group's items as errors and does not affect other groups.
      const results: V4SessionDeletionPreviewBatchItem[] = [];
      const clients = new Map<string, Promise<ZCodeProtocolClient>>();
      const groups = new Map<ZCodeProtocolClient, number[]>();
      for (const [index, item] of params.items.entries()) {
        const key = JSON.stringify([
          item.workspace.workspacePath,
          item.workspace.workspaceIdentity ?? "",
        ]);
        let client = clients.get(key);
        if (!client) {
          client = sessionDeletionClient(item.workspace);
          clients.set(key, client);
        }
        try {
          const resolved = await client;
          groups.set(resolved, [...(groups.get(resolved) ?? []), index]);
        } catch (error) {
          results[index] = { error: { code: sessionDeletionErrorCode(error) } };
        }
      }
      for (const [client, group] of groups)
        for (let start = 0; start < group.length; start += V4_SESSION_DELETION_PREVIEW_BATCH_MAX) {
          const indexes = group.slice(start, start + V4_SESSION_DELETION_PREVIEW_BATCH_MAX);
          const items = indexes.map((index) => params.items[index]!);
          let batch: V4SessionDeletionPreviewBatchItem[];
          try {
            batch = await client
              .request(
                V4_METHODS.sessionDeletionPreviewBatch,
                { items },
                v4SessionDeletionPreviewBatchResultSchema,
              )
              .then((result) => result.results)
              .catch(async (error: unknown) => {
                // When an old CLI does not recognize the batch method, fall back item by item, with the result semantics unchanged.
                if (!isProtocolMethodNotFoundError(error)) throw error;
                const fallback: V4SessionDeletionPreviewBatchItem[] = [];
                for (const item of items)
                  fallback.push(
                    await client
                      .request(
                        V4_METHODS.sessionDeletionPreview,
                        item,
                        v4SessionDeletionPreviewSchema,
                      )
                      .then(
                        (preview) => ({ preview }),
                        (itemError: unknown) => ({
                          error: { code: sessionDeletionErrorCode(itemError) },
                        }),
                      ),
                  );
                return fallback;
              });
            if (batch.length !== items.length) throw new Error("session-data.unavailable");
          } catch (error) {
            const code = sessionDeletionErrorCode(error);
            batch = items.map(() => ({ error: { code } }));
          }
          indexes.forEach((index, position) => {
            results[index] = batch[position]!;
          });
        }
      return { results };
    },
    async executeSessionDeletion(params) {
      const client = await sessionDeletionClient(params.workspace);
      return client.request(
        V4_METHODS.sessionDeletionExecute,
        params,
        v4SessionDeletionResultSchema,
      );
    },

    async measureSessionData(params) {
      // Read-only measurement: the same carrier selection as global workflows (a local already-active runtime, otherwise the management-plane process).
      const { client } = await resolveGlobalSavedWorkflowCarrier();
      return client.request(
        V4_METHODS.sessionDataMeasure,
        { sessionIds: params.sessionIds, directories: params.directories },
        v4SessionDataMeasureResultSchema,
      );
    },

    async purgeSessionData({ workspace, ...params }) {
      if (!isLocalActiveWorkspaceClient(workspace)) throw new Error("project.data-local-only");
      // A session may already be loaded in the Agent process of that cwd: it must be deleted by that process, so it can judge running state and release the session;
      // never start that project's Agent for deletion (the folder may no longer exist), and with no process hand it to the management-plane process.
      const client = await getReadOnlyClient(workspace, "existing-only").catch(() =>
        getPluginManagementClient(),
      );
      return client.request(V4_METHODS.sessionDataPurge, params, v4SessionDataPurgeResultSchema);
    },

    async restoreSessions({ workspace, ...params }) {
      if (!isLocalActiveWorkspaceClient(workspace)) throw new Error("project.data-local-only");
      const client = await getReadOnlyClient(workspace, "existing-only").catch(() =>
        getPluginManagementClient(),
      );
      return client.request(V4_METHODS.sessionRestore, params, v4SessionRestoreResultSchema);
    },

    async getTaskTokenUsage(params: SparkAgentTaskTokenUsageParams) {
      const client = await getReadOnlyClient(params);
      // session/usage -> v4/conversation/usage (same as above; task is a UI projection concept,
      // and the v4 namespace places it under conversation).
      return client.request(
        V4_METHODS.conversationUsage,
        { sessionId: params.sessionId },
        v4ConversationUsageResultSchema,
      );
    },

    async readSession(params: SparkAgentReadSessionParams) {
      const client = await getReadOnlyClient(params, params.runtimePolicy);
      // When task-index calls readSession to fill in the body index, the default policy would restart the Agent after the runtime
      // has been reclaimed; this observation path should not change the session lifecycle. Only an explicit
      // ordinary read syncs the provider registry, and an existing-only read must keep pure observation semantics.
      if (params.runtimePolicy !== "existing-only") {
        await ensureAccountProviderConfigSynced({
          client,
          reason: "session_read",
          workspace: params,
        });
      }
      const snapshot = await client.request(
        zcodeProtocolMethods.sessionRead,
        {
          sessionId: params.sessionId,
          deliveryKind: params.deliveryKind,
          messageLimit: params.messageLimit,
          afterSeq: params.afterSeq,
          contentProfile: params.contentProfile,
        },
        sparkSessionStateSnapshotSchema,
      );
      rememberSessionTrace(params, snapshot);
      return snapshot;
    },

    async readSessionMessages(params: SparkAgentReadSessionMessagesParams) {
      const client = await getReadOnlyClient(params);
      const result = await client.request(
        zcodeProtocolMethods.sessionMessages,
        {
          sessionId: params.sessionId,
          afterMessageId: params.afterMessageId,
          limit: params.limit,
          direction: params.direction,
        },
        sparkSessionMessagesResultSchema,
      );
      return result.messages;
    },

    async readSessionDebug(params) {
      const client = await getReadOnlyClient(params, "existing-only");
      return client.request(
        zcodeProtocolMethods.sessionDebug,
        { sessionId: params.sessionId },
        sessionDebugSnapshotSchema,
      );
    },

    async readSessionEvents(params: SparkAgentReadSessionEventsParams) {
      const client = await getReadOnlyClient(params, params.runtimePolicy);
      const result = await client.request(
        zcodeProtocolMethods.sessionEvents,
        {
          sessionId: params.sessionId,
          afterSeq: params.afterSeq,
          limit: params.limit,
        },
        sparkSessionEventsResultSchema,
      );
      return result.events;
    },

    async readWorkspacePresentation(params: SparkAgentReadWorkspacePresentationParams) {
      const startedAt = Date.now();
      logger.info(undefined, "Started requesting ZCode Protocol workspace/readPresentation", {
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        let presentation: SparkWorkspacePresentation | undefined;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const client = await getReadOnlyClient(params);
          try {
            await ensureAccountProviderConfigSynced({
              client,
              reason: "workspace_read_presentation",
              workspace: params,
            });
            presentation = await client.request(
              zcodeProtocolMethods.workspaceReadPresentation,
              { workspace: buildWorkspaceRef(params) },
              sparkWorkspacePresentationSchema,
            );
            break;
          } catch (error) {
            if (attempt > 0 || !isClosedStdioTransportError(error)) {
              throw error;
            }
            // When reading workspace state, a config update may happen to restart that workspace Agent.
            // The old client was obtained but had not yet sent the request when the stdio transport was closed; a read-only request re-acquires
            // the current client and retries once, to avoid exposing a lifecycle race directly to the user.
            logger.warn(
              undefined,
              "workspace/readPresentation hit a closed transport, getting the Agent again",
              {
                workspaceKey: resolveWorkspaceKey(params),
                workspacePath: params.workspacePath,
              },
            );
            const workspaceKey = resolveWorkspaceKey(params);
            if (activeClientsByWorkspaceKey.get(workspaceKey)?.client === client) {
              // transport.send may observe the close before the onClose cleanup runs; go uniformly through identity-
              // guarded invalidation, to avoid deleting only the active entry and leaving preference/model sync state behind.
              invalidateWorkspaceClient(workspaceKey, client);
            }
          }
        }
        if (!presentation) {
          throw new Error("ZCode Protocol workspace/readPresentation did not return a result");
        }
        logger.info(undefined, "ZCode Protocol workspace/readPresentation finished", {
          durationMs: Date.now() - startedAt,
          slashCommandCount: presentation.slashCommands.length,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return presentation;
      } catch (error) {
        logger.warn(undefined, "ZCode Protocol workspace/readPresentation failed", {
          durationMs: Date.now() - startedAt,
          message: error instanceof Error ? error.message : String(error),
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        throw error;
      }
    },

    async grantWorkspaceHookTrust(params: SparkAgentGrantWorkspaceHookTrustParams) {
      // With no task, explicit pre-trust is still allowed, but it starts only the read-only Agent control plane; a session must not be faked for
      // a Settings operation, nor may it require provider/model to be ready.
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.workspaceHookTrustGrant,
        {
          workspace: buildWorkspaceRef(params),
          bundleDigest: params.bundleDigest,
          hookDeclarationDigest: params.hookDeclarationDigest,
        },
        sparkWorkspaceHookTrustGrantResultSchema,
      );
    },

    async setWorkspaceMcpTrust(params) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.workspaceMcpTrust,
        {
          workspace: buildWorkspaceRef(params),
          serverName: params.serverName,
          declarationDigest: params.declarationDigest,
          trusted: params.trusted,
        },
        sparkWorkspaceMcpTrustResultSchema,
      );
    },

    async listMcpServerStatuses(params: SparkAgentListMcpServerStatusesParams) {
      const requestMcpList = async (options?: { omitMcpServers?: boolean; omitMode?: boolean }) => {
        const client = await getMcpStatusClient();
        // The management directory is only a process carrier; first register the actual probe target of this time, so the reverse authorization can validate ownership precisely.
        // Placed inside the retry closure, so neither a compat retry nor a process rebuild misses the registration.
        rememberClientTarget(client, params);
        return client.request(
          zcodeProtocolMethods.mcpList,
          {
            workspace: buildWorkspaceRef(params),
            ...(params.mcpServers !== undefined && !options?.omitMcpServers
              ? { mcpServers: params.mcpServers }
              : {}),
            ...(params.mode !== undefined && !options?.omitMode ? { mode: params.mode } : {}),
          },
          sparkMcpListResultSchema,
        );
      };
      try {
        return await requestMcpList();
      } catch (error) {
        const unrecognizedKeys = getUnrecognizedTopLevelKeys(error);
        if (params.mode === "status" && unrecognizedKeys.includes("mode")) {
          // When an old Agent does not recognize status-only, omitting mode and retrying would fall back to the default connect,
          // re-run replace convergence and may disconnect an MCP that the UI explicitly sent but that does not exist in the old Agent's config;
          // a stable error code is preserved across the host RPC, for the UI to stop polling that cannot succeed.
          logger.warn(undefined, "The old Agent does not support MCP status-only, skipping the compatibility retry that would change the connection set", {
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          throw new SparkAgentMcpStatusModeUnsupportedError();
        }
        if (
          (params.mode !== undefined && unrecognizedKeys.includes("mode")) ||
          (params.mcpServers !== undefined && unrecognizedKeys.includes("mcpServers"))
        ) {
          const omitMode = unrecognizedKeys.includes("mode");
          const omitMcpServers = unrecognizedKeys.includes("mcpServers");
          if (omitMcpServers && params.mcpServers?.some((server) => server.scope === "workspace")) {
            throw new Error("workspace_mcp_trust_unavailable");
          }
          logger.warn(undefined, "The MCP status list hit the old/new protocol compatibility retry", {
            omittedKeys: [...(omitMode ? ["mode"] : []), ...(omitMcpServers ? ["mcpServers"] : [])],
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          return await requestMcpList({
            omitMcpServers,
            omitMode,
          });
        }
        if (!isProtocolRequestTimeout(error, zcodeProtocolMethods.mcpList)) {
          throw error;
        }
        logger.warn(undefined, "The MCP status list request timed out, restarting the unresponsive agent and retrying once", {
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
          message: error instanceof Error ? error.message : String(error),
        });
        return await requestMcpList();
      }
    },

    async listPlugins(params: SparkAgentPluginViewParams) {
      const requestPluginsList = async () => {
        const client = await getPluginManagementClient();
        // plugins/list reads only local plugin metadata, and like mcp/list uses the default protocol timeout,
        // so a stale client can trigger reclaim and retry within a reasonable time, instead of being held by the 5-minute marketplace I/O timeout.
        return client.request(
          zcodeProtocolMethods.pluginsList,
          {
            workspace: buildWorkspaceRef(params),
            ...(params.configScope ? { configScope: params.configScope } : {}),
          },
          sparkPluginsListResultSchema,
        );
      };
      try {
        return await requestPluginsList();
      } catch (error) {
        if (!isProtocolRequestTimeout(error, zcodeProtocolMethods.pluginsList)) {
          throw error;
        }
        logger.warn(undefined, "The plugin list request timed out, restarting the unresponsive agent and retrying once", {
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
          message: error instanceof Error ? error.message : String(error),
        });
        // The plugin list reads only CLI plugin metadata. If the old agent process is still alive but the protocol does not reply,
        // after the first plugins/list timeout the stale client cannot keep being reused. The process manager reclaims that client on timeout,
        // and here the idempotent list request is retried once, so the settings page can recover automatically from the restarted app-server.
        return await requestPluginsList();
      }
    },

    async getPluginReferenceCatalog(params: SparkAgentPluginReferenceCatalogParams) {
      // The Plugin reference catalog must hit the workspace agent client that holds the session records
      // (getReadOnlyClient prefers reusing the active client), and cannot go through the independent plugin management process --
      // that process has no session at all, and the session-owned catalog would never be found.
      const client = await getReadOnlyClient(params);
      return requestPluginReferenceCatalog(client, {
        workspace: buildWorkspaceRef(params),
        ...(params.sessionId ? { sessionId: params.sessionId } : {}),
      });
    },

    async getSkillReferenceCatalog(params: SparkAgentSkillReferenceCatalogParams) {
      // Like Plugin references, the Session snapshot exists only in the workspace agent process; the independent management process
      // has no resident Session and cannot serve as the conversation authority.
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.skillsReferenceCatalog,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.sessionId ? { sessionId: params.sessionId } : {}),
        },
        zcodeSkillsReferenceCatalogResultSchema,
      );
    },

    async openMcpUiInstance(params) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiOpenInstance,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          accountContext: params.accountContext,
          resourceUri: params.resourceUri,
          ownerWebContentsId: params.ownerWebContentsId,
        },
        sparkMcpUiOpenInstanceResultSchema,
      );
    },
    async validateMcpUiInstance(params) {
      const client = await getReadOnlyClient(params);
      await client.request(
        zcodeProtocolMethods.mcpUiValidateInstance,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          pluginId: params.pluginId,
          serverName: params.serverName,
          instance: params.instance,
        },
        mcpUiEmptyResultSchema,
      );
    },
    async recycleMcpUiInstance(params) {
      const client = await getReadOnlyClient(params);
      const result = await client.request(
        zcodeProtocolMethods.mcpUiCloseInstance,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          pluginId: params.pluginId,
          serverName: params.serverName,
          instance: params.instance,
          onlyIfIdle: true,
        },
        sparkMcpUiCloseInstanceResultSchema,
      );
      return result.closed;
    },
    async closeMcpUiInstance(params) {
      const client = await getReadOnlyClient(params);
      await client.request(
        zcodeProtocolMethods.mcpUiCloseInstance,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          pluginId: params.pluginId,
          serverName: params.serverName,
          instance: params.instance,
        },
        sparkMcpUiCloseInstanceResultSchema,
      );
    },
    async readMcpResource(params: SparkAgentReadMcpResourceParams) {
      // Like Skill / Plugin references, the session's frozen catalog exists only in the workspace agent process.
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpReadResource,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          uri: params.uri,
        },
        sparkMcpReadResourceResultSchema,
      );
    },

    async sampleMcpApp(params) {
      const client = await getReadOnlyClient(params, "existing-only");
      const { workspacePath: _path, workspaceIdentity: _identity, ...bound } = params;
      const wire = { ...bound, workspace: buildWorkspaceRef(params) };
      try {
        return await client.request(
          zcodeProtocolMethods.mcpUiSampling,
          wire,
          sparkMcpUiSamplingResultSchema,
          { timeoutMs: MCP_APPS_SAMPLING_TRANSPORT_TIMEOUT_MS },
        );
      } catch (error) {
        // A timeout/channel failure cancels only the original call, and must not recover the Agent and re-initiate sampling.
        const { request: _request, ...cancelParams } = wire;
        void client
          .request(
            zcodeProtocolMethods.mcpUiCancelSampling,
            cancelParams,
            sparkMcpUiCancelCallResultSchema,
          )
          .catch(() => undefined);
        throw error;
      }
    },
    async cancelMcpAppSampling(params) {
      const client = await getReadOnlyClient(params, "existing-only");
      const { workspacePath: _path, workspaceIdentity: _identity, ...bound } = params;
      return client.request(
        zcodeProtocolMethods.mcpUiCancelSampling,
        { ...bound, workspace: buildWorkspaceRef(params) },
        sparkMcpUiCancelCallResultSchema,
      );
    },
    async callMcpToolForUi(params: SparkAgentCallMcpToolForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiCallTool,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          toolName: params.toolName,
          ...(params.arguments ? { arguments: params.arguments } : {}),
          callId: params.callId,
        },
        sparkMcpUiCallToolResultSchema,
      );
    },

    async cancelMcpToolCallForUi(params: SparkAgentCancelMcpToolCallForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiCancelCall,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          callId: params.callId,
        },
        sparkMcpUiCancelCallResultSchema,
      );
    },

    async readMcpResourceForUi(params: SparkAgentReadMcpResourceForUiParams) {
      // The same process as callMcpToolForUi: ownership (pluginId <-> serverName), the mimeType whitelist and the 8 MiB cap all fail closed on the agent side.
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiReadResource,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          uri: params.uri,
        },
        sparkMcpUiReadResourceResultSchema,
      );
    },

    async listMcpResourcesForUi(params: SparkAgentListMcpResourcesForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiListResources,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          ...(params.cursor ? { cursor: params.cursor } : {}),
        },
        sparkMcpUiListResourcesResultSchema,
      );
    },

    async listMcpResourceTemplatesForUi(params: SparkAgentListMcpResourcesForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiListResourceTemplates,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          ...(params.cursor ? { cursor: params.cursor } : {}),
        },
        sparkMcpUiListResourceTemplatesResultSchema,
      );
    },

    async subscribeMcpResourceForUi(params: SparkAgentMcpResourceSubscriptionForUiParams) {
      // The subscription is registered on the agent side (reference-counted by server / uri and replayed on reconnect); the host only forwards the identity triple.
      const client = await getReadOnlyClient(params);
      await client.request(
        zcodeProtocolMethods.mcpUiSubscribeResource,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
          uri: params.uri,
        },
        sparkMcpUiResourceSubscriptionResultSchema,
      );
    },

    async unsubscribeMcpResourceForUi(params: SparkAgentMcpResourceSubscriptionForUiParams) {
      const client = await getReadOnlyClient(params);
      await client.request(
        zcodeProtocolMethods.mcpUiUnsubscribeResource,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
          uri: params.uri,
        },
        sparkMcpUiResourceSubscriptionResultSchema,
      );
    },

    async registerAppToolsForUi(params: SparkAgentRegisterAppToolsForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiRegisterAppTools,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
          tools: params.tools,
        },
        sparkMcpUiRegisterAppToolsResultSchema,
      );
    },

    async unregisterAppToolsForUi(params: SparkAgentAppToolInstanceForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiUnregisterAppTools,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
        },
        sparkMcpUiUnregisterAppToolsResultSchema,
      );
    },

    async claimAppToolCallForUi(params: SparkAgentAppToolCallForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiClaimAppToolCall,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
          callId: params.callId,
        },
        sparkMcpUiAppToolAcceptedResultSchema,
      );
    },

    async resolveAppToolCallForUi(params: SparkAgentResolveAppToolCallForUiParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.mcpUiResolveAppToolCall,
        {
          workspace: buildWorkspaceRef(params),
          sessionId: params.sessionId,
          instance: params.instance,
          pluginId: params.pluginId,
          serverName: params.serverName,
          scopeId: params.scopeId,
          generation: params.generation,
          callId: params.callId,
          ...(params.result ? { result: params.result } : {}),
          ...(params.error ? { error: params.error } : {}),
        },
        sparkMcpUiAppToolAcceptedResultSchema,
      );
    },

    async listPluginUiSurfaces(params: SparkAgentWorkspaceTarget) {
      // The panel can be opened only when a session exists, at which point the workspace agent necessarily exists; read its resolved manifest through the read-only client,
      // and do not use the independent plugin management process (it has no start/stop state context for this workspace, for the same reason as mcp/readResource).
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.pluginsListUiSurfaces,
        { workspace: buildWorkspaceRef(params) },
        sparkPluginsListUiSurfacesResultSchema,
      );
    },

    // The GUI hub of saved workflows: on the same workspace agent client path
    // as the Skill catalog; the files are in the workspace, and a remote workspace is scanned in the remote process.
    // Global tier: the carrier is chosen by resolveSavedWorkflowCarrier,
    // and `scope` is pushed down only when defined.
    async listSavedWorkflows(params: SparkAgentListSavedWorkflowsParams) {
      const { client, workspace } = await resolveSavedWorkflowCarrier(params);
      return client.request(
        zcodeProtocolMethods.workflowsList,
        { workspace, ...savedWorkflowScopeParam(params) },
        sparkWorkflowsListResultSchema,
      );
    },

    async getSavedWorkflow(params: SparkAgentGetSavedWorkflowParams) {
      const { client, workspace } = await resolveSavedWorkflowCarrier(params);
      return client.request(
        zcodeProtocolMethods.workflowsGet,
        { workspace, name: params.name, ...savedWorkflowScopeParam(params) },
        sparkWorkflowsGetResultSchema,
      );
    },

    async updateSavedWorkflowMeta(params: SparkAgentUpdateSavedWorkflowMetaParams) {
      const { client, workspace } = await resolveSavedWorkflowCarrier(params);
      return client.request(
        zcodeProtocolMethods.workflowsUpdateMeta,
        { workspace, name: params.name, meta: params.meta, ...savedWorkflowScopeParam(params) },
        sparkWorkflowsUpdateMetaResultSchema,
      );
    },

    async deleteSavedWorkflow(params: SparkAgentDeleteSavedWorkflowParams) {
      const { client, workspace } = await resolveSavedWorkflowCarrier(params);
      return client.request(
        zcodeProtocolMethods.workflowsDelete,
        { workspace, name: params.name, ...savedWorkflowScopeParam(params) },
        sparkWorkflowsDeleteResultSchema,
      );
    },

    async listSavedWorkflowRuns(params: SparkAgentListSavedWorkflowRunsParams) {
      const { client, workspace } = await resolveSavedWorkflowCarrier(params);
      return client.request(
        zcodeProtocolMethods.workflowsRuns,
        {
          workspace,
          ...(params.name === undefined ? {} : { name: params.name }),
          limit: params.limit,
          ...savedWorkflowScopeParam(params),
        },
        sparkWorkflowsRunsResultSchema,
      );
    },

    // Move a global-tier item back to the project tier (this one direction only):
    // `workspace` is mandatory, being both the carrier and the target project (the protocol handler computes the project root from it), so it goes
    // straight through getReadOnlyClient(params), without global carrier selection.
    async moveSavedWorkflow(params: SparkAgentMoveSavedWorkflowParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.workflowsMove,
        { workspace: buildWorkspaceRef(params), name: params.name },
        sparkWorkflowsMoveResultSchema,
      );
    },

    // 'Save directly' on the completion card (docs/dynamic-workflow/transcript-and-notifications.md): it must hit
    // the agent client of **the workspace this run belongs to** -- the script is read from that process's journal, and the same for the global tier
    // (the landing point is computed by the agent by scope, independent of the carrier). So it goes straight through getReadOnlyClient, without global carrier selection.
    async saveSavedWorkflowFromRun(params: SparkAgentSaveSavedWorkflowFromRunParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.workflowsSave,
        {
          workspace: buildWorkspaceRef(params),
          runId: params.runId,
          name: params.name,
          meta: params.meta,
          ...(params.scope === undefined ? {} : { scope: params.scope }),
          ...(params.overwrite === undefined ? {} : { overwrite: params.overwrite }),
        },
        sparkWorkflowsSaveResultSchema,
      );
    },

    async findSavedWorkflowForRun(params: SparkAgentFindSavedWorkflowForRunParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        zcodeProtocolMethods.workflowsForRun,
        {
          workspace: buildWorkspaceRef(params),
          runId: params.runId,
          ...(params.candidates === undefined ? {} : { candidates: [...params.candidates] }),
        },
        sparkWorkflowsForRunResultSchema,
      );
    },

    async resolveSuggestedPluginReference(params: SparkAgentResolveSuggestedPluginReferenceParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsResolveSuggestedReference,
        {
          workspace: buildWorkspaceRef(params),
          stableId: params.stableId,
          operationId: params.operationId,
          clientMode: params.clientMode,
          deliveryKind: params.deliveryKind,
        },
        sparkPluginsResolveSuggestedReferenceResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    onDynamicPluginOperationProgress(operationId: string) {
      return getPluginOperationProgressEmitter(operationId).event;
    },

    async collectLocalRuntimeChildProcesses(signal?: AbortSignal) {
      const managed = [processManager, pluginProcessManager, mcpStatusProcessManager]
        .flatMap((manager) => manager.listManagedProcesses())
        .filter(
          (runtime) => !runtime.client.isDisposed && !runtime.client.storageStartup.isWaiting,
        );
      return Promise.all(
        managed.map(async (runtime) => {
          let children: SparkProcessChildProcess[] = [];
          try {
            const result = await runtime.client.request(
              zcodeProtocolMethods.processChildProcesses,
              {},
              sparkProcessChildProcessesResultSchema,
              { timeoutMs: CHILD_PROCESSES_REQUEST_TIMEOUT_MS, lifecycle: "observation", signal },
            );
            children = result.processes;
          } catch {
            // An old CLI does not recognize the method or the runtime is busy: for this round all of that Agent's descendants are attributed to cli, without affecting other runtimes.
          }
          return {
            pid: runtime.pid,
            provider: SPARK_AGENT_PROVIDER,
            workspacePath: runtime.workspacePath,
            ...(runtime.lane ? { lane: runtime.lane } : {}),
            children,
          };
        }),
      );
    },

    async getPluginsOverview(params: SparkAgentPluginViewParams) {
      const client = await getPluginManagementClient();
      // The extension summary is requested only from a CLI that declares the capability bit (docs/plugins/plugin-publishing.md section 4.3): both parameters and results are
      // strict, an old CLI receiving the new parameter rejects the whole call; when not wanted the CLI also does not carry it, and old services do not parse the new key.
      const includeExtensionSummary = await supportsPluginExtensionSummary(client);
      return client.request(
        zcodeProtocolMethods.pluginsOverview,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.configScope ? { configScope: params.configScope } : {}),
          ...(includeExtensionSummary ? { includeExtensionSummary: true } : {}),
        },
        sparkPluginsOverviewResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async addPluginMarketplace(params: SparkAgentAddPluginMarketplaceParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsMarketplaceAdd,
        {
          workspace: buildWorkspaceRef(params),
          source: params.source,
          ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
          ...(params.operationId ? { operationId: params.operationId } : {}),
        },
        sparkPluginsMarketplaceMutationResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async removePluginMarketplace(params: SparkAgentRemovePluginMarketplaceParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsMarketplaceRemove,
        {
          workspace: buildWorkspaceRef(params),
          marketplace: params.marketplace,
        },
        sparkPluginsMarketplaceMutationResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async updatePluginMarketplace(params: SparkAgentUpdatePluginMarketplaceParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsMarketplaceUpdate,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.marketplace ? { marketplace: params.marketplace } : {}),
          ...(params.operationId ? { operationId: params.operationId } : {}),
        },
        sparkPluginsMarketplaceMutationResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async installPlugin(params: SparkAgentInstallPluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsInstall,
        {
          workspace: buildWorkspaceRef(params),
          pluginName: params.pluginName,
          marketplace: params.marketplace,
          ...(params.scope ? { scope: params.scope } : {}),
          ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
          ...(params.operationId ? { operationId: params.operationId } : {}),
        },
        sparkPluginsInstallResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async cancelPluginOperation(params: SparkAgentCancelPluginOperationParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsCancelOperation,
        { operationId: params.operationId },
        sparkPluginsCancelOperationResultSchema,
        { timeoutMs: PLUGIN_OPERATION_CANCEL_REQUEST_TIMEOUT_MS },
      );
    },

    async uninstallPlugin(params: SparkAgentUninstallPluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsUninstall,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.pluginId ? { pluginId: params.pluginId } : {}),
          ...(params.pluginName ? { pluginName: params.pluginName } : {}),
          ...(params.marketplace ? { marketplace: params.marketplace } : {}),
          ...(params.removeCache !== undefined ? { removeCache: params.removeCache } : {}),
        },
        sparkPluginsUninstallResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async updatePlugin(params: SparkAgentUpdatePluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsUpdate,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.pluginId ? { pluginId: params.pluginId } : {}),
          ...(params.marketplace ? { marketplace: params.marketplace } : {}),
        },
        sparkPluginsInstallResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async restoreBuiltinPlugin(params: SparkAgentRestoreBuiltinPluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsRestoreBuiltin,
        {
          workspace: buildWorkspaceRef(params),
          pluginId: params.pluginId,
        },
        sparkPluginsRestoreBuiltinResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async configurePlugin(params: SparkAgentConfigurePluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsConfigure,
        {
          workspace: buildWorkspaceRef(params),
          pluginId: params.pluginId,
          options: params.options,
          ...(params.clearOptionKeys?.length ? { clearOptionKeys: params.clearOptionKeys } : {}),
          ...(params.scope ? { scope: params.scope } : {}),
          ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
        },
        sparkPluginsConfigureResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async resetPluginConfig(params: SparkAgentResetPluginConfigParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsResetConfig,
        {
          workspace: buildWorkspaceRef(params),
          pluginId: params.pluginId,
          ...(params.scope ? { scope: params.scope } : {}),
        },
        sparkPluginsConfigureResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async validatePlugin(params: SparkAgentValidatePluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsValidate,
        {
          workspace: buildWorkspaceRef(params),
          ...(params.pluginName ? { pluginName: params.pluginName } : {}),
          ...(params.marketplace ? { marketplace: params.marketplace } : {}),
          ...(params.source ? { source: params.source } : {}),
        },
        sparkPluginsValidateResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async describePlugin(params: SparkAgentDescribePluginParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsDescribe,
        {
          workspace: buildWorkspaceRef(params),
          marketplace: params.marketplace,
          pluginName: params.pluginName,
        },
        sparkPluginsDescribeResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async setPluginEnabled(params: SparkAgentSetPluginEnabledParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsSetEnabled,
        {
          workspace: buildWorkspaceRef(params),
          pluginId: params.pluginId,
          enabled: params.enabled,
          ...(params.operationId ? { operationId: params.operationId } : {}),
          ...(params.scope ? { scope: params.scope } : {}),
        },
        sparkPluginsSetEnabledResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async setWorkspacePluginTrust(params: SparkAgentSetWorkspacePluginTrustParams) {
      const client = await getPluginManagementClient();
      return client.request(
        zcodeProtocolMethods.pluginsWorkspaceTrust,
        {
          workspace: buildWorkspaceRef(params),
          pluginRoot: params.pluginRoot,
          declarationDigest: params.declarationDigest,
          trusted: params.trusted,
        },
        sparkPluginsWorkspaceTrustResultSchema,
        { timeoutMs: PLUGIN_MANAGEMENT_REQUEST_TIMEOUT_MS },
      );
    },

    async listAutomations(params: SparkAgentWorkspaceTarget) {
      return automationService.list(params);
    },

    async listAllAutomations() {
      return automationService.list();
    },

    async createAutomation(params: SparkAgentCreateAutomationParams) {
      return automationService.create({
        projectId: params.projectId,
        title: params.title,
        cronExpr: params.cronExpr,
        relativeDelayMinutes: params.relativeDelayMinutes,
        prompt: params.prompt,
        modelSelection: params.modelSelection,
        mode: params.mode as SparkTaskMode | undefined,
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
        recurring: params.recurring ?? true,
        maxRuns: params.maxRuns,
        endAt: params.endAt,
        scheduleRule: params.scheduleRule,
      });
    },

    async updateAutomation(params: SparkAgentUpdateAutomationParams) {
      return automationService.update(
        params.automationId,
        {
          title: params.title,
          cronExpr: params.cronExpr,
          prompt: params.prompt,
          modelSelection: params.modelSelection,
          mode: params.mode === null ? null : (params.mode as SparkTaskMode | undefined),
          recurring: params.recurring,
          maxRuns: params.maxRuns,
          endAt: params.endAt,
          scheduleRule: params.scheduleRule,
          scheduleEditedByUser: params.scheduleEditedByUser,
        },
        // Ownership check: write operations must be limited to the caller's current workspace, and crossing workspaces beyond authority is forbidden.
        {
          workspacePath: params.workspacePath,
          workspaceIdentity: params.workspaceIdentity,
        },
      );
    },

    async deleteAutomation(params: SparkAgentAutomationIdParams) {
      await automationService.delete(params.automationId, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
    },

    async setAutomationEnabled(params: SparkAgentSetAutomationEnabledParams) {
      return automationService.setEnabled(params.automationId, params.enabled, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
    },

    async restartAutomation(params: SparkAgentAutomationIdParams) {
      return automationService.restart(params.automationId, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
    },

    async runAutomationNow(params: SparkAgentAutomationIdParams) {
      const dispatch = options?.onAutomationManualRunRequested;
      if (!dispatch) {
        // runNow first writes a manual run and takes the single-flight claim; the dispatcher
        // A missing one is a synchronously decidable config error, and must fail before claiming, without relying on stale-crash reclaim.
        throw new Error("Automation immediate dispatcher is unavailable.");
      }
      const claimed = await automationService.runNow(params.automationId, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
      if (!claimed) {
        // Once single-flight rejects a duplicate run, the old empty success return would be misjudged by the UI as
        // a new run having been enqueued, showing 'triggered' once on every repeated click.
        return { status: "duplicate" as const };
      }
      await dispatch(claimed);
      return { status: "queued" as const };
    },

    async listAutomationRuns(params: SparkAgentAutomationIdParams) {
      return automationService.listRuns(params.automationId, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
    },

    async deleteAutomationRun(params: SparkAgentDeleteAutomationRunParams) {
      return automationService.deleteRun(params.runId, {
        workspacePath: params.workspacePath,
        workspaceIdentity: params.workspaceIdentity,
      });
    },

    async generateWorkspaceText(params: SparkAgentGenerateWorkspaceTextParams) {
      const client = await getClient(params);
      // The Worker reads Spark Built-in / Personal Config itself; before execution the Host only ensures the Account Config Overlay formed by account state
      // is synced, to avoid a new process first creating the Model from the old plan state.
      await ensureAccountProviderConfigSynced({
        client,
        reason: "workspace_generate_text",
        workspace: params,
        refreshRegistry: true,
      });
      const operationId = params.signal ? randomUUID() : undefined;
      const cancel = () => {
        if (!operationId) return;
        void client
          .request(
            zcodeProtocolMethods.workspaceCancelGenerateText,
            { operationId },
            sparkWorkspaceCancelGenerateTextResultSchema,
            { timeoutMs: 5_000 },
          )
          .catch((error: unknown) => {
            // Cancellation is a best-effort control-plane operation, and a failure must not override the caller's original AbortError;
            // keep a debug trace to tell 'local stop waiting' from 'the CLI has received the cancel'.
            logger.debug(undefined, "Failed to send the workspace model request cancel notice", {
              operationId,
              workspaceKey: resolveWorkspaceKey(params),
              error: error instanceof Error ? error.message : String(error),
            });
          });
      };
      params.signal?.addEventListener("abort", cancel, { once: true });
      try {
        return await client.request(
          zcodeProtocolMethods.workspaceGenerateText,
          {
            workspace: buildWorkspaceRef(params),
            selection: params.selection,
            ...(params.prompt ? { prompt: params.prompt } : {}),
            ...(params.messages ? { messages: params.messages } : {}),
            ...(params.tools ? { tools: params.tools } : {}),
            querySource: params.querySource,
            ...(params.maxOutputTokens ? { maxOutputTokens: params.maxOutputTokens } : {}),
            ...(operationId ? { operationId } : {}),
          },
          sparkWorkspaceGenerateTextResultSchema,
          // When timeoutMs is not passed, the protocol client's default 3-minute timeout would fire on a thinking model's long request
          // before the caller's own deadline, and be misjudged stale by onRequestTimeout and kill the process.
          // When the caller explicitly passes requestTimeoutMs (its own deadline + a cancel buffer), that prevails.
          {
            signal: params.signal,
            ...(params.requestTimeoutMs ? { timeoutMs: params.requestTimeoutMs } : {}),
          },
        );
      } finally {
        params.signal?.removeEventListener("abort", cancel);
      }
    },

    async testModelConnectivity(params: SparkAgentTestModelConnectivityParams) {
      const client = await getClient(params);
      await ensureAccountProviderConfigSynced({
        client,
        reason: "provider_test_model_connectivity",
        workspace: params,
        refreshRegistry: true,
      });
      return client.request(
        zcodeProtocolMethods.providerTestModelConnectivity,
        {
          workspace: buildWorkspaceRef(params),
          selection: params.selection,
        },
        sparkProviderTestModelConnectivityResultSchema,
        { signal: params.signal },
      );
    },

    async sendPrompt(params: SparkAgentSendPromptParams) {
      const startedAt = Date.now();
      const client = await getClient(params);
      await ensureAccountProviderConfigSynced({
        client,
        reason: "session_send",
        workspace: params,
        refreshRegistry: true,
      });
      const sessionTraceId = params.sessionTraceId?.trim() || getSessionTraceId(params);
      const logTraceId = sessionTraceId ?? params.inputId;
      const browserAmbientContext =
        params.browserAmbientContext ??
        (await collectBrowserAmbientContext(options?.browserControlExecutor, {
          sessionId: params.sessionId,
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          ...(params.remoteSessionId ? { remoteSessionId: params.remoteSessionId } : {}),
          ...(params.clientMode ? { clientMode: params.clientMode } : {}),
        }));
      const protocolParams: SparkAgentSendPromptParams = {
        ...params,
        ...(browserAmbientContext ? { browserAmbientContext } : {}),
      };
      logger.info(logTraceId, "Spark Agent session/send started", {
        attachmentCount: params.attachments?.length ?? 0,
        hasBrowserAmbientContext: browserAmbientContext !== undefined,
        inputId: params.inputId,
        queryId: params.queryId ?? null,
        sessionId: params.sessionId,
        sessionTraceId: sessionTraceId ?? null,
        textLength: params.content.length,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        const result = await client.request(
          zcodeProtocolMethods.sessionSend,
          buildSessionSendParams(protocolParams),
          sparkSessionSendResultSchema,
        );
        logger.info(logTraceId, "Spark Agent session/send ACK", {
          durationMs: Date.now() - startedAt,
          inputId: params.inputId,
          queryId: params.queryId ?? null,
          sessionId: params.sessionId,
          sessionTraceId: sessionTraceId ?? null,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return result;
      } catch (error) {
        // When an old CLI rejects basis, a strip-and-retry would re-admit the old model from before the asynchronous resolution.
        // It must fail explicitly before optional-field compat handling; the first schema rejection has not yet admitted the input.
        if (
          protocolParams.modelSelectionBasis &&
          getUnrecognizedTopLevelKeys(error).includes("modelSelectionBasis")
        ) {
          throw new SparkAgentModelSelectionBasisUnsupportedError(error);
        }
        const compatFields = getSessionSendCompatFields(error);
        if (compatFields.length > 0) {
          logger.warn(logTraceId, "Spark Agent session/send hit the old/new protocol compatibility retry", {
            compatFields,
            durationMs: Date.now() - startedAt,
            sessionId: params.sessionId,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          const result = await client.request(
            zcodeProtocolMethods.sessionSend,
            buildSessionSendParams(protocolParams, new Set(compatFields)),
            sparkSessionSendResultSchema,
          );
          return result;
        }
        logger.warn(logTraceId, "Spark Agent session/send failed", {
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
          inputId: params.inputId,
          queryId: params.queryId ?? null,
          sessionId: params.sessionId,
          sessionTraceId: sessionTraceId ?? null,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        throw error;
      }
    },

    async compactSession(params: SparkAgentCompactParams) {
      const startedAt = Date.now();
      const client = await getClient(params);
      const sessionTraceId = getSessionTraceId(params);
      logger.info(sessionTraceId ?? params.inputId, "ZCode Protocol session/compact started", {
        inputId: params.inputId,
        sessionId: params.sessionId,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        const result = await client.request(
          zcodeProtocolMethods.sessionCompact,
          buildSessionCompactParams(params),
          sparkSessionCompactResultSchema,
          {
            // The model maintenance state of compact may enter a minutes-long window; what is relaxed here is the ACK boundary,
            // and the terminal state is still pushed by the session timeline / snapshot, and must not be taken as a synchronous compact result.
            timeoutMs: SESSION_COMPACT_REQUEST_TIMEOUT_MS,
          },
        );
        logger.info(sessionTraceId ?? params.inputId, "ZCode Protocol session/compact ACK", {
          durationMs: Date.now() - startedAt,
          inputId: params.inputId,
          sessionId: params.sessionId,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return result;
      } catch (error) {
        logger.warn(sessionTraceId ?? params.inputId, "ZCode Protocol session/compact failed", {
          durationMs: Date.now() - startedAt,
          error: error instanceof Error ? error.message : String(error),
          inputId: params.inputId,
          sessionId: params.sessionId,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        throw error;
      }
    },

    async goalSession(params: SparkAgentGoalParams) {
      const startedAt = Date.now();
      const client = await getClient(params);
      logger.info(params.inputId, "Started requesting ZCode Protocol session/goal", {
        action: params.action,
        hasObjective: Boolean(params.objective?.trim()),
        sessionId: params.sessionId,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        const result = await client.request(
          zcodeProtocolMethods.sessionGoal,
          {
            sessionId: params.sessionId,
            inputId: params.inputId,
            action: params.action,
            objective: params.objective,
            expectedRevision: params.expectedRevision,
          },
          sparkSessionGoalResultSchema,
        );
        logger.info(params.inputId, "ZCode Protocol session/goal finished", {
          action: params.action,
          durationMs: Date.now() - startedAt,
          messageCount: result.snapshot.messages.length,
          responseLength: result.response?.length ?? 0,
          sessionId: params.sessionId,
          startedTurn: result.startedTurn,
          status: result.snapshot.session.status,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return result;
      } catch (error) {
        logger.warn(params.inputId, "ZCode Protocol session/goal failed", {
          action: params.action,
          durationMs: Date.now() - startedAt,
          message: error instanceof Error ? error.message : String(error),
          sessionId: params.sessionId,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        throw error;
      }
    },

    async closeSession(
      params: SparkAgentSessionTarget & {
        expectedPersistence?: "deferred" | "immediate";
      },
    ): Promise<boolean> {
      const client = await getClient(params);
      const result = await client.request(
        zcodeProtocolMethods.sessionClose,
        {
          sessionId: params.sessionId,
          ...(params.expectedPersistence
            ? { expectedPersistence: params.expectedPersistence }
            : {}),
        },
        sparkSessionCloseResultSchema,
      );
      // Compatible with an Agent that does not yet return the closed field but has successfully performed an ordinary close.
      return result.closed ?? true;
    },

    async releaseSessionsUnderDirectory(params) {
      // Never start the CLI for an unload: with no process there is no resident session.
      const client = processManager.getExistingClient(params);
      if (!client || client.isDisposed) return { released: [], busy: [] };
      return await client.request(
        zcodeProtocolMethods.sessionReleaseUnderDirectory,
        { directory: params.directory },
        sparkSessionReleaseUnderDirectoryResultSchema,
      );
    },

    async queryCommandResult(params) {
      // The command result is a fact of the CLI; when the process has exited, start it read-only to read the persisted command record.
      const client = await getReadOnlyClient(params);
      const result = await client.request(
        V4_METHODS.commandsQuery,
        commandsQueryParamsSchema.parse({ commands: [params.key] }),
        commandsQueryResultSchema,
      );
      return result.results[0]?.result ?? "unknown";
    },

    async setModel(params: SparkAgentSetModelParams) {
      const startedAt = Date.now();
      const client = await getClient(params);
      logger.info(undefined, "Started requesting ZCode Protocol session/setModel", {
        expectedRevision: params.expectedRevision ?? null,
        persistAsWorkspaceLastUsed: params.persistAsWorkspaceLastUsed ?? null,
        requestedModel: formatModelSelectionForLog(params.model),
        sessionId: params.sessionId,
        workspaceKey: resolveWorkspaceKey(params),
        workspacePath: params.workspacePath,
      });
      try {
        const snapshot = await client.request(
          zcodeProtocolMethods.sessionSetModel,
          {
            sessionId: params.sessionId,
            model: params.model,
            expectedRevision: params.expectedRevision,
            persistAsWorkspaceLastUsed: params.persistAsWorkspaceLastUsed,
          },
          sparkSessionStateSnapshotSchema,
        );
        logger.info(undefined, "ZCode Protocol session/setModel finished", {
          durationMs: Date.now() - startedAt,
          requestedModel: formatModelSelectionForLog(params.model),
          sessionId: params.sessionId,
          snapshotModel: formatModelSelectionForLog(snapshot.settings.model.current),
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        return snapshot;
      } catch (error) {
        logger.warn(undefined, "ZCode Protocol session/setModel failed", {
          durationMs: Date.now() - startedAt,
          message: error instanceof Error ? error.message : String(error),
          requestedModel: formatModelSelectionForLog(params.model),
          sessionId: params.sessionId,
          workspaceKey: resolveWorkspaceKey(params),
          workspacePath: params.workspacePath,
        });
        throw error;
      }
    },

    async setThoughtLevel(params: SparkAgentSetThoughtLevelParams) {
      const client = await getClient(params);
      const snapshot = await client.request(
        zcodeProtocolMethods.sessionSetThoughtLevel,
        {
          sessionId: params.sessionId,
          thoughtLevel: params.thoughtLevel,
          expectedRevision: params.expectedRevision,
          persistAsWorkspaceLastUsed: params.persistAsWorkspaceLastUsed,
        },
        sparkSessionStateSnapshotSchema,
      );
      return snapshot;
    },

    async setMode(params: SparkAgentSetModeParams) {
      const client = await getClient(params);
      return client.request(
        zcodeProtocolMethods.sessionSetMode,
        {
          sessionId: params.sessionId,
          mode: params.mode,
          expectedRevision: params.expectedRevision,
        },
        sparkSessionStateSnapshotSchema,
      );
    },

    // v128: AI comment review. Listing feeds the review card; resolve carries Chasin's explicit decision.
    async listStagedAiComments(params: SparkAgentListStagedAiCommentsParams) {
      const client = await getClient(params);
      return client.request<SparkAgentStagedAiComment[]>(zcodeProtocolMethods.aiCommentWatchListStaged, {
        root: params.root,
      });
    },

    async resolveStagedAiComment(params: SparkAgentResolveStagedAiCommentParams) {
      const client = await getClient(params);
      return client.request<SparkAgentResolveStagedAiCommentResult>(
        zcodeProtocolMethods.aiCommentWatchResolve,
        {
          root: params.root,
          id: params.id,
          action: params.action,
        },
      );
    },

    async respondSessionRuntimePreferences(
      params: SparkAgentRespondSessionRuntimePreferencesParams,
    ): Promise<void> {
      const pending = takePendingSessionRuntimePreferences(params.requestId);
      if (!pending) {
        logger.warn(undefined, "The runtime preference response found no pending request", {
          event: "zcode_agent.runtime_preferences.response_without_pending",
          module: "services.zcode_agent",
          requestId: params.requestId,
        });
        throw new Error(`Spark session runtime preferences request not found: ${params.requestId}`);
      }
      const responseContext = {
        event: "zcode_agent.runtime_preferences.host_response_received",
        module: "services.zcode_agent",
        requestId: params.requestId,
        scope: pending.request.scope,
        sessionId: pending.request.sessionId,
        workspaceKey: pending.workspaceKey,
      };
      if (params.resolution.status === "failed") {
        logger.warn(undefined, "The Host returned a runtime preference failure", {
          ...responseContext,
          error: params.resolution.message,
        });
        await pending.client.respondError(pending.protocolRequestId, {
          code: -32603,
          message: params.resolution.message,
        });
        return;
      }
      let preferences: SparkSessionRuntimePreferencesResult;
      try {
        preferences = sparkSessionRuntimePreferencesResultSchema.parse(
          params.resolution.preferences,
        );
        // App control capabilities belong to the current Host assembly, and cannot be declared by an external settings responder.
        preferences.appControlEnabled = Boolean(options?.resolveAppControlService?.());
        // The remote organization state is read by the remote Host; a client settings reply must not override local directory facts.
        if (
          pending.request.scope === "runtime-materialization" &&
          options?.resolveSessionDirectories
        ) {
          preferences.additionalDirectories = await resolveSessionDirectories(
            { ...pending.workspace, sessionId: pending.request.sessionId },
            pending.request.directorySessionId,
          );
        }
      } catch (error) {
        logger.warn(undefined, "The Host returned a runtime preference in an invalid format", {
          ...responseContext,
          error: error instanceof Error ? error.message : String(error),
        });
        await pending.client.respondError(pending.protocolRequestId, {
          code: -32603,
          message: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      // A send failure means the transport has closed, and must not be misjudged as a preference validation failure and trigger a second response.
      await pending.client.respond(pending.protocolRequestId, preferences);
      logger.info(undefined, "The runtime preference response was sent back to the Agent", responseContext);
    },

    onDynamicWorkspaceProviderRuntimeHeadersCancelled(params: SparkAgentWorkspaceTarget) {
      const key = resolveWorkspaceKey(params);
      let emitter = providerRuntimeHeadersCancelledEmitters.get(key);
      if (!emitter) {
        emitter = new Emitter<SparkProviderRuntimeHeadersCancelled>();
        providerRuntimeHeadersCancelledEmitters.set(key, emitter);
      }
      return emitter.event;
    },

    onDynamicSessionRuntimePreferencesRequest() {
      return (listener) => {
        const disposable = sessionRuntimePreferencesRequestEmitter.event(listener);
        for (const pending of pendingSessionRuntimePreferences.values()) {
          listener(pending.request);
        }
        return disposable;
      };
    },

    async respondProviderRuntimeHeaders(
      params: SparkAgentRespondProviderRuntimeHeadersParams,
    ): Promise<void> {
      const key = providerRuntimeHeadersRequestKey(params);
      const pending = pendingProviderRuntimeHeaders.get(key);
      if (!pending) {
        throw new Error(`Spark provider runtime headers request not found: ${params.requestId}`);
      }
      if (!pending.interactionRequired) {
        throw new Error("Provider runtime headers request does not require interaction");
      }
      if (pending.responding) {
        throw new Error(
          `Spark provider runtime headers response already pending: ${params.requestId}`,
        );
      }
      // Pending must not be deleted before waiting for account IO, otherwise a newly merged cancel notification would not find the request;
      // keep the identity until resolution completes, while avoiding the workspace/session consumers answering twice.
      pending.responding = true;
      if (!params.response.headersApplied) {
        pendingProviderRuntimeHeaders.delete(key);
        await pending.client.respond(pending.protocolRequestId, {
          headersApplied: false,
          ...(params.response.errorMessage ? { errorMessage: params.response.errorMessage } : {}),
        });
        return;
      }
      let accountRequestAuth: AccountRequestAuthMaterial | undefined;
      try {
        accountRequestAuth = await resolveAccountRequestAuth(pending.request);
      } catch (error) {
        if (pendingProviderRuntimeHeaders.get(key) !== pending) return;
        pendingProviderRuntimeHeaders.delete(key);
        logger.warn(undefined, "Failed to apply the Spark provider runtime headers", {
          modelId: pending.request.modelSelection.modelId,
          providerId: pending.request.providerId,
          requestId: pending.request.requestId,
          sessionId: pending.request.sessionId,
          error: error instanceof Error ? error.message : String(error),
          workspaceKey: resolveWorkspaceKey(pending.request.workspace),
        });
        await pending.client.respond(pending.protocolRequestId, {
          headersApplied: false,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        return;
      }
      if (pendingProviderRuntimeHeaders.get(key) !== pending) return;
      pendingProviderRuntimeHeaders.delete(key);
      const requestHeaders = {
        ...accountRequestAuth?.headers,
      };
      Object.assign(
        requestHeaders,
        allowRequestVerificationHeaders(params.response.runtimeProviderHeaders ?? {}),
      );
      const requestAuth =
        accountRequestAuth?.apiKey || Object.keys(requestHeaders).length > 0
          ? {
              ...(accountRequestAuth?.apiKey ? { apiKey: accountRequestAuth.apiKey } : {}),
              ...(accountRequestAuth?.apiKeyId ? { apiKeyId: accountRequestAuth.apiKeyId } : {}),
              ...(accountRequestAuth?.accountScope
                ? { accountScope: accountRequestAuth.accountScope }
                : {}),
              ...(Object.keys(requestHeaders).length > 0 ? { headers: requestHeaders } : {}),
            }
          : undefined;
      await pending.client.respond(
        pending.protocolRequestId,
        requestAuth
          ? { headersApplied: true, requestAuth }
          : { headersApplied: false, errorMessage: "Provider request auth is missing" },
      );
      const logContext = {
        modelId: pending.request.modelSelection.modelId,
        providerId: pending.request.providerId,
        requestId: pending.request.requestId,
        sessionId: pending.request.sessionId,
        ...(params.response.errorMessage ? { error: params.response.errorMessage } : {}),
        workspaceKey: resolveWorkspaceKey(pending.request.workspace),
      };
      if (requestAuth) {
        logger.info(undefined, "The Spark provider runtime headers were applied", logContext);
      } else {
        logger.warn(undefined, "Failed to apply the Spark provider runtime headers", logContext);
      }
    },

    onDynamicProviderRuntimeHeadersRequest(params: SparkAgentSessionTarget) {
      const emitter = getSessionEmitter(params);
      return (listener) => {
        const disposable = emitter.event((event) => {
          if (event.type !== "providerRuntimeHeaders.request") {
            return;
          }
          listener(event.request);
        });
        // Bug cause: a draft first-send starts the turn first and then binds the new sessionId to the React pane;
        // the provider runtime headers request may come before the pane's live subscription, and the old implementation only fired the event,
        // so although the request stayed in the pending map, the request-validation consumer never received it and the real model request could not be sent.
        // The live listener must be registered first and then the current session's pending requests re-delivered, sealing both the before and after windows.
        const pendingSessionPrefix = `${sessionEventKey(params)}\u0000`;
        for (const [key, pending] of pendingProviderRuntimeHeaders) {
          if (
            key.startsWith(pendingSessionPrefix) &&
            pending.interactionRequired &&
            !pending.responding
          ) {
            listener(pending.request);
          }
        }
        return disposable;
      };
    },

    onDynamicWorkspaceProviderRuntimeHeadersRequest(params: SparkAgentWorkspaceTarget) {
      const emitter = getProviderRuntimeHeadersWorkspaceEmitter(params);
      return (listener) => {
        const disposable = emitter.event((request) => {
          listener(request);
        });
        // Bug cause (the 2026-08-16 web remote-control hang): the session-level entry requires the subscriber to know the sessionId,
        // but a session newly created by web remote control has no pane on desktop, nobody on the desktop side subscribes, and the headers request
        // stays pending forever. The workspace-level subscription has the same semantics as the session-level one: register the live listener first,
        // then re-deliver pending by workspaceKey prefix, sealing the window where a request arrives before the subscription;
        // isolation is by workspaceKey (identity first), and cross-delivering requests of a remote workspace with the same path is forbidden.
        const pendingWorkspacePrefix = `${resolveWorkspaceKey(params)}\u0000`;
        for (const [key, pending] of pendingProviderRuntimeHeaders) {
          if (
            key.startsWith(pendingWorkspacePrefix) &&
            pending.interactionRequired &&
            !pending.responding
          ) {
            listener(pending.request);
          }
        }
        return disposable;
      };
    },

    onDynamicSessionEvent(params: SparkAgentSessionSubscribeParams) {
      const emitter = getSessionEmitter(params);
      return (listener) => {
        // The scope of cancelled / retryTimer is a single subscriber: when the caller disposes it cancels its own retry,
        // without affecting other subscribers on the shared emitter.
        let cancelled = false;
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        let subscriptionReady = false;
        const pendingLiveEvents: SparkAgentServiceEvent[] = [];
        const deliveredEventIds = new Set<string>();
        const deliveredEventIdOrder: string[] = [];
        const eventCoalescer =
          params.eventCoalescing?.mode === "background-summary"
            ? createBackgroundSessionEventCoalescer({
                emit: listener,
                flushDelayMs: params.eventCoalescing.intervalMs,
              })
            : null;

        const deliverToListener = (event: SparkAgentServiceEvent): void => {
          if (cancelled) {
            return;
          }
          if (event.type === "session.event") {
            const firstDelivery = rememberBoundedEventId(
              deliveredEventIds,
              deliveredEventIdOrder,
              event.event.eventId,
            );
            if (!firstDelivery) {
              return;
            }
          }
          // Performance optimization: a background task needs only low-frequency summaries, and the token/progress of an invisible task must not
          // wake the renderer at the same frequency; an active subscription has no eventCoalescing and stays real-time continuous.
          if (eventCoalescer) {
            eventCoalescer.accept(event);
            return;
          }
          listener(event);
        };

        const releaseBufferedLiveEvents = (): void => {
          if (subscriptionReady) {
            return;
          }
          subscriptionReady = true;
          const bufferedEvents = pendingLiveEvents.splice(0);
          for (const event of bufferedEvents) {
            deliverToListener(event);
          }
        };

        const subscription = emitter.event((event) => {
          if (cancelled) {
            return;
          }
          if (!subscriptionReady) {
            pendingLiveEvents.push(event);
            return;
          }
          deliverToListener(event);
        });

        const establishSubscription = async (attempt: number): Promise<void> => {
          if (cancelled) {
            return;
          }
          try {
            const client = await getReadOnlyClient(params);
            if (cancelled) {
              return;
            }
            const result = await client.request(
              zcodeProtocolMethods.sessionSubscribe,
              {
                sessionId: params.sessionId,
                deliveryKind: params.deliveryKind,
                afterSeq: params.afterSeq,
                includeSnapshot: params.includeSnapshot ?? false,
              },
              sparkSessionSubscribeResultSchema,
            );
            if (cancelled) {
              return;
            }
            const replayEvents = result.events
              .map((event) => normalizeSessionEventSeq(params, event))
              .sort((left, right) => left.seq - right.seq || left.timestamp - right.timestamp);
            // What session/subscribe returns is the current subscriber's own replay gap.
            // Replay must not fire to the shared emitter: it would re-broadcast historical events to other live subscribers,
            // causing a completed tool in the UI timeline to be inserted back after the current model output.
            for (const event of replayEvents) {
              deliverToListener({ type: "session.event", event });
            }
            if (result.snapshot) {
              deliverToListener({
                type: "snapshot",
                snapshot: result.snapshot,
              });
            }
            releaseBufferedLiveEvents();
          } catch (error) {
            if (cancelled) {
              return;
            }
            if (attempt >= SESSION_SUBSCRIBE_MAX_ATTEMPTS - 1) {
              // On a total failure log a warn so the problem is observable, rather than failing silently.
              console.warn(
                formatLogPrefix("spark-agent", process.pid),
                "Setting up the session subscription failed, the maximum retries were reached, giving up",
                {
                  sessionId: params.sessionId,
                  workspaceKey: resolveWorkspaceKey(params),
                  attempts: attempt + 1,
                  message: error instanceof Error ? error.message : String(error),
                },
              );
              // After a subscription failure, live events are no longer held back indefinitely; with no replay authority to fill the gap, only the continuous stream can be restored.
              releaseBufferedLiveEvents();
              return;
            }
            const delay = Math.min(
              SESSION_SUBSCRIBE_RETRY_BASE_DELAY_MS * 2 ** attempt,
              SESSION_SUBSCRIBE_RETRY_MAX_DELAY_MS,
            );
            retryTimer = setTimeout(() => {
              retryTimer = undefined;
              void establishSubscription(attempt + 1);
            }, delay);
          }
        };

        void establishSubscription(0);

        return {
          dispose() {
            cancelled = true;
            if (retryTimer) {
              clearTimeout(retryTimer);
              retryTimer = undefined;
            }
            pendingLiveEvents.length = 0;
            eventCoalescer?.dispose();
            subscription.dispose();
          },
        };
      };
    },

    // -- v4 conversation channel (vertical slice): the host only passes through and persists no business state --

    async helloConversationV4() {
      return {
        kind: "hello" as const,
        protocolVersion: V4_WIRE_PROTOCOL_VERSION,
        connectionId: v4ConnectionId,
        clientMode: "desktop-continuous" as const,
        deliveryProfile: "continuous" as const,
        serverTime: Date.now(),
        capabilities: {
          nativeDialogs: true,
          localTerminal: true,
          binaryFrames: false,
          compression: "none" as const,
          workspaceHookReview: true,
          independentPlanState: true,
          genUiContext: true,
          // The same capability set as the hello of the connection scope: host-internal consumers that connect directly to the base service
          // can also receive `workflowRun.*` increments (whether they really receive them is decided by their own clientHello).
          workflowRunDeltas: true,
          historyFirst: true,
          residentRowsRange: true,
        },
        auth: {},
      };
    },

    async initializeConversationV4(rawClientHello) {
      clientHelloSchema.parse(rawClientHello);
    },

    async setConnectionFlowStateV4(params: SparkAgentConnectionFlowParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.connection.flowControlUntrusted");
      const client = await getReadOnlyClient(params);
      await client.request(
        V4_METHODS.connectionFlow,
        { connectionId: trusted.connectionId, state: params.state },
        v4ConnectionFlowResultSchema,
      );
    },

    async subscribeConversationV4(params: SparkAgentConversationSubscribeParams) {
      const subscribeStartedAt = performance.now();
      const existingClient = processManager.getExistingClient(params);
      const cliProcessState: "reused" | "spawned" =
        existingClient && !existingClient.isDisposed ? "reused" : "spawned";
      const cliBootstrapStartedAt = performance.now();
      // The history topic is the read-only source of truth after a task list click. If, when provider/model is not configured, it reused
      // the model execution gate, the list could appear but a click still could not open it; the subscription only starts the CLI and does not raise write capability.
      const client = await getReadOnlyClient(params);
      const cliBootstrapMs =
        cliProcessState === "spawned"
          ? Math.max(0, Math.round(performance.now() - cliBootstrapStartedAt))
          : undefined;
      // A conversation cold subscription restores the historical Session directly inside the CLI and publishes the first frame immediately.
      // If Account Config has not yet arrived, the first frame would be resolved first against a Registry lacking the Account Overlay; here only an
      // Account Config ordering barrier is established, without raising model execution permission. Spark Built-in / Personal are still maintained by the Worker.
      const providerRegistryStartedAt = performance.now();
      await ensureAccountProviderConfigSynced({
        client,
        reason: "conversation_subscribe",
        workspace: params,
        refreshRegistry: true,
      });
      const providerRegistrySyncMs = Math.max(
        0,
        Math.round(performance.now() - providerRegistryStartedAt),
      );
      const connection = resolveV4Connection(params);
      const historyFirst = connection.historyFirst === true && (await supportsHistoryFirst(client));
      const topic = conversationTopic(params.sessionId);
      const taskMetaStartedAt = performance.now();
      const resumeThoughtLevel = await automationTaskIndexRepo
        .getTaskMeta({
          workspacePath: params.workspacePath,
          workspaceIdentity: params.workspaceIdentity,
          taskId: params.sessionId,
        })
        .then((meta) => meta?.thoughtLevel?.trim() || undefined)
        .catch((error) => {
          // The V4 cold subscription of desktop-continuous bypasses the task adapter, and when an old session has no
          // Agent durable selection the task-local thought is lost too. An index read failure still allows read-only recovery.
          logger.warn(undefined, "Failed to read the V4 cold resume thought hint, continuing to subscribe without a hint", {
            error: error instanceof Error ? error.message : String(error),
            event: "v4.conversation.subscribe.resume_thought_hint_failed",
            sessionId: params.sessionId,
            workspaceIdentity: params.workspaceIdentity ?? null,
            workspaceKey: resolveWorkspaceKey(params),
            workspacePath: params.workspacePath,
          });
          return undefined;
        });
      const additionalDirectories = await readSessionDirectories(client, params);
      const taskMetaReadMs = Math.max(0, Math.round(performance.now() - taskMetaStartedAt));
      const cliRequestStartedAt = performance.now();
      const result = await client.request(
        V4_METHODS.conversationSubscribe,
        {
          topic,
          connectionId: connection.connectionId,
          clientMode: connection.clientMode,
          // A trusted bit of the same family as clientMode (10 section 3.1): injected only here from the connection's clientHello.
          // When absent, the CLI sends a whole-key patch as for an old consumer, and first trims to the old boundary -- resubscribe, recovery and phone
          // relay attachment all go through this one subscribe, so writing it fully at this one place is enough.
          ...(connection.workflowRunDeltas === true ? { workflowRunDeltas: true } : {}),
          ...(connection.pluginDiscoveryUi && (await supportsPluginDiscoveryUi(client))
            ? { pluginDiscoveryUi: true }
            : {}),
          ...(historyFirst
            ? {
                historyFirst: true,
                ...(params.retryInitialization
                  ? { retryInitialization: params.retryInitialization }
                  : {}),
              }
            : {}),
          // Bug root cause: a cold subscription used to pass only sessionId, and the CLI could only infer the
          // workspace identity from the historical session.path; that path may already have been rewritten by path.resolve. The current attachment is the authoritative source.
          workspace: buildWorkspaceRef(params),
          ...(resumeThoughtLevel ? { resumeThoughtLevel } : {}),
          ...(additionalDirectories !== undefined ? { additionalDirectories } : {}),
          ...(params.base ? { base: params.base } : {}),
          ...(params.visibility ? { visibility: params.visibility } : {}),
        },
        v4ConversationSubscribeResultSchema,
      );
      const cliRequestMs = Math.max(0, Math.round(performance.now() - cliRequestStartedAt));
      const hostPrepareMs = Math.max(0, Math.round(cliRequestStartedAt - subscribeStartedAt));
      const openTiming = {
        ...(result.ack.openTiming ? result.ack.openTiming : {}),
        version: 1 as const,
        hostPrepareMs,
        ...(cliBootstrapMs !== undefined ? { cliBootstrapMs } : {}),
        cliProcessState,
        providerRegistrySyncMs,
        taskMetaReadMs,
        cliRequestMs,
      };
      rememberV4SubscriptionRoute(
        params,
        topic,
        result.ack.subscriptionId,
        connection.connectionId,
      );
      return {
        ...result,
        ack: {
          ...result.ack,
          openTiming,
        },
      };
    },

    async unsubscribeConversationV4(params: SparkAgentConversationUnsubscribeParams) {
      await unsubscribeV4Route(params, "conversation/");
    },

    async resyncConversationV4(params: SparkAgentConversationResyncParams) {
      return resyncV4Route(params, "conversation/");
    },

    async sendConversationCommandV4(params: SparkAgentConversationCommandParams) {
      const ttft =
        !params.workspaceIdentity?.trim() &&
        !params.remoteSessionId &&
        (readTrustedSparkAgentV4Connection(params)?.clientMode ??
          params.clientMode ??
          "desktop-continuous") === "desktop-continuous"
          ? params.envelope.ttft
          : undefined;
      const logStage = (phase: string, status: string, at: number, durationMs?: number) => {
        if (!ttft) return;
        try {
          logger.info(undefined, "[ttft]", {
            event: "ttft.phase",
            observationId: ttft.observationId,
            commandId: params.envelope.commandId,
            sessionId: params.envelope.sessionId,
            phase,
            status,
            source: "host",
            at,
            durationMs,
            pid: process.pid,
          });
        } catch {
          /* An observation failure does not change the command ruling.*/
        }
      };
      const measure = async <T>(phase: string, operation: () => Promise<T>): Promise<T> => {
        if (!ttft) return operation();
        const start = performance.timeOrigin + performance.now();
        logStage(phase, "started", start);
        try {
          const result = await operation();
          const end = performance.timeOrigin + performance.now();
          logStage(phase, "completed", end, end - start);
          return result;
        } catch (error) {
          const end = performance.timeOrigin + performance.now();
          logStage(phase, "failed", end, end - start);
          throw error;
        }
      };
      const client = await measure("host.runtime", () => getClient(params));
      // A new Host may connect to an old CLI; check the executing side first, to avoid z.object silently dropping state and the user input still being executed.
      const genUiContext = (params.envelope.payload as { genUiContext?: unknown } | null)
        ?.genUiContext;
      if (
        params.envelope.type === "sendText" &&
        Array.isArray(genUiContext) &&
        genUiContext.length > 0
      ) {
        await ensureGenUiContextSupport(client);
      }
      const planPayload = params.envelope.payload as {
        planEnabled?: boolean;
        config?: { planEnabled?: boolean };
        firstInput?: { planEnabled?: boolean };
      };
      if (
        planPayload.planEnabled ||
        planPayload.config?.planEnabled ||
        planPayload.firstInput?.planEnabled
      ) {
        await measure("host.plan_support", () => ensureIndependentPlanSupport(client));
      }
      // The RPC facade strips the top-level clientMode that a caller could forge, and then injects the host
      // truth with the trusted carrier; a direct call from a host-internal adapter stays compatible with an explicit clientMode.
      const commandClientMode =
        readTrustedSparkAgentV4Connection(params)?.clientMode ??
        params.clientMode ??
        "desktop-continuous";
      let envelope = {
        ...(await measure("host.envelope", () => buildConversationCommandEnvelope(params))),
        inputOrigin:
          commandClientMode === "web-remote-replayable"
            ? ("mobile" as const)
            : ("desktop" as const),
      };
      // A same-named field from the UI is never authorization; relay passes through the downstream handshake. An old CLI validates strictly, and absence is safer than sending false.
      delete envelope.pluginDiscoveryUi;
      if (
        envelope.type === "createSession" &&
        envelope.payload &&
        typeof envelope.payload === "object"
      ) {
        const { pluginDiscoveryToolEnabled: _untrusted, ...payload } = envelope.payload as Record<
          string,
          unknown
        >;
        envelope.payload = payload;
      }
      if (
        readTrustedSparkAgentV4Connection(params)?.pluginDiscoveryUi &&
        (await supportsPluginDiscoveryUi(client))
      ) {
        // The preference controls the tool surface of the next input; an already displayed confirmation card can still be completed or skipped, to avoid an old round getting stuck after the switch is turned off.
        if (
          latestAppRuntimePreferences?.pluginAutoRecommendationEnabled === true ||
          envelope.type === "resolveInteraction"
        ) {
          envelope.pluginDiscoveryUi = true;
        }
      }
      const highspeedPayload = envelope.payload as { highspeedMeta?: { ownerKey?: string } };
      if (highspeedPayload.highspeedMeta?.ownerKey && !(await supportsHighspeedCardOwner(client))) {
        // The strict schema of an old executing side rejects the new field; strip only the ownership, without changing this round's send and acceleration material.
        const { ownerKey: _ownerKey, ...legacyMeta } = highspeedPayload.highspeedMeta;
        envelope = { ...envelope, payload: { ...highspeedPayload, highspeedMeta: legacyMeta } };
      }
      if (requiresProviderRegistryRefresh(envelope.type)) {
        await measure("host.provider_sync", () =>
          ensureAccountProviderConfigSynced({
            client,
            reason: "v4_command",
            workspace: params,
            refreshRegistry: true,
          }),
        );
      }
      // The first TTFT version allows only trusted desktop-local continuous; phone/remote passthrough cannot enable local observation.
      if (
        commandClientMode !== "desktop-continuous" ||
        params.workspaceIdentity?.trim() ||
        params.remoteSessionId
      ) {
        const { ttft: _ttft, ...withoutTtft } = envelope;
        envelope = withoutTtft;
      }
      if (envelope.type === "sendText" && envelope.sessionId) {
        const sessionId = envelope.sessionId;
        const payload = {
          ...commandPayloadSchemas.sendText.parse(envelope.payload),
          inputOrigin:
            commandClientMode === "web-remote-replayable"
              ? ("mobile" as const)
              : ("desktop" as const),
        };
        envelope = { ...envelope, payload };
        const browserAmbientContext = await measure("host.browser_context", () =>
          collectBrowserAmbientContext(options?.browserControlExecutor, {
            sessionId,
            workspacePath: params.workspacePath,
            ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
            ...(params.remoteSessionId ? { remoteSessionId: params.remoteSessionId } : {}),
            clientMode: commandClientMode,
          }),
        );
        if (browserAmbientContext) {
          envelope = {
            ...envelope,
            payload: { ...payload, browserAmbientContext },
          };
        }
      }
      if (envelope.type === "createSession") {
        const payload = commandPayloadSchemas.createSession.parse(envelope.payload);
        if (payload.sessionId) rememberClientTarget(client, params, payload.sessionId);
      }
      envelope = { ...envelope, ...coldResumeWorkspace(params) };
      // The ACK round trip may overlap with execution, so the diagnostic is listed separately and cannot be added to the six main TTFT stages.
      const ack: CommandAck = await measure("host.cli_ack", () =>
        client.request(V4_METHODS.command, envelope, commandAckSchema),
      );
      if (
        envelope.type === "forkAssistant" &&
        envelope.sessionId &&
        // A fork into a new worktree has had its target cwd reserved by the Host before sending; the ACK must not inherit from the parent directory and overwrite it again.
        !commandPayloadSchemas.forkAssistant.parse(envelope.payload).targetCwd &&
        (ack.status === "accepted" || ack.status === "duplicate") &&
        ack.result?.type === "forkAssistant"
      ) {
        // A body commit does not mean the Host organization state is written; wait for the ownership handoff before letting the UI open immediately, and a failure can replay the same ACK.
        await options?.prepareForkCreation?.({
          ...params,
          sessionId: ack.result.sessionId,
          parentSessionId: envelope.sessionId,
        });
      }
      // A Prompt command returns as soon as either authority, a committed TurnStarted or a committed WorkspaceHookReviewRequested,
      // arrives; manual review must not occupy the Host RPC, so the unified default
      // timeout/watchdog continues to be used. Relaxing to the review-domain deadline would only mask a serial protocol queue deadlock.
      // A duplicate proves only that the commandId was processed before, not that its target is still the current session config.
      // When an old B command is replayed after the user has switched to C, it must not use a duplicate to change the derived cache back to B.
      return ack;
    },

    async queryConversationCommandsV4(params: SparkAgentCommandsQueryParams) {
      if (!readTrustedSparkAgentV4Connection(params)) {
        throw new Error("fault.command.queryConnectionUntrusted");
      }
      const query = commandsQueryParamsSchema.parse({
        commands: params.commands,
        ...(params.clock ? { clock: true } : {}),
      });
      const client = await getReadOnlyClient(params);
      return client.request(V4_METHODS.commandsQuery, query, commandsQueryResultSchema);
    },

    async attachmentBeginV4(params: SparkAgentAttachmentBeginParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.attachment.connectionUntrusted");
      const client = await getClient(params);
      const wireParams = {
        ...coldResumeWorkspace(params),
        connectionId: trusted.connectionId,
        uploadId: params.uploadId,
        sessionId: params.sessionId,
        fileName: params.fileName,
        mime: params.mime,
        totalBytes: params.totalBytes,
        totalChunks: params.totalChunks,
        checksum: params.checksum,
      };
      assertV4AttachmentNdjsonEnvelope(V4_METHODS.attachmentBegin, wireParams);
      return client.request(V4_METHODS.attachmentBegin, wireParams, v4AttachmentBeginResultSchema);
    },

    async attachmentChunkV4(params: SparkAgentAttachmentChunkParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.attachment.connectionUntrusted");
      const client = await getClient(params);
      const wireParams = {
        connectionId: trusted.connectionId,
        uploadId: params.uploadId,
        sessionId: params.sessionId,
        chunkIndex: params.chunkIndex,
        dataBase64: params.dataBase64,
      };
      assertV4AttachmentNdjsonEnvelope(V4_METHODS.attachmentChunk, wireParams);
      return client.request(V4_METHODS.attachmentChunk, wireParams, v4AttachmentChunkResultSchema);
    },

    async attachmentCommitV4(params: SparkAgentAttachmentTerminalParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.attachment.connectionUntrusted");
      const client = await getClient(params);
      const wireParams = {
        connectionId: trusted.connectionId,
        uploadId: params.uploadId,
        sessionId: params.sessionId,
      };
      assertV4AttachmentNdjsonEnvelope(V4_METHODS.attachmentCommit, wireParams);
      return client.request(
        V4_METHODS.attachmentCommit,
        wireParams,
        v4AttachmentCommitResultSchema,
      );
    },

    async attachmentAbortV4(params: SparkAgentAttachmentTerminalParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.attachment.connectionUntrusted");
      const client = await getClient(params);
      const wireParams = {
        connectionId: trusted.connectionId,
        uploadId: params.uploadId,
        sessionId: params.sessionId,
      };
      assertV4AttachmentNdjsonEnvelope(V4_METHODS.attachmentAbort, wireParams);
      await client.request(V4_METHODS.attachmentAbort, wireParams, v4AttachmentAbortResultSchema);
    },

    async attachmentReadV4(params: SparkAgentAttachmentReadParams) {
      if (!readTrustedSparkAgentV4Connection(params)) {
        throw new Error("fault.attachment.readConnectionUntrusted");
      }
      const wireParams = v4AttachmentReadParamsSchema.parse({
        ...coldResumeWorkspace(params),
        sessionId: params.sessionId,
        ref: params.ref,
        ...(params.target ? { target: params.target } : {}),
        ...(params.attachmentIndex !== undefined
          ? { attachmentIndex: params.attachmentIndex }
          : {}),
        offset: params.offset,
        limit: params.limit,
      });
      const client = await getReadOnlyClient(params);
      return client.request(V4_METHODS.attachmentRead, wireParams, v4AttachmentReadResultSchema);
    },

    async conversationAttachmentReadV4(params: SparkAgentConversationAttachmentReadParams) {
      if (!readTrustedSparkAgentV4Connection(params)) {
        throw new SparkAttachmentFaultError(
          SPARK_ATTACHMENT_FAULT_CODES.shareReadConnectionUntrusted,
        );
      }
      const wireParams = v4ConversationAttachmentReadParamsSchema.parse({
        ...coldResumeWorkspace(params),
        sessionId: params.sessionId,
        ref: params.ref,
        target: params.target,
        attachmentIndex: params.attachmentIndex,
        offset: params.offset,
        limit: params.limit,
      });
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationAttachmentRead,
        wireParams,
        v4ConversationAttachmentReadResultSchema,
      );
    },

    async conversationAttachmentStatV4(params: SparkAgentConversationAttachmentStatParams) {
      if (!readTrustedSparkAgentV4Connection(params)) {
        throw new SparkAttachmentFaultError(
          SPARK_ATTACHMENT_FAULT_CODES.shareStatConnectionUntrusted,
        );
      }
      const wireParams = v4ConversationAttachmentStatParamsSchema.parse({
        ...coldResumeWorkspace(params),
        sessionId: params.sessionId,
        ref: params.ref,
        target: params.target,
        attachmentIndex: params.attachmentIndex,
      });
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationAttachmentStat,
        wireParams,
        v4ConversationAttachmentStatResultSchema,
      );
    },

    async attachmentPreviewSourceV4(params: SparkAgentAttachmentPreviewSourceParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.attachment.previewSourceConnectionUntrusted");
      if (trusted.clientMode !== "desktop-continuous" || params.remoteSessionId) {
        return { kind: "chunked" } as const;
      }
      const wireParams = v4AttachmentPreviewSourceParamsSchema.parse({
        ...coldResumeWorkspace(params),
        sessionId: params.sessionId,
        ref: params.ref,
        ...(params.target ? { target: params.target } : {}),
        ...(params.attachmentIndex !== undefined
          ? { attachmentIndex: params.attachmentIndex }
          : {}),
        clientMode: trusted.clientMode,
      });
      const client = await getReadOnlyClient(params);
      const source = await client.request(
        V4_METHODS.attachmentPreviewSource,
        wireParams,
        v4AttachmentPreviewSourceResultSchema,
      );
      if (source.kind !== "local_path") return source;
      if (!options?.authorizeLocalMediaPreviewPath) {
        throw new Error("fault.attachment.previewPathAuthorizationUnavailable");
      }
      return {
        ...source,
        path: await options.authorizeLocalMediaPreviewPath(source.path),
      };
    },

    // Row pagination: a read-only query passthrough (safe to resend on timeout, no subscription state).
    async conversationRowsRangeV4(params: SparkAgentConversationRowsRangeParams) {
      const trusted = readTrustedSparkAgentV4Connection(params);
      if (!trusted) throw new Error("fault.conversation.rowsRangeConnectionUntrusted");
      const residentOnly = params.residency === "resident-only";
      const client = residentOnly
        ? await getResidentRowsClient(params)
        : await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationRowsRange,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          clientMode: trusted.clientMode,
          ...(params.beforeRowId !== undefined ? { beforeRowId: params.beforeRowId } : {}),
          limit: params.limit,
          ...(residentOnly ? { residency: "resident-only" as const } : {}),
        },
        v4ConversationRowsRangeResultSchema,
      );
    },

    // The read-only plan catalog passes through along the existing workspace attachment, and builds no new runtime.
    async conversationPlansV4(params: SparkAgentConversationPlansParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationPlans,
        { ...coldResumeWorkspace(params), sessionId: params.sessionId },
        v4ConversationPlansResultSchema,
      );
    },

    // Input prediction: a read-only query; never start a runtime for it (existing-only). With the switch off, no runtime,
    // an old CLI not recognizing the method, or a model failure, all degrade to an empty result -- the ghost hint is an optional suggestion.
    async conversationInputPredictionV4(params: SparkAgentConversationInputPredictionParams) {
      if (!isRemoteInputPredictionEnabled()) {
        return emptyInputPredictionResult("unavailable", params.requestId);
      }
      try {
        const client = await getReadOnlyClient(params, "existing-only");
        return await client.request(
          V4_METHODS.conversationInputPrediction,
          {
            sessionId: params.sessionId,
            revision: params.revision,
            ...(params.draft !== undefined ? { draft: params.draft } : {}),
            ...(params.requestId !== undefined ? { requestId: params.requestId } : {}),
          },
          v4ConversationInputPredictionResultSchema,
        );
      } catch {
        return emptyInputPredictionResult("unavailable", params.requestId);
      }
    },

    // workflow run event log: likewise a read-only query, passed through along the existing workspace attachment.
    // Pagination happens in the storage layer (JournalStorePort.listEvents takes afterSequence/limit), and no slicing is done here;
    // slicing at the RPC layer would mean reading the whole journal into memory on every page turn.
    async conversationWorkflowRunEventsV4(params: SparkAgentConversationWorkflowRunEventsParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunEvents,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          runId: params.runId,
          ...(params.afterSequence !== undefined ? { afterSequence: params.afterSequence } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
        },
        v4ConversationWorkflowRunEventsResultSchema,
      );
    },

    // workflow run enumeration: a journal-backed discovery surface after restart (the workflowRuns projection does not survive across processes).
    async conversationWorkflowRunsV4(params: SparkAgentConversationWorkflowRunsParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRuns,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
        },
        v4ConversationWorkflowRunsResultSchema,
      );
    },

    // The three read surfaces of dwf user-facing artifacts.
    // WARNING terminology: artifact = the output the script publishes for the user to see, not the run's top-level return value.
    // The three are in the same family as plans / workflowRunEvents: read-only, stateless, safe to resend on timeout, and go through the read-only client.
    async conversationWorkflowRunArtifactsV4(
      params: SparkAgentConversationWorkflowRunArtifactsParams,
    ) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunArtifacts,
        { ...coldResumeWorkspace(params), sessionId: params.sessionId, runId: params.runId },
        v4ConversationWorkflowRunArtifactsResultSchema,
      );
    },

    // Dashboard data fetch: the default and clamp of limit are on the CLI gateway side, and only passed through here -- clamping once in each of the two places,
    // the same limit would sooner or later get different page sizes on the two layers.
    async conversationWorkflowRunArtifactDataV4(
      params: SparkAgentConversationWorkflowRunArtifactDataParams,
    ) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunArtifactData,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          runId: params.runId,
          artifactId: params.artifactId,
          ...(params.afterSequence !== undefined ? { afterSequence: params.afterSequence } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
        },
        v4ConversationWorkflowRunArtifactDataResultSchema,
      );
    },

    // Bytes: one chunk at a time (<= 512 KiB), with concatenation left to the renderer's hook. All authorization is on the CLI side --
    // the id passed down here is used only to look up a row in the journal, and never becomes a path.
    async conversationWorkflowRunArtifactReadV4(
      params: SparkAgentConversationWorkflowRunArtifactReadParams,
    ) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunArtifactRead,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          runId: params.runId,
          artifactId: params.artifactId,
          version: params.version,
          offset: params.offset,
          limit: params.limit,
        },
        v4ConversationWorkflowRunArtifactReadResultSchema,
      );
    },

    // The two read surfaces of the dwf workspace transcript. Same family:
    // read-only, stateless, safe to resend on timeout, and go through the read-only client. The default and clamp of maxBytes are on the CLI gateway side.
    async conversationWorkflowRunWorkspaceV4(
      params: SparkAgentConversationWorkflowRunWorkspaceParams,
    ) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunWorkspace,
        { ...coldResumeWorkspace(params), sessionId: params.sessionId, runId: params.runId },
        v4ConversationWorkflowRunWorkspaceResultSchema,
      );
    },

    async conversationWorkflowRunNodeResultV4(
      params: SparkAgentConversationWorkflowRunNodeResultParams,
    ) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationWorkflowRunNodeResult,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          runId: params.runId,
          siteId: params.siteId,
          ordinal: params.ordinal,
          ...(params.maxBytes !== undefined ? { maxBytes: params.maxBytes } : {}),
        },
        v4ConversationWorkflowRunNodeResultResultSchema,
      );
    },

    async backgroundBashOutputV4(params: SparkAgentBackgroundBashOutputParams) {
      if (!readTrustedSparkAgentV4Connection(params))
        throw new Error("fault.bashOutput.connectionUntrusted");
      const wireParams = v4BackgroundBashOutputParamsSchema.parse({
        sessionId: params.sessionId,
        workId: params.workId,
      });
      try {
        const client = await getReadOnlyClient(params, "existing-only");
        return await client.request(
          V4_METHODS.backgroundBashOutput,
          wireParams,
          backgroundBashOutputResultSchema,
        );
      } catch (error) {
        if (isProtocolMethodNotFoundError(error))
          return { kind: "unsupported", workId: params.workId };
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE
        ) {
          return { kind: "unavailable", workId: params.workId };
        }
        throw error;
      }
    },

    async conversationFileChangesV4(params: SparkAgentConversationFileChangesParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationFileChanges,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          target: params.target,
          baseRevision: params.baseRevision,
          baseLogEpoch: params.baseLogEpoch,
        },
        v4ConversationFileChangesResultSchema,
      );
    },

    async conversationFileRewindPreviewV4(params: SparkAgentConversationFileRewindPreviewParams) {
      const client = await getReadOnlyClient(params);
      return client.request(
        V4_METHODS.conversationFileRewindPreview,
        {
          ...coldResumeWorkspace(params),
          sessionId: params.sessionId,
          target: params.target,
          baseRevision: params.baseRevision,
          baseLogEpoch: params.baseLogEpoch,
        },
        v4ConversationFileRewindPreviewResultSchema,
      );
    },

    async getSessionLifecycle(params) {
      const client = await getReadOnlyClient(params);
      try {
        return await client.sessionLifecycle.getState(params.sessionId);
      } catch (error) {
        // An older CLI does not yet have this protocol; fall back to the old subscription only on method-not-found, without swallowing a disconnect or a real initialization error.
        if (error instanceof Error && "code" in error && error.code === -32601) return null;
        throw error;
      }
    },
    async ensureSessionReady(params) {
      const client = await getClient(params);
      await client.sessionLifecycle.ensureReady(params.sessionId, buildWorkspaceRef(params));
    },
    async stopSessionRuntime(params) {
      const client = await getClient(params);
      await client.sessionLifecycle.stop(params.sessionId);
    },
    async restartSessionRuntime(params) {
      const client = await getClient(params);
      try {
        await client.sessionLifecycle.restart(params.sessionId, buildWorkspaceRef(params));
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === -32601)
          throw new Error("fault.sessionLifecycle.unsupported", { cause: error });
        throw error;
      }
    },
    onDynamicSessionLifecycle(params) {
      return (listener: (snapshot: SessionLifecycleSnapshot) => void) =>
        sessionLifecycleEmitter.event((event) => {
          if (event.workspaceKey === resolveWorkspaceKey(params)) listener(event.snapshot);
        });
    },
    onDynamicConversationFrame(params: SparkAgentWorkspaceTarget) {
      return getConversationFrameEmitter(params).event;
    },

    onDynamicLocalTtftFacts(params: SparkAgentWorkspaceTarget) {
      return (listener: (facts: LocalTtftFacts) => void) =>
        localTtftFactsEmitter.event((event) => {
          if (event.workspaceKey === resolveWorkspaceKey(params)) listener(event.facts);
        });
    },
    onDynamicRemoteConversationTelemetry() {
      return remoteConversationTelemetryEmitter.event;
    },
    onDynamicConversationTelemetryFact(params: SparkAgentWorkspaceTarget) {
      return getConversationTelemetryFactEmitter(params).event;
    },
    getContextComposition: (params) => contextComposition.getContextComposition(params),
    getPluginMentionItems: (params) => pluginHostQueries.getPluginMentionItems(params),
    onDynamicContextCompositionChanged: (target) => contextComposition.onDidChange(target),
    onDynamicModelRequestMetrics: (target) => contextComposition.onModelRequestMetrics(target),
    onDynamicOffPeakLifecycle(params: SparkAgentWorkspaceTarget) {
      return getOffPeakLifecycleEmitter(params).event;
    },
    async controlOffPeakExecutionV4(
      params: SparkAgentWorkspaceTarget & { control: OffPeakControlParams },
    ) {
      const control = offPeakControlParamsSchema.parse(params.control);
      const client = await getReadOnlyClient(params, "existing-only");
      return client.request(V4_METHODS.offPeakControl, control, offPeakControlResultSchema);
    },

    onDynamicPluginUiToolResult() {
      return pluginUiToolResultEmitter.event;
    },
    onDynamicCuaPermissionObservation() {
      return cuaPermissionObservationEmitter.event;
    },

    // -- sessions-index channel (list liveness): reuses the conversationSubscribe RPC,
    // dispatched by the CLI server by topic prefix --

    async reconcileSessionsIndexV4(params) {
      const client = await getReadOnlyClient(params, "existing-only");
      return client.request(
        V4_METHODS.sessionsIndexReconcile,
        { workspaceId: resolveWorkspaceKey(params), sessionIds: params.sessionIds },
        sessionsIndexReconcileResultSchema,
      );
    },

    async subscribeSessionsIndexV4(params: SparkAgentSessionsIndexSubscribeParams) {
      // The sidebar registers all restored workspaces at once. If a passive subscription used a start-type client,
      // the number of workspaces would directly amplify into the number of CLIs; with existing-only and a missing runtime it only enters dormant.
      const client = await getReadOnlyClient(params, params.runtimePolicy);
      const connection = resolveV4Connection(params, v4ConnectionIdFor(params.subscriberScope));
      const topic = sessionsIndexTopic(resolveWorkspaceKey(params));
      // The CLI session of 3.3.6 did not write the remote workspace_id, but the same-version host task index
      // already isolates by full identity. On upgrade, the taskId under the current workspaceKey must be used as the ownership proof;
      // passing only workspacePath to the CLI is forbidden, otherwise different SSH/WSL authorities with the same path would claim each other's history.
      let legacyTaskIds: string[] = [];
      if (supportsLegacyRemoteTaskAllowlist(params.workspaceIdentity)) {
        try {
          legacyTaskIds = (
            await automationTaskIndexRepo.listTaskMetas({
              workspacePath: params.workspacePath,
              workspaceIdentity: params.workspaceIdentity,
              provider: "glm",
            })
          )
            .slice(0, MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE)
            .map((task) => task.taskId);
        } catch (error) {
          // The ownership proof is used only for upgrade migration; when the task index is unavailable, existing 3.4 sessions that already have a full
          // identity must still go through the strict query, and a compat read fault must not make the whole list unavailable.
          logger.warn(undefined, "Failed to read the remote history task ownership proof, continuing to subscribe with strict identity", {
            error: error instanceof Error ? error.message : String(error),
            event: "sessions_index.legacy_remote_allowlist_read_failed",
            workspaceIdentity: params.workspaceIdentity,
            workspacePath: params.workspacePath,
          });
        }
      }
      // The cwd of a local worktree task is not the workspace directory, and the CLI's cold scan by directory cannot see them;
      // provide the ids precisely from tasks-index (docs/git/worktree.md section 6.6.2). A read failure affects only the summaries of these tasks.
      let worktreeSessionIds: string[] = [];
      if (!params.workspaceIdentity?.trim()) {
        try {
          worktreeSessionIds = (
            await automationTaskIndexRepo.listTaskMetas({
              workspacePath: params.workspacePath,
              provider: "glm",
            })
          )
            .filter((task) => Boolean(task.worktreeRoot))
            .slice(0, MAX_LEGACY_TASK_IDS_PER_SUBSCRIBE)
            .map((task) => task.taskId);
        } catch (error) {
          logger.warn(
            undefined,
            "Failed to read the worktree task list, sessions-index has no cold summaries for those tasks",
            {
              error: error instanceof Error ? error.message : String(error),
              event: "sessions_index.worktree_task_ids_read_failed",
              workspacePath: params.workspacePath,
            },
          );
        }
      }
      const result = await client.request(
        V4_METHODS.conversationSubscribe,
        {
          topic,
          connectionId: connection.connectionId,
          clientMode: connection.clientMode,
          ...(legacyTaskIds.length > 0 ? { legacyTaskIds } : {}),
          ...(worktreeSessionIds.length > 0 ? { worktreeSessionIds } : {}),
          ...(params.base ? { base: params.base } : {}),
          ...(params.visibility ? { visibility: params.visibility } : {}),
        },
        v4SessionsIndexSubscribeResultSchema,
      );
      rememberV4SubscriptionRoute(
        params,
        topic,
        result.ack.subscriptionId,
        connection.connectionId,
      );
      return result;
    },

    async unsubscribeSessionsIndexV4(params: SparkAgentConversationUnsubscribeParams) {
      await unsubscribeV4Route(params, "sessions-index/");
    },

    async resyncSessionsIndexV4(params: SparkAgentConversationResyncParams) {
      return resyncV4Route(params, "sessions-index/");
    },

    onDynamicSessionsIndexFrame(params: SparkAgentWorkspaceTarget) {
      return getSessionsIndexFrameEmitter(params).event;
    },

    // -- workspace-config channel (config catalog liveness): reuses the conversationSubscribe RPC,
    // dispatched by the CLI server by topic prefix --

    async subscribeWorkspaceConfigV4(params: SparkAgentWorkspaceConfigSubscribeParams) {
      const client = await getReadOnlyClient(params, params.runtimePolicy);
      const connection = resolveV4Connection(params, v4ConnectionIdFor(params.subscriberScope));
      const topic = workspaceConfigTopic(resolveWorkspaceKey(params));
      const result = await client.request(
        V4_METHODS.conversationSubscribe,
        {
          topic,
          connectionId: connection.connectionId,
          clientMode: connection.clientMode,
          ...(params.base ? { base: params.base } : {}),
          ...(params.visibility ? { visibility: params.visibility } : {}),
        },
        v4WorkspaceConfigSubscribeResultSchema,
      );
      rememberV4SubscriptionRoute(
        params,
        topic,
        result.ack.subscriptionId,
        connection.connectionId,
      );
      return result;
    },

    async unsubscribeWorkspaceConfigV4(params: SparkAgentConversationUnsubscribeParams) {
      await unsubscribeV4Route(params, "workspace-config/");
    },

    async resyncWorkspaceConfigV4(params: SparkAgentConversationResyncParams) {
      return resyncV4Route(params, "workspace-config/");
    },

    onDynamicWorkspaceConfigFrame(params: SparkAgentWorkspaceTarget) {
      return getWorkspaceConfigFrameEmitter(params).event;
    },

    onDynamicProcessResourceSample() {
      return processResourceSampleEmitter.event;
    },

    onDynamicToolExecResource() {
      return toolExecResourceEmitter.event;
    },
    onDynamicMcpResourceSamples() {
      return mcpResourceSamplesEmitter.event;
    },

    onDynamicMcpTelemetry() {
      return mcpTelemetryEmitter.event;
    },
    onDynamicPluginStartupDegraded(params: SparkAgentWorkspaceTarget) {
      return (listener) => {
        const key = resolveWorkspaceKey(params);
        let seen: ZCodeProtocolClient | undefined;
        const accept = (client: ZCodeProtocolClient) => {
          if (client.isDisposed || !client.pluginStartupDegraded || seen === client) return;
          seen = client;
          listener();
        };
        const disposable = pluginStartupDegradedEmitter.event((event) => {
          if (event.workspaceKey === key) accept(event.client);
        });
        // Subscribe first and then replay, covering warmup earlier than the UI mount and a phone joining late; read only the current workspace process.
        for (const runtime of processManager.listManagedProcesses()) {
          if (resolveWorkspaceKey(runtime) === key) accept(runtime.client);
        }
        return disposable;
      };
    },

    // (CLI reconnect resubscribe): a process generation change goes straight through to the process manager; v4 subscribers (the task-index
    // syncer, etc.) re-send subscribe on it -- the subscription lives in CLI process memory, and goes silently inactive on a generation change.
    onAgentRuntimeRestarted(listener) {
      return processManager.onRuntimeRestarted(listener);
    },

    onAgentRuntimeLifecycle(listener: (event: SparkAgentRuntimeLifecycleEvent) => void) {
      return processManager.onRuntimeLifecycle(listener);
    },

    onAgentRuntimeExited(listener: (event: SparkAgentRuntimeExitedEvent) => void) {
      return processManager.onRuntimeExited(listener);
    },

    async disposeWorkspace(params): Promise<void> {
      const workspaces = processManager.getRuntimeWorkspaces(params);
      if (params.releasePreparation && processManager.isSharedRuntime(params)) {
        cancelWaitingWorkspaceStartup(resolveWorkspaceKey(params));
        const client = processManager.getExistingClient(params);
        if (client) {
          for (const [sessionId, key] of clientSessions.get(client) ?? []) {
            if (key !== resolveWorkspaceKey(params)) continue;
            await client.request(
              zcodeProtocolMethods.sessionClose,
              { sessionId, expectedPersistence: "deferred" },
              sparkSessionCloseResultSchema,
              { invalidateConnectionOnTimeout: false },
            );
          }
        }
        return;
      }
      for (const target of workspaces.length ? workspaces : [params]) {
        const workspaceKey = resolveWorkspaceKey(target);
        // Release must not only terminate the current process but also invalidate the already queued provider-ready continuation;
        // otherwise it would start the same workspace's Agent again after dispose completes.
        cancelWaitingWorkspaceStartup(workspaceKey);
        clearV4SubscriptionRoutes(workspaceKey);
        cuaOperationTurnTracker?.clearWorkspaceKey(workspaceKey);
        const active = activeClientsByWorkspaceKey.get(workspaceKey);
        if (active) {
          invalidateWorkspaceClient(workspaceKey, active.client);
        }
        // This entry is used by restartWorkspaceProcess as runtime invalidation, and is not
        // a real workspace/service teardown. Destroying the workspace emitter would leave existing UI/task-index
        // listeners bound forever to a dead object; emitters are released only by disposeLocalState/disposeAll.
        remoteConversationTelemetry.get(workspaceKey)?.dispose();
        remoteConversationTelemetry.delete(workspaceKey);
      }
      await processManager.disposeWorkspace(params);
    },

    async supportsWorktreeCwd(target) {
      // The capability set is written inside getClient's startup barrier, and what is read here is the result negotiated for this connection.
      const client = await getClient(target);
      return worktreeCwdClients.has(client);
    },

    async supportsExtensionInputSource(target) {
      // The same startup barrier as supportsWorktreeCwd; after a CLI generation change getClient returns a new connection, and the result is recomputed with it.
      const client = await getClient(target);
      return extensionInputSourceClients.has(client);
    },

    async supportsConversationQuoteComment(target) {
      // Same as worktreeCwd: the capability set is written inside getClient's startup barrier.
      const client = await getClient(target);
      return conversationQuoteCommentClients.has(client);
    },

    disposeAll(): void {
      processManager.disposeAll();
      pluginProcessManager.disposeAll();
      mcpStatusProcessManager.disposeAll();
      // The automation-dedicated AutomationRepo / TaskIndexRepo each hold a tasks-index.sqlite
      // connection handle, which must be closed after dispose, otherwise on Windows the handle dangles (temp directory cleanup hits EBUSY)
      automationRepo.close();
      automationTaskIndexRepo.close();
      disposeLocalState();
    },

    async disposeAllAndWait(): Promise<void> {
      await Promise.all([
        processManager.disposeAllAndWait(),
        pluginProcessManager.disposeAllAndWait(),
        mcpStatusProcessManager.disposeAllAndWait(),
      ]);
      automationRepo.close();
      automationTaskIndexRepo.close();
      disposeLocalState();
    },
  };

  // While a worktree is being deleted, reject new commands and cold subscriptions of the sessions in it, to avoid starting a turn or recovering a session in a directory being deleted (section 8.3).
  const runSessionOperation = options?.runSessionOperation;
  if (runSessionOperation) {
    const send = service.sendConversationCommandV4.bind(service);
    service.sendConversationCommandV4 = (params) => {
      const sessionId = params.envelope.sessionId;
      return sessionId
        ? runSessionOperation(sessionTargetOf(params, sessionId), () => send(params))
        : send(params);
    };
    const subscribe = service.subscribeConversationV4.bind(service);
    service.subscribeConversationV4 = (params) =>
      runSessionOperation(sessionTargetOf(params, params.sessionId), () => subscribe(params));
  }
  // The sensitive settings read is not hung on the service object: the service is registered as a whole into the ServiceCollection and exposed via RPC,
  // and ProxyChannel dispatches by property name, so it goes only into a side table, taken inside the Window Host process.
  inProcessPluginUserOptionsReaders.set(service, {
    readPluginUserOptions: (params) => pluginHostQueries.readPluginUserOptions(params),
  });
  return service;
}

/**
 * Plugin user-level settings reads inside the Window Host process (including sensitive values), keyed by the object returned from createSparkAgentService.
 * A WeakMap entry is not a property of any object, and the RPC ProxyChannel cannot reach it by name.
 */
const inProcessPluginUserOptionsReaders = new WeakMap<
  ISparkAgentService,
  PluginUserOptionsReader
>();

/** Called only by the Local Host assembly of node.ts; a remote or test-double agent service has no entry and returns undefined. */
export function getInProcessPluginUserOptionsReader(
  service: ISparkAgentService,
): PluginUserOptionsReader | undefined {
  return inProcessPluginUserOptionsReaders.get(service);
}

function sessionTargetOf(
  workspace: { workspacePath: string; workspaceIdentity?: string },
  sessionId: string,
): SparkAgentSessionTarget {
  return {
    workspacePath: workspace.workspacePath,
    ...(workspace.workspaceIdentity ? { workspaceIdentity: workspace.workspaceIdentity } : {}),
    sessionId,
  };
}

/** JSON-RPC method-not-found: an old CLI does not recognize the new method. */
/** Single-item error code of a batch precheck: take the error message (such as session-data.identity-mismatch), and when it cannot be read record it as unavailable. */
function sessionDeletionErrorCode(error: unknown): string {
  return (error instanceof Error && error.message) || "session-data.unavailable";
}
