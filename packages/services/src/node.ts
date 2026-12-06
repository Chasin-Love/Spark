import { SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV } from "@spark/shared/preinstalled-tools";
import {
  createRemoteProjectService,
  IRemoteProjectService,
  projectWorkspaceSettings,
  readRemoteProjectDirectory,
} from "#src/remote-projects/index.js";
export {
  createRemoteProjectConnectionAdmission,
  releaseRemoteProjectProfileHost,
  findRemoteProjectHostIdForProfile,
  remoteProjectHostIdForProfile,
  remoteProjectHostIdForTarget,
  prepareRemoteServerConnection,
} from "#src/remote-projects/index.js";
import {
  createProjectDataPort,
  createProjectService,
  createTaskAutoArchiveScheduler,
  IProjectService,
  shouldRescanTaskAutoArchive,
} from "#src/project/index.js";
import {
  createManagedWorktreeService,
  createWorktreeRemovalGate,
  IManagedWorktreeService,
} from "#src/managed-worktree-tasks/index.js";
export { createLegacySingleRootProjectService } from "#src/project/index.js";
import { createAppControlService } from "#src/app-control/index.js";
import {
  createAppControlDiscoveryDirectory,
  type AppControlDiscoveryConnection,
} from "#src/app-control/discovery-directory.js";
import type {
  AppControlNavigationPort,
  AppControlService,
  AppControlServiceHandle,
} from "#src/app-control/contract.js";
export type {
  AppControlNavigationPort,
  AppControlBinding,
  AppControlServiceHandle,
} from "#src/app-control/contract.js";
export { createRemoteProjectService } from "#src/remote-projects/index.js";
import { getSparkDataRootDir as projectDataRoot } from "#src/paths.js";
import { getDataBaseDir } from "#src/paths.js";
import { createGitWorktreeRepo } from "#src/git/managed-worktree/index.js";
import { createGitCommandProvider } from "#src/git/providers/gitCommandProvider.js";
import { HOST_WORKTREE_COMMAND } from "#src/spark-agent/sparkAgent.js";
import { createTaskGroupService, ITaskGroupService, groupTaskKey } from "#src/task-groups/index.js";
import { IGenUiService } from "./gen-ui/contract.js";
import { createGenUiService } from "./gen-ui/node.js";
// import { channelReplyHostRequestSchema, channelReplyResultSchema } from "@spark/shared";
/* eslint-disable max-lines -- host-process service registration and startup assembly need centralized maintenance; splitting it up makes the dependency-injection order harder to track */
// Node.js service implementations — NOT safe to import in browser code
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { prependPathEntries } from "#src/runtime-tools/runtimeToolResolver.js";
import {
  createNodeProviderRuntimePathEnv,
  NodeModelSelectionConfigRepository,
  PERSONAL_PROVIDER_CONFIG_FILE_NAME,
} from "@spark/provider-node";
import { getAppConfigDir as resolveAppConfigDir, getCredentialsFilePath } from "./paths.js";
import {
  createSystemCredentialCipher,
  createServerCredentialCipher,
  type CredentialCipher,
} from "@spark/shared/credential-security";
import {
  createHasExistingLocalTask,
  hasAnyAgentSessionRow,
  resolveAgentSessionDbPath,
} from "./onboarding/localUsageEvidence.js";
import {
  buildLocalMediaPreviewUrl,
  OAUTH_LINKED_BIGMODEL_KEY,
  OAUTH_SESSION_REVISION_KEY,
  type DynamicWorkflowMode,
  type ProviderProvisioningSourceTrigger,
  toBearerAuthorization,
  SPARK_CLIENT_LANGUAGE_ENV,
} from "@spark/shared";

export {
  materializeSparkBuiltinProviderConfig,
  SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV,
} from "@spark/provider-node";
import { randomUUID } from "node:crypto";
import { getAppConfigDir as getContentAppConfigDir } from "#src/paths.js";
import { ICloudContentService } from "#src/cloud-content/cloudContent.js";
import { createCloudContentService } from "#src/cloud-content/cloudContentService.js";
import { IMarketingTouchService } from "#src/marketing-touch/marketingTouch.js";
import { createMarketingTouchService } from "#src/marketing-touch/marketingTouchService.js";
import { IVoiceInputService } from "#src/voice-input/contract.js";
import { createVoiceInputService } from "#src/voice-input/voiceInputService.js";
import { createMarketingAssetRegistry } from "#src/marketing-touch/marketingAssetRegistry.js";
import type { IChannel } from "@spark/rpc";
import {
  readTopicResourceFromRelay,
  validateTopicResourceFromRelay,
} from "./spark-agent/topicResourceRelayClient.js";
export {
  createTopicResourcePeers,
  type TopicResourcePeers,
} from "./spark-agent/topicResourcePeers.js";
export { createTopicResourceRelayChannel } from "./spark-agent/topicResourceRelayChannel.js";

export { createFileService } from "./file/fileService.js";
export {
  attributeHostProcessTree,
  createProcessResourceSampler,
  createProcessResourceTableReader,
  type HostResourceUsageAgent,
  type ProcessResourceSample,
  type ProcessResourceSampler,
} from "./process/processResourceSampler.js";
export { createMediaPreviewService } from "./media-preview/mediaPreview.js";
export { createContentBundleCache } from "#src/cloud-content/contentBundleCache.js";
export type { ContentBundle } from "#src/cloud-content/contentBundleCache.js";
export type { CreateFileServiceOptions } from "./file/fileService.js";
export {
  defaultWorkspaceFileSearchFilter,
  type WorkspaceFileSearchDecision,
  type WorkspaceFileSearchEntry,
  type WorkspaceFileSearchFilter,
} from "./file/workspaceFileMentionFilter.js";
export {
  createFsFaultInjector,
  getProcessFsFaultInjector,
  maybeThrowInjectedFsFault,
  parseFsFaultRulesFromEnvValue,
  resetProcessFsFaultInjectorForTests,
  setFsFaultInjectorForTests,
  SPARK_E2E_FS_FAULTS_ALLOW_ENV,
  SPARK_E2E_FS_FAULTS_ENV,
} from "./fs/fsFaultInjection.js";
export type {
  FsFaultCheckInput,
  FsFaultHit,
  FsFaultInjector,
  FsFaultOperation,
  FsFaultRuleConfig,
  InjectedFsFaultError,
} from "./fs/fsFaultInjection.js";
// The "strict read + re-read before write + atomic replace (0600)" shared by multiple writers of config.json (also used by the main-process MCP settings page).
export {
  JsonObjectFileUnreadableError,
  readJsonObjectFileForUpdate,
  updateJsonObjectFile,
} from "./fs/atomicFileUtils.js";
export {
  setDataBaseDir,
  getDataBaseDir,
  getSparkDataRootDir,
  getConversationWorkspaceDir,
  getAppConfigDir,
  getCredentialsFilePath,
  getExportLogStageDir,
  getExportLogDir,
  getFeedbackRootDir,
  getFeedbackAttachmentDir,
  getFeedbackLogArchiveDir,
  getGitCheckpointIndexRootDir,
  copyDataDirectory,
  validateDataBaseDirTarget,
  SPARK_WINDOWS_APP_INSTALL_DIR_ENV,
} from "./paths.js";
export { createGitService } from "./git/gitService.js";
export { GitCommitMessageGenerator } from "./git/gitCommitMessageGenerator.js";
export { createGitCheckpointService } from "./git/gitCheckpointService.js";
export { createSystemService } from "./system/systemService.js";
export { listSSHConfigAliasesFromLocalConfig } from "./system/sshConfigAlias.js";
export { createTerminalService } from "./terminal/terminalService.js";
export {
  createSettingService,
  createSettingServiceWithMigrations,
} from "./setting/settingService.js";
export { createCredentialService } from "./credential/credentialService.js";
export { createBroadcastService } from "./broadcast/broadcastService.js";
export { createSparkAgentService } from "./spark-agent/sparkAgentService.js";
export type {
  PluginUserOptionsReader,
  SparkAgentPluginUserOptionsResult,
  SparkAgentReadPluginUserOptionsParams,
} from "./spark-agent/pluginHostQueriesClient.js";
export { createSparkTaskServiceAdapter } from "./spark-agent/sparkTaskServiceAdapter.js";
export { createSparkSessionService } from "./spark-session/sparkSessionService.js";
export {
  resolveDefaultSparkAgentCommand,
  SparkAgentProcessManager,
} from "./spark-agent/sparkAgentProcessManager.js";
export type {
  SparkAgentCommand,
  SparkAgentCommandResolver,
  SparkAgentCommandResolverContext,
  SparkAgentProcessManagerOptions,
} from "./spark-agent/sparkAgentProcessManager.js";
export { ZCodeProtocolClient } from "./spark-agent/zcodeProtocolClient.js";
export type { ZCodeProtocolTransport } from "./spark-agent/zcodeProtocolTransport.js";
export { SparkStdioTransport } from "./spark-agent/zcodeStdioTransport.js";
export {
  getSparkStdioTapDevLogDir,
  readSparkStdioTapDevState,
  setSparkStdioTapDevEnabled,
} from "./spark-agent/zcodeStdioTapDevConfig.js";
export type { SparkStdioTapDevState } from "@spark/shared";
export {
  createCuaHelperInstaller,
  requestHelperAccessibilityPermissionViaLaunchServices,
  requestHelperScreenRecordingPermissionViaLaunchServices,
} from "./cua-permission-broker/index.js";
export {
  canonicalizeCuaHelperInstallerOptions,
  createCanonicalCuaHelperInstaller,
  normalizeCuaHelperArch,
  normalizeCuaHelperArchs,
} from "./cua-permission-broker/cuaHelperInstaller.js";
export type {
  CuaHelperInstaller,
  CuaHelperInstallerOptions,
} from "./cua-permission-broker/index.js";
export { createProjectWorkspaceNavigation } from "#src/project-workspace-navigation/index.js";
export { createBotsService } from "./bots/botsService.js";
export { createFileWatcherService } from "./fileWatcher/fileWatcherService.js";
export { createOAuthService } from "./oauth/oauthService.js";
export { createOAuthProviderLogoutHandler } from "./oauth/oauthProviderLogout.js";
export { OAuthCredentialRepo } from "./oauth/repo/oauthCredentialRepo.js";
export { createTelemetryCore, ensureTelemetryDeviceMid } from "./telemetry/telemetryCore.js";
export type { EnsureTelemetryDeviceMidOptions } from "./telemetry/telemetryCore.js";
export type { AccountRequestAuthResolver } from "./model-provider/accountProviderRequestAuthService.js";
export { createAccountProviderCredentialStore } from "./model-provider/accountProviderCredentialStore.js";
export type {
  AccountProviderCredentialStore,
  AccountProviderCredentialStoreOptions,
} from "./model-provider/accountProviderCredentialStore.js";
export { importLegacyPersonalProviderConfig } from "./model-provider/legacyPersonalProviderConfigImporter.js";
export {
  createAccountProviderConfigSource,
  createAccountProviderConnectionResolver,
  createCodingPlanFamilyAvailabilityResolver,
  resolveCurrentAccountAccess,
} from "./model-provider/accountProviderConnectionResolver.js";
export { bindAccountProviderInvalidation } from "./model-provider/accountProviderInvalidation.js";
export type {
  AccountProviderConfigSourceOptions,
  AccountProviderConnectionResolverOptions,
  AccountProviderConnectionSettings,
  AccountProviderFamilyAvailabilityInput,
  AccountProviderFamilyAvailabilityResolver,
  CodingPlanFamilyAvailabilityResolverOptions,
} from "./model-provider/accountProviderConnectionResolver.js";
export {
  createProviderConfigRuntime,
  ProviderConfigRuntime,
} from "./model-provider/providerConfigRuntime.js";
export type { ProviderConfigRuntimeOptions } from "./model-provider/providerConfigRuntime.js";
export {
  createProviderRuntime,
  createProviderRuntimeFromConfigRuntime,
  EmptyAccountProviderConfigSource,
  ProviderRuntime,
} from "./model-provider/providerRuntime.js";
export type {
  ProviderRuntimeDependencies,
  ProviderRuntimeOptions,
} from "./model-provider/providerRuntime.js";
export {
  createProviderProvisioningSource,
  listProviderProvisioningCredentialKeys,
  type ProviderProvisioningSource,
  type ProviderProvisioningSourceOptions,
} from "./model-provider/providerProvisioningSource.js";
export {
  createProviderProvisioningTarget,
  type ProviderProvisioningTargetOptions,
} from "./model-provider/providerProvisioningTarget.js";
export {
  createModelSelectionService,
  createProviderSettingsService,
  IModelSelectionService,
  IProviderSettingsService,
} from "./model-provider/providerFacadeServices.js";
export { createAccountRequestAuthService } from "./model-provider/accountRequestAuthService.js";
export type { IAccountRequestAuthService } from "./model-provider/accountRequestAuthService.js";
export { createAccountProviderRequestAuthService } from "./model-provider/accountProviderRequestAuthService.js";
export {
  resolveAccountTeamPlanRuntimeApiKey,
  resolveAccountTeamPlanRuntimeMaterial,
} from "./model-provider/accountProviderTeamPlanRequestKey.js";
export { createAccountProjectTokenClient } from "./model-provider/accountProjectTokenClient.js";
export { createAccountProviderCredentialService } from "./model-provider/accountProviderCredentialService.js";
export { createSourceServerWorkspaceService } from "./source-server-workspace/sourceServerWorkspaceService.js";
export {
  SourceServerWorkspaceIdentityChannelServer,
  SourceServerWorkspaceIdentityMapper,
} from "./source-server-workspace/sourceServerWorkspaceIdentityChannelServer.js";
export {
  SourceServerWorkspaceAliasRepo,
  SourceServerWorkspaceIdentityConflictError,
} from "./session/sourceServerWorkspaceAliasRepo.js";
export { migrateControllerRemoteWorkspaceIdentity } from "./session/controllerRemoteIdentityMigration.js";
export type {
  ControllerRemoteIdentityMigrationOptions,
  ControllerRemoteIdentityMigrationReport,
} from "./session/controllerRemoteIdentityMigration.js";
export { createUsageStatsService } from "./usage-stats/usageStatsService.js";
// Storage: service and adapters factories; the desktop host assembles them (the Worker runner lives in the desktop package)
export { createStorageService } from "./storage/app/storageService.js";
// The assembler and the factories take types from the same entry, so desktop main does not need to import the browser entry for service interfaces.
export type { IStorageService } from "./storage/contract.js";
export type {
  FsCleanerPort as StorageFsCleanerPort,
  RootsResolverPort as StorageRootsResolverPort,
  ScanRunnerPort as StorageScanRunnerPort,
  StorageScanProgress,
  StorageScanRunRequest,
} from "./storage/app/ports.js";
export { createFsStorageCleaner } from "./storage/adapters/fsCleaner.js";
export {
  createStorageRootsResolver,
  resolveStorageRoots,
} from "./storage/adapters/rootsResolver.js";
export { createFsVolumeProbe } from "./storage/adapters/volumeProbe.js";
export { runStorageScan } from "./storage/adapters/inProcessScanRunner.js";
export { createCodingPlanSubscriptionService } from "./coding-plan-subscription/codingPlanSubscriptionService.js";
export { createClientConfigService } from "./client-config/clientConfigService.js";
export { createClientScenesService } from "./client-scenes/clientScenesService.js";
export { createSkillsService } from "./skills/skillsService.js";
export { createSkillSyncService } from "./skill-sync/skillSyncService.js";
export { createDeviceSyncStateService, createUserConfigSyncService } from "./data-sync/node.js";
export { createHostProviderProvisioningStatus } from "./provider-provisioning-status/node.js";
export { createWindowHostExtensions, type WindowHostExtensions } from "./extensions/node.js";
export { createMcpSyncService } from "./mcp-sync/mcpSyncService.js";
export { createPluginSyncService } from "./plugin-sync/pluginSyncService.js";
export { createPluginsService } from "./plugins/pluginsService.js";
export { createPluginManagementService } from "./plugins/pluginManagementService.js";
export { createSubagentsService } from "./subagents/subagentsService.js";
export { createCommandsService } from "./commands/commandsService.js";
export { createHooksService } from "./hooks/hooksService.js";
export { createMemoryService } from "./memory/memoryService.js";
export { createOutputStyleService } from "./output-style/outputStyleService.js";
export { createSettingsSyncService } from "./settings-sync/settingsSyncService.js";
export { createFeedbackDiagnosticArchive } from "./feedback/feedbackLogArchive.js";
export { createFeedbackService } from "./feedback/feedbackService.js";
export type { CreateFeedbackServiceOptions } from "./feedback/feedbackService.js";
export { createLocalPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransferService.js";
export {
  createLocalConversationShareArtifactSource,
  createRemoteConversationShareArtifactSource,
} from "./conversation-share/conversationShareArtifactSource.js";
export { createNodeApiClient, NodeApiClient } from "./providers/api/nodeApiClient.js";
export {
  createHostApiNetworkTransport,
  type HostApiNetworkTransport,
} from "./providers/api/nodeApiNetwork.js";
export {
  buildRuntimeProcessEnvPatch,
  captureLoginShellEnvSnapshot,
  normalizeRuntimeProcessEnv,
  prepareRuntimeProcessEnvPatch,
} from "./runtime-tools/runtimeCommandEnv.js";

// Scheduled-task management and the scheduler share the same node-only storage and cron semantics.
export {
  AutomationRepo,
  DISPATCH_RETRY_BASE_MS,
  DISPATCH_RETRY_CAP_MS,
  DISPATCH_MAX_ATTEMPTS,
  CLAIM_STALE_MS,
  computeRetryAt,
} from "./session/automationRepo.js";
export { AutomationService, InvalidCronExprError } from "./session/automationService.js";
// Off-peak tasks share the database with automation but use different tables; types/constants are fully independent.
export { OffPeakTaskRepo, OFF_PEAK_CLAIM_STALE_MS } from "./session/offPeakTaskRepo.js";
// The host domain backfills the terminal-state files_changed by reusing the existing task diff summary.
export { buildTaskChangeSummary } from "./session/taskChangeSummary.js";
export { OffPeakTaskService } from "./session/offPeakTaskService.js";
export { IOffPeakTaskService } from "./session/offPeakTask.js";
export { IHighspeedCardService } from "./highspeed/highspeedCard.js";
export { createOffPeakServerClient, OffPeakServerError } from "./session/offPeakServerClient.js";
export { isOffPeakMockEnabled, startOffPeakMockGateway } from "./session/offPeakMockGateway.js";
export {
  buildOffPeakRequestAuth,
  createOffPeakOriginResolver,
  resolveOffPeakCredentials,
  resolveOffPeakCodingPlanSupport,
  resolveOffPeakMockUpstream,
  OffPeakCodingPlanUnavailableError,
  OffPeakCredentialsUnavailableError,
  OffPeakModelUnavailableError,
  OffPeakPermanentDispatchError,
} from "./session/offPeakRuntimeModel.js";
export { createServiceLogger } from "./logger/serviceLogger.js";
export {
  buildOfficialMcpAuthHeaders,
  createOfficialMcpAuthHeadersResolver,
  resolveOfficialMcpCredentials,
} from "./official-mcp/officialMcpCredentials.js";
export {
  computeAutomationNextRunAt,
  computeNextRunAt,
  computeScheduleRuleNextRunAt,
  isOneShotAutomation,
  isValidCronExpr,
} from "./session/automationCron.js";

import {
  buildServerRemoteWorkspaceIdentity,
  DEFAULT_APP_TOOL_SEARCH_MODE,
  DEFAULT_LEAN_TOOLS_MODE,
  readDefaultModelFacts,
  explainEffectiveToolSearchMode,
  remoteHostIdFromWorkspaceIdentity,
} from "@spark/shared";
import { SourceServerWorkspaceAliasRepo } from "./session/sourceServerWorkspaceAliasRepo.js";
import { SourceServerWorkspaceIdentityMapper } from "./source-server-workspace/sourceServerWorkspaceIdentityChannelServer.js";
import { ServiceCollection } from "./collection.js";
import { IFileService } from "./file/file.js";
import { IMediaPreviewService } from "./media-preview/mediaPreview.js";
import { IGitService } from "./git/git.js";
import { IGitCheckpointService } from "./git/gitCheckpoint.js";
import { ISystemService } from "./system/system.js";
import { ITerminalService } from "./terminal/terminal.js";
import { ISettingService } from "./setting/setting.js";
import { IOnboardingRecordService } from "./onboarding/onboardingRecord.js";
import { ICredentialService } from "./credential/credential.js";
import { IBroadcastService } from "./broadcast/broadcast.js";
import { ISparkTaskService } from "./session/sparkTaskService.js";
import { ISparkAgentService } from "./spark-agent/sparkAgent.js";
import type { CuaOperationStateReporter } from "./spark-agent/cuaOperationTurnTracker.js";
import { ISparkSessionService } from "./spark-session/sparkSession.js";
import {
  createUnsupportedConversationShareService,
  IConversationShareService,
  type IConversationShareService as IConversationShareServiceType,
} from "./conversation-share/conversationShare.js";
import {
  ConversationShareService,
  conversationShareConnectionScopeFactory,
} from "./conversation-share/conversationShareService.js";
import { createLocalConversationShareArtifactSource } from "./conversation-share/conversationShareArtifactSource.js";
import { ConversationShareHttpClient } from "./conversation-share/conversationShareHttpClient.js";
import { IBotsService } from "./bots/bots.js";
import { IFileWatcherService } from "./fileWatcher/fileWatcher.js";
import { IOAuthService } from "./oauth/oauth.js";
import { ISourceServerWorkspaceService } from "./source-server-workspace/sourceServerWorkspace.js";
import { IUsageStatsService } from "./usage-stats/usageStats.js";
import { ICodingPlanSubscriptionService } from "./coding-plan-subscription/codingPlanSubscription.js";
import { IClientScenesService } from "./client-scenes/clientScenes.js";
import { ISkillsService } from "./skills/skills.js";
import { ISkillSyncService } from "./skill-sync/skillSync.js";
import { IMcpSyncService } from "./mcp-sync/mcpSync.js";
import { IPluginSyncService } from "./plugin-sync/pluginSync.js";
import { IUserConfigSyncService } from "./data-sync/contract.js";
import { createUserConfigSyncService } from "./data-sync/userConfigSyncService.js";
import { IPluginsService } from "./plugins/plugins.js";
import { IPluginManagementService } from "./plugins/pluginManagement.js";
import { ISubagentsService } from "./subagents/subagents.js";
import { ICommandsService } from "./commands/commands.js";
import { IHooksService } from "./hooks/hooks.js";
import { IMemoryService } from "./memory/memory.js";
import { IOutputStyleService } from "./output-style/outputStyle.js";
import { ISettingsSyncService } from "./settings-sync/settingsSync.js";
import { IFeedbackService } from "./feedback/feedback.js";
import { IPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
import { createFileService } from "./file/fileService.js";
import { createMediaPreviewService } from "./media-preview/mediaPreview.js";
import type { WorkspaceFileSearchFilter } from "./file/workspaceFileMentionFilter.js";
import { createGitService } from "./git/gitService.js";
import { GitCommitMessageGenerator } from "./git/gitCommitMessageGenerator.js";
import { createGitCheckpointService } from "./git/gitCheckpointService.js";
import { getWorkspaceCheckpointDirectory } from "./git/repo/gitCheckpointStore.js";
import { createSystemService } from "./system/systemService.js";
import { createTerminalService } from "./terminal/terminalService.js";
import {
  createSettingService,
  createSettingServiceWithMigrations,
} from "./setting/settingService.js";
import { createOnboardingRecordService } from "./onboarding/onboardingRecordService.js";
import { createLegacyTeamOrganizationResolver } from "./model-provider/legacyTeamOrganizationResolver.js";
import { createObservableSettingService } from "./setting/observableSettingService.js";
import { createCredentialService } from "./credential/credentialService.js";
import { createBroadcastService } from "./broadcast/broadcastService.js";
import {
  createSparkAgentService,
  getInProcessPluginUserOptionsReader,
} from "./spark-agent/sparkAgentService.js";
import type { PluginUserOptionsReader } from "./spark-agent/pluginHostQueriesClient.js";
import type { SparkAgentCommandResolver } from "./spark-agent/sparkAgentProcessManager.js";
import { buildAgentTelemetrySpawnEnv } from "./spark-agent/agentTelemetryEnv.js";
import { resolveSparkAgentPresentationSurface } from "./spark-agent/sparkAgentPresentationSurface.js";
import { createSparkTaskServiceAdapter } from "./spark-agent/sparkTaskServiceAdapter.js";
import { createSparkSessionService } from "./spark-session/sparkSessionService.js";
import { createSparkTaskIndexSyncer } from "./spark-agent/sparkTaskIndexSyncer.js";
import { TaskIndexRepo } from "./session/taskIndexRepo.js";
import { AutomationRepo } from "#src/session/automationRepo.js";
import type { AppSettings } from "@spark/shared";
import { createBotsService } from "./bots/botsService.js";
import { BotsRepo } from "#src/bots/repo.js";
import {
  createBotProjectRuntime,
  type BotProjectConnection,
} from "#src/bot-project-runtime/index.js";
export type { BotProjectConnection } from "#src/bot-project-runtime/contract.js";
import type { SessionMessageSendRequested } from "#src/session/sessionMailbox.js";
import { createFileWatcherService } from "./fileWatcher/fileWatcherService.js";
import { createOAuthService } from "./oauth/oauthService.js";
import {
  isOAuthBusinessRequest,
  resolveOAuthBusinessCredentialValidationRequest,
  isCurrentOAuthCredentialRequest,
  resolveAssociatedOAuthCredentialRequest,
} from "#src/oauth/oauthUnauthorizedRequest.js";
import { createOAuthProviderLogoutHandler } from "./oauth/oauthProviderLogout.js";
import { OAuthCredentialRepo } from "./oauth/repo/oauthCredentialRepo.js";
import { readLegacySparkConfigProviders } from "./model-provider/legacySparkConfigProviderReader.js";
import { resolveAccountTeamPlanRuntimeMaterial } from "./model-provider/accountProviderTeamPlanRequestKey.js";
import { createAccountProviderCredentialStore } from "./model-provider/accountProviderCredentialStore.js";
import { createAccountProviderCredentialService } from "./model-provider/accountProviderCredentialService.js";
import { createAccountProviderRequestAuthService } from "./model-provider/accountProviderRequestAuthService.js";
import {
  createAccountProviderConfigSource,
  createCodingPlanFamilyAvailabilityResolver,
  resolveCurrentAccountAccess,
} from "./model-provider/accountProviderConnectionResolver.js";
import { bindAccountProviderInvalidation } from "./model-provider/accountProviderInvalidation.js";
import { AccountProviderApiClient } from "./model-provider/accountProviderApiClient.js";
import { createAccountProjectTokenClient } from "./model-provider/accountProjectTokenClient.js";
import { AccountProviderApiKeyResolver } from "./model-provider/accountProviderApiKeyResolver.js";
import { createProviderConfigRuntime } from "./model-provider/providerConfigRuntime.js";
import { fetchSparkBuiltinRemoteRelease } from "./model-provider/sparkBuiltinRemoteConfig.js";
import {
  createProviderRuntimeFromConfigRuntime,
  type ProviderRuntime,
} from "./model-provider/providerRuntime.js";
import {
  IModelSelectionService,
  IProviderSettingsService,
} from "./model-provider/providerFacadeServices.js";
import { createProviderSettingsConnectivityTester } from "./model-provider/providerSettingsConnectivity.js";
import {
  createProviderProvisioningSource,
  listProviderProvisioningCredentialKeys,
  PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS,
  type ProviderProvisioningSource,
} from "./model-provider/providerProvisioningSource.js";
import { createProviderProvisioningTarget } from "./model-provider/providerProvisioningTarget.js";
import { IProviderProvisioningTargetService } from "./model-provider/providerProvisioning.js";
import { buildOffPeakModelSelectionView } from "./model-provider/offPeakModelSelectionView.js";
import { resolveClientConfigPlatform } from "./runtime-tools/clientPlatform.js";
import {
  createAccountRequestAuthService,
  type IAccountRequestAuthService,
} from "./model-provider/accountRequestAuthService.js";
import { createSourceServerWorkspaceService } from "./source-server-workspace/sourceServerWorkspaceService.js";
import { createUsageStatsService } from "./usage-stats/usageStatsService.js";
import { createCodingPlanSubscriptionService } from "./coding-plan-subscription/codingPlanSubscriptionService.js";
import { createClientConfigService } from "./client-config/clientConfigService.js";
import { IClientConfigService } from "./client-config/clientConfig.js";
import { createClientScenesService } from "./client-scenes/clientScenesService.js";
import { createSkillsService } from "./skills/skillsService.js";
import { createSkillSyncService } from "./skill-sync/skillSyncService.js";
import { createMcpSyncService } from "./mcp-sync/mcpSyncService.js";
import {
  IPluginUiAppToolsService,
  IPluginUiSamplingService,
  createPluginUiSamplingService,
  IPluginUiBridgeService,
  createPluginUiAppToolsService,
  createPluginUiBridgeService,
} from "./plugin-ui-bridge/index.js";
import type { PluginSandboxHandle, PluginSandboxRegisterInput } from "@spark/shared/mcp-apps";
import { createPluginSyncService } from "./plugin-sync/pluginSyncService.js";
import { createPluginsService } from "./plugins/pluginsService.js";
import { createPluginManagementService } from "./plugins/pluginManagementService.js";
import { createSubagentsService } from "./subagents/subagentsService.js";
import { createCommandsService } from "./commands/commandsService.js";
import { createHooksService } from "./hooks/hooksService.js";
import { createMemoryService } from "./memory/memoryService.js";
import { createOutputStyleService } from "./output-style/outputStyleService.js";
import { createSettingsSyncService } from "./settings-sync/settingsSyncService.js";
import {
  createFeedbackService,
  type CreateFeedbackServiceOptions,
} from "./feedback/feedbackService.js";
import { createLocalPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransferService.js";
import { createNodeApiClient } from "./providers/api/nodeApiClient.js";
import {
  createHostApiNetworkTransport,
  type HostApiNetworkTransport,
} from "./providers/api/nodeApiNetwork.js";
import type {
  RuntimeProcessLifecycleReporter,
  RuntimeTaskReporter,
} from "#src/process/runtimeProcessLifecycle.js";
import { initializeRuntimeProcessEnv } from "./runtime-tools/runtimeCommandEnv.js";
import {
  buildAgentEndpointOriginEnv,
  buildAgentRuntimeEnv,
} from "./runtime-tools/agentProxyEnv.js";
import { ensureAppCaCert } from "./runtime-tools/appCaCert.js";
import { buildHelperOpenArgs, isCuaLocalDevelopmentRuntime } from "@spark/cua/broker/server";
import { createServiceLogger, type ServiceLogger } from "#src/logger/serviceLogger.js";
import { ensureTelemetryDeviceMid } from "#src/telemetry/telemetryCore.js";
import { IOffPeakTaskService } from "./session/offPeakTask.js";
import type { HighspeedMockScenario } from "@spark/shared";
import { IHighspeedCardService } from "./highspeed/highspeedCard.js";
import {
  buildHighspeedCodingPlanAuthHeaders,
  HighspeedCardService,
  createHighspeedHttpTransport,
} from "./highspeed/highspeedCardService.js";
import { createHighspeedMockTransport } from "./highspeed/highspeedMockTransport.js";
import { OffPeakTaskService } from "./session/offPeakTaskService.js";
import { OffPeakTaskRepo } from "./session/offPeakTaskRepo.js";
import { createOffPeakServerClient } from "./session/offPeakServerClient.js";
import {
  buildOffPeakRequestAuth,
  createOffPeakOriginResolver,
  resolveOffPeakCredentials,
  resolveOffPeakCodingPlanSupport,
  resolveOffPeakMockUpstream,
} from "./session/offPeakRuntimeModel.js";
import {
  createOfficialMcpAuthHeadersResolver,
  resolveOfficialMcpCredentials,
} from "./official-mcp/officialMcpCredentials.js";
import {
  createOfficialMcpTrustedOriginRegistry,
  OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV,
} from "@spark/shared";
import {
  BROKER_SOCKET_ENV,
  BROKER_UNAVAILABLE_ENV,
  createCuaPipSessionService,
  createCuaProductMcpServerResolver,
  createProductCuaHelperHost,
  CuaHelperLifecycleManager,
  ICuaPermissionService,
  ICuaPipSessionService,
  isOfficialCuaPluginEnabledForWorkspace,
  isPotentialSparkCuaAgentMcpServer,
  isScreenCaptureProbeSuccess,
  reapOrphanedHelpers,
  resolveStandaloneStatusLaunchAppPath,
  shouldRunCuaScreenCaptureProbe,
  type CuaHelperHost,
  type CuaHelperTransportRestartOptions,
  type CuaHelperTransportRestartResult,
  type ManagedCuaProductHelperHost,
  type CuaProductMcpServerResolver,
  type CuaProductMcpServerResolverContext,
  type CuaPermissionRestartOptions,
  type CuaPermissionRestartResult,
  type CuaPermissionState,
  type CuaPermissionStatusQueryOptions,
  type CuaPermissionStatusResult,
} from "#src/cua-permission-broker/index.js";
import {
  resolveWindowsCuaRuntime,
  WindowsCuaDevRuntimeResolutionError,
  type WindowsCuaRuntime,
} from "#src/cua-permission-broker/windowsCuaDevRuntime.js";
import { createCanonicalCuaHelperInstaller } from "./cua-permission-broker/cuaHelperInstaller.js";
import { WindowsCuaHelperHost } from "#src/cua-permission-broker/windowsCuaDevHelperHost.js";
import {
  getStableCuaPipeName,
  resolveStableCuaWinRecipe,
} from "#src/cua-permission-broker/stableCuaTransport.js";
import { HELPER_APP_NAME } from "@spark/cua/broker/helperConstants";
import { resolveBrokerSocketPath } from "@spark/cua/broker/socketPath";
import {
  DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
  SPARK_JWT_INVALID_BROADCAST_CHANNEL,
  formatLogPrefix,
  isCredentialDecryptError,
  isBuiltinOAuthProvider,
  isStartPlanModelProviderId,
  OFF_PEAK_PROVIDER_IDS,
  BIGMODEL_PROVIDER_ID,
  type ProviderFamilyDomain,
  type OAuthAccountAvailability,
  type ServiceAuthorityMode,
  resolveRuntimeSparkEndpointOrigin,
  isVendorEndpointsAllowed,
  resolveSafeTelemetryHostname,
  type BrowserBackendDescriptor,
  type BrowserClientMode,
  type BrowserCommand,
  isSparkCuaMcpCommand,
  isSparkCuaMcpPackageArg,
  isSparkCuaInternalFeatureEnabled,
  SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  type SparkAutomation,
  type SparkAutomationRun,
  getCapturedSparkAgentTelemetryEnv,
  SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV,
  ZAI_PROVIDER_ID,
  sparkAccountAccessSchema,
  sparkProviderAccountAccessSchema,
  SPARK_VERSION,
  SPARK_ENV,
  buildRuntimeSparkApiUrl,
} from "@spark/shared";

// These conversation-share implementations depend on the Node filesystem; exposed only via @spark/services/node,
// so the browser-safe root entry cannot pull node:* dependencies into the renderer.
export {
  ConversationShareService,
  ConversationShareHttpClient,
  conversationShareConnectionScopeFactory,
};

import { createPluginUiAccountBindings } from "./plugin-ui-bridge/instanceAccounts.js";
interface ServiceWithDisposeAll {
  disposeAll: () => void;
}

interface ServiceWithDisposeAllAndWait {
  disposeAllAndWait: () => Promise<void>;
}

// Bug A: the Helper's first cold launch (large Node SEA + first-time Gatekeeper/notarization
// assessment) routinely exceeds the old 5s health budget; warm it is <1s. Give the cold path
// plenty of headroom.
const CUA_HELPER_HEALTH_TIMEOUT_MS = 30_000;

type DefaultCuaProductHelper = {
  host: ManagedCuaProductHelperHost;
  macPermissionHost?: CuaHelperHost;
  resolver: CuaProductMcpServerResolver;
};

type ManagedDefaultCuaProductHelper = {
  helper: DefaultCuaProductHelper;
  seedContext?: CuaProductMcpServerResolverContext;
};

function hasDisposeAll(instance: unknown): instance is ServiceWithDisposeAll {
  return (
    typeof instance === "object" &&
    instance !== null &&
    "disposeAll" in instance &&
    typeof (instance as { disposeAll?: unknown }).disposeAll === "function"
  );
}

function hasDisposeAllAndWait(instance: unknown): instance is ServiceWithDisposeAllAndWait {
  return (
    typeof instance === "object" &&
    instance !== null &&
    typeof (instance as { disposeAllAndWait?: unknown }).disposeAllAndWait === "function"
  );
}

interface ManagedCuaHelperHostDispose {
  stop(): Promise<void>;
}

// The default Computer Use Helper is a long-lived standalone TCC-authorized process (holds the broker socket + Accessibility/Screen Recording).
// It is not an IPC service and is not in the ServiceCollection disposeAll list, but the host must terminate it explicitly on release, otherwise it stays
// resident as an authorized principal and can even spawn another one when services rebuild, leading to multi-instance/orphan/permission-principal leaks. Register it in a WeakMap side table
// bound to the ServiceCollection and terminate them together on dispose (best-effort, without blocking other resource cleanup).
const managedCuaHelperHosts = new WeakMap<ServiceCollection, ManagedCuaHelperHostDispose>();
const providerRuntimes = new WeakMap<ServiceCollection, ProviderRuntime>();
const providerProvisioningSources = new WeakMap<ServiceCollection, ProviderProvisioningSource>();
const providerProvisioningTriggerDisposers = new WeakMap<
  ServiceCollection,
  readonly (() => void)[]
>();
// The auto-archive scheduled scanner is not an IPC service; stop its timer and settings listener when services are released.
const taskAutoArchiveDisposers = new WeakMap<ServiceCollection, () => void>();
// TaskIndexRepo / OffPeakTaskRepo each hold a connection handle to tasks-index.sqlite;
// the dispose chain must close them uniformly: on Windows a dangling handle makes the temp-dir rm after host teardown hit EBUSY
// (reproduced reliably by the stdioDesktopPresentationSurface unit test); Linux unlink-while-open semantics masked the leak.
// Like the other side tables, register per ServiceCollection and close them together on dispose.
const sharedSqliteRepos = new WeakMap<ServiceCollection, ReadonlyArray<{ close(): void }>>();
const accountRequestAuthServices = new WeakMap<ServiceCollection, IAccountRequestAuthService>();
export type OffPeakRequestAuthBuilder = (
  ticketId: string,
) => Promise<{ apiKey: string; headers: Record<string, string>; accountScope?: string }>;
const offPeakRequestAuthBuilders = new WeakMap<ServiceCollection, OffPeakRequestAuthBuilder>();

/** Local Host in-process capabilities; not exposed to the generic RPC Channel via ServiceCollection. */
export function getAccountRequestAuthService(
  services: ServiceCollection,
): IAccountRequestAuthService | undefined {
  return accountRequestAuthServices.get(services);
}

/** Provisioning Source inside the Local Host process; credentials are not exposed to the Renderer over generic RPC. */
export function getProviderProvisioningSource(
  services: ServiceCollection,
): ProviderProvisioningSource | undefined {
  return providerProvisioningSources.get(services);
}

/** Local Host private off-peak request auth assembly; reuses the official Registry/Account Access resolution, does not enter RPC. */
export function getOffPeakRequestAuthBuilder(
  services: ServiceCollection,
): OffPeakRequestAuthBuilder | undefined {
  return offPeakRequestAuthBuilders.get(services);
}

const pluginUserOptionsReaders = new WeakMap<ServiceCollection, PluginUserOptionsReader>();

/**
 * Local Host in-process: the extension settings capability reads this plugin's user-level effective values (including sensitive values, docs/plugins/extension-host.md
 * §16.7). Not registered as a service and not attached to any service object, so it is not exposed to any RPC channel via ServiceCollection
 * (desktop Renderer, phone remote control, remote workspace). Window Host hands it to the extension gateway as a dependency, and the gateway only serves the caller's
 * own plugin. Only the createLocalServices collection has a value; other collections return undefined (callers treat it as "not supported").
 */
export function getPluginUserOptionsReader(
  services: ServiceCollection,
): PluginUserOptionsReader | undefined {
  return pluginUserOptionsReaders.get(services);
}
const managedHostApiNetworkTransports = new WeakMap<ServiceCollection, HostApiNetworkTransport>();

export function registerManagedCuaHelperHostForDispose(
  services: ServiceCollection,
  host: ManagedCuaHelperHostDispose,
): void {
  managedCuaHelperHosts.set(services, host);
}

export function registerHostApiNetworkTransportForDispose(
  services: ServiceCollection,
  transport: HostApiNetworkTransport,
): void {
  managedHostApiNetworkTransports.set(services, transport);
}

export function shouldEnableDefaultCuaProductHelper(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  } = {},
): boolean {
  // CUA is ON by default in the release build (isSparkCuaInternalFeatureEnabled defaults ON, disabled only by explicit 0/false/off; 2026-08 comment correction: the old comment saying default-off was stale). When explicitly enabled, macOS uses the existing product Helper and Windows uses the in-installer runtime;
  // both ends stay launch-on-demand. When off, no host is created, no resources are probed, and no child processes or permission prompts are produced.
  const env = options.env ?? process.env;
  if (!isSparkCuaInternalFeatureEnabled(env)) return false;
  const platform = options.platform ?? process.platform;
  return platform === "darwin" || platform === "win32";
}

/**
 * Whether to create the default CUA product Helper in the current host. The Computer Use Helper can only be created by a **desktop-local** authority:
 * - desktop-attached-remote and standalone-server never auto-create it, to avoid a remote workspace starting the Helper on the wrong
 *   host and breaking the shared-host attachment and permission boundary;
 * - do not create it again when a resolver has been explicitly injected.
 * Platform/environment-level enablement is decided separately by shouldEnableDefaultCuaProductHelper.
 */
export function shouldCreateDefaultCuaProductHelper(opts: {
  serviceAuthorityMode?: ServiceAuthorityMode;
  hasRemoteWorkspaceIdentity?: boolean;
  hasInjectedResolver: boolean;
  hasBuiltInCuaPlugin: boolean;
}): boolean {
  return (
    opts.hasBuiltInCuaPlugin &&
    opts.serviceAuthorityMode === "desktop-local" &&
    !opts.hasRemoteWorkspaceIdentity &&
    !opts.hasInjectedResolver
  );
}

export function shouldUseCuaPermissionService(opts: {
  platform?: NodeJS.Platform;
  cuaEnabled: boolean;
}): boolean {
  const platform = opts.platform ?? process.platform;
  return (platform === "darwin" || platform === "win32") && opts.cuaEnabled;
}

export function shouldRetainDefaultCuaProductHelper(): boolean {
  // The CUA switch only gates later Agent admission; an already-created Helper is only stopped on Host/App dispose.
  return true;
}

export function shouldEnableCuaOperationStateReporter(opts: {
  serviceAuthorityMode?: ServiceAuthorityMode;
  hasReporter: boolean;
}): boolean {
  // CUA operation state belongs to the physical desktop projection; a remote workspace/server must not project its own turn onto the local screen.
  return opts.hasReporter && opts.serviceAuthorityMode === "desktop-local";
}

export async function runCuaScreenCaptureReadinessProbe(
  host: Pick<CuaHelperHost, "queryScreenCaptureProbe">,
  screenRecording: "granted" | "denied" | "unknown",
  queryOptions?: CuaPermissionStatusQueryOptions,
): Promise<boolean> {
  if (!shouldRunCuaScreenCaptureProbe(screenRecording, queryOptions)) {
    return false;
  }
  try {
    return isScreenCaptureProbeSuccess(await host.queryScreenCaptureProbe());
  } catch {
    return false;
  }
}

/**
 * Display-state value for Screen Recording: prefer the TCC ground truth read by the short-lived Helper; fall back to the resident Helper's report only when unavailable.
 *
 * Why the resident Helper cannot be trusted directly: revoking Screen Recording in macOS does not take effect for **already-running processes**,
 * a process keeps the screen-capture capability it already obtained until exit, and `CGPreflightScreenCaptureAccess()` keeps returning the pre-revocation value.
 * So after the user turns off the permission in System Settings, the resident broker Helper keeps reporting granted until it restarts,
 * and the settings page shows "Authorized" along with it; yet on the next Helper restart CUA is really unusable.
 * The grant direction is equally stale: right after granting, the resident Helper may still report denied.
 *
 * fail-open is deliberate: when the preflight fails (open failure / timeout / invalid result) the reported value is kept,
 * which is no worse than not preflighting. Hard-reporting denied would push an authorized user into a pointless permission walkthrough.
 */
export async function resolveCuaScreenRecordingState(
  host: Pick<CuaHelperHost, "queryScreenRecordingPreflight">,
  reported: "granted" | "denied" | "unknown",
): Promise<"granted" | "denied" | "unknown"> {
  // unknown means even the CGPreflight symbol was not found (pre-macOS 10.15). The preflight runs the same native call,
  // so another process would only get unknown too; not worth a LaunchServices cold start.
  if (reported === "unknown") return reported;
  try {
    return (await host.queryScreenRecordingPreflight()) ?? reported;
  } catch {
    return reported;
  }
}

export function createDynamicCuaProductMcpServerResolver(options: {
  isPluginEnabled: (context?: CuaProductMcpServerResolverContext) => boolean;
  getResolver: (
    context?: CuaProductMcpServerResolverContext,
  ) => CuaProductMcpServerResolver | undefined | Promise<CuaProductMcpServerResolver | undefined>;
  isResolverCurrent?: (
    resolver: CuaProductMcpServerResolver,
    context?: CuaProductMcpServerResolverContext,
  ) => boolean;
}): CuaProductMcpServerResolver {
  return {
    async resolveMcpServers(servers, context) {
      if (!options.isPluginEnabled(context)) return servers;
      const resolver = await options.getResolver(context);
      if (!resolver) return servers;
      const resolved = await resolver.resolveMcpServers(servers, context);
      // The delegate may cross the Helper start/health await; if dispose sets terminal mid-wait, the old generation's
      // freshly injected socket/token must not be handed to a late Agent. Remove the CUA candidate and keep the other MCPs as-is.
      return options.isResolverCurrent?.(resolver, context) === false
        ? servers?.filter((server) => !isPotentialSparkCuaAgentMcpServer(server))
        : resolved;
    },
    async restart() {
      // Delegate to the underlying real resolver (called here via ICuaPermissionService.restartHelper).
      const resolver = await options.getResolver();
      if (!resolver) {
        throw new Error("Spark Computer Use is not enabled (plugin off or not product mode).");
      }
      await resolver.restart();
    },
    async restartAfterPermissionGrant(onboardingSessionId) {
      // The restart after authorization completes must keep the session id to reuse the underlying idempotency and ordering guarantees.
      const resolver = await options.getResolver();
      if (!resolver) {
        throw new Error("Spark Computer Use is not enabled (plugin off or not product mode).");
      }
      await resolver.restartAfterPermissionGrant(onboardingSessionId);
    },
  };
}

let orphanHelperReaperHasRun = false;

type CreateDefaultCuaProductHelperOptions = {
  // Forward to the resolver; used before restart to tell whether there is an active turn (see cuaProductMcpResolver.ts).
  // The desktop-local agent service provides the real CUA turn state; other callers fall back to false only when they lack that state.
  hasActiveTurn?: () => boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  resourcesPath?: string;
  arch?: NodeJS.Architecture;
  electronVersion?: string;
  resolveWindowsRuntime?: () => Promise<WindowsCuaRuntime>;
  createMacHost?: () => CuaHelperHost;
  createWindowsHost?: (runtime: WindowsCuaRuntime) => ManagedCuaProductHelperHost;
};

/**
 * Lazy-resolution wrapper for the Windows Helper host: defers "resolving the installer runtime" to the first start()/checkHealth(),
 * and caches the resolution result (including rejection).
 *
 * resolveWindowsCuaRuntime may fail with missing-native-addon, artifact-integrity-mismatch,
 * incompatible-runtime-manifest, etc. If the caller only gets a thrown error with no diagnostic record, the settings page's
 * "not loaded" state cannot explain the concrete reason. So record an error log with the reason here,
 * and because the rejection is cached and the log hangs on the same promise chain, repeated start() calls do not spam.
 * The payload is only reason/artifact/errorName/message: resolution happens before mint token and the named pipe, so it naturally contains no secrets.
 */
export function createWindowsCuaHelperHost(options: {
  resolveRuntime: () => Promise<WindowsCuaRuntime>;
  createHost: (runtime: WindowsCuaRuntime) => ManagedCuaProductHelperHost;
  logger?: ServiceLogger;
}): ManagedCuaProductHelperHost {
  let host: ManagedCuaProductHelperHost | undefined;
  let resolving: Promise<ManagedCuaProductHelperHost> | undefined;
  let stopped = false;
  let lifecycleEpoch = 0;
  let stopDrain: Promise<void> | undefined;
  const logResolutionFailure = (error: unknown): void => {
    if (!options.logger) return;
    const resolutionError =
      error instanceof WindowsCuaDevRuntimeResolutionError ? error : undefined;
    const artifact = resolutionError?.artifact;
    options.logger.error(undefined, "Windows CUA Helper runtime resolution failed", {
      reason: resolutionError?.reason ?? "unknown",
      ...(artifact ? { artifact } : {}),
      errorName: error instanceof Error ? error.name : typeof error,
      message: error instanceof Error ? error.message : String(error),
    });
  };
  const assertActive = (epoch: number): void => {
    if (stopped || epoch !== lifecycleEpoch) {
      throw new Error("Windows Computer Use Helper startup stopped");
    }
  };
  const getHost = async (epoch: number): Promise<ManagedCuaProductHelperHost> => {
    assertActive(epoch);
    if (host) return host;
    resolving ??= options
      .resolveRuntime()
      // The catch only wraps resolveRuntime itself: assertActive thrown in the then below is a stop() race, not a resolution failure,
      // and must not be mixed into the same diagnostic log.
      .catch((error: unknown) => {
        logResolutionFailure(error);
        throw error;
      })
      .then((runtime) => {
        // stop() advances the epoch synchronously. After runtime resolution completes it must be checked again, so an orphan Helper is not constructed and started after dispose returns.
        assertActive(epoch);
        const nextHost = options.createHost(runtime);
        assertActive(epoch);
        host = nextHost;
        return nextHost;
      });
    const resolvedHost = await resolving;
    assertActive(epoch);
    return resolvedHost;
  };
  const withActiveHost = async <T>(
    operation: (activeHost: ManagedCuaProductHelperHost) => Promise<T>,
  ): Promise<T> => {
    const epoch = lifecycleEpoch;
    const activeHost = await getHost(epoch);
    assertActive(epoch);
    return operation(activeHost);
  };
  return {
    get running() {
      return host?.running ?? false;
    },
    get socketPath() {
      return host?.socketPath ?? null;
    },
    get pluginAuthority() {
      return host?.pluginAuthority ?? null;
    },
    async start() {
      return withActiveHost((activeHost) => activeHost.start());
    },
    async checkHealth(timeoutMs?: number) {
      return withActiveHost((activeHost) => activeHost.checkHealth(timeoutMs));
    },
    async waitForTransport(timeoutMs?: number) {
      return withActiveHost((activeHost) => {
        if (!activeHost.waitForTransport) {
          // Compatible with old injected Hosts: without the two-phase interface, the full start handle is the only usable tuple.
          return activeHost.start().then((handle) => ({
            socketPath: handle.socketPath,
            pluginAuthority: handle.pluginAuthority,
          }));
        }
        return activeHost.waitForTransport(timeoutMs);
      });
    },
    async restart() {
      return withActiveHost((activeHost) => activeHost.restart());
    },
    async restartAfterCurrentStart() {
      return withActiveHost((activeHost) => activeHost.restartAfterCurrentStart());
    },
    async restartAfterCurrentStartPreservingTransport(
      restartOptions?: CuaHelperTransportRestartOptions,
    ): Promise<CuaHelperTransportRestartResult> {
      return withActiveHost((activeHost) => {
        if (activeHost.restartAfterCurrentStartPreservingTransport) {
          return activeHost.restartAfterCurrentStartPreservingTransport(restartOptions);
        }
        // Compatible with old injected Hosts: once the wrapper exposes the preserving interface, it must submit the fresh-start
        // marker on their behalf; otherwise the producer will judge the fail-closed contract broken after the new tuple has started.
        restartOptions?.beforeFreshStart?.();
        return activeHost.restartAfterCurrentStart().then((handle) => ({ handle, reused: false }));
      });
    },
    async stop() {
      if (stopDrain) return stopDrain;
      stopped = true;
      lifecycleEpoch += 1;
      const pendingResolution = resolving;
      stopDrain = (async () => {
        // Wait for an in-flight resolution to settle, ensuring it observes the terminal epoch; otherwise a Helper could still be started late after dispose.
        await pendingResolution?.catch(() => undefined);
        await host?.stop();
      })();
      return stopDrain;
    },
  };
}

export function createDefaultCuaProductHelper(
  options: CreateDefaultCuaProductHelperOptions,
): DefaultCuaProductHelper | undefined {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  if (!shouldEnableDefaultCuaProductHelper({ platform, env })) {
    return undefined;
  }
  const logger = createServiceLogger("cua-product-helper");
  // Best-effort, once per process: reap Helpers orphaned by prior sessions before minting a
  // fresh one. Complements the per-Helper launcher-pid watchdog (helperMain); the reaper never
  // throws, so it cannot block startup.
  if (platform === "darwin" && !orphanHelperReaperHasRun) {
    orphanHelperReaperHasRun = true;
    reapOrphanedHelpers({ logger, env });
  }
  let macPermissionHost: CuaHelperHost | undefined;
  let host: ManagedCuaProductHelperHost;
  if (platform === "darwin") {
    const bundledHelperAppPath = resolveBundledCuaHelperAppPath();
    if (!bundledHelperAppPath) {
      logger.error(
        undefined,
        "CUA product Helper is unavailable: packaged Resources path was not resolved",
      );
      return undefined;
    }
    macPermissionHost =
      options.createMacHost?.() ??
      createProductCuaHelperHost({
        logger,
        env: process.env,
        helperInstaller: createCanonicalCuaHelperInstaller({
          logger,
          env: process.env,
          bundledAppPath: bundledHelperAppPath,
        }),
        // Conflict-resolution principle: macOS keeps strictly consuming the app-bundled Helper and must not fall back to a download source;
        // only Windows goes through the separate installer-runtime resolution chain below.
        bundledHelperAppPath,
        // tolerate the Helper's cold first-launch instead of the 5s default.
        healthTimeoutMs: CUA_HELPER_HEALTH_TIMEOUT_MS,
        // The producer product factory uniformly fixes ghost cursor/PiP=true, background=false.
        // The consumer no longer passes pseudo-dynamic getters, avoiding two repos each keeping a copy of product policy.
      });
    host = macPermissionHost;
  } else {
    host = createWindowsCuaHelperHost({
      resolveRuntime:
        options.resolveWindowsRuntime ??
        (() =>
          resolveWindowsCuaRuntime({
            platform,
            env,
            resourcesPath: options.resourcesPath,
            arch: options.arch,
            electronVersion: options.electronVersion,
          })),
      createHost:
        options.createWindowsHost ??
        ((runtime) =>
          new WindowsCuaHelperHost({
            runtime,
            logger,
            mintSocketPath: () => getStableCuaPipeName(),
          })),
      logger,
    });
  }
  const resolver = createCuaProductMcpServerResolver(host, {
    hasActiveTurn: options.hasActiveTurn,
  });
  return {
    host,
    ...(macPermissionHost ? { macPermissionHost } : {}),
    resolver,
  };
}

export const SPARK_CUA_BUNDLED_HELPER_APP_PATH_ENV = "SPARK_CUA_BUNDLED_HELPER_APP_PATH";

export function resolveBundledCuaHelperAppPath(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const injectedPath = env[SPARK_CUA_BUNDLED_HELPER_APP_PATH_ENV]?.trim();
  if (injectedPath) {
    return injectedPath;
  }
  const resourcesPath = (
    process as NodeJS.Process & { resourcesPath?: string }
  ).resourcesPath?.trim();
  return resourcesPath ? join(resourcesPath, "cua-helper", HELPER_APP_NAME) : undefined;
}

export { isOfficialCuaPluginEnabledForWorkspace };

function readPersonalDefaultModelFacts() {
  try {
    const file = join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME);
    return readDefaultModelFacts(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return undefined;
  }
}

export function hasGlobalCliSparkCuaServer(env: NodeJS.ProcessEnv = process.env): boolean {
  const home = env.HOME?.trim() || homedir();
  const configPath = join(home, ".spark", "cli", "config.json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    return false;
  }
  if (!isRecord(parsed)) return false;
  if (isRecord(parsed.features) && parsed.features.mcp === false) return false;
  if (!isRecord(parsed.mcp) || !isRecord(parsed.mcp.servers)) return false;
  return Object.entries(parsed.mcp.servers).some(([name, config]) =>
    isGlobalCliSparkCuaServer(name, config),
  );
}

function isGlobalCliSparkCuaServer(name: string, config: unknown): boolean {
  if (!isRecord(config)) return false;
  if (config.enabled === false) return false;
  if (typeof config.type === "string" && config.type !== "stdio") return false;
  if (name === "computer-use") return true;
  // Share the single source of truth in @spark/shared with the desktop/services resolver and the CLI bootstrap, avoiding a third
  // place where the judgment can drift: if a git/.git/local-path zcode-cua is misjudged here, the global CLI env injection will not carry the broker
  // socket/token, and the agent falls back to holding macOS TCC itself via Python/uvx (violating the product broker boundary).
  if (typeof config.command === "string" && isSparkCuaMcpCommand(config.command)) {
    return true;
  }
  return (
    Array.isArray(config.args) &&
    config.args.some((arg) => typeof arg === "string" && isSparkCuaMcpPackageArg(arg))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Create the ServiceCollection containing all local services
 *
 * @param options.parentPort - parentPort of the Electron host process,
 *        used by BroadcastService for cross-window relay. Passing null makes broadcast a no-op.
 */
export function createLocalServices(options: {
  /** Private encrypt/decrypt bridge injected by Desktop into Main; the system master key does not enter Host/CLI. */
  credentialCipherProvider?: CredentialCipher;
  /** Private callback channel provided by the authenticated Desktop stdio connection; not exposed as a public service. */
  topicResourceRelayChannel?: (request: unknown) => IChannel;
  parentPort?: Parameters<typeof createBroadcastService>[0];
  /** Desktop Window Host provides the current Source identity and line; other hosts do not infer Desktop state. */
  resolveBotRemoteWorkspace?: (target: {
    workspacePath: string;
    workspaceIdentity: string;
  }) => Promise<{ workspacePath: string; workspaceIdentity: string } | null>;
  /** Settings authority injected by the Host assembly layer; must come from the same Window Host lifecycle as the network transport. */
  settingService?: ISettingService;
  setWorkspaceProjection?: ReturnType<
    typeof createSettingServiceWithMigrations
  >["setWorkspaceProjection"];
  /** Shares the write queue with the injected local Setting; an external remote Setting is not passed, and its authoritative Host performs the migration. */
  prepareLegacyAccountConnections?: ReturnType<
    typeof createSettingServiceWithMigrations
  >["prepareLegacyAccountConnections"];
  /** After injection, the ServiceCollection takes over release, and it serves other app-managed downloads of the Host. */
  hostApiNetworkTransport?: HostApiNetworkTransport;
  /** Desktop Host injects the real-time UI language pushed by Main, for the Spark endpoint's X-Client-Language; remote servers do not inject it. */
  resolveClientLanguage?: () => string | undefined;
  /** Desktop Host injects the Agent reply language pushed by Main (null when unset); remote and Web do not inject it, CLI reads null. */
  resolveReplyLanguage?: () => string | null;
  /** Desktop Host asks Main to register the exact local video paths the Agent has authorized. */
  authorizeLocalMediaPreviewPath?: (path: string) => Promise<string>;
  /**
   * Forwarding port after the dynamic-workflow user choice changes (docs/dynamic-workflow/launch.md, "The user's choice"):
   * Desktop Host pushes the choice in the local settings to all online desktop-attached remote Hosts of this window.
   */
  forwardDynamicWorkflowUserMode?: (mode: DynamicWorkflowMode | undefined) => void;
  /** Desktop Host asks Main to register validated plugin UI HTML in exchange for a sandbox handle. */
  registerPluginSandbox?: (input: PluginSandboxRegisterInput) => Promise<PluginSandboxHandle>;
  feedback?: Partial<
    Omit<CreateFeedbackServiceOptions, "apiClient" | "credentialService" | "oauthService">
  >;
  reportPluginTelemetryEvent?: (
    event: import("@spark/shared").RendererTelemetryEventPayload,
  ) => void | Promise<void>;
  /**
   * Plugin-management change success return (Window Host side signal); the desktop Host uses it to re-push the plugin manifest to the extension process,
   * and configure/reset also notifies that plugin's extension-settings subscribers (docs/plugins/extension-host.md §16.7).
   */
  onPluginManagementMutated?: (
    event: import("./plugins/pluginManagementService.js").PluginMutationSucceededEvent,
  ) => void;
  processLifecycleReporter?: RuntimeProcessLifecycleReporter;
  taskRuntimeReporter?: RuntimeTaskReporter;
  /** Exit-blocking items changed (docs/git/worktree.md §6.4); the desktop Host forwards them to main for aggregated confirmation. */
  quitBlockerReporter?: {
    onQuitBlockersChanged(blockers: import("@spark/shared").HostQuitBlocker[]): void;
  };
  /** Workspace file search uses the built-in filter by default; later rule sources only need the final implementation injected at Host assembly time. */
  workspaceFileSearchFilter?: WorkspaceFileSearchFilter;
  forwardSessionMessageSendRequested?: (
    request: SessionMessageSendRequested,
  ) => Promise<void> | void;
  /** The desktop local host dispatches directly after a manual run is persisted, bypassing the scheduler's normal path. */
  onAutomationManualRunRequested?: (params: {
    automation: SparkAutomation;
    run: SparkAutomationRun;
  }) => Promise<void>;
  /** When an off-peak task turns schedulable, ask the host to wake the scheduler immediately (desktop host injects parentPort forwarding). */
  onOffPeakSchedulerWakeRequested?: () => void;
  // Injection point: the default resolver already covers the dev/desktop/SSH-remote forms;
  // tests or special hosts that must force a custom binary/args inject from here.
  sparkAgentCommandResolver?: SparkAgentCommandResolver;
  /** Local runtime environment collected asynchronously in advance by Desktop Main; once injected, Local Host no longer starts a login shell synchronously. */
  runtimeProcessEnvPatch?: Record<string, string>;
  /** Injected only when the desktop Local Host has a local publish target; the path is fixed before install, only locates the program, and is not sent down to remote or Web. */
  preinstalledToolsBinDir?: string;
  /** When the local desktop's last workspace is missing, used only as the spawn.cwd fallback for the Agent child process. */
  sparkAgentSpawnFallbackCwd?: string;
  /** One-time Agent network config received by the desktop-attached remote server from the Desktop Host. */
  remoteAgentNetwork?: {
    httpProxy?: string;
    noProxy?: string;
  };
  /** Physical path of the owning Environment's Spark Built-in Provider Config. */
  zcodeBuiltinProviderConfigFilePath: string;
  /** The HTTP Server exposes the cross-Environment Provisioning target only when the caller explicitly configures auth. */
  providerProvisioningTargetEnabled?: boolean;
  /** Desktop Host private notification; asks Main to schedule the remote mirror only after the Source is persisted successfully. */
  onProviderProvisioningSourceChanged?: (trigger: ProviderProvisioningSourceTrigger) => void;
  serviceAuthorityMode?: ServiceAuthorityMode;
  /** Injected by the trusted Server Core, distinguishing the physically database-holding Host from the historical workspace canonical route. */
  projectStorageHostId?: string;
  sourceServerWorkspaceService?: ISourceServerWorkspaceService;
  resolveProjectHostService?: (hostId: string) => Promise<IProjectService>;
  /** Takes raw project snapshots only from already-online sources; does not trigger identity migration, connection, or Agent startup. */
  resolveAppControlDiscoverySource?: (hostId: string) => Promise<AppControlDiscoveryConnection>;
  /** Bots reuse the window's existing Source connection; no workspace attachment is created through main. */
  resolveBotProjectConnection?: (hostId: string) => BotProjectConnection | undefined;
  remoteProjectConnection?: Pick<
    Parameters<typeof createRemoteProjectService>[0],
    "connectHost" | "readConnectionStates"
  >;
  cuaProductMcpServerResolver?: CuaProductMcpServerResolver;
  agentTelemetry?: {
    getDeviceMid?: () => string | undefined;
    runtimeSurface?: "desktop_local_host" | "remote_workspace_host";
  };
  /** Narrow App navigation port, injected by the actual window/phone navigation owner; returns unavailable when absent. */
  appControlNavigation?: AppControlNavigationPort;
  /**
   * Hands this Host's AppControlService to trusted in-process components (the extension gateway's session capability,
   * docs/plugins/extension-host.md §17.2). It is not registered into ServiceCollection and is not on any RPC channel.
   */
  onAppControlServiceCreated?: (handle: AppControlServiceHandle) => void;
  /** browser-use execution bridge (host->main WebContentsView+CDP); injected by the desktop host, otherwise browser is unavailable. */
  browserControlExecutor?: {
    list(input: {
      requestId: string;
      sessionId: string;
      turnId?: string;
      workspaceKey: string;
      workspacePath: string;
      workspaceIdentity?: string;
      remoteSessionId?: string;
      clientMode: BrowserClientMode;
      sessionContext: "live" | "cached";
    }): Promise<BrowserBackendDescriptor[]>;
    execute(input: {
      requestId: string;
      browserId?: string;
      browserGeneration?: number;
      sessionId: string;
      turnId?: string;
      workspaceKey: string;
      workspacePath: string;
      workspaceIdentity?: string;
      remoteSessionId?: string;
      clientMode: BrowserClientMode;
      sessionContext: "live" | "cached";
      command: BrowserCommand;
    }): Promise<{ ok: boolean; [k: string]: unknown }>;
  };
  /** CUA turn-state projection of the Windows desktop-local Host; other authorities are rejected at the assembly layer. */
  cuaOperationStateReporter?: CuaOperationStateReporter;
}): ServiceCollection {
  const isDesktopAttachedRemote = options?.serviceAuthorityMode === "desktop-attached-remote";
  // host / remote server previously started subsequent services directly with the current process environment.
  // A GUI-launched desktop or an SSH/WSL/Docker-launched remote server often cannot get the PATH from the user's login shell,
  // so commands like bun that are only appended in the shell profile are invisible to the Spark Agent/terminal.
  // Here the runtime environment is fixed uniformly before all local services start, and the bundled rg is injected into PATH along the way,
  // so the Spark Agent, terminal, and auth runtime share the same command resolution results.
  initializeRuntimeProcessEnv(options?.runtimeProcessEnvPatch);

  const desktopContextPromptEnabledRaw =
    process.env[SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV]?.trim();
  const desktopContextPromptEnabled =
    desktopContextPromptEnabledRaw === "1"
      ? true
      : desktopContextPromptEnabledRaw === "0"
        ? false
        : undefined;

  // App self-signed CA: generate one root CA on first launch (idempotent), trusted by agent child processes via NODE_EXTRA_CA_CERTS,
  // and the egress proxy re-signs with its private key. Generation failure must not block startup (e.g. a read-only filesystem); log and continue.
  // Decision 15: the certificate is created only when he asks (SPARK_ENABLE_APP_CA=1).
  try {
    if (process.env.SPARK_ENABLE_APP_CA === "1") ensureAppCaCert();
  } catch (error) {
    console.error(formatLogPrefix("appCaCert", process.pid), "ensure app CA cert failed:", error);
  }

  const localSettings = options?.settingService ? null : createSettingServiceWithMigrations();
  const settingService = createObservableSettingService(
    options?.settingService ?? localSettings!.service,
  );
  const resolveCurrentSparkEndpointOrigin = async () =>
    resolveRuntimeSparkEndpointOrigin(process.env, {
      overrideOrigin: (await settingService.get()).sparkEndpointOrigin,
    });
  let invalidateProjectTokens = () => {};
  let invalidatePluginUiAccounts: (() => void) | undefined;
  const provisioningOAuthKeys = new Set<string>(PROVIDER_PROVISIONING_OAUTH_CREDENTIAL_KEYS);
  const credentialCipherProvider =
    options.credentialCipherProvider ??
    createSystemCredentialCipher({ filePath: getCredentialsFilePath() });
  const credentialService = createCredentialService({
    cipherProvider: credentialCipherProvider,
    onDidMutate: ({ keys, operation }) => {
      if (operation === "recover") {
        invalidatePluginUiAccounts?.();
        invalidateProjectTokens();
        options.onProviderProvisioningSourceChanged?.("credential");
        return;
      }
      if (
        keys.some((key) => key === "oauth:active_provider" || /^oauth:[^:]+:user_info$/.test(key))
      )
        invalidatePluginUiAccounts?.();
      if (keys.some((key) => provisioningOAuthKeys.has(key))) invalidateProjectTokens();
      if (keys.some((key) => provisioningOAuthKeys.has(key))) {
        options.onProviderProvisioningSourceChanged?.("credential");
      }
    },
  });
  const accountProviderCredentialStore = createAccountProviderCredentialStore({
    credentialService,
  });
  const broadcastService = createBroadcastService(options?.parentPort ?? null);
  const gitCheckpointService = createGitCheckpointService();
  const hostApiNetworkTransport =
    options?.hostApiNetworkTransport ??
    createHostApiNetworkTransport(async () => {
      const settings = await settingService.get();
      return {
        httpProxy: settings.httpProxy,
        noProxy: settings.httpProxyNoProxy,
        caCertPath: settings.httpProxyCaCertPath,
      };
    });
  const zcodeJwtLogoutHandlerRef: {
    current: ((input: string | URL, headers: Headers) => void) | null;
  } = { current: null };
  const associatedProfileRefreshRef: {
    current:
      | ((
          expected: Pick<OAuthAccountAvailability, "loginProvider" | "userId" | "sessionRevision">,
        ) => Promise<void>)
      | null;
  } = { current: null };
  const apiClient = createNodeApiClient({
    fetchImpl: hostApiNetworkTransport.fetch,
    resolveAssociatedCredentialRefresh: async (input, headers) => {
      const material = await resolveAssociatedOAuthCredentialRequest({
        input,
        headers,
        loadMaterial: () => oauthCredentialRepo.loadFamilyMaterial("bigmodel"),
      });
      if (!material) return null;
      return async () => {
        await associatedProfileRefreshRef.current?.({
          loginProvider: material.loginProvider,
          userId: material.zcodeUserId,
          sessionRevision: material.sessionRevision,
        });
      };
    },
    onZcodeJwtInvalid: (input, headers) => zcodeJwtLogoutHandlerRef.current?.(input, headers),
    isZcodeJwtRequest: (input, headers) =>
      isCurrentOAuthCredentialRequest({ input, headers, credentialService }),
    isBusinessUnauthorizedRequest: (input, _headers) =>
      isOAuthBusinessRequest({ input, credentialService }),
    resolveBusinessCredentialValidationRequest: (input, headers) =>
      resolveOAuthBusinessCredentialValidationRequest({ input, headers, credentialService }),
    resolveSparkEndpointOrigin: resolveCurrentSparkEndpointOrigin,
    resolveClientLanguage: options?.resolveClientLanguage,
  });
  const systemService = createSystemService();
  // Onboarding eligibility and the task list share the same global tasks-index; the repo lazy-loads the database, so constructing it early adds
  // no startup I/O, and the later session syncer keeps reusing this instance.
  const taskIndexRepo = new TaskIndexRepo(undefined, options?.projectStorageHostId);
  // Onboarding completion record: userId is filled from the login state (apikey/logged-out is null); see docs/onboarding-record-spec.md.
  const onboardingEvidenceLogger = createServiceLogger("onboardingRecordService");
  const onboardingRecordService = createOnboardingRecordService({
    loadUserId: async () => (await oauthCredentialRepo.loadActiveUserProfile())?.id ?? null,
    // Evidence of existing users cannot only query tasks-index: the index is a derived projection of the session syncer, which backfills
    // only after agent/provider is ready, while the decision runs at login completion and main-UI mount, earlier than the backfill.
    // The 2026-10 production misfire: right after an index rebuild, the decision at login saw an empty index and an existing user was treated as new and shown onboarding
    // (forensics: at decision time all historical task rows were still in the WAL, not yet persisted). The session DB and the old snapshot directory are disk-level
    // persistent facts, independent of sync timing; includeDeleted keeps existing users who once cleared their task list from losing
    // eligibility. Session evidence must query the session table of cli/db/db.sqlite (review CR-01: cli/sessions
    // is the workflow output directory, and file existence does not prove a session).
    hasExistingLocalTask: createHasExistingLocalTask({
      listIndexTasks: () => taskIndexRepo.listTaskMetas({ includeDeleted: true }),
      // A null resolution result (relative paths, project overrides, and other configs that cannot be mirrored) means skip the session evidence source
      // and continue with the old-snapshot check; never guess a default path, or existing users with a custom session DB get missed.
      // Leave one debug line for both skip and hit (review SG-02): at most one per login decision, so production review of
      // "which evidence source was used" is auditable; do not log full paths, to keep home paths out of logs.
      hasAgentSessionRow: async () => {
        const sessionDbPath = await resolveAgentSessionDbPath();
        if (sessionDbPath === null) {
          onboardingEvidenceLogger.debug(
            "The onboarding session evidence source was skipped: the session store path cannot be mirrored (relative path or project-level override)",
          );
          return false;
        }
        const hasRow = await hasAnyAgentSessionRow(sessionDbPath);
        onboardingEvidenceLogger.debug("The onboarding session evidence source was queried", { hasRow });
        return hasRow;
      },
      resolveLegacyTaskSessionsDir: () => join(resolveAppConfigDir(), "sessions"),
    }),
  });
  let handleOAuthProviderLogout: ReturnType<typeof createOAuthProviderLogoutHandler> | null = null;
  const oauthCredentialRepo = new OAuthCredentialRepo(credentialService, {
    onCorruptOAuthSessionCleared: async (providers) => {
      // Background paths outside telemetry may read a corrupted OAuth credential first.
      // This kind of recovery must also be equivalent to logout, reusing the same handler to clean up the derived model provider key.
      // The account-refresh resolver may also read a corrupted token; waiting for the next refresh round would make the current round wait on itself.
      // Once the OAuth deletion is done, the derived refresh is handed back to the original Account Source queue, and the background only observes failures.
      void Promise.all(
        providers.map((provider) => handleOAuthProviderLogout?.(provider) ?? Promise.resolve()),
      ).catch((error: unknown) => {
        createServiceLogger("oauth-credential-recovery").warn(
          "refresh derived providers after corrupt OAuth cleanup failed",
          { error },
        );
      });
    },
  });
  const loadOAuthAccountMaterial = (family: ProviderFamilyDomain) =>
    oauthCredentialRepo.loadFamilyMaterial(family);
  // Materials for Start and for paid plans are fetched separately: a domestic unlinked account only has Start materials (Spark principal and shared JWT).
  const loadStartPlanMaterial = (family: ProviderFamilyDomain) =>
    oauthCredentialRepo.loadStartPlanMaterial(family);
  const loadOAuthFamilyTokenSet = async (providerId: string) => {
    if (providerId !== ZAI_PROVIDER_ID && providerId !== BIGMODEL_PROVIDER_ID) return null;
    const account = await loadOAuthAccountMaterial(providerId);
    return account
      ? {
          accessToken: account.accessToken,
          zcodeJwtToken: account.zcodeJwtToken,
          sessionRevision: account.sessionRevision,
          accountIdentity: account.accountIdentity,
          zcodeUserId: account.zcodeUserId,
        }
      : null;
  };
  const projectTokenClient = createAccountProjectTokenClient(apiClient, credentialService);
  invalidateProjectTokens = () => projectTokenClient.clear();
  const accountProviderApiKeyRemoteClient = new AccountProviderApiClient(apiClient);
  const accountProviderApiKeyResolver = new AccountProviderApiKeyResolver(
    accountProviderApiKeyRemoteClient.fetchRemoteData.bind(accountProviderApiKeyRemoteClient),
    projectTokenClient,
  );
  const accountProviderCredentialService = createAccountProviderCredentialService({
    loadOAuthAccountMaterial,
    resolveProviderMaterial: (
      family,
      accessToken,
      accountIdentity,
      rejectedProjectTokenFingerprint,
    ) =>
      accountProviderApiKeyResolver.resolveProviderMaterial(
        family === "zai" ? ZAI_PROVIDER_ID : BIGMODEL_PROVIDER_ID,
        accessToken,
        accountIdentity,
        rejectedProjectTokenFingerprint,
      ),
  });
  const resolveLegacyTeamOrganization = createLegacyTeamOrganizationResolver({
    apiClient,
    loadOAuthTokenSet: loadOAuthFamilyTokenSet,
  });
  const readAccountProviderSettings = async () => {
    // Migration is coordinated only at the account-facts entry. The ApiClient's proxy/endpoint still reads the normal Setting and does not recursively wait for migration.
    // An externally injected Setting (remote attachment) is managed by its owning Host and does not read local legacy files.
    const prepare =
      options?.prepareLegacyAccountConnections ?? localSettings?.prepareLegacyAccountConnections;
    const unresolvedFamilies = (await prepare?.(resolveLegacyTeamOrganization)) ?? [];
    const settings = await settingService.get();
    return {
      providerFamilyDomain: settings.providerFamilyDomain ?? null,
      selections: settings.providerFamilyConnectionSelections ?? {},
      unresolvedFamilies,
    };
  };
  const loadAccountIdentity = async (family: ProviderFamilyDomain) =>
    (await loadOAuthAccountMaterial(family))?.accountIdentity ?? null;
  const accountRequestAuthService = createAccountRequestAuthService(
    createAccountProviderRequestAuthService({
      resolveCurrentAccountAccess: (access) =>
        resolveCurrentAccountAccess({
          access,
          readSettings: readAccountProviderSettings,
          loadAccountIdentity,
          loadStartPlanMaterial,
        }),
      loadOAuthTokenSet: loadOAuthFamilyTokenSet,
      loadStartPlanZcodeJwt: async (family) =>
        (await loadStartPlanMaterial(family))?.zcodeJwtToken ?? null,
      async loadIndividualPlanMaterial(providerId, family, rejectedProjectTokenFingerprint) {
        const accountIdentity = (await loadOAuthAccountMaterial(family))?.accountIdentity;
        if (!accountIdentity) return null;
        return accountProviderCredentialService.loadCodingPlanMaterial({
          providerId,
          family,
          accountIdentity,
          rejectedProjectTokenFingerprint,
        });
      },
      resolveTeamPlanMaterial: async (access, rejectedProjectTokenFingerprint) => {
        const accountIdentity = await loadAccountIdentity(access.family);
        if (!accountIdentity) return null;
        return resolveAccountTeamPlanRuntimeMaterial({
          apiClient,
          loadOAuthAccountMaterial,
          access,
          accountIdentity,
          tokenClient: projectTokenClient,
          rejectedProjectTokenFingerprint,
        });
      },
    }),
  );
  const providerConfigLog = createServiceLogger("provider-config");
  const clientConfigPlatform = resolveClientConfigPlatform();
  const providerConfigRuntime = createProviderConfigRuntime({
    sparkBuiltinFilePath: options.zcodeBuiltinProviderConfigFilePath,
    zcodeBuiltinEnvironment: {
      environmentConfigRoot: resolveAppConfigDir(),
      platform: clientConfigPlatform,
      appVersion: SPARK_VERSION,
      resolveEndpointOrigin: resolveCurrentSparkEndpointOrigin,
      onRefreshResult: (event) => {
        if (event.result === "updated")
          providerConfigLog.info(undefined, "The Spark Built-in CDN config was updated", event);
        else providerConfigLog.debug(undefined, "Spark Built-in refresh check", event);
      },
      fetchRelease: (endpointOrigin, signal, { reuseUrl }) =>
        fetchSparkBuiltinRemoteRelease({
          apiClient,
          resolveZcodeJwtToken: () => credentialService.load("sparkjwttoken"),
          endpointOrigin,
          signal,
          appVersion: SPARK_VERSION,
          platform: clientConfigPlatform,
          reuseUrl,
        }),
    },
    onSparkBuiltinRefreshError: (error) => {
      // Vendor addresses are off on purpose in Spark: that is expected, not a warning.
      if (error instanceof Error && error.message.includes("vendor endpoints are off")) {
        providerConfigLog.debug(undefined, "Built-in config remote refresh skipped: vendor endpoints are off", {});
        return;
      }
      providerConfigLog.warn(undefined, "The Spark Built-in Config remote refresh failed", { error });
    },
    onPersonalConfigRecovery: (event) => {
      providerConfigLog.warn(
        undefined,
        "Failed to load the Personal Provider Config, kept the on-disk state and degraded to an empty in-memory config",
        {
          error: event.error,
        },
      );
    },
    onPersonalConfigPollingError: (error) => {
      // A poll error is only called back once when entering the failure state; the next round still retries by itself, avoiding constant-failure disk spam.
      providerConfigLog.warn(undefined, "Polling the Personal Provider Config failed temporarily, will keep retrying", {
        error,
      });
    },
    // The published config.json holds Spark user configuration; cleaning up third-party ACP must not remove this upgrade path.
    // The Repository imports only when no new Personal config exists, and keeps the old file for rollback.
    readLegacyProviders: () => readLegacySparkConfigProviders(),
  });
  const accountProviderConfigSource = createAccountProviderConfigSource({
    loadSessionRevision: async () =>
      (await oauthCredentialRepo.loadSessionSnapshot())[OAUTH_SESSION_REVISION_KEY] ?? null,
    configSource: providerConfigRuntime.configService,
    readSettings: readAccountProviderSettings,
    async loadCodingPlanApiKey(providerId, family, accountIdentity, forceRefresh) {
      if (isStartPlanModelProviderId(providerId)) return null;
      return accountProviderCredentialService.loadCodingPlanApiKey({
        providerId,
        family,
        accountIdentity,
        forceRefresh,
      });
    },
    loadAccountIdentity,
    loadStartPlanMaterial,
    resolveFamilyAvailability: createCodingPlanFamilyAvailabilityResolver({
      apiClient,
      credentialService,
      loadOAuthAccountMaterial,
      loadStartPlanMaterial,
    }),
  });
  const accountProviderRuntimeLog = createServiceLogger("account-provider-runtime");
  const modelSelectionConfiguredDefaultSource = new NodeModelSelectionConfigRepository({
    personalRepository: providerConfigRuntime.personalRepository,
  });
  const providerProvisioningSource = createProviderProvisioningSource({
    cipherProvider: credentialCipherProvider,
    personalRepository: providerConfigRuntime.personalRepository,
    settingService,
    credentialFilePath: getCredentialsFilePath(),
    personalConfigFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
  });
  const providerProvisioningDisposers = [
    providerConfigRuntime.configService.onDidChange((reason) => {
      // Every Window Host polls the same file; only the updated value successfully committed by this process
      // acts as the sync trigger, avoiding other Hosts' poll-changed counting one save into multiple generations.
      if (reason === "personal:updated") {
        options.onProviderProvisioningSourceChanged?.("personal-config");
      }
    }),
    settingService.onDidUpdate((event) => {
      if (
        event.keys.includes("providerFamilyDomain") ||
        event.keys.includes("providerFamilyConnectionSelections")
      ) {
        options.onProviderProvisioningSourceChanged?.("account-settings");
      }
    }),
  ];
  const disposeAccountProviderInvalidation = bindAccountProviderInvalidation({
    onDidUpdateSetting: (listener) => settingService.onDidUpdate(listener),
    refresh: (reason) => accountProviderConfigSource.refresh(reason),
  });
  const accountProviderRefreshErrorDispose = accountProviderConfigSource.onDidRefreshError(
    (event) => {
      accountProviderRuntimeLog.warn(undefined, "account provider source refresh failed", {
        error: event.error,
        reasons: event.reasons,
      });
    },
  );
  let providerConnectivityAgentService:
    | Pick<ISparkAgentService, "testModelConnectivity">
    | undefined;
  const providerRuntime = createProviderRuntimeFromConfigRuntime({
    configRuntime: providerConfigRuntime,
    accountSource: accountProviderConfigSource,
    modelSelectionConfiguredDefaultSource,
    disposeModelSelectionConfiguredDefaultSource: () =>
      modelSelectionConfiguredDefaultSource.dispose(),
    testConnectivity: createProviderSettingsConnectivityTester({
      testModelConnectivity: async (input) => {
        if (!providerConnectivityAgentService) {
          throw new Error("The Agent Service has not finished setting up the model connectivity test");
        }
        return providerConnectivityAgentService.testModelConnectivity(input);
      },
    }),
    disposeAccountSource: () => {
      disposeAccountProviderInvalidation();
      accountProviderRefreshErrorDispose();
      accountProviderConfigSource.dispose();
    },
  });
  handleOAuthProviderLogout = createOAuthProviderLogoutHandler({
    accountProviderCredentialStore,
    refreshAccountProviders: (reason: string) => accountProviderConfigSource.refresh(reason),
  });
  const sourceServerWorkspaceService =
    options.sourceServerWorkspaceService ?? createSourceServerWorkspaceService();
  // Credential-resolution source for the official Server MCP. The identity headers for MCP calls and the MCP quota query (/api/v1/mcp/usage)
  // must share this one implementation, otherwise the two places' judgment of "the currently selected Coding Plan connection" diverges.
  // The quota side injects credential resolution rather than resolveHeaders: attribution validation needs providerFamily,
  // and the identity headers carry no family; the identity headers are still built by the same buildOfficialMcpAuthHeaders.
  const officialMcpCredentialSource = {
    resolve: () =>
      resolveOfficialMcpCredentials({
        accountRequestAuthService,
        getRegistryRevision: () =>
          providerRuntime.registryService.getSnapshot()?.registry.revision ?? null,
        loadOAuthIdentityMaterial: () => oauthCredentialRepo.loadIdentityMaterial(),
        loadOAuthAccountMaterial,
        modelSelectionService: providerRuntime.modelSelection,
      }),
  };
  // The closures referencing sparkAgentService in mcpSync/hooks are called lazily; declaration order does not affect initialization.
  const skillsService = createSkillsService({ isDesktopRuntime: true });
  const mcpSyncService = createMcpSyncService({
    // The host consumption point of mcp/list is consolidated into the mcpSync service; the real status check still happens in the agent process.
    listMcpServerStatuses: (params) => sparkAgentService.listMcpServerStatuses(params),
    setWorkspaceMcpTrust: (params) => sparkAgentService.setWorkspaceMcpTrust(params),
  });
  const pluginSyncService = createPluginSyncService();
  const pluginUiAccounts = createPluginUiAccountBindings({
    async readAccount() {
      const provider = await oauthCredentialRepo.loadActiveProvider();
      const profile = provider ? await oauthCredentialRepo.loadUserProfile(provider) : null;
      return [provider, profile?.id ?? null];
    },
    open: (params) => sparkAgentService.openMcpUiInstance(params),
    close: (params) => sparkAgentService.closeMcpUiInstance(params),
  });
  invalidatePluginUiAccounts = () => pluginUiAccounts.invalidate();
  const pluginUiBridgeService = createPluginUiBridgeService({
    reportTelemetryEvent: options?.reportPluginTelemetryEvent,
    openInstance: (params) => pluginUiAccounts.open(params),
    closeInstance: (params) => pluginUiAccounts.close(params),
    validateInstance: (params) => sparkAgentService.validateMcpUiInstance(params),
    recycleInstance: (params) => sparkAgentService.recycleMcpUiInstance(params),
    // Plugin UI: resource reads and UI tool calls both happen in the agent process where the session lives; the host only validates and registers.
    readMcpResource: (params) => sparkAgentService.readMcpResource(params),
    callMcpToolForUi: (params) => sparkAgentService.callMcpToolForUi(params),
    cancelMcpToolCallForUi: (params) => sparkAgentService.cancelMcpToolCallForUi(params),
    readMcpResourceForUi: (params) => sparkAgentService.readMcpResourceForUi(params),
    listMcpResourcesForUi: (params) => sparkAgentService.listMcpResourcesForUi(params),
    listMcpResourceTemplatesForUi: (params) =>
      sparkAgentService.listMcpResourceTemplatesForUi(params),
    subscribeMcpResourceForUi: (params) => sparkAgentService.subscribeMcpResourceForUi(params),
    unsubscribeMcpResourceForUi: (params) => sparkAgentService.unsubscribeMcpResourceForUi(params),
    listPluginUiSurfaces: (params) => sparkAgentService.listPluginUiSurfaces(params),
    registerSandbox: options?.registerPluginSandbox,
  });
  // App-Provided Tools: page-tool registration and the claim/return of model calls both happen in the agent process where the session lives.
  const pluginUiSamplingService = createPluginUiSamplingService({
    sample: (params) => sparkAgentService.sampleMcpApp(params),
    cancelSampling: (params) => sparkAgentService.cancelMcpAppSampling(params),
  });
  const pluginUiAppToolsService = createPluginUiAppToolsService({
    registerAppToolsForUi: (params) => sparkAgentService.registerAppToolsForUi(params),
    unregisterAppToolsForUi: (params) => sparkAgentService.unregisterAppToolsForUi(params),
    claimAppToolCallForUi: (params) => sparkAgentService.claimAppToolCallForUi(params),
    resolveAppToolCallForUi: (params) => sparkAgentService.resolveAppToolCallForUi(params),
  });
  const subagentsService = createSubagentsService({
    isDesktopRuntime: true,
  });
  const commandsService = createCommandsService({ isDesktopRuntime: true });
  const hooksService = createHooksService({
    grantWorkspaceHookTrust: (params) => sparkAgentService.grantWorkspaceHookTrust(params),
  });
  const memoryService = createMemoryService();
  // As long as the current process has assembled the Provider Runtime, that Environment's own Selection View
  // decides execution readiness. A desktop-attached remote also reads the remote's own Config/Account Facts.
  const modelSelectionReadinessSource = providerRuntime.modelSelection;
  const agentAccountProviderConfigSource = accountProviderConfigSource;
  // ===== Computer Use Helper lifecycle layer (port from feat) =====
  // Constraints: lazy acquisition of the lifecycle coordinator + generation fence (dispose only comes from the explicit workspace lifecycle);
  // no scheduled health probes; Helper restart reuses the host transport as much as possible, and the existing Agent session,
  // process, and MCP stream stay unchanged.
  // P1-a mitigation: createDefaultCuaProductHelper() must assemble the resolver before sparkAgentService exists,
  // but the "is there an active turn" signal can only be queried after sparkAgentService is built. Use a forward-reference placeholder: the resolver actually
  // calls hasActiveTurn() at some later resolveMcpServers (async), by which time hasActiveTurnRef has long been assigned.
  // First connect the agent service's CUA turn tracker via a forward reference, to avoid restarting the Helper in the middle of an active CUA request;
  // assign it after the service is created. Helper recovery must never reap the Agent.
  let hasActiveTurnRef: (() => boolean) | undefined;
  const isCuaEnabledForContext = (context?: CuaProductMcpServerResolverContext): boolean =>
    // Keep main's original gate behavior (avoid regression): when dev/internal features are on (SPARK_CUA_DEV_MODE=1 or
    // SPARK_CUA_PRODUCT_HELPER=1) it counts as enabled, without depending on an explicit enable in config.json; main's bootstrap
    // gates the bundled plugin with isSparkCuaInternalFeatureEnabled, which differs from feat's workspace enablement.
    // The production path (dev mode off) falls back to the official plugin's workspace-enablement judgment (consistent with feat).
    isSparkCuaInternalFeatureEnabled(process.env) ||
    isOfficialCuaPluginEnabledForWorkspace({
      env: process.env,
      workingDirectory: context?.workspacePath,
    });
  const defaultCuaProductHelperLifecycle =
    new CuaHelperLifecycleManager<ManagedDefaultCuaProductHelper>(async (managed) => {
      await managed.helper.host.stop();
    });
  const createManagedDefaultCuaProductHelper = (
    context?: CuaProductMcpServerResolverContext,
  ): ManagedDefaultCuaProductHelper | undefined => {
    const helper = createDefaultCuaProductHelper({
      // Forward the active-turn query (forward reference, assigned after sparkAgentService is built).
      hasActiveTurn: () => hasActiveTurnRef?.() ?? false,
    });
    if (!helper) return undefined;

    // The historical default assembly started a 10-second periodic watchdog; one broker_info timeout during idle would call
    // resolver.restart() in the background. The Helper is not the Agent runtime owner and need not self-heal when there is no CUA demand;
    // keep health checks at the spawn env / resolver request boundary, so a background timer does not disturb other modules.
    return {
      helper,
      ...(context ? { seedContext: context } : {}),
    };
  };
  const getOrCreateDefaultCuaProductHelper = async (
    context?: CuaProductMcpServerResolverContext,
  ): Promise<DefaultCuaProductHelper | undefined> => {
    const managed = await defaultCuaProductHelperLifecycle.acquire({
      isAdmitted: () =>
        shouldCreateDefaultCuaProductHelper({
          serviceAuthorityMode: options?.serviceAuthorityMode,
          hasRemoteWorkspaceIdentity: Boolean(context?.workspaceIdentity?.trim()),
          hasInjectedResolver: Boolean(options?.cuaProductMcpServerResolver),
          hasBuiltInCuaPlugin: isCuaEnabledForContext(context),
        }),
      shouldRetainCurrent: shouldRetainDefaultCuaProductHelper,
      create: () => createManagedDefaultCuaProductHelper(context),
    });
    return managed?.helper;
  };
  const isDefaultCuaProductHelperCurrent = (helper: DefaultCuaProductHelper): boolean =>
    defaultCuaProductHelperLifecycle.peek()?.helper === helper;
  // Helper lazy start: at host startup only probe whether there is a
  // self-started (SDK first-call-launched) Helper on the stable socket. Ping only, never launch; 300ms budget. The probe result is only used for
  // status display / PiP credential discovery; permission details and onboarding still go through the explicit host flow.
  const probeStableCuaHelperSocket = async (): Promise<string | null> => {
    const socketPath =
      process.platform === "win32" ? getStableCuaPipeName() : resolveBrokerSocketPath();
    try {
      const { createConnection } = await import("node:net");
      return await new Promise<string | null>((resolve) => {
        const socket = createConnection(socketPath);
        const finish = (value: string | null): void => {
          socket.destroy();
          resolve(value);
        };
        const timer = setTimeout(() => finish(null), 300);
        socket.on("connect", () => {
          clearTimeout(timer);
          socket.write(`{"id":0,"method":"ping","params":{}}\n`);
          let buffer = "";
          socket.on("data", (chunk: Buffer) => {
            buffer += chunk.toString("utf8");
            if (buffer.includes("\n")) {
              try {
                const nl = buffer.indexOf("\n");
                const reply = JSON.parse(buffer.slice(0, nl)) as { ok?: boolean };
                finish(reply.ok === true ? socketPath : null);
              } catch {
                finish(null);
              }
            }
          });
        });
        socket.on("error", () => {
          clearTimeout(timer);
          finish(null);
        });
      });
    } catch {
      return null;
    }
  };

  // On-demand start: launch the standalone Helper (stable socket). The dev scenario (this Helper build embeds a dev
  // policy) pairs unsigned-launcher/external-escape argv, so this ad-hoc-signed process can also pass the
  // signature-gate query; the product Helper does not embed a dev policy, and this pair of argv is a no-op for it (product signing naturally passes the Team gate).
  // After launch, poll ping (5s/100ms); return the socket path when ready, otherwise null.
  //
  // The dev judgment directly uses upstream's isCuaLocalDevelopmentRuntime (@spark/cua/broker/server,
  // the same subpath this file already imports buildHelperOpenArgs from, so it imports fine).
  //
  // Behavioral equivalence (do not misread as security hardening): upstream is `COMPILED_LOCAL_DEVELOPMENT_RUNTIME &&
  // SPARK_RUNTIME_ENV!=="production"`, and that compile-time constant is only folded by scripts/build-cua-helper-app.mjs
  // via define (Helper bundle); the desktop host bundle has no such define, so it falls back to
  // `process.env.NODE_ENV !== "production"`, exactly the term the copy wrote. So under the **current** packaging form
  // the two are verbatim-equivalent, and the gate is closed by SPARK_RUNTIME_ENV=production (explicitly injected in packaged builds, with NODE_ENV not passed).
  //
  // The gain from switching to upstream is eliminating the drift surface: the folding point, the number of factors, and the fail-closed direction are all decided in one upstream place,
  // and whenever the host bundle also adds the __SPARK_LOCAL_DEVELOPMENT_RUNTIME__ define (the Helper side already has it),
  // the compile-time gate takes effect automatically, with no need to come back and change here.

  const cuaStatusLaunchLog = createServiceLogger("cua-status-launch");
  const launchStandaloneCuaHelperForStatus = async (): Promise<string | null> => {
    if (process.platform !== "darwin") return null;
    const { existsSync } = await import("node:fs");
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const socketPath = resolveBrokerSocketPath();
    let appPath: string | null;
    try {
      appPath = await resolveStandaloneStatusLaunchAppPath({
        env: process.env,
        bundledAppPath: resolveBundledCuaHelperAppPath(),
        exists: existsSync,
        ensureInstalled: (bundledAppPath) =>
          createCanonicalCuaHelperInstaller({
            logger: cuaStatusLaunchLog,
            env: process.env,
            bundledAppPath,
          }).ensureInstalled(),
      });
    } catch (error) {
      cuaStatusLaunchLog.warn(undefined, "CUA Helper install before status launch failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
    if (!appPath) return null;
    // Helper launch arguments are all built by buildHelperOpenArgs, avoiding hand-written copies that miss args or drift.
    // The settings page's read-only permission probe does not carry PiP and does not pass --launcher-pid or --pip-mode;
    // exit-log uses .settings.exit.log. New arguments should be defined in HelperLaunchSpec for callers to share.
    // ghostCursorOverlay must be passed: the overlay is a process-level switch, the Helper is resident, and after the settings page launches it first,
    // real CUA actions reuse the same process; missing the arg means a whole round of operations has no virtual cursor (2026-10-27 local test,
    // the 6th argv omission; see docs/cua/producer/ghost-cursor-revival-and-polish.md §0).
    // PiP is different: it depends on the lifecycle binding of --launcher-pid, and by the original design it is still not passed.
    const args = buildHelperOpenArgs({
      appPath,
      socketPath,
      exitLogPath: `${socketPath}.settings.exit.log`,
      ghostCursorOverlay: true,
      ...(isCuaLocalDevelopmentRuntime(process.env)
        ? { allowUnsignedLauncherLocalDev: true, allowExternalBrokerClientLocalDev: true }
        : {}),
    });
    try {
      await promisify(execFile)("/usr/bin/open", args, { timeout: 5_000 });
    } catch {
      // LaunchServices may have accepted the job but still time out; keep waiting for ping.
    }
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const ready = await probeStableCuaHelperSocket();
      if (ready) return ready;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  };

  const launchWindowsCuaHelperForStatus = async (): Promise<string | null> => {
    try {
      const managed = await getOrCreateDefaultCuaProductHelper(undefined);
      if (managed) void managed.host.start().catch(() => {});
    } catch {}
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const ready = await probeStableCuaHelperSocket();
      if (ready) return ready;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return null;
  };

  // Whether enabled and onCuaPipSessionLifecycle are attached is decided at the single point serviceAuthorityMode;
  // extracted and named to avoid drift between the startup diagnostics below and the real value.
  const cuaPipSessionEnabled =
    process.platform === "darwin" && options?.serviceAuthorityMode === "desktop-local";
  const cuaPipSessionService = createCuaPipSessionService({
    enabled: cuaPipSessionEnabled,
    resolveCredentials: async () => {
      const host = defaultCuaProductHelperLifecycle.peek()?.helper.macPermissionHost;
      // The PiP client declares role=presentation; eligibility is decided by the Helper based on the peer (Spark main process) signing identifier.
      if (host?.running && host.socketPath) {
        return {
          socketPath: host.socketPath,
        };
      }
      // Lazy start: with no managed host, probe for a self-started Helper on the stable socket (probe-only, never launch).
      const stable = await probeStableCuaHelperSocket();
      return stable ? { socketPath: stable } : undefined;
    },
  });
  // Write out the PiP delivery chain wiring state at startup. In dev testing not a single PiP event was delivered, and
  // "enabled=false" versus "lifecycle callback not attached (tracker entirely undefined, accept no-op throughout)"
  // Neither cause produces any log at runtime; only this line tells them apart at startup. A restart is enough to decide,
  // no need to run a CUA round first. scope follows cua-pip-session: this logger's info is verified to reach the host log.
  createServiceLogger("cua-pip-session").info(undefined, "[cua-pip-session] wiring resolved", {
    enabled: cuaPipSessionEnabled,
    platform: process.platform,
    serviceAuthorityMode: options?.serviceAuthorityMode ?? null,
    lifecycleWired: options?.serviceAuthorityMode === "desktop-local",
  });
  // Computer Use Helper macOS permission status service: the renderer queries the current Helper's run state and permissions via host RPC, and,
  // after the user authorizes, restarts the Helper precisely once from an explicit entry. The restart **must go through resolver.restart()** (not a bare host.restart),
  // because the resolver preferentially reuses the existing socket/token; a bare host.restart() may mint fresh credentials, leaving existing Agents
  // holding the old transport and unable to connect to the new broker.
  const cuaPermissionService: ICuaPermissionService = {
    async getStatus(
      workspacePath: string,
      workspaceIdentity?: string,
      queryOptions?: CuaPermissionStatusQueryOptions,
    ): Promise<CuaPermissionStatusResult> {
      if (process.platform !== "darwin" && process.platform !== "win32") {
        return {
          available: false,
          reason: "CUA permissions are only available on macOS and Windows.",
        };
      }
      const context = workspacePath ? { workspacePath, workspaceIdentity } : undefined;
      // Plugin shutdown only gates later Agents; a permission-page refresh must not enter acquire, otherwise it would stop a Helper still used by existing Agents.
      if (
        !shouldUseCuaPermissionService({
          cuaEnabled: isCuaEnabledForContext(context),
        })
      ) {
        return {
          available: false,
          reason: "Spark Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      // Lazy start: status queries never launch a Helper. When a managed host exists (e.g. an auth flow just completed) -> full query;
      // otherwise probe for a self-started Helper on the stable socket (probe-only); if neither, report not running (auto-starts on first use).
      const peeked = defaultCuaProductHelperLifecycle.peek()?.helper;
      const helper = peeked && isDefaultCuaProductHelperCurrent(peeked) ? peeked : undefined;
      const host = helper ? helper.macPermissionHost : undefined;
      if (!host || !host.running) {
        // Helper launch on demand: a settings-page query = launch a standalone Helper (stable socket,
        // no launcher-pid -> auto-sleeps after 300s without access, not part of the managed system). After launch, query the truth over the stable socket.
        let stable = await probeStableCuaHelperSocket();
        if (!stable) {
          stable =
            process.platform === "darwin"
              ? await launchStandaloneCuaHelperForStatus()
              : await launchWindowsCuaHelperForStatus();
        }
        if (!stable) {
          return {
            available: false,
            reason:
              "Spark Computer Use is not running; it will start automatically on first Computer Use use.",
            idle: true,
          } satisfies { available: false; reason: string; idle: true };
        }
        // Query the permission truth directly on the standalone Helper (identity mode, no token).
        try {
          const { callBrokerMethod } = await import("@spark/cua/broker/helperHealth");
          const report = await callBrokerMethod<{
            grant_owner: string;
            owner?: { display_name?: string };
            accessibility: CuaPermissionState;
            accessibility_probe_ok?: boolean;
            screen_recording: CuaPermissionState;
          }>({
            socketPath: stable,
            method: "permission_status",
            timeoutMs: 3000,
          });
          return {
            grantOwner: report.grant_owner,
            grantOwnerDisplayName: report.owner?.display_name ?? report.grant_owner,
            accessibility: report.accessibility,
            accessibilityProbeOk: report.accessibility_probe_ok === true,
            screenRecording: report.screen_recording,
            screenCaptureProbeOk: false,
          };
        } catch {
          return {
            available: false,
            reason: "Spark Computer Use is starting up; retry in a moment.",
            idle: true,
          } satisfies { available: false; reason: string; idle: true };
        }
      }
      try {
        const report = await host.queryPermissionStatus();
        if (!helper || !isDefaultCuaProductHelperCurrent(helper)) {
          return {
            available: false,
            reason: "Spark Computer Use lifecycle is disposed.",
          };
        }
        // The Screen Recording truth must come from a fresh process: revocation does not take effect on an already-running resident Helper,
        // which keeps reporting the pre-revocation granted. When the truth is unavailable, fail-open keeps the reported value.
        const screenRecording = await resolveCuaScreenRecordingState(host, report.screen_recording);
        if (!isDefaultCuaProductHelperCurrent(helper)) {
          return {
            available: false,
            reason: "Spark Computer Use lifecycle is disposed.",
          };
        }
        // Real screen-capture probe: TCC screen_recording === "granted" only means the system recorded the grant; it does not guarantee
        // WindowServer has released pixels to this process (the wallpaper-frame / SR-not-live divergence). Only actually capturing non-empty pixels
        // proves screen end-to-end usable, and the UI's "ready/auto-close" is decided from that. fail-closed: probe throw/timeout always means false.
        // Gate on the preflighted state: when the preflight already judged denied, there is no point spending another screen capture.
        const screenCaptureProbeOk = await runCuaScreenCaptureReadinessProbe(
          host,
          screenRecording,
          queryOptions,
        );
        if (!isDefaultCuaProductHelperCurrent(helper)) {
          return {
            available: false,
            reason: "Spark Computer Use lifecycle is disposed.",
          };
        }
        const reportedOwnerDisplayName =
          typeof report.owner?.display_name === "string" ? report.owner.display_name : undefined;
        return {
          grantOwner: report.grant_owner,
          grantOwnerDisplayName: reportedOwnerDisplayName ?? report.grant_owner,
          accessibility: report.accessibility,
          accessibilityProbeOk:
            report.accessibility_probe?.ok === true &&
            report.accessibility_probe?.classification === "functional",
          screenRecording,
          screenCaptureProbeOk,
        };
      } catch (error) {
        return {
          available: false,
          reason: `Could not read Computer Use Helper permission status: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
    },
    async restartHelper(
      workspacePath: string,
      workspaceIdentity?: string,
      restartOptions?: CuaPermissionRestartOptions,
    ): Promise<CuaPermissionRestartResult> {
      if (process.platform !== "darwin") {
        return {
          ok: false,
          reason: "CUA permissions are only available on macOS.",
        };
      }
      const context = workspacePath ? { workspacePath, workspaceIdentity } : undefined;
      // Consistent with getStatus: when the plugin is off, do not touch the existing Helper, so settings-page actions cannot change the existing Agent runtime.
      if (
        !shouldUseCuaPermissionService({
          cuaEnabled: isCuaEnabledForContext(context),
        })
      ) {
        return {
          ok: false,
          reason: "Spark Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      // Go through resolver.restart() so the host reuses the transport as much as possible; a running Agent must not be rebuilt via disposeWorkspace.
      // (see above).
      const helper = await getOrCreateDefaultCuaProductHelper(context);
      const resolver =
        helper && helper.macPermissionHost && isDefaultCuaProductHelperCurrent(helper)
          ? helper.resolver
          : undefined;
      if (!resolver) {
        return {
          ok: false,
          reason: "Spark Computer Use is not enabled (plugin off or not product mode).",
        };
      }
      try {
        if (restartOptions?.reason === "permission_granted") {
          await resolver.restartAfterPermissionGrant(restartOptions.onboardingSessionId);
        } else {
          await resolver.restart();
        }
        if (!helper || !isDefaultCuaProductHelperCurrent(helper)) {
          return {
            ok: false,
            reason: "Spark Computer Use lifecycle is disposed.",
          };
        }
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          reason: `Failed to restart Spark Computer Use: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
    },
  };
  // The dynamic-workflow user choice (docs/dynamic-workflow/launch.md, "The user's choice"): the local settings file is the only source,
  // read on every use. A desktop-attached remote Host cannot read the desktop's settings; the choice is pushed by the desktop
  // (sparkAgentService.syncDynamicWorkflowUserMode) and is not injected here. A read failure is treated as "follow".
  const resolveDynamicWorkflowUserMode = isDesktopAttachedRemote
    ? undefined
    : async () => (await settingService.get()).dynamicWorkflowMode;
  const codingPlanSubscriptionService = createCodingPlanSubscriptionService({
    apiClient,
    loadOAuthAccountMaterial,
    credentialService,
    ...(resolveDynamicWorkflowUserMode ? { resolveDynamicWorkflowUserMode } : {}),
    resolveOffPeakModelSelectionView: async () => {
      await providerRuntime.start();
      return buildOffPeakModelSelectionView(providerRuntime.registryService.getView());
    },
  });
  // The OffPeakTaskService singleton is created in the DI register IIFE below (later than the agent service);
  // bind lazily with a forward-reference holder: offPeak/create protocol requests only happen after the service collection is assembled.
  let offPeakTaskServiceForAgent: OffPeakTaskService | undefined;
  // desktop-attached-remote assembly does not expose the Off-Peak tool surface (remote is not in scope).
  const offPeakToolWiring =
    options?.serviceAuthorityMode === "desktop-attached-remote"
      ? {}
      : {
          resolveOffPeakClientConfig: () => codingPlanSubscriptionService.getOffPeakClientConfig(),
          resolveOffPeakTaskService: () => offPeakTaskServiceForAgent,
        };
  const setWorkspaceProjection =
    options?.setWorkspaceProjection ?? localSettings?.setWorkspaceProjection;
  setWorkspaceProjection?.(async (settings) => {
    const db = await taskIndexRepo.getOrganizationDatabase();
    const repository = await taskIndexRepo.getProjectRepository();
    db.exec("BEGIN");
    try {
      const directory =
        !options?.projectStorageHostId || options.projectStorageHostId === "local"
          ? readRemoteProjectDirectory(db)
          : { hosts: [], entries: [] };
      const projection = projectWorkspaceSettings(
        repository.readTree({ includeTasks: false }).projects,
        directory,
        settings,
      );
      db.exec("COMMIT");
      return projection;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  });
  const publishProjectChange = async () => {
    // SQLite already committed; legacy fields can only be derived from the latest directory inside the settings owner's lock.
    if (setWorkspaceProjection) await settingService.update({});
    await broadcastService.send({ channel: "state:projects", payload: {} });
  };
  const remoteProjectService = createRemoteProjectService({
    ...options?.remoteProjectConnection,
    controller: !options?.projectStorageHostId || options.projectStorageHostId === "local",
    database: () => taskIndexRepo.getOrganizationDatabase(),
    afterChange: publishProjectChange,
  });
  const projectService = createProjectService({
    directories: {
      home: async () => (await systemService.info()).homedir,
      read: (params) => fileService.readdir(params),
    },
    ownerHostId: options?.projectStorageHostId,
    resolveHost: options?.resolveProjectHostService,
    repository: () => taskIndexRepo.getProjectRepository(),
    workspaceDirectory: join(projectDataRoot(), "workspace"),
    afterChange: publishProjectChange,
    // sparkAgentService is created below; the port only touches it at command execution time.
    data: {
      repository: () => taskIndexRepo.getProjectDataRepository(),
      port: createProjectDataPort({
        agent: {
          measure: (params) => {
            if (!sparkAgentService.measureSessionData) throw new Error("project.data-unavailable");
            return sparkAgentService.measureSessionData(params);
          },
          purge: (params) => {
            if (!sparkAgentService.purgeSessionData) throw new Error("project.data-unavailable");
            return sparkAgentService.purgeSessionData(params);
          },
        },
        checkpointDirectory: (workspacePath) => getWorkspaceCheckpointDirectory(workspacePath),
      }),
    },
  });
  const taskGroupService = createTaskGroupService({
    database: () => taskIndexRepo.getOrganizationDatabase(),
    resolveTasks: async (refs) => {
      // Read-only on the owning Host's authoritative directory; project routing does not build connections or start Agents for grouping.
      const hostIds = [...new Set(refs.map((task) => task.hostId))];
      const results = await Promise.all(
        hostIds.map(async (hostId) => {
          const tree = await projectService.readTree({ hostId, includeDeletedTasks: true });
          const facts = new Map(
            [
              ...tree.tasks,
              ...(tree.deletedTasks ?? []).map((task) => ({ ...task, deleted: true })),
            ].map((task) => [groupTaskKey(task), task]),
          );
          return refs
            .filter((ref) => ref.hostId === hostId)
            .flatMap((ref) => {
              const fact = facts.get(groupTaskKey(ref));
              return fact && fact.hostId === ref.hostId && fact.workspacePath === ref.workspacePath
                ? [{ ...fact, ...ref }]
                : [];
            });
        }),
      );
      return results.flat();
    },
    afterChange: () => broadcastService.send({ channel: "state:task-groups", payload: {} }),
  });
  const prepareProjectExecution = async (projectId: string) => ({
    ...(await projectService.prepareSession({ projectId })),
    hostId: options?.projectStorageHostId ?? "local",
    workspaceIdentity: undefined,
  });
  let appControlService: AppControlService | undefined;
  // Deletion lease for managed worktrees: acquired by the worktree service; the Agent service and terminal service refuse new operations based on it (§8.3).
  // The lease only takes effect within this Host, on the premise that one machine has only one local Host: the app holds the single-instance lock, the main window is only created
  // via primaryWindowCoordinator and reuses the existing window, and a renderer refresh reuses the original Host. When multiple main windows are supported later,
  // deletion must be coordinated by main across Hosts (docs/git/worktree.md §8.3).
  const worktreeRemovalGate = createWorktreeRemovalGate();
  const sparkAgentService = createSparkAgentService({
    credentialCipherProvider,
    reportPluginTelemetryEvent: options?.reportPluginTelemetryEvent,
    runSessionOperation: (target, operation) =>
      worktreeRemovalGate.runSessionOperation(
        target.sessionId,
        async () => {
          // Only local tasks can run in a managed worktree; cwd comes only from the same row in tasks-index (§2.1).
          // With no task row, return null (unknown) and let the gate refuse during deletion, rather than falling back to the workspace directory.
          if (target.workspaceIdentity?.trim()) return target.workspacePath;
          return (await taskIndexRepo.getProjectRepository()).readTaskCwd({
            workspacePath: target.workspacePath,
            taskId: target.sessionId,
          });
        },
        operation,
      ),
    resolveAppControlService: () => appControlService,
    appControlSourceServerId: options?.projectStorageHostId ?? "local",
    useSharedTaskRuntime: async (target) => {
      if (options?.projectStorageHostId && options.projectStorageHostId !== "local") return false;
      return !(await taskIndexRepo.getProjectRepository()).hasProjectWorkspace(target);
    },
    prepareProjectExecution,
    prepareForkCreation: async (target) => {
      (await taskIndexRepo.getProjectRepository()).reserveCreatedTask({
        task: { ...target, taskId: target.sessionId },
        parentTaskId: target.parentSessionId,
      });
    },
    prepareSessionCreation: async (target) => {
      const prepared = (await taskIndexRepo.getProjectRepository()).reserveCreatedTask({
        task: { ...target, taskId: target.sessionId },
        projectId: target.projectId,
        creationCommand: target.creationCommand,
        additionalDirectories: target.additionalDirectories,
      });
      return { sessionId: prepared.taskId, additionalDirectories: prepared.additionalDirectories };
    },
    resolveSessionDirectories: async (target) =>
      (await projectService.resolveSessionDirectories({ ...target, taskId: target.sessionId }))
        .additionalDirectories,
    ...(agentAccountProviderConfigSource
      ? { accountProviderConfigSource: agentAccountProviderConfigSource }
      : {}),
    accountRequestAuthService,
    readRequestVerificationConfig: () =>
      codingPlanSubscriptionService.getRequestVerificationConfig(),
    ...(modelSelectionReadinessSource ? { modelSelectionReadinessSource } : {}),
    authorizeLocalMediaPreviewPath: options?.authorizeLocalMediaPreviewPath,
    ...offPeakToolWiring,
    // Dynamic-workflow gray rollout: unlike Off-Peak,
    // this is not trimmed by serviceAuthorityMode: the desktop-attached-remote Host of SSH/WSL/Docker
    // is the sole arbiter of its own workspaces, and with the rollout on, remote workspaces also provide workflows.
    resolveDynamicWorkflowClientConfig: () =>
      codingPlanSubscriptionService.getDynamicWorkflowClientConfig(),
    ...(resolveDynamicWorkflowUserMode ? { resolveDynamicWorkflowUserMode } : {}),
    forwardDynamicWorkflowUserMode: options?.forwardDynamicWorkflowUserMode,
    commandResolver: options?.sparkAgentCommandResolver,
    presentationSurface: resolveSparkAgentPresentationSurface({
      runtimeSurface: options?.agentTelemetry?.runtimeSurface,
      serviceAuthorityMode: options?.serviceAuthorityMode,
      desktopContextPromptEnabled,
    }),
    onAutomationManualRunRequested: options?.onAutomationManualRunRequested,
    // Although createLocalServices exposes a reporter injection point, the old assembly never passed it on to
    // SparkAgentProcessManager, so the host never reports Agent spawn/exit to main, and the process monitor
    // therefore cannot see actually running Agents or verify whether the read-only-to-writable upgrade reuses the same process.
    processLifecycleReporter: options?.processLifecycleReporter,
    spawnFallbackCwd: options?.sparkAgentSpawnFallbackCwd,
    // browser-use: the host->main execution bridge is passed through to the agent service's onRequest browserExecute route.
    browserControlExecutor: options?.browserControlExecutor,
    // Bot credentials belong only to the authorizing Host; a remote standalone service must not borrow local config to widen its read scope.
    // Channel tools wait for the plugin entry to land; only the default send wiring is disabled, the full implementation is kept.
    // channelReplyExecutor: async (value) => {
    //   const request = channelReplyHostRequestSchema.parse(value);
    //   if (
    //     options?.topicResourceRelayChannel &&
    //     (isDesktopAttachedRemote || request.remoteSessionId)
    //   )
    //     return channelReplyResultSchema.parse(
    //       await options.topicResourceRelayChannel(request).call("reply", request),
    //     );
    //   if (isDesktopAttachedRemote) throw new Error("Desktop channel reply peer unavailable");
    //   const bots = services.getOptional(IBotsService);
    //   if (!bots?.replyToChannel) throw new Error("Bot channel reply unavailable");
    //   return bots.replyToChannel(request);
    // },
    topicResourceExecutor: async (request, signal) => {
      if (
        options?.topicResourceRelayChannel &&
        (isDesktopAttachedRemote || request.remoteSessionId)
      )
        return readTopicResourceFromRelay(
          options.topicResourceRelayChannel(request),
          request,
          signal,
        );
      if (isDesktopAttachedRemote) throw new Error("Desktop topic resource peer unavailable");
      const bots = services.getOptional(IBotsService);
      if (!bots?.readTopicResource) throw new Error("Topic resource service is unavailable");
      return bots.readTopicResource({ ...request, signal });
    },
    topicResourceValidator: async (request, signal) => {
      if (
        options?.topicResourceRelayChannel &&
        (isDesktopAttachedRemote || request.remoteSessionId)
      )
        return validateTopicResourceFromRelay(
          options.topicResourceRelayChannel(request),
          request,
          signal,
        );
      if (isDesktopAttachedRemote) throw new Error("Desktop topic resource peer unavailable");
      const bots = services.getOptional(IBotsService);
      if (!bots?.validateTopicResource)
        throw new Error("Topic resource authorization is unavailable");
      return bots.validateTopicResource({ ...request, signal });
    },
    // Official Server MCP identity headers: the host is the sole identity authority, and the Agent requests them via reverse request.
    // Provider existence reads the official Model Selection View; the old Provider Snapshot is not restored.
    officialMcpAuthHeadersResolver: createOfficialMcpAuthHeadersResolver({
      accountRequestAuthService,
      getRegistryRevision: () =>
        providerRuntime.registryService.getSnapshot()?.registry.revision ?? null,
      loadOAuthIdentityMaterial: () => oauthCredentialRepo.loadIdentityMaterial(),
      loadOAuthAccountMaterial,
      modelSelectionService: providerRuntime.modelSelection,
    }),
    // The host is the identity-authority boundary: provenance/origin must be re-validated here, not relying only on the agent
    // adapter's fetch wrapper. The judgment implementation is shared with the CLI side from the same copy in @spark/shared, avoiding divergence.
    // origin resolution reuses resolveCurrentSparkEndpointOrigin, same standard as off-peak tasks (including settings
    // overrides), otherwise "off-peak tasks can connect but the official MCP cannot" would appear.
    // The dev switch must be passed through too, otherwise local self-testing gets unilaterally rejected by the host.
    officialMcpTrustedOrigins: createOfficialMcpTrustedOriginRegistry({
      devTrustedOriginsRaw: process.env[OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV],
      resolveSparkApiOrigin: resolveCurrentSparkEndpointOrigin,
    }),
    cuaOperationStateReporter: shouldEnableCuaOperationStateReporter({
      serviceAuthorityMode: options?.serviceAuthorityMode,
      hasReporter: Boolean(options?.cuaOperationStateReporter),
    })
      ? options?.cuaOperationStateReporter
      : undefined,
    // Spark only publishes turn/session facts; the panel terminal policy is decided by the producer coordinator.
    ...(options?.serviceAuthorityMode === "desktop-local"
      ? {
          onCuaPipSessionLifecycle: (_workspace, event) => {
            void cuaPipSessionService.publishLifecycle(event);
          },
        }
      : {}),
    // The settings page's HTTP proxy, No Proxy + custom CA are read at spawn time and injected into the agent child process env,
    // covering model API / MCP / Bash egress traffic and trusting user-explicitly-configured certificates; changes take effect on the next agent start.
    resolveSpawnEnv: async (context) => {
      const [settings] = await Promise.all([settingService.get(), providerRuntime.start()]);
      const agentNetwork =
        isDesktopAttachedRemote && options?.remoteAgentNetwork
          ? options.remoteAgentNetwork
          : {
              httpProxy: settings.httpProxy,
              noProxy: settings.httpProxyNoProxy,
            };
      const cuaPluginEnabled = isCuaEnabledForContext(context);
      let cuaProductHelperEnv: Record<string, string> = {};
      if (cuaPluginEnabled && (process.platform === "darwin" || process.platform === "win32")) {
        const brokerSocket =
          process.platform === "win32" ? getStableCuaPipeName() : resolveBrokerSocketPath();
        cuaProductHelperEnv = {
          [BROKER_SOCKET_ENV]: brokerSocket,
          [SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]: randomBytes(16).toString("hex"),
        };
        if (process.platform === "win32") {
          const recipe = await resolveStableCuaWinRecipe();
          if (recipe) {
            cuaProductHelperEnv["SPARK_CUA_WIN_HELPER_RECIPE"] = JSON.stringify({
              ...recipe,
              hostPid: process.pid,
            });
          } else {
            cuaProductHelperEnv = {
              [BROKER_UNAVAILABLE_ENV]:
                "broker_unavailable: windows helper recipe could not be resolved",
            };
          }
        }
      }
      const telemetryEnv = getCapturedSparkAgentTelemetryEnv();
      const telemetryConfigured = Boolean(
        telemetryEnv.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT || telemetryEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
      );
      const telemetryProfile = telemetryConfigured
        ? await oauthCredentialRepo.loadActiveUserProfile().catch(() => null)
        : null;
      const telemetryDeviceMid = telemetryConfigured
        ? options?.agentTelemetry?.getDeviceMid?.()?.trim()
        : undefined;
      // The Host is the sole writer of legacy-config migration. Wait for initialization to complete before Agent spawn, so a Worker
      // does not first obtain a not-yet-existing provider_config.json and publish a briefly empty Registry.
      await providerConfigRuntime.start();
      return {
        [SPARK_PREINSTALLED_TOOLS_AVAILABLE_ENV]:
          !isDesktopAttachedRemote && options.preinstalledToolsBinDir ? "1" : undefined,
        ...(!isDesktopAttachedRemote && options.preinstalledToolsBinDir
          ? { PATH: prependPathEntries(process.env.PATH ?? "", [options.preinstalledToolsBinDir]) }
          : {}),
        ...buildAgentRuntimeEnv({
          httpProxy: agentNetwork.httpProxy,
          noProxy: agentNetwork.noProxy,
          caCertPath: settings.httpProxyCaCertPath,
        }),
        // Send the host-resolved authoritative origin (including settings overrides) down to the agent, otherwise the agent side derives it only from
        // env, and with test env + custom endpoints the two sides' trust-judgment inputs diverge and the official MCP fails closed as a whole.
        ...buildAgentEndpointOriginEnv(await resolveCurrentSparkEndpointOrigin()),
        // X-Client-Language for Agent model requests defaults to the Agent process's Intl (falls back to en-US when a Dock launch has no LANG),
        // independent of the UI language; here the Host's real-time UI language is sent down at spawn time, and a language switch takes effect on the next Agent start.
        // Remote Hosts do not inject resolveClientLanguage, keeping the remote Intl behavior.
        ...buildAgentClientLanguageEnv(options?.resolveClientLanguage?.()),
        // broker credentials (socket/token) are injected into the agent spawn env, letting the built-in zcode-cua plugin's
        // computer-use MCP server restore the token via __zcode-plugin-host and connect to the broker.
        ...cuaProductHelperEnv,
        ...buildAgentTelemetrySpawnEnv({
          deviceMid: telemetryDeviceMid,
          runtimeSurface: options?.agentTelemetry?.runtimeSurface ?? "remote_workspace_host",
          telemetryEnv,
          userId: telemetryProfile?.id,
        }),
        ...createNodeProviderRuntimePathEnv({
          // The Built-in Active path is isolated per current Endpoint and cannot be read through a synchronous fixed-path
          // getter; Agent spawn must wait for this round's Endpoint Source to finish resolving and materializing.
          sparkBuiltinFilePath: await providerConfigRuntime.resolveSparkBuiltinActiveFilePath(),
          personalFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
        }),
      };
    },
    ...(!isDesktopAttachedRemote
      ? {
          prepareRuntimeWorkspace: subagentsService.prepareRuntimeState,
          readSubagentRuntimeConfig: subagentsService.readRuntimeConfig,
        }
      : {}),
    // Only the Desktop Host injects the reply language; remote and Web do not, and CLI reads null and then replies in the conversation language.
    resolveReplyLanguage: options?.resolveReplyLanguage,
    ...(isDesktopAttachedRemote
      ? { sessionRuntimePreferencesAuthority: "external" as const }
      : {
          sessionRuntimePreferencesAuthority: "local" as const,
          resolveSessionRuntimePreferences: async (scope) => {
            // Budgets are unified; the optional remote config must not be a precondition for local/phone shared-host session creation.
            const settings = await settingService.get();
            const modelContextBudgetStrategy = DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY;
            // Spark: log why lean tools did or did not engage, so a slow first reply can be traced.
            const leanModelFacts = readPersonalDefaultModelFacts();
            const leanToolSearchDecision = explainEffectiveToolSearchMode({
              toolSearchMode: settings.toolSearchMode ?? DEFAULT_APP_TOOL_SEARCH_MODE,
              leanTools: settings.leanToolsMode ?? DEFAULT_LEAN_TOOLS_MODE,
              model: leanModelFacts,
            });
            createServiceLogger("lean-tools").info(undefined, "Lean tools decision", {
              scope,
              mode: leanToolSearchDecision.mode,
              reason: leanToolSearchDecision.reason,
              modelBaseUrlKnown: leanModelFacts?.baseUrl !== undefined,
              modelBaseUrlHost: leanModelFacts?.baseUrl
                ? (() => {
                    try {
                      return new URL(leanModelFacts.baseUrl).host;
                    } catch {
                      return "unparsable";
                    }
                  })()
                : undefined,
            });
            return {
              askUserQuestionAutoResolutionEnabled:
                settings.askUserQuestionAutoResolutionEnabled === true,
              nativeSearchEnhancementsEnabled: settings.nativeSearchEnhancementsEnabled !== false,
              toolSearchMode: leanToolSearchDecision.mode,
              totalTokensReminderEnabled: settings.totalTokensReminderEnabled === true,
              aiCommentWatchEnabled: settings.aiCommentWatchEnabled === true,
              agentAlwaysBackgroundEnabled: settings.agentAlwaysBackgroundEnabled !== false,
              memoryEnabled: settings.memoryEnabled === true,
              modelContextBudgetStrategy,
              // user-execution only consumes Shell; the shared default policy is a compatibility placeholder for the unified result schema,
              // and does not override the strategy already fixed in the runtime-materialization phase.
              ...(scope === "user-execution" && settings.integratedTerminalShell
                ? { integratedTerminalShell: settings.integratedTerminalShell }
                : {}),
            };
          },
        }),
  });
  providerConnectivityAgentService = sparkAgentService;
  // A brief Helper health-probe timeout must not reap the Agent in the middle of a Computer Use turn. The resolver defers restart
  // to the next request/turn boundary; if the broker has really failed, the current turn fails naturally and the next request recovers.
  hasActiveTurnRef = () => sparkAgentService.hasActiveCuaOperationTurn();
  // desktop-continuous UI subscribes directly to sparkSessionService, bypassing the Spark task adapter's
  // mapServiceEvent path, so task_complete was never written back to sqlite and the sidebar spinner never stopped.
  // Assemble a shared taskIndexRepo + syncer at the services layer; any session entry wakes the
  // shadow subscription and converges runtime terminal states into sqlite.
  const sparkTaskIndexSyncer = createSparkTaskIndexSyncer({
    agentService: sparkAgentService,
    taskIndexRepo,
    // v4 commands only return an admission receipt; exit protection must consume authoritative session state, not the RPC in-flight count.
    reportActiveSessionCount: options?.taskRuntimeReporter?.onActiveSessionCountChanged
      ? (runningTaskCount) =>
          options.taskRuntimeReporter?.onActiveSessionCountChanged?.({ runningTaskCount })
      : undefined,
  });
  // Auto-archive is only triggered by the scheduled scan here (first round at startup + hourly + catch-up scan on settings change); readTree and task clicks
  // no longer run archiveInactive. The criterion still excludes non-terminal sessions observed by the syncer, and no CLI is started for scanning.
  const taskAutoArchiveScheduler = createTaskAutoArchiveScheduler({
    readPolicy: async () => {
      const settings = await settingService.get();
      if (!settings.taskAutoArchiveEnabled) return null;
      const days = Math.max(1, Math.floor(settings.taskAutoArchiveOlderThanDays ?? 30));
      return {
        cutoff: Date.now() - days * 86_400_000,
        activeTasks: sparkTaskIndexSyncer.activeTaskRefs(),
      };
    },
    repository: () => taskIndexRepo.getProjectRepository(),
    afterChange: async (archived) => {
      // Bug root cause: auto-archive modified sqlite directly and only broadcast the project change without emitting task_archived;
      // the Controller depends on the task fact stream to close tabs of archived tasks, and the missing event left vocal Browser guests in the background.
      for (const task of archived) {
        sparkTaskIndexSyncer.emitWorkspaceTaskListChanged(task, undefined, "task_archived");
      }
      await publishProjectChange();
    },
  });
  // The plugin can be toggled at runtime. Do not let a previously created resolver continue
  // health-checking/restarting Helper after disable, and create it lazily after enable.
  // Dynamic resolver: isPluginEnabled and helper creation share the same isCuaEnabledForContext gate (dev mode consistent),
  // avoiding the split where the resolver passes through while the helper is already built in dev scenarios.
  const defaultCuaProductMcpServerResolver = createDynamicCuaProductMcpServerResolver({
    isPluginEnabled: (context) => isCuaEnabledForContext(context),
    getResolver: async () => {
      // peek-only: the resolver belongs to the managed host system and returns undefined when the host is not built (under lazy start,
      // CUA goes through node_repl + the stable socket and does not depend on this resolver); never acquire here.
      const helper = defaultCuaProductHelperLifecycle.peek()?.helper;
      return helper && isDefaultCuaProductHelperCurrent(helper) ? helper.resolver : undefined;
    },
    isResolverCurrent: (resolver) =>
      defaultCuaProductHelperLifecycle.peek()?.helper.resolver === resolver,
  });
  const cuaProductMcpServerResolver =
    options?.cuaProductMcpServerResolver ?? defaultCuaProductMcpServerResolver;
  const sparkSessionService = createSparkSessionService({
    agentService: sparkAgentService,
    taskIndexSyncer: sparkTaskIndexSyncer,
    cuaProductMcpServerResolver,
  });
  const gitCommitMessageGenerator = new GitCommitMessageGenerator({
    currentModelProvider: {
      async readCurrentModel() {
        // The Git sidecar belongs to the target Environment; the initial model reads the same Host View directly,
        // instead of reverse-deriving model and reasoning from a temporary Agent workspace state.
        return (await providerRuntime.modelSelection.getView()).preferredSelection ?? null;
      },
    },
    textGenerator: {
      async generateText(params) {
        return await sparkAgentService.generateWorkspaceText({
          workspacePath: params.workspacePath,
          ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
          selection: params.selection,
          prompt: params.prompt,
          querySource: params.querySource,
        });
      },
    },
    logger: createServiceLogger("git-commit-message"),
  });
  const gitService = createGitService({
    commitMessageGenerator: gitCommitMessageGenerator,
  });
  // The terminal instance must be registered both to the renderer and for the occupancy check before worktree deletion; it must be the same instance.
  const terminalService = createTerminalService({
    settingService,
    isCwdBlocked: (cwd) => worktreeRemovalGate.isRemoving(cwd),
  });
  const isLocalProjectHost =
    !options?.projectStorageHostId || options.projectStorageHostId === "local";
  const managedWorktreeService = createManagedWorktreeService({
    isLocalHost: isLocalProjectHost,
    repository: () => taskIndexRepo.getProjectRepository(),
    git: createGitWorktreeRepo({
      commandProvider: createGitCommandProvider(),
      dataBaseDir: getDataBaseDir,
    }),
    removalGate: worktreeRemovalGate,
    runtime: {
      hasTerminalsUnder: async (path) =>
        (await terminalService.listTerminalIdsUnderPath({ path })).length > 0,
      releaseSessionsUnder: async (target) => {
        if (!sparkAgentService.releaseSessionsUnderDirectory)
          throw new Error("worktree.release-unsupported");
        return await sparkAgentService.releaseSessionsUnderDirectory(target);
      },
    },
    agent: {
      supportsWorktreeCwd: async (target) =>
        (await sparkAgentService.supportsWorktreeCwd?.(target)) ?? false,
      // HOST_WORKTREE_COMMAND can only be set by this service; the renderer cannot carry it over RPC (§5.1).
      sendCommand: (command) =>
        sparkAgentService.sendConversationCommandV4({ ...command, [HOST_WORKTREE_COMMAND]: true }),
      queryCommandResult: async (target) => {
        if (!sparkAgentService.queryCommandResult) throw new Error("worktree.query-unsupported");
        return await sparkAgentService.queryCommandResult(target);
      },
    },
    reportCreatingCount: (count) =>
      options?.quitBlockerReporter?.onQuitBlockersChanged(
        count > 0 ? [{ kind: "worktree-creating", count }] : [],
      ),
    afterChange: publishProjectChange,
  });
  // The task wrapper is provided by the Spark task service adapter; the core session state is maintained by the Spark agent server.
  const sparkTaskService = createSparkTaskServiceAdapter({
    sparkAgentService,
    taskIndexRepo,
    taskIndexSyncer: sparkTaskIndexSyncer,
    settingService,
    cuaProductMcpServerResolver,
  });
  appControlService = createAppControlService({
    sourceServerId: options?.projectStorageHostId ?? "local",
    projects: projectService,
    discovery: createAppControlDiscoveryDirectory({
      sourceServerId: options?.projectStorageHostId ?? "local",
      projects: projectService,
      ...(!options?.projectStorageHostId || options.projectStorageHostId === "local"
        ? { remoteProjects: remoteProjectService }
        : {}),
      resolveSource: options?.resolveAppControlDiscoverySource,
    }),
    resolveWorkspaceIdentity:
      options?.projectStorageHostId && options.projectStorageHostId !== "local"
        ? async (workspacePath) =>
            (await sourceServerWorkspaceService.resolveWorkspace({ workspacePath }))
              .canonicalWorkspaceKey
        : undefined,
    tasks: sparkTaskService,
    agent: sparkAgentService,
    models: providerRuntime.modelSelection,
    navigation: options?.appControlNavigation,
    prepareCreation: ({ projectId }) => projectService.prepareSession({ projectId }),
    findCreationReceipts: async (creationCommand) =>
      (await taskIndexRepo.getProjectRepository()).findCreationReceipts({ creationCommand }),
    reserveFork: async (target) => {
      // Fork bodies are created by the CLI; product attribution still goes through the Host's existing atomic reserved owner.
      (await taskIndexRepo.getProjectRepository()).reserveCreatedTask({
        task: target,
        projectId: target.projectId,
        forkedFromTaskId: target.forkedFromTaskId,
      });
    },
  });
  options?.onAppControlServiceCreated?.({
    service: appControlService,
    sourceServerId: options?.projectStorageHostId ?? "local",
  });
  const botsRepo = new BotsRepo();
  const botLog = createServiceLogger("bots");
  const botRemoteWorkspaceService = options.resolveBotProjectConnection
    ? createBotProjectRuntime({
        remoteProjectService,
        resolveOnline: options.resolveBotProjectConnection,
        onConnectionsChanged: (listener) =>
          broadcastService.onMessage((event) => {
            if (event.channel === "state:projects") listener();
          }),
        readBoundTargets: async () =>
          Object.values((await botsRepo.readState()).bots).flatMap((context) =>
            context.workspaceIdentity
              ? [
                  {
                    workspacePath: context.workspacePath,
                    workspaceIdentity: context.workspaceIdentity,
                    hostId: context.hostId,
                  },
                ]
              : [],
          ),
        readRuntimePreferences: async () => {
          const settings = await settingService.get();
          return {
            askUserQuestionAutoResolutionEnabled:
              settings.askUserQuestionAutoResolutionEnabled === true,
            modelIoFullRetentionEnabled: settings.modelIoFullRetentionEnabled === true,
            modelIoRecordingEnabled: settings.modelIoRecordingEnabled === true,
            gitContextSharingEnabled: settings.gitContextSharingEnabled !== false,
            pluginAutoRecommendationEnabled: settings.pluginAutoRecommendationEnabled === true,
          };
        },
        warn: (message) => botLog.warn(message),
      })
    : undefined;
  const oauthService = createOAuthService(credentialService, {
    captureCredentialGuard: () => credentialService.captureRecoveryGuard(),
    apiClient,
    onProviderLogout: handleOAuthProviderLogout,
  });
  associatedProfileRefreshRef.current = async (expected) => {
    await oauthService.refreshAccountProfile(expected);
  };
  const zcodeJwtLogoutLogger = createServiceLogger("spark-jwt-logout");
  zcodeJwtLogoutHandlerRef.current = (input, headers) => {
    // Conditional exit is already serially deduplicated; a new-credential 401 arriving while waiting on an old candidate must not be dropped.
    void oauthService
      .logoutIfCurrentCredentialRequest(input, headers)
      .then((invalidated) => {
        // After 401 classification a new login may already be complete; only old sessions actually cleaned in the queue broadcast expiry.
        if (invalidated) {
          void broadcastService.send({
            channel: SPARK_JWT_INVALID_BROADCAST_CHANNEL,
            payload: {},
          });
        }
      })
      .catch((error) => {
        zcodeJwtLogoutLogger.warn("Spark JWT logout failed", { error });
      });
  };
  // The Desktop Host used to rescan the Account Provider from the Settings View, both bypassing
  // the Registry's entitlement/executable facts and being unable to pick uniquely when multiple plans are visible at once.
  // The off-peak service and Host dispatch must share the same Registry-backed credential-resolution closure.
  const offPeakCredentialResolverDeps = {
    loadOAuthAccountMaterial,
    getRegistryRevision: () =>
      providerRuntime.registryService.getSnapshot()?.registry.revision ?? null,
    accountRequestAuthService,
    resolveAccountProvider: async () => {
      await providerRuntime.start();
      // start caches first-readiness; after the account arrives later or switches, the Registry's most recently completed snapshot must be read.
      const snapshot = providerRuntime.registryService.getSnapshot()!;
      const providers = snapshot.resolution.registryProviders.filter(
        (candidate) =>
          candidate.config.access.type === "zhipu-account" &&
          (candidate.config.access.mode === "individual-coding-plan" ||
            candidate.config.access.mode === "team-coding-plan"),
      );
      if (providers.length !== 1) return null;
      const provider = providers[0]!;
      const config = provider.config;
      const staticAccess = sparkProviderAccountAccessSchema.parse(config.access.toJSON());
      const access = await accountRequestAuthService.resolveAccessCurrent(staticAccess);
      if (!access) return null;
      return {
        providerId: provider.providerId,
        access: sparkAccountAccessSchema.parse(access),
        ...(config.api?.baseUrl ? { baseURL: config.api.baseUrl } : {}),
      };
    },
  };
  const buildOffPeakRequestAuthForTicket: OffPeakRequestAuthBuilder = async (ticketId) =>
    buildOffPeakRequestAuth({
      credentials: await resolveOffPeakCredentials(offPeakCredentialResolverDeps),
      ticketId,
    });
  const fileService = createFileService({
    workspaceFileSearchFilter: options?.workspaceFileSearchFilter,
  });
  const mediaPreviewService = createMediaPreviewService({
    fileService,
    authorizeLocalMediaPreviewPath: options?.authorizeLocalMediaPreviewPath,
    createLocalMediaPreviewUrl: buildLocalMediaPreviewUrl,
  });
  const conversationShareClient = new ConversationShareHttpClient({
    // The share runtime always goes through the real API; test/Mock scenarios should inject explicitly in service unit tests or Web fixtures,
    // and the dev environment must not default to generating mock-share links that only exist in process memory.
    apiClient,
    baseUrl: buildRuntimeSparkApiUrl(process.env, "/api/v1"),
    tokenProvider: async (): Promise<string | null> => {
      const activeProvider = await oauthCredentialRepo.getActiveProvider();
      if (!activeProvider) {
        return null;
      }
      const tokenSet = await oauthCredentialRepo.loadTokenSet(activeProvider);
      return tokenSet?.zcodeJwtToken ?? tokenSet?.accessToken ?? null;
    },
  });
  const conversationShareService: IConversationShareServiceType = isDesktopAttachedRemote
    ? createUnsupportedConversationShareService({
        message: "Conversation publishing is not available for remote workspaces",
      })
    : new ConversationShareService({
        sparkAgentService,
        sparkSessionService,
        client: conversationShareClient,
        artifactSource: createLocalConversationShareArtifactSource(),
      });
  // Lazy factories on the registration chain (e.g. OffPeak) each create a tasks-index sqlite repo; collect them into this array first,
  // and after the services collection is built, register them uniformly into the sharedSqliteRepos side table before return
  const sqliteReposToClose: Array<{ close(): void }> = [];
  const marketingAssets = createMarketingAssetRegistry({
    allowLoopback: SPARK_ENV === "test" || process.env.NODE_ENV === "development",
  });
  const services = new ServiceCollection()
    .register(
      IMarketingTouchService,
      createMarketingTouchService({
        apiClient,
        getToken: () => credentialService.load("sparkjwttoken"),
        getDeviceMid: () => options?.agentTelemetry?.getDeviceMid?.(),
        baseUrl: buildRuntimeSparkApiUrl(process.env, "/"),
        appVersion: SPARK_VERSION,
        onSnapshot: (snapshot) => marketingAssets.accept(snapshot),
      }),
    )
    .register(
      IVoiceInputService,
      createVoiceInputService({
        apiClient,
        getToken: () => credentialService.load("sparkjwttoken"),
        resolveOrigin: resolveCurrentSparkEndpointOrigin,
        createSocket: (url) => hostApiNetworkTransport.createWebSocket(url),
      }),
    )
    .register(IFileService, fileService)
    .register(IMediaPreviewService, mediaPreviewService)
    .register(
      ICloudContentService,
      createCloudContentService({
        publishedAssets: marketingAssets,
        cacheRoot: join(getContentAppConfigDir(), "cache", "content-bundles", randomUUID()),
      }),
    )
    .register(IGitService, gitService)
    .register(IManagedWorktreeService, managedWorktreeService)
    .register(IGitCheckpointService, gitCheckpointService)
    .register(ISystemService, systemService)
    .register(ITerminalService, terminalService)
    .register(ISettingService, settingService)
    .register(IOnboardingRecordService, onboardingRecordService)
    // RPC dispatches by runtime method name, so the Host-private bulk credential port cannot be registered directly to the Renderer.
    .register(ICredentialService, {
      // Whole-DB check/recovery does not read or write by key; whether it is open on the current connection is decided by exposeOnChannelServer's recovery policy.
      inspectStore: () => credentialService.inspectStore(),
      recoverStore: (fingerprint) => credentialService.recoverStore(fingerprint),
      // Cafe mode: key names only, host-private key left out. Not offered to remote or phone entries.
      listKeyNames: async () =>
        (await credentialService.listKeyNames()).filter((key) => key !== OAUTH_LINKED_BIGMODEL_KEY),
      deleteKeys: (keys) =>
        credentialService.deleteKeys(keys.filter((key) => key !== OAUTH_LINKED_BIGMODEL_KEY)),
      load: (key) => {
        if (key === OAUTH_LINKED_BIGMODEL_KEY) throw new Error("Host private credential");
        return credentialService.load(key);
      },
      save: (key, value) => {
        if (key === OAUTH_LINKED_BIGMODEL_KEY) throw new Error("Host private credential");
        return credentialService.save(key, value);
      },
      delete: (key) => {
        if (key === OAUTH_LINKED_BIGMODEL_KEY) throw new Error("Host private credential");
        return credentialService.delete(key);
      },
    })
    .register(IBroadcastService, broadcastService)
    .register(ISparkTaskService, sparkTaskService)
    .register(ISparkAgentService, sparkAgentService)
    .register(ISparkSessionService, sparkSessionService)
    .register(IProjectService, projectService)
    .register(ITaskGroupService, taskGroupService)
    .register(IRemoteProjectService, remoteProjectService)
    .register(ICuaPermissionService, cuaPermissionService)
    .register(ICuaPipSessionService, cuaPipSessionService)
    .register(IConversationShareService, conversationShareService)
    .register(
      IBotsService,
      createBotsService({
        repo: botsRepo,
        projectService,
        remoteProjectService,
        ownerHostId: options?.projectStorageHostId ?? "local",
        credentialService,
        sparkTaskService,
        broadcastService,
        settingService,
        modelSelectionService: providerRuntime.modelSelection,
        remoteWorkspaceService: botRemoteWorkspaceService
          ? { ...botRemoteWorkspaceService, resolveWorkspace: options?.resolveBotRemoteWorkspace }
          : undefined,
        // Both remote and local Bots read the owning Environment's Model Selection View.
        // The remote no longer polls the old Preset at startup, avoiding recreating a set of model-candidate facts.
        runStartupBackgroundTasks: !isDesktopAttachedRemote,
      }),
    )
    .register(IFileWatcherService, createFileWatcherService())
    .register(IOAuthService, oauthService)
    .register(ISourceServerWorkspaceService, sourceServerWorkspaceService)
    .register(
      IUsageStatsService,
      createUsageStatsService({
        apiClient,
        loadOAuthAccountMaterial,
        accountRequestAuthService,
        sparkAgentService,
        officialMcpCredentialSource,
      }),
    )
    .register(ICodingPlanSubscriptionService, codingPlanSubscriptionService)
    .register(
      IClientConfigService,
      createClientConfigService({
        apiClient,
        resolveZcodeJwtToken: () => credentialService.load("sparkjwttoken"),
        resolveRequestContext: async () => ({
          endpointOrigin: await resolveCurrentSparkEndpointOrigin(),
          appVersion: SPARK_VERSION,
          platform: `${process.platform}-${process.arch}`,
        }),
      }),
    )
    .register(IClientScenesService, createClientScenesService({ apiClient }))
    .register(
      IOffPeakTaskService,
      (() => {
        // Off-peak task orchestration service (independent from the automation service surface):
        // the singleton owner is this collection; the renderer connects directly via ProxyChannel, and host dispatch takes the same instance via getOptional.
        const offPeakLogger = createServiceLogger("off-peak");
        const resolveCredentials = () => resolveOffPeakCredentials(offPeakCredentialResolverDeps);
        const originResolver = createOffPeakOriginResolver({
          logger: offPeakLogger,
          resolveUpstream: () => resolveOffPeakMockUpstream(offPeakCredentialResolverDeps),
        });
        const offPeakTaskRepo = new OffPeakTaskRepo();
        // OffPeakTaskRepo also holds a tasks-index.sqlite connection; collect into the pre-chain array and register uniformly after services are built
        // (factories run during registration-chain evaluation, when the services constant is not yet initialized and cannot be referenced directly)
        sqliteReposToClose.push(offPeakTaskRepo);
        const offPeakTaskService = new OffPeakTaskService({
          prepareProjectExecution,
          repo: offPeakTaskRepo,
          client: createOffPeakServerClient({
            resolveOrigin: originResolver.resolveOrigin,
            resolveCredentials,
            logger: offPeakLogger,
            resolveClientLanguage: options?.resolveClientLanguage,
          }),
          resolveCodingPlanSupport: () =>
            resolveOffPeakCodingPlanSupport(offPeakCredentialResolverDeps),
          resolveTelemetryProviderName: async () =>
            resolveSafeTelemetryHostname(await originResolver.resolveOrigin()),
          resolveModelSelection: async (input) => {
            await providerRuntime.start();
            const support = await resolveOffPeakCodingPlanSupport(offPeakCredentialResolverDeps);
            const providerId = support.supported
              ? OFF_PEAK_PROVIDER_IDS[support.providerFamily]
              : undefined;
            const provider = providerId
              ? providerRuntime.registryService
                  .getView()
                  .providers.find((candidate) => candidate.providerId === providerId)
              : undefined;
            const modelId = input.modelId ?? provider?.models[0]?.modelId;
            if (!provider || !modelId) {
              return {
                ok: false as const,
                validation: {
                  ok: false as const,
                  code: "provider-not-found" as const,
                  providerId: OFF_PEAK_PROVIDER_IDS.zai,
                },
              };
            }
            // Old rows have no Provider identity; only the Account Family already decided by the current account credential chain can be reused,
            // never guess between Z.ai and BigModel by Registry/JSON order.
            const selection = {
              providerId: provider.providerId,
              modelId,
              ...(input.reasoningLevel
                ? { options: { reasoningLevel: input.reasoningLevel } }
                : {}),
            };
            const validation = providerRuntime.registryService.validateSelection(selection);
            return validation.ok
              ? { ok: true as const, selection }
              : { ok: false as const, validation };
          },
          logger: offPeakLogger,
          requestSchedulerWake: options?.onOffPeakSchedulerWakeRequested,
          stopRunningTask: async (params) => {
            await sparkTaskService.stopGeneration({
              taskId: params.conversationId,
              workspacePath: params.workspacePath,
              ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
            });
          },
          onDispose: () => {
            void originResolver.close().catch(() => undefined);
          },
        });
        offPeakTaskService.startSync();
        // Write back the forward reference for sparkAgentService's offPeak/create and offPeak/list protocol handlers.
        offPeakTaskServiceForAgent = offPeakTaskService;
        return offPeakTaskService;
      })(),
    )
    .register(
      IHighspeedCardService,
      (() => {
        const origin = resolveRuntimeSparkEndpointOrigin(process.env);
        const rawMockScenario = process.env.SPARK_HIGHSPEED_MOCK_SCENARIO;
        const mockScenarios = new Set<HighspeedMockScenario>([
          "hit-fast",
          "miss",
          "hit-after-timeout",
          "hit-invalid-model",
          "hit-queue-edit",
          "existing-foreign-task-card",
          "expired-card",
        ]);
        const mockScenario = mockScenarios.has(rawMockScenario as HighspeedMockScenario)
          ? (rawMockScenario as HighspeedMockScenario)
          : null;
        const ownerKeyForUser = (userId: string) =>
          `v1:${createHash("sha256").update(userId).digest("hex")}`;
        const resolveHealthyIdentity = async () => {
          const identity = await oauthCredentialRepo.loadIdentityMaterial();
          return identity
            ? {
                ownerKey: ownerKeyForUser(identity.zcodeUserId),
                sessionScope: JSON.stringify(identity),
                zcodeJwt: identity.zcodeJwtToken,
              }
            : null;
        };
        const transport = mockScenario
          ? createHighspeedMockTransport({ scenario: mockScenario })
          : createHighspeedHttpTransport({
              drawUrl: `${origin}/api/v1/highspeed/draw`,
              healthyBaseUrl: `${origin}/api/v1/highspeed/`,
              logger: createServiceLogger("highspeed"),
              drawHeaders: async () => {
                const credentials = await resolveOffPeakCredentials(offPeakCredentialResolverDeps, {
                  allowMockCredentials: false,
                });
                return buildHighspeedCodingPlanAuthHeaders({
                  zcodeJwt: credentials.jwt,
                  codingPlanAuthorization: credentials.codingPlanAuthorization,
                  targetType:
                    credentials.organizationId && credentials.projectId ? "TEAM" : "PERSONAL",
                  ...(credentials.organizationId
                    ? { organizationId: credentials.organizationId }
                    : {}),
                  ...(credentials.projectId ? { projectId: credentials.projectId } : {}),
                });
              },
              healthyHeaders: async () => {
                throw new Error("highspeed healthy requires captured identity");
              },
            });
        return new HighspeedCardService({
          transport,
          resolveHealthyIdentity,
          // A plain mock only verifies the draw UI and does not depend on the hidden execution Provider; out-of-catalog models and queue-edit scenarios
          // must go through the real Highspeed execution Selection to cover creation-time fallback and queue model isolation.
          inferenceMode:
            mockScenario &&
            mockScenario !== "hit-invalid-model" &&
            mockScenario !== "hit-queue-edit"
              ? "session-default"
              : "highspeed",
          // Rule 11: draw is only open to Coding Plan users; mock scenarios are allowed through for local verification.
          resolveCodingPlanSupported: mockScenario
            ? async () => true
            : async () =>
                isVendorEndpointsAllowed(process.env) &&
                (await resolveOffPeakCodingPlanSupport(offPeakCredentialResolverDeps)).supported,
          // Rule 14: the session model must belong to the model catalog of the selected Coding Plan Provider (Built-in Provider
          // Config projection) before a new draw is started; mock scenarios are allowed through for local verification.
          resolveModelCovered: mockScenario
            ? async () => true
            : async (providerId, modelId) => {
                const view = await providerRuntime.modelSelection.getView();
                const provider = view.providers.find((item) => item.providerId === providerId);
                return provider?.models.some((model) => model.modelId === modelId) ?? false;
              },
          // Accelerated inference and draw go through the same highspeed gateway and the same Coding Plan dual-JWT contract: they must carry
          // spark JWT + Coding Plan business JWT + Team identity headers. Previously only the spark JWT + card ID were sent, and the gateway
          // could not validate Coding Plan entitlement, returning 401 auth_failed. Reuse the same selected-connection
          // resolution as the draw headers, avoiding punching a ZAI-identity card to the BigModel acceleration Provider.
          resolveInferenceAuth: async () => {
            const credentials = await resolveOffPeakCredentials(offPeakCredentialResolverDeps, {
              allowMockCredentials: false,
            });
            return {
              zcodeJwt: credentials.jwt,
              family: credentials.providerFamily,
              accountScope: credentials.accountScope,
              ...(credentials.zcodeUserId
                ? { ownerKey: ownerKeyForUser(credentials.zcodeUserId) }
                : {}),
              codingPlanAuthorization: credentials.codingPlanAuthorization,
              targetType: credentials.organizationId && credentials.projectId ? "TEAM" : "PERSONAL",
              ...(credentials.organizationId ? { organizationId: credentials.organizationId } : {}),
              ...(credentials.projectId ? { projectId: credentials.projectId } : {}),
            };
          },
        });
      })(),
    )
    .register(ISkillsService, skillsService)
    .register(ISkillSyncService, createSkillSyncService())
    .register(IMcpSyncService, mcpSyncService)
    .register(
      IGenUiService,
      createGenUiService({ registerSandbox: options?.registerPluginSandbox }),
    )
    .register(IPluginUiBridgeService, pluginUiBridgeService)
    .register(IPluginUiSamplingService, pluginUiSamplingService)
    .register(IPluginUiAppToolsService, pluginUiAppToolsService)
    // Merging the MCP/Plugin Management service assembly accidentally deleted the plugin-sync registration,
    // while RemoteServiceAccess still requests that channel, causing local candidate enumeration to time out and remote sync to never start.
    .register(IPluginSyncService, pluginSyncService)
    // Data sync: the user-config sync channel shared by subagents / commands / hooks; both local and remote Hosts register here.
    .register(IUserConfigSyncService, createUserConfigSyncService())
    .register(IPluginsService, createPluginsService({ isDesktopRuntime: true }))
    // Settings-page plugin-management thin service: the only host-side consumption point of the plugins/* legacy protocol verbs.
    .register(
      IPluginManagementService,
      createPluginManagementService({
        sparkAgentService,
        reportTelemetryEvent: options?.reportPluginTelemetryEvent,
        onMutationSucceeded: options?.onPluginManagementMutated,
      }),
    )
    .register(ISubagentsService, subagentsService)
    .register(ICommandsService, createCommandsService({ isDesktopRuntime: true }))
    .register(
      IHooksService,
      createHooksService({
        grantWorkspaceHookTrust: (params) => sparkAgentService.grantWorkspaceHookTrust(params),
      }),
    )
    .register(IMemoryService, createMemoryService())
    .register(IOutputStyleService, createOutputStyleService())
    .register(ISettingsSyncService, createSettingsSyncService({ settingService }))
    .register(
      IFeedbackService,
      createFeedbackService({
        ...options?.feedback,
        apiClient,
        credentialService,
        oauthService,
      }),
    )
    .register(IPromptAttachmentTransferService, createLocalPromptAttachmentTransferService());

  // Even with the initial config off, the lifecycle disposer must be registered: the terminal fence must take effect before any delayed setting/acquire
  // recovery; "no Helper yet" must not be misread as "no lifecycle owner needed". On dispose, stop hosts serially.
  registerManagedCuaHelperHostForDispose(services, {
    stop: async () => {
      await defaultCuaProductHelperLifecycle.dispose();
    },
  });
  registerHostApiNetworkTransportForDispose(services, hostApiNetworkTransport);
  // Schedule warmup only after the disposer is registered. If createLocalServices throws midway, it must not leave a high-privilege Helper that nobody holds
  // and that would only be created after the current call stack ends; if dispose happens right after return, the terminal fence takes effect before acquire.
  // Helper lazy start: no warmup. The Helper is launched by the SDK's first CUA call (spawn env injects the
  // stable socket) or by the user's explicit authorization flow (restartHelper). Zero resident Helpers at startup.

  accountRequestAuthServices.set(services, accountRequestAuthService);
  offPeakRequestAuthBuilders.set(services, buildOffPeakRequestAuthForTicket);
  const pluginUserOptionsReader = getInProcessPluginUserOptionsReader(sparkAgentService);
  if (pluginUserOptionsReader) pluginUserOptionsReaders.set(services, pluginUserOptionsReader);

  providerRuntimes.set(services, providerRuntime);
  providerProvisioningSources.set(services, providerProvisioningSource);
  providerProvisioningTriggerDisposers.set(services, providerProvisioningDisposers);
  // The organization state of desktop-attached-remote lives in the remote Host's store and is archived by the remote's own scanner; the local machine does not scan it.
  if (!isDesktopAttachedRemote) {
    const stopSettingsRescan = settingService.onDidUpdate((event) => {
      if (shouldRescanTaskAutoArchive(event.keys)) {
        void taskAutoArchiveScheduler.scan().catch(() => {});
      }
    });
    taskAutoArchiveScheduler.start();
    taskAutoArchiveDisposers.set(services, () => {
      stopSettingsRescan();
      taskAutoArchiveScheduler.dispose();
    });
  }
  services
    .register(IProviderSettingsService, providerRuntime.providerSettings)
    .register(IModelSelectionService, providerRuntime.modelSelection);
  if (isDesktopAttachedRemote || options.providerProvisioningTargetEnabled === true) {
    services.register(
      IProviderProvisioningTargetService,
      createProviderProvisioningTarget({
        providerRuntime,
        personalRepository: providerConfigRuntime.personalRepository,
        accountProviderSource: accountProviderConfigSource,
        credentialService,
        settingService,
        personalConfigFilePath: join(resolveAppConfigDir(), PERSONAL_PROVIDER_CONFIG_FILE_NAME),
        stateFilePath: join(resolveAppConfigDir(), "runtime", "provider", "provisioning.json"),
        listProvisioningCredentialKeys: () =>
          listProviderProvisioningCredentialKeys(getCredentialsFilePath()),
      }),
    );
  }
  const log = createServiceLogger("provider-runtime");
  void providerRuntime.start().then(
    () => {
      const snapshot = providerRuntime.registryService.getSnapshot()!;
      log.info("The Provider Registry is ready", {
        configRevision: snapshot.sourceRevisions.config,
        providerCount: snapshot.registry.providers.length,
      });
    },
    (error: unknown) => {
      log.error("Failed to initialize the provider config facts", error);
    },
  );

  // See the comment at the sharedSqliteRepos declaration: register all tasks-index sqlite handles, and the dispose chain closes them uniformly.
  sqliteReposToClose.push(taskIndexRepo);
  sharedSqliteRepos.set(services, sqliteReposToClose);
  return services;
}

export function createTelemetryUserIdLoader(
  credentialService: Pick<ICredentialService, "load">,
): () => Promise<string> {
  const log = createServiceLogger("telemetry-user-id");
  return async () => {
    try {
      const activeProvider = (await credentialService.load("oauth:active_provider"))?.trim() ?? "";
      if (!activeProvider) {
        return "";
      }

      const rawUserInfo = await credentialService.load(`oauth:${activeProvider}:user_info`);
      return readTelemetryOAuthUserId(rawUserInfo);
    } catch (error) {
      if (!isCredentialDecryptError(error)) {
        throw error;
      }

      // Bugfix: telemetry is only a read-only userId reporting entry and must not get ahead of the host OAuthService
      // doing a half cleanup of corrupted credentials; otherwise the logout wrap-up of the derived model provider key is missed.
      log.warn(undefined, "skip telemetry user id: OAuth credential decrypt failed", error);
      return "";
    }
  };
}

/** Only return the current Spark JWT for the same-event account; no caching, no modification of login credentials. */
export function createTelemetryAuthorizationLoader(
  credentialService: Pick<ICredentialService, "load">,
): (userId: string) => Promise<string | null> {
  return async (userId) => {
    if (!userId) return null;
    try {
      const provider = (await credentialService.load("oauth:active_provider"))?.trim();
      // The China region also holds the Spark main JWT; the old two-channel whitelist must not block remote control and reporting.
      if (!provider || !isBuiltinOAuthProvider(provider)) return null;
      const readUserId = async () =>
        readTelemetryOAuthUserId(await credentialService.load(`oauth:${provider}:user_info`));
      if ((await readUserId()) !== userId) return null;
      const jwt = await credentialService.load("sparkjwttoken");
      // Logout/account-switch may happen during the async read; never attach a token of the old identity to another account's events.
      if (
        (await credentialService.load("oauth:active_provider"))?.trim() !== provider ||
        (await readUserId()) !== userId
      )
        return null;
      return toBearerAuthorization(jwt);
    } catch {
      return null;
    }
  };
}

export function createTelemetryMarketingParamsLoader(
  credentialService: ICredentialService,
): () => Promise<import("@spark/shared").OAuthLoginAttribution | null> {
  // Reason for restoration: always returning null would lose the saved channel attribution; the data warehouse should read the same fact as OAuth.
  const repo = new OAuthCredentialRepo(credentialService);
  return () => repo.loadLoginAttribution();
}

function readTelemetryOAuthUserId(rawUserInfo: string | null): string {
  if (!rawUserInfo) {
    return "";
  }

  try {
    const parsed = JSON.parse(rawUserInfo) as {
      id?: unknown;
      user_id?: unknown;
    };
    const id = typeof parsed.id === "string" ? parsed.id : "";
    const userId = typeof parsed.user_id === "string" ? parsed.user_id : "";
    return id.trim() || userId.trim();
  } catch {
    return "";
  }
}

export function disposeServiceResources(services: ServiceCollection): void {
  const content = services.getOptional(ICloudContentService);
  if (content && hasDisposeAllAndWait(content)) void content.disposeAllAndWait().catch(() => {});
  (
    services.getOptional(IGenUiService) as (IGenUiService & { dispose?(): void }) | undefined
  )?.dispose?.();
  // Bugfix: before host-process exit there used to be no uniform traversal of local services for resource cleanup,
  // so services that spawn child processes, like terminal/task wrapper, could only wait for the host process itself to end, possibly leaving brief residue.
  // Here each service's local disposeAll hook is called centrally, turning "quit app = reclaim all managed resources" into a mechanical action.
  const disposableServices = [
    services.getOptional(ITerminalService),
    services.getOptional(ISparkTaskService),
    services.getOptional(ISparkAgentService),
    services.getOptional(ISparkSessionService),
    services.getOptional(IBotsService),
    services.getOptional(IFileWatcherService),
    services.getOptional(ISubagentsService),
    services.getOptional(IOffPeakTaskService),
  ].filter((service) => service !== undefined);

  for (const service of disposableServices) {
    if (hasDisposeAll(service)) {
      service.disposeAll();
    }
  }

  // Synchronous best-effort: terminate the managed Computer Use Helper (no await, to avoid blocking the synchronous dispose path).
  const managedCuaHelperHost = managedCuaHelperHosts.get(services);
  if (managedCuaHelperHost) {
    void managedCuaHelperHost.stop().catch(() => {});
  }
  // Close the shared tasks-index sqlite handles (on Windows a dangling handle makes later directory cleanup hit EBUSY)
  for (const repo of sharedSqliteRepos.get(services) ?? []) repo.close();
  sharedSqliteRepos.delete(services);
  providerRuntimes.get(services)?.dispose();
  for (const dispose of providerProvisioningTriggerDisposers.get(services) ?? []) dispose();
  providerProvisioningTriggerDisposers.delete(services);
  providerProvisioningSources.delete(services);
  taskAutoArchiveDisposers.get(services)?.();
  taskAutoArchiveDisposers.delete(services);
  managedHostApiNetworkTransports.get(services)?.dispose();
}

export async function disposeServiceResourcesAndWait(services: ServiceCollection): Promise<void> {
  (
    services.getOptional(IGenUiService) as (IGenUiService & { dispose?(): void }) | undefined
  )?.dispose?.();
  // On app shutdown the host needs to wait for the agent process tree to finish graceful + force cleanup.
  // The old synchronous dispose dropped the force-kill timer when the host exited, leaving zcode-cli/app-server as orphan processes.
  // The CLI's EOF grace must not be consumed by cloud content or terminal cleanup; close Agent admission first and finish process reclamation.
  const disposableServices = [
    services.getOptional(ISparkAgentService),
    services.getOptional(ICloudContentService),
    services.getOptional(ITerminalService),
    services.getOptional(ISparkTaskService),
    services.getOptional(ISparkSessionService),
    services.getOptional(IBotsService),
    services.getOptional(IFileWatcherService),
    services.getOptional(ISubagentsService),
    services.getOptional(IOffPeakTaskService),
  ].filter((service) => service !== undefined);

  for (const service of disposableServices) {
    if (hasDisposeAllAndWait(service)) {
      await service.disposeAllAndWait();
    } else if (hasDisposeAll(service)) {
      service.disposeAll();
    }
  }

  // Wait for the managed Computer Use Helper to terminate (best-effort): the Helper is a long-lived high-privilege process, and service-release semantics must explicitly
  // wrap it up, not relying only on the launcher-pid watchdog / process-exit fallback.
  const managedCuaHelperHost = managedCuaHelperHosts.get(services);
  if (managedCuaHelperHost) {
    await managedCuaHelperHost.stop().catch(() => {});
  }
  // Close the shared tasks-index sqlite handles (same as disposeServiceResources; the async wrap-up path must also release them)
  for (const repo of sharedSqliteRepos.get(services) ?? []) repo.close();
  sharedSqliteRepos.delete(services);
  providerRuntimes.get(services)?.dispose();
  for (const dispose of providerProvisioningTriggerDisposers.get(services) ?? []) dispose();
  providerProvisioningTriggerDisposers.delete(services);
  providerProvisioningSources.delete(services);
  taskAutoArchiveDisposers.get(services)?.();
  taskAutoArchiveDisposers.delete(services);
  await managedHostApiNetworkTransports
    .get(services)
    ?.disposeAndWait()
    .catch(() => {});
}

/** All app entries wait before opening RPC / the scheduler; on failure no business writer is started. */
export async function migrateApplicationStorage(
  settings?: Pick<AppSettings, "lastWorkspaceSession" | "recentProjects">,
  hostId?: string,
): Promise<{ backupSkipped: boolean }> {
  const automations = new AutomationRepo();
  const offPeak = new OffPeakTaskRepo();
  const tasks = new TaskIndexRepo(settings, hostId);
  try {
    await automations.ensureReady();
    await offPeak.ensureReady();
    await tasks.ensureReady();
    return {
      backupSkipped:
        tasks.migrationBackupSkipped ||
        automations.migrationBackupSkipped ||
        offPeak.migrationBackupSkipped,
    };
  } finally {
    tasks.close();
    offPeak.close();
    automations.close();
  }
}

export {
  bindRemoteProjectIdentities,
  createRemoteIdentityRegistrationCache,
} from "#src/project/index.js";

export { startupStorage } from "#src/startup-storage/index.js";

/** The standalone Server shares the migration barrier and identity assembly; the entry must not open remote project RPC as local owner. */
export async function createServerHostServices(options: {
  topicResourceRelayChannel?: NonNullable<
    Parameters<typeof createLocalServices>[0]
  >["topicResourceRelayChannel"];
  sourceServerId: string;
  zcodeBuiltinProviderConfigFilePath: string;
  providerProvisioningTargetEnabled?: boolean;
  credentialCipherProvider?: CredentialCipher;
}) {
  // A headless environment cannot wait until first login or Provisioning to discover missing system libraries.
  const credentialCipherProvider =
    options.credentialCipherProvider ??
    (await createServerCredentialCipher({ filePath: getCredentialsFilePath() }));
  const projectStorageHostId = remoteHostIdFromWorkspaceIdentity(
    buildServerRemoteWorkspaceIdentity({ serverId: options.sourceServerId, workspacePath: "/" }),
  );
  if (!projectStorageHostId) throw new Error("Invalid Source Server storage identity");
  // Bug cause: billing/balance treated X-Device-Mid as required, while a standalone Server host has no Desktop main writing device identity,
  // and buildSparkSourceHeaders() only reads, never generates. The original fix only covered the old stdio entry; the Core of SSH/WSL/Docker and
  // the Lite HTTP entry share this assembly but had no guarantee, so the first Start Plan entitlement query returned 400 and the Start model was judged unavailable.
  // Wrap up in this assembly: all standalone Server entries get their own deviceMid before creating services; on failure only warn, do not block startup, do not forge an ID.
  await ensureTelemetryDeviceMid().catch((error: unknown) => {
    createServiceLogger("server-host").warn(
      undefined,
      "deviceMid failed to initialize, Spark endpoint requests will go without X-Device-Mid:",
      error instanceof Error ? error.message : String(error),
    );
  });
  await migrateApplicationStorage(await createSettingService().get(), projectStorageHostId);
  const workspaceAliasRepo = new SourceServerWorkspaceAliasRepo();
  const workspaceIdentityMapper = new SourceServerWorkspaceIdentityMapper();
  const sourceServerWorkspaceService = createSourceServerWorkspaceService(workspaceAliasRepo, {
    defaultWorkspaceIdentity: (workspacePath) =>
      buildServerRemoteWorkspaceIdentity({ serverId: options.sourceServerId, workspacePath }),
    onResolved: ({ workspacePath, canonicalWorkspaceKey }) => {
      workspaceIdentityMapper.register({
        stableIdentity: buildServerRemoteWorkspaceIdentity({
          serverId: options.sourceServerId,
          workspacePath,
        }),
        canonicalIdentity: canonicalWorkspaceKey,
      });
    },
  });
  const migrationFailedPathCount = await workspaceAliasRepo.getFailedPathCount();
  const services = createLocalServices({
    credentialCipherProvider,
    zcodeBuiltinProviderConfigFilePath: options.zcodeBuiltinProviderConfigFilePath,
    providerProvisioningTargetEnabled: options.providerProvisioningTargetEnabled,
    serviceAuthorityMode: "standalone-server",
    topicResourceRelayChannel: options.topicResourceRelayChannel,
    projectStorageHostId,
    sourceServerWorkspaceService,
  });
  return { services, workspaceIdentityMapper, migrationFailedPathCount };
}

export { scopeConversationShareServiceForAttachment } from "./conversation-share/conversationShareConnectionScope.js";
export { localRuntimeNetworkCapture } from "./spark-agent/localRuntimeNetworkCapture.js";

/** Only send down printable-ASCII UI language; when missing, do not write the key and let the Agent fall back to its own Intl. */
function buildAgentClientLanguageEnv(locale: string | undefined): Record<string, string> {
  const value = locale?.trim();
  return value && /^[\x20-\x7e]+$/.test(value) ? { [SPARK_CLIENT_LANGUAGE_ENV]: value } : {};
}
