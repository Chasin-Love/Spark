/**
 * Hooks barrel export
 *
 * Hooks for all services and platform operations are exported from here.
 * Components should access services through hooks, and no longer use services.* or window.zcode.* directly.
 */

// Service context
export { ServiceProvider, useServices } from "./useServices.js";
export { useBaseWorkspaceServices, useWorkspaceServices } from "./useWorkspaceServices.js";

// Platform operation context
export {
  PlatformProvider,
  usePlatform,
  useSelectDirectory,
  useConnectRemote,
} from "./usePlatform.js";

// File service
export { useReaddir } from "./useFileService.js";

// File watch service
export { useWatchedReaddir } from "./useFileWatcherService.js";

// System service
export { useSystemInfo, useIntranetProbe } from "./useSystemService.js";
export { useWorkspaceHomePath } from "./useWorkspaceHomePath.js";

// Terminal service
export { useTerminal } from "./useTerminalService.js";

// Settings service
export { useSettings, useRecentProjects } from "./useSettingService.js";
export { useSkills } from "./useSkills.js";
export { usePlugins } from "./usePlugins.js";

// Onboarding completion record service (persisted locally, uploaded to the server later)
export { useOnboardingRecordService } from "./useOnboardingRecordService.js";

// Generic confirmation dialog
export { useConfirmDialog } from "./useConfirmDialog.js";
export { useAlertDialog } from "./useAlertDialog.js";

// Credentials service
export { useCredentials, useAuthToken } from "./useCredentials.js";
export { useSparkAgentService } from "./useSparkAgentService.js";

// Git pane
export { useGitAutoRefresh } from "./useGitAutoRefresh.js";
export { useGitRepository } from "./useGitRepository.js";
export { useGitActions } from "./useGitActions.js";
// workspace provider config path
export { useWorkspaceProviderConfigFile } from "./useWorkspaceProviderConfigFile.js";
export { useTaskNativeSessionLogFile } from "./useTaskNativeSessionLogFile.js";
export { useTaskSessionFilePath } from "./useTaskSessionFilePath.js";
export { useUsageStats } from "./useUsageStats.js";
