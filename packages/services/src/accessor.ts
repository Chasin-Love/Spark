import type { IRemoteProjectService } from "#src/remote-projects/contract.js";
import type { ITaskGroupService } from "#src/task-groups/contract.js";
import type { WindowProjectDirectoryServices } from "#src/window-project-directory/contract.js";
import type { IProjectService } from "#src/project/contract.js";
import type { IManagedWorktreeService } from "#src/managed-worktree-tasks/contract.js";
import type { IGenUiService } from "./gen-ui/contract.js";
import { IOffPeakTaskService } from "./session/offPeakTask.js";
import type { IHighspeedCardService } from "./highspeed/highspeedCard.js";
import type { IPluginUiBridgeService } from "./plugin-ui-bridge/contract.js";
import type { IPluginUiSamplingService } from "./plugin-ui-bridge/samplingContract.js";
import type { IPluginUiAppToolsService } from "./plugin-ui-bridge/appToolsContract.js";
import type { IFileService } from "./file/file.js";
import type { IMediaPreviewService } from "./media-preview/mediaPreview.js";
import type { ICloudContentService } from "#src/cloud-content/cloudContent.js";
import type { IMarketingTouchService } from "#src/marketing-touch/marketingTouch.js";
import type { IGitService } from "./git/git.js";
import type { IGitCheckpointService } from "./git/gitCheckpoint.js";
import type { ISystemService } from "./system/system.js";
import type { ITerminalService } from "./terminal/terminal.js";
import type { ISettingService } from "./setting/setting.js";
import type { ICredentialService } from "./credential/credential.js";
import type { IBroadcastService } from "./broadcast/broadcast.js";
import type { ISparkTaskService } from "./session/sparkTaskService.js";
import type { ISparkAgentService } from "./spark-agent/sparkAgent.js";
import type { ISparkSessionService } from "./spark-session/sparkSession.js";
import type { ICuaPermissionService } from "./cua-permission-broker/cuaPermissionService.js";
import type { IBotsService } from "./bots/bots.js";
import type { IFileWatcherService } from "./fileWatcher/fileWatcher.js";
import type { IOAuthService } from "./oauth/oauth.js";
import type {
  IModelSelectionService,
  IProviderSettingsService,
} from "./model-provider/providerFacadeServices.js";
import type { IUsageStatsService } from "./usage-stats/usageStats.js";
import type { ICodingPlanSubscriptionService } from "./coding-plan-subscription/codingPlanSubscription.js";
import type { IClientConfigService } from "./client-config/clientConfig.js";
import type { IClientScenesService } from "./client-scenes/clientScenes.js";
import type { ISkillsService } from "./skills/skills.js";
import type { ISkillSyncService } from "./skill-sync/skillSync.js";
import type { IDeviceSyncStateService, IUserConfigSyncService } from "./data-sync/index.js";
import type { IProviderProvisioningStatusService } from "./provider-provisioning-status/index.js";
import type {
  IExtensionGrantsService,
  IExtensionsService,
  IExtensionViewsService,
} from "./extensions/index.js";
import type { IVoiceInputService } from "./voice-input/index.js";
import type { IMcpSyncService } from "./mcp-sync/mcpSync.js";
import type { IPluginSyncService } from "./plugin-sync/pluginSync.js";
import type { IPluginsService } from "./plugins/plugins.js";
import type { IPluginManagementService } from "./plugins/pluginManagement.js";
import type { ISubagentsService } from "./subagents/subagents.js";
import type { ICommandsService } from "./commands/commands.js";
import type { IHooksService } from "./hooks/hooks.js";
import type { IMemoryService } from "./memory/memory.js";
import type { IOutputStyleService } from "./output-style/outputStyle.js";
import type { ISettingsSyncService } from "./settings-sync/settingsSync.js";
import type { IFeedbackService } from "./feedback/feedback.js";
import type { IPromptAttachmentTransferService } from "./prompt-attachment-transfer/promptAttachmentTransfer.js";
import type { IWindowControllerService } from "./window-controller/windowController.js";
import type { ISourceServerWorkspaceService } from "./source-server-workspace/sourceServerWorkspace.js";
import type { ISourceServerManagementService } from "./source-server-management/sourceServerManagement.js";
import type { IOnboardingRecordService } from "./onboarding/onboardingRecord.js";
import type { IConversationShareService } from "./conversation-share/conversationShare.js";

/** Unified service interface consumed by the UI layer */
export interface IServiceAccessor {
  readonly taskGroupService?: ITaskGroupService;
  readonly projectService?: IProjectService;
  /** Managed worktree management; only the local desktop Host provides it, absent on phones and old Hosts. */
  readonly managedWorktreeService?: IManagedWorktreeService;
  readonly remoteProjectService?: IRemoteProjectService;
  readonly windowProjectDirectory?: WindowProjectDirectoryServices;
  readonly fileService: IFileService;
  readonly mediaPreviewService?: IMediaPreviewService;
  readonly cloudContentService?: ICloudContentService;
  readonly marketingTouchService?: IMarketingTouchService;
  readonly gitService: IGitService;
  readonly gitCheckpointService: IGitCheckpointService;
  readonly systemService: ISystemService;
  readonly terminalService: ITerminalService;
  readonly settingService: ISettingService;
  /** Onboarding completion record (persisted locally); old test doubles / unsupported hosts may not provide it. */
  readonly onboardingRecordService?: IOnboardingRecordService;
  readonly credentialService: ICredentialService;
  readonly broadcastService: IBroadcastService;
  readonly sparkTaskService: ISparkTaskService;
  /** Window Host aggregated surface; old server wire or test doubles may not provide it for now. */
  readonly windowControllerService?: IWindowControllerService;
  readonly sparkAgentService: ISparkAgentService;
  readonly sparkSessionService: ISparkSessionService;
  // CUA is an opt-in beta feature: provided by the local macOS host, absent on remote and other hosts. Optional to avoid a chain of required fields.
  readonly cuaPermissionService?: ICuaPermissionService;
  readonly conversationShareService: IConversationShareService;
  readonly botsService: IBotsService;
  readonly fileWatcherService: IFileWatcherService;
  readonly oauthService: IOAuthService;
  /** Provider config and settings view of the current Environment. */
  readonly providerSettingsService: IProviderSettingsService;
  /** The single model-selection View published by the current Environment Registry. */
  readonly modelSelectionService: IModelSelectionService;
  /** Source Server side workspace identity resolution; the local Host also registers one to keep the contract consistent. */
  readonly sourceServerWorkspaceService: ISourceServerWorkspaceService;
  /** Only the desktop window Host's base attachment registers this; remote / Web do not provide it. */
  readonly sourceServerManagementService?: ISourceServerManagementService;
  /** Only the desktop local Host registers this: device sync status of the data-sync page. */
  readonly deviceSyncStateService?: IDeviceSyncStateService;
  /** Only the desktop local Host registers this: Provisioning lane status and retry for the data-sync page's model providers. */
  readonly providerProvisioningStatusService?: IProviderProvisioningStatusService;
  /** Only the desktop local Host registers this: extensions (docs/plugins/extension-host.md). Web / phone / remote do not provide it. */
  readonly extensionsService?: IExtensionsService;
  /** Only the desktop local Host registers this: extension views (same switch as extensionsService). Web / phone / remote do not provide it. */
  readonly extensionViewsService?: IExtensionViewsService;
  /** Only the desktop local Host registers this: extension authorization (same switch as extensionsService, §17.7). Web / phone / remote do not provide it. */
  readonly extensionGrantsService?: IExtensionGrantsService;
  /** Voice input; only exists when a desktop base connection is present */
  readonly voiceInputService?: IVoiceInputService;
  readonly usageStatsService: IUsageStatsService;
  readonly codingPlanSubscriptionService: ICodingPlanSubscriptionService;
  readonly clientConfigService: IClientConfigService;
  readonly clientScenesService: IClientScenesService;
  /** Off-peak task management (independent service surface). */
  readonly offPeakTaskService: IOffPeakTaskService;
  readonly highspeedCardService: IHighspeedCardService;
  readonly skillsService: ISkillsService;
  readonly skillSyncService: ISkillSyncService;
  readonly mcpSyncService: IMcpSyncService;
  /** Plugin UI bridge; web or old hosts may not provide it, and the UI falls back to plain MCP cards accordingly. */
  readonly genUiService?: IGenUiService;
  readonly pluginUiBridgeService?: IPluginUiBridgeService;
  /** Page sampling; only open for desktop local tasks. */
  readonly pluginUiSamplingService?: IPluginUiSamplingService;
  /** App-Provided Tools; only exists for a desktop local agent. */
  readonly pluginUiAppToolsService?: IPluginUiAppToolsService;
  readonly pluginSyncService: IPluginSyncService;
  /** Data sync: the user-config sync channel shared by subagents / commands / hooks (distinguished by category). */
  readonly userConfigSyncService: IUserConfigSyncService;
  readonly pluginsService: IPluginsService;
  /** Settings-page plugin management (the UI no longer touches sparkAgentService's plugins/* surface directly) */
  readonly pluginManagementService: IPluginManagementService;
  readonly subagentsService: ISubagentsService;
  readonly commandsService: ICommandsService;
  readonly hooksService: IHooksService;
  readonly memoryService: IMemoryService;
  readonly outputStyleService: IOutputStyleService;
  readonly settingsSyncService: ISettingsSyncService;
  readonly feedbackService: IFeedbackService;
  readonly promptAttachmentTransferService: IPromptAttachmentTransferService;
}
