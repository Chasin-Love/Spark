// Descriptors & collection (browser-safe)
export { type ServiceDescriptor, createServiceDescriptor } from "./descriptors.js";
export { ServiceCollection, type ServiceExposurePolicy } from "./collection.js";
export {
  IModelSelectionService,
  IProviderSettingsService,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderSettingsProviderView,
  type ProviderSettingsView,
} from "./model-provider/providerFacadeServices.js";
export {
  createAccountRequestAuthService,
  type IAccountRequestAuthService,
  type AccountRequestAuthInput,
  type AccountRequestAuthMaterial,
  type AccountRequestAuthResolver,
} from "./model-provider/accountRequestAuthService.js";
export { IProviderProvisioningTargetService } from "./model-provider/providerProvisioning.js";
export {
  collectServiceMemoryDiagnostics,
  memoryDiagnosticsRegistry,
  registerMemoryDiagnosticsProvider,
} from "./memoryDiagnostics.js";

// Accessor
export type { IServiceAccessor } from "./accessor.js";
export {
  ConversationShareServiceError,
  createUnsupportedConversationShareService,
  IConversationShareService,
} from "./conversation-share/conversationShare.js";
export type {
  ConversationShareSelection,
  ConversationSharePublishProgress,
  ConversationShareImportProgress,
  ImportConversationShareInput,
  ImportConversationShareResult,
  ImportedConversationShare,
  ConversationShareServiceErrorKind,
  ConversationShareFailureIssue,
  ConversationShareFailureIssueCode,
  ConversationSharePreflightInput,
  ConversationSharePreflightResult,
  ConversationShareAllowedArtifact,
  ConversationShareTurnPreflightResult,
  PublishTextConversationInput,
} from "./conversation-share/conversationShare.js";
// The concrete conversation-share implementation depends on the Node filesystem and can only be imported from @spark/services/node;
// the root entry must stay browser-safe, so the renderer never resolves node:* modules.
export {
  createConversationTelemetryService,
  type ConversationTelemetryWorkspaceTarget,
  type IConversationTelemetryService,
} from "./conversation-telemetry/conversationTelemetry.js";

// File service — IFileService is both a type (interface) and value (descriptor)
export { IFileService } from "./file/file.js";
export { IMediaPreviewService } from "./media-preview/mediaPreview.js";
export { ICloudContentService } from "#src/cloud-content/cloudContent.js";
export { IMarketingTouchService } from "#src/marketing-touch/marketingTouch.js";
export type { MediaPreviewPreparation } from "./media-preview/mediaPreview.js";

// Git service — IGitService is both a type (interface) and value (descriptor)
export { IGitService } from "./git/git.js";
export { IGitCheckpointService } from "./git/gitCheckpoint.js";

// System service — ISystemService is both a type (interface) and value (descriptor)
export { ISystemService } from "./system/system.js";

// Terminal service — ITerminalService is both a type (interface) and value (descriptor)
export { ITerminalService } from "./terminal/terminal.js";

// Setting service — ISettingService is both a type (interface) and value (descriptor)
export { ISettingService } from "./setting/setting.js";

// Credential service — ICredentialService is both a type (interface) and value (descriptor)
export { ICredentialService } from "./credential/credential.js";
export { ISourceServerWorkspaceService } from "./source-server-workspace/sourceServerWorkspace.js";
export {
  ISourceServerManagementService,
  type UpdateConnectionProfileInput,
} from "./source-server-management/sourceServerManagement.js";

// Broadcast service — IBroadcastService is both a type (interface) and value (descriptor)
export { IBroadcastService } from "./broadcast/broadcast.js";

// Onboarding completion record service (persisted locally, uploaded to the server later)
export { IOnboardingRecordService } from "./onboarding/onboardingRecord.js";
export type {
  CreateOnboardingRecordServiceOptions,
  OnboardingRecordServiceFactory,
} from "./onboarding/onboardingRecord.js";
// Only descriptors and types may be exported here. The root index is pulled into the browser bundle by the renderer via value import;
// a value export of createOnboardingRecordService would drag fs/atomicFileUtils -> @spark/shared/node ->
// node:timers/promises, the whole Node chain, into the browser, and module loading would throw and black-screen the whole app.
// Factory functions are imported directly from the implementation file path by the host side (node.ts) and by tests, same convention as createSettingService.
export type {
  BroadcastClaimAcquireResult,
  BroadcastClaimLease,
  BroadcastMessage,
} from "./broadcast/broadcast.js";

// Spark task wrapper service: entry for app-side wrapper state such as task list/pin/archive.
export { ISparkTaskService } from "./session/sparkTaskService.js";
export type {
  SparkArchivedTaskDeletionResult,
  SparkRestoreTrashedTaskResult,
  SparkTrashedTask,
  SparkModelTrajectory,
  SparkModelTrajectoryCallSource,
  SparkModelTrajectoryCallSourceKind,
  SparkModelTrajectoryContentPart,
  SparkModelTrajectoryMessage,
  SparkModelTrajectoryRecord,
  SparkModelTrajectoryUsage,
  SparkTaskListKind,
  SparkTaskListQuery,
  SparkTaskListResult,
  SparkTaskListSortBy,
  SparkTaskListWorkspaceScope,
  SparkTaskReadyOutcome,
} from "./session/sparkTaskService.js";
export type { SparkTaskListItem } from "./session/sparkTaskListTypes.js";

export {
  IWindowControllerService,
  isArchivedTaskDeletionBatchUnsupported,
} from "./window-controller/windowController.js";
export {
  IWindowProjectService,
  IWindowRemoteProjectService,
  IWindowProjectChangesService,
  type WindowProjectDirectoryServices,
} from "#src/window-project-directory/contract.js";
export {
  createWebRemoteProjectTreeActivityBridge,
  createWindowProjectChangesService,
  type WebRemoteProjectTask,
} from "#src/window-project-directory/index.js";
export type {
  ProjectDisplayOrderKey,
  WindowHostControllerFrame,
  WindowHostControllerMutation,
  WindowHostControllerTaskListItem,
  WindowHostControllerTaskListResult,
  WindowHostTaskUnreadSignal,
  WindowHostTasksRemovedSignal,
} from "./window-controller/windowController.js";

// Spark agent service — ISparkAgentService is both a type (interface) and value (descriptor)
export {
  ISparkAgentService,
  type SparkAgentLocalRuntimeChildProcesses,
  SPARK_AGENT_RUNTIME_UNAVAILABLE_CODE,
} from "./spark-agent/sparkAgent.js";
export {
  isSparkAgentModelSelectionBasisUnsupportedError,
  SparkAgentModelSelectionBasisUnsupportedError,
  isSparkAgentMcpStatusModeUnsupportedError,
  SPARK_AGENT_MCP_STATUS_MODE_UNSUPPORTED_ERROR_CODE,
  SparkAgentMcpStatusModeUnsupportedError,
} from "./spark-agent/sparkAgentErrors.js";
export {
  createSparkAgentConnectionScope,
  readTrustedSparkAgentV4Connection,
} from "./spark-agent/sparkAgentConnectionScope.js";
export type {
  SparkAgentConnectionScope,
  SparkAgentV4ClientMode,
  SparkAgentV4ConnectionContext,
} from "./spark-agent/sparkAgentConnectionScope.js";
export type {
  SparkAgentAttachmentBeginParams,
  SparkAgentAttachmentChunkParams,
  SparkAgentAttachmentTerminalParams,
  SparkAgentCreateSessionParams,
  SparkAgentCuaPermissionObservation,
  SparkAgentInitializeResult,
  SparkAgentStorageStartupSnapshot,
  SparkAgentRuntimeExitedEvent,
  SparkAgentRuntimeLifecycleEvent,
  SparkAgentRuntimePolicy,
  SparkAgentReadSessionParams,
  SparkAgentRespondProviderRuntimeHeadersParams,
  SparkAgentProviderRuntimeHeadersRequest,
  SparkAgentResumeSessionParams,
  SparkAgentRunAutomationNowResult,
  SparkAgentSavedWorkflowTarget,
  SparkAgentSendPromptParams,
  SparkAgentServiceEvent,
  SparkAgentSessionSubscribeParams,
  SparkAgentSessionTarget,
  SparkAgentSetModeParams,
  SparkAgentSetModelParams,
  SparkAgentSetThoughtLevelParams,
  SparkAgentWorkspaceTarget,
} from "./spark-agent/sparkAgent.js";

// Spark session service — app-facing session facade without Spark Agent naming.
export { ISparkSessionService } from "./spark-session/sparkSession.js";
export type {
  SparkSessionCreateParams,
  SparkSessionEventsParams,
  SparkSessionInitializeResult,
  SparkSessionListParams,
  SparkSessionMessagesParams,
  SparkSessionReadParams,
  SparkSessionResumeParams,
  SparkSessionServiceEvent,
  SparkSessionSetModeParams,
  SparkSessionSetModelParams,
  SparkSessionSetThoughtLevelParams,
  SparkSessionStagedAiComment,
  SparkSessionSubscribeParams,
  SparkTaskTarget,
  SparkSessionWorkspaceTarget,
} from "./spark-session/sparkSession.js";

// Bots service — IBotsService is both a type (interface) and value (descriptor).
export { IBotsService } from "./bots/bots.js";
export type {
  BotRemoteWorkspaceResolver,
  BotRemoteWorkspaceResolution,
  BotBindCodeResult,
  BotCreateBindCodeParams,
  BotListWorkspaceRefsParams,
  BotSaveBotParams,
  BotTestResult,
} from "./bots/bots.js";

// Hooks service — IHooksService is both a type (interface) and value (descriptor).
export { IHooksService } from "./hooks/hooks.js";

// Memory service — IMemoryService is both a type (interface) and value (descriptor).
export {
  IMemoryService,
  PROJECT_MEMORY_FILE_CHANGED_ERROR_CODE,
  PROJECT_MEMORY_PREVIEW_LIMIT_EXCEEDED_ERROR_CODE,
} from "./memory/memory.js";
export type { ProjectMemoryFileSummary, ProjectMemoryWorkspaceSummary } from "./memory/memory.js";

// OutputStyle service — IOutputStyleService is both a type (interface) and value (descriptor).
export { IOutputStyleService } from "./output-style/outputStyle.js";
export type { SessionRealtimePort } from "./session/sessionRealtimePort.js";

// FileWatcher service — IFileWatcherService is both a type (interface) and value (descriptor)
export { IFileWatcherService } from "./fileWatcher/fileWatcher.js";

// OAuth service — IOAuthService is both a type (interface) and value (descriptor)
export { IOAuthService } from "./oauth/oauth.js";

// UsageStats service — IUsageStatsService is both a type (interface) and value (descriptor)
export { IUsageStatsService } from "./usage-stats/usageStats.js";

// Storage (the resource manager "Storage" tab): data types live in @spark/shared; only the service interface and volume-grouping pure functions are exported here.
// StorageRootSpec is re-exported with the contract: desktop's Worker protocol takes types only from the services entry, per contract.ts.
export type { IStorageService, StorageRootSpec } from "./storage/contract.js";

// CodingPlanSubscription service — ICodingPlanSubscriptionService is both a type (interface) and value (descriptor)
export {
  ICodingPlanSubscriptionService,
  type OffPeakClientConfig,
} from "./coding-plan-subscription/codingPlanSubscription.js";
export {
  IClientScenesService,
  type ClientSceneConfig,
  type ClientSceneItem,
  type ClientSceneOption,
  type ClientSceneResponseBody,
  type ClientScenesResponse,
} from "./client-scenes/clientScenes.js";
export { isValidCronExpr } from "./session/automationCronValidation.js";
// Off-peak task management service (independent from the automation service surface); interface/descriptor browser-safe.
export { IOffPeakTaskService } from "./session/offPeakTask.js";
export type { OffPeakUpdateTaskParams } from "./session/offPeakTask.js";

// Skills service — ISkillsService is both a type (interface) and value (descriptor)
export { ISkillsService } from "./skills/skills.js";
export { ISkillSyncService } from "./skill-sync/skillSync.js";
export { IDeviceSyncStateService, IUserConfigSyncService } from "./data-sync/index.js";
export type { IDataSyncCategoryService } from "./data-sync/index.js";
export { IProviderProvisioningStatusService } from "./provider-provisioning-status/index.js";
export {
  IExtensionGrantsService,
  IExtensionsService,
  IExtensionViewsService,
  type ExtensionsContributionsMessage,
} from "./extensions/index.js";
export { IVoiceInputService } from "./voice-input/index.js";
export type { VoiceInputErrorCode, VoiceInputEvent } from "./voice-input/index.js";
export { IMcpSyncService } from "./mcp-sync/mcpSync.js";
export { IPluginSyncService } from "./plugin-sync/pluginSync.js";
export {
  ICuaPermissionService,
  type CuaPermissionState,
  type CuaPermissionRestartOptions,
  type CuaPermissionStatus,
  type CuaPermissionStatusQueryOptions,
  type CuaPermissionStatusResult,
  type CuaPermissionStatusUnavailable,
  isCuaPermissionStatusAvailable,
} from "./cua-permission-broker/cuaPermissionService.js";
export {
  ICuaPipSessionService,
  type CuaPipSessionService,
} from "./cua-permission-broker/cuaPipSession.js";

// Plugins service — IPluginsService is both a type (interface) and value (descriptor)
export { IPluginsService } from "./plugins/plugins.js";
// Settings-page plugin-management thin service (the UI platform capability surface no longer touches sparkAgentService directly)
export { IPluginManagementService, withPluginTelemetry } from "./plugins/pluginManagement.js";

// Subagents service — ISubagentsService is both a type (interface) and value (descriptor)
export { ISubagentsService } from "./subagents/subagents.js";

// Commands service — ICommandsService is both a type (interface) and value (descriptor)
export { ICommandsService } from "./commands/commands.js";

export { ISettingsSyncService } from "./settings-sync/settingsSync.js";

export { IFeedbackService } from "./feedback/feedback.js";
export type { FeedbackUploadProgress } from "./feedback/feedback.js";
export { IPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
export type {
  PromptAttachmentStageParams,
  PromptAttachmentStageResult,
  PromptAttachmentTransferPhase,
  PromptAttachmentTransferProgress,
} from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
export type {
  CreateFeedbackTicketInput,
  FeedbackAttachment,
  FeedbackAttachmentKind,
  FeedbackComment,
  FeedbackDeviceInfo,
  FeedbackListQuery,
  FeedbackListResult,
  FeedbackReporter,
  FeedbackTicketDetail,
  FeedbackTicketFramework,
  FeedbackTicketModule,
  FeedbackTicketSeverity,
  FeedbackTicketStatus,
  FeedbackTicketSummary,
  FeedbackTicketType,
} from "@spark/shared";

export { IProjectService, LEGACY_SINGLE_ROOT_PROJECT_PREFIX } from "#src/project/contract.js";
export {
  IManagedWorktreeService,
  type ManagedWorktreeGroup,
  type ManagedWorktreeWorkspace,
  type StartManagedWorktreeCreationResult,
} from "#src/managed-worktree-tasks/contract.js";
export type {
  ProjectTree,
  ProjectTask,
  ProjectTaskRef,
  VirtualProject,
  ProjectRoot,
  SaveProjectInput,
  ProjectDirectories,
} from "#src/project/contract.js";

export { IRemoteProjectService } from "#src/remote-projects/contract.js";
export type {
  RemoteProjectHost,
  RemoteProjectEntry,
  RemoteProjectCache,
  RemoteProjectDirectory,
} from "#src/remote-projects/contract.js";

export { readProjectCatalog, projectSelectionId } from "#src/project-catalog/index.js";
export type { ProjectCatalogPort, ProjectCatalogSnapshot } from "#src/project-catalog/contract.js";

// Plugin UI bridge: descriptor, parameter types, and factory; App-Provided Tools have their own separate descriptor.
export {
  createPluginUiBridgeService,
  createPluginUiAppToolsService,
  createPluginUiSamplingService,
  IPluginUiSamplingService,
  type PluginUiSamplingParams,
  type PluginUiCancelSamplingParams,
  PluginUiBridgeError,
  IPluginUiAppToolsService,
  type PluginUiAppToolInstanceParams,
  type PluginUiAppToolCallParams,
  type PluginUiAppToolAcceptedResult,
  type PluginUiRegisterAppToolsParams,
  type PluginUiRegisterAppToolsResult,
  type PluginUiResolveAppToolCallParams,
} from "./plugin-ui-bridge/index.js";
export {
  IPluginUiBridgeService,
  type PluginUiCallToolParams,
  type PluginUiCallToolResult,
  type PluginUiPrepareSandboxParams,
  type PluginUiReadResourceParams,
  type PluginUiReadResourceResult,
  type PluginUiPluginScope,
  type PluginUiListResourcesParams,
  type PluginUiListResourcesResult,
  type PluginUiListResourceTemplatesResult,
  type PluginUiResourceSubscriptionParams,
  type PluginUiSurfaceEntry,
  type PluginUiWorkspaceTarget,
} from "./plugin-ui-bridge/contract.js";
export { IClientConfigService } from "./client-config/clientConfig.js";

export { IHighspeedCardService } from "./highspeed/highspeedCard.js";
export {
  HighspeedCardService,
  createHighspeedHttpTransport,
  buildHighspeedTurnExecution,
} from "./highspeed/highspeedCardService.js";
export { createHighspeedMockTransport } from "./highspeed/highspeedMockTransport.js";

export { IGenUiService } from "./gen-ui/contract.js";
export type { GenUiPrepareParams } from "./gen-ui/contract.js";

export { ITaskGroupService } from "#src/task-groups/contract.js";
export type {
  TaskGroup,
  TaskGroupColor,
  TaskGroupStructure,
  GroupTaskRef,
  GroupNode,
  MoveGroupNode,
} from "#src/task-groups/contract.js";
