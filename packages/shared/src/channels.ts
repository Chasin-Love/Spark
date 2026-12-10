import type { WebRemoteControlAuthStateChange } from "./web-remote-control.js";
/* eslint-disable max-lines -- communication channels and the request-response mapping must be defined centrally, to avoid cross-process channel strings being scattered.*/
import type {
  ResourceUsageSnapshot,
  LoadCliMcpFromUserDirectoryRequest,
  LoadCliMcpFromUserDirectoryResult,
  MigrateLegacyCommonMcpRequest,
  MigrateLegacyCommonMcpResult,
  SaveCliMcpToUserDirectoryRequest,
} from "./index.js";
import type { OAuthStateRegistration } from "./oauth.js";
import type {
  WebRemoteControlContext,
  WebRemoteControlReconnectWorkspaceRequest,
  WebRemoteControlReconnectWorkspaceResult,
  WebRemoteControlStartOperationResult,
  WebRemoteControlStatus,
  WebRemoteControlWorkspaceTarget,
} from "./web-remote-control.js";
import type {
  WebRemoteControlRendererActionRequest,
  WebRemoteControlRendererActionResult,
} from "#src/web-remote-relay/index.js";
import type { AppSettings, Locale } from "./protocol.js";
import type { StorageCleanRequest, StorageCleanResult, StorageUsageSnapshot } from "./storage.js";
import type {
  ArmsCustomEventPayload,
  ConfigureFinalArmsCustomEventE2ERequest,
  FinalArmsCustomEventE2EEntry,
  RendererTelemetryEventPayload,
  TelemetryRendererContext,
} from "./telemetry.js";
import type {
  RendererActionTraceBatchV1,
  RendererActionTraceConfigV1,
} from "./rendererActionTrace.js";
import type { RendererHeapSample } from "./validation.js";
import type {
  ExtensionNotificationClick,
  ExtensionNotificationPayload,
  NotificationsShowResult,
} from "#src/extension-host/notifications.js";
import type {
  CancelPendingRemoteConnectionRequest,
  BindRemoteWorkspaceSessionContextRequest,
  BrowserViewScreenshotSurfacePreparePayload,
  BrowserViewScreenshotSurfaceReadyPayload,
  BrowserViewScreenshotSurfaceReleasePayload,
  BrowserViewCloseTabNotification,
  BrowserViewCloseTabRequest,
  BrowserViewPromoteDraftTabsRequest,
  BrowserViewResidencyReportPayload,
  BrowserViewResidencyTransitionPayload,
  BrowserViewRestoredTabShell,
  BrowserViewRestoreTabsRequest,
  BrowserViewViewportChangedPayload,
  ConnectRemoteRequest,
  DesktopCommandId,
  DesktopTitleBarTheme,
  DockerContainerInfo,
  EmbeddedBrowserOpenUrlRequest,
  EmbeddedBrowserPermissionPromptEvent,
  EmbeddedBrowserPermissionResolveRequest,
  EmbeddedBrowserSitePermissionUpdateRequest,
  EmbeddedBrowserSitePermissionResetRequest,
  EmbeddedBrowserSitePermissionsSnapshot,
  EditorInfo,
  FileApplicationInfo,
  FileApplicationTarget,
  CreateTempTextAttachmentRequest,
  CreateTempTextAttachmentResult,
  MaterializeWorkflowArtifactFileRequest,
  MaterializeWorkflowArtifactFileResult,
  SaveFileRequest,
  SaveFileResult,
  PrintPageToPdfResult,
  MicrophoneAccessResetResult,
  MicrophoneAccessResult,
  MicrophoneSettingsTarget,
  CaptureBrowserGuestPageRequest,
  CaptureBrowserGuestPageResult,
  OpenInEditorOptions,
  PostUpdateReleaseNotesPayload,
  RemoteSessionClosedEvent,
  RemoteSessionReconnectedEvent,
  SSHConfigAliasOption,
  TaskNotificationPayload,
  WSLDistro,
  UpdateCheckResultPayload,
  UpdateStatePayload,
  DesktopZoomState,
  DesktopWindowChromeState,
  WindowControlsOverlayMetrics,
  WindowControlsOverlayReadyPayload,
} from "./platform.js";
import type { BrowserViewportSize } from "./browser-use/command-metadata.js";
import type {
  CuaAccessibilitySettingsResult,
  OpenCuaPermissionOnboardingOptions,
  PrepareCuaHelperPermissionDragResult,
} from "./cuaAccessibilitySettings.js";

// ============================================================================
// RPC service channels -- transported through ChannelServer/ChannelClient
// ============================================================================

/** RPC service channel name. Corresponds to ServiceDescriptor.channelName. */
export const ServiceChannels = {
  File: "file",
  MediaPreview: "media-preview",
  System: "system",
  Terminal: "terminal",
  /** Git service */
  Git: "git",
  /** Git checkpoint service */
  GitCheckpoint: "git-checkpoint",
  Setting: "setting",
  /** Credential management (migrated from main IPC to host RPC) */
  Credential: "credential",
  /** Computer Use Helper macOS permission service */
  CuaPermission: "cua-permission",
  /** producer-owned PiP session presentation client */
  CuaPipSession: "cua-pip-session",
  /** Cross-window broadcast */
  Broadcast: "broadcast",
  /** Spark task wrapper service */
  SparkTask: "forge-task",
  /** The window Host aggregates the workspace/task projection and list write routing */
  WindowController: "window-controller",
  /** Spark Protocol agent service */
  SparkAgent: "spark-agent",
  /** Spark session application service */
  SparkSession: "forge-session",
  Project: "project",
  /** Managed worktree task management (list, delete, starting point, fork into a new worktree), local desktop Host only. */
  ManagedWorktrees: "managed-worktrees",
  TaskGroups: "task-groups",
  RemoteProjects: "remote-projects",
  /** The window directory of the phone remote attachment; the original project still belongs to the workspace. */
  WindowProject: "window-project",
  WindowRemoteProjects: "window-remote-projects",
  WindowProjectChanges: "window-project-changes",
  /** Orchestration of the session share publish, preview and continuation API */
  ConversationShare: "conversation-share",
  /** File system watcher service */
  FileWatcher: "file-watcher",
  /** OAuth authentication service */
  OAuth: "oauth",
  /** The settings read/write Facade of the new Provider Config */
  ProviderSettings: "provider-settings",
  /** The model selection Facade of the new Provider Registry */
  ModelSelection: "model-selection",
  /** The internal Provider Provisioning target of a remote Environment */
  ProviderProvisioningTarget: "provider-provisioning-target",
  /** The Source Server side workspace identity resolution service */
  SourceServerWorkspace: "source-server-workspace",
  /** The desktop Host's Source Server directory and connection management service */
  SourceServerManagement: "source-server-management",
  /** The desktop Host's data sync device state (records the last sync result by sourceServerId, registered on this machine only) */
  DeviceSyncState: "device-sync-state",
  /** The desktop Host's data sync page model providers: read / retry the Provisioning lane of the Main coordinator (registered on this machine only) */
  ProviderProvisioningStatus: "provider-provisioning-status",
  /** The desktop Host's extension facade (docs/plugins/extension-host.md): contribution table, extension process state, commands, reload (registered on this machine only) */
  Extensions: "extensions",
  /** The desktop Host's extension view facade (docs/plugins/extension-host.md section 8): view instances, page requests and notifications, views.open (registered on this machine only) */
  ExtensionViews: "extension-views",
  /** The desktop Host's extension authorization facade (docs/plugins/extension-host.md section 17.7): grant, revoke, authorization state, enable confirmation, recent actions (registered on this machine only) */
  ExtensionGrants: "extension-grants",
  /** Local usage statistics service */
  UsageStats: "usage-stats",
  /** Coding Plan subscription purchase service */
  CodingPlanSubscription: "coding-plan-subscription",
  ClientConfig: "client-config",
  /** Spark client scenario configuration service */
  ClientScenes: "client-scenes",
  CloudContent: "cloud-content",
  MarketingTouch: "marketing-touch",
  /** The desktop Host's voice input: connects to forge-server ASR (docs/chat/composer-voice-input.md, this machine's base connection only) */
  VoiceInput: "voice-input",
  /** Skills management service */
  Skills: "skills",
  /** SSH remote skills sync service */
  SkillSync: "skill-sync",
  /** SSH remote MCP sync service */
  McpSync: "mcp-sync",
  /** SSH remote plugin sync service */
  PluginSync: "plugin-sync",
  /** Data sync: the user config sync channel shared by sub-agents, commands and hooks (distinguished by category, and not in the phone whitelist) */
  UserConfigSync: "user-config-sync",
  /** Plugin management service */
  Plugins: "plugins",
  /** Settings page plugin management service (the UI platform capability surface is converged, and no longer touches sparkAgentService directly) */
  PluginManagement: "plugin-management",
  /** Plugin UI sandbox bridge: the host reads ui:// resources and registers with main, and proxies tool calls initiated by the UI */
  PluginUiBridge: "plugin-ui-bridge",
  PluginUiSampling: "plugin-ui-sampling",
  PluginUiAppTools: "plugin-ui-app-tools",
  /** Subagents management service */
  Subagents: "subagents",
  /** Commands management service */
  Commands: "commands",
  /** Hooks management service */
  Hooks: "hooks",
  /** Memory management service */
  Memory: "memory",
  /** OutputStyle management service */
  OutputStyle: "output-style",
  /** First-launch settings sync service */
  SettingsSync: "settings-sync",
  /** Bots remote chat control service */
  Bots: "bots",
  /** User feedback ticket service */
  Feedback: "feedback",
  /** The pre-upload service of Composer attachments between host-local and the remote runtime */
  PromptAttachmentTransfer: "prompt-attachment-transfer",
  /** Idle-time task management service (independent of the automation service surface) */
  OffPeakTask: "off-peak-task",
  /** Highspeed boost card draw and share service */
  HighspeedCard: "highspeed-card",
  /** Onboarding completion record service (persisted locally, to be uploaded to the server later) */
  OnboardingRecord: "onboarding-record",
} as const;

export type ServiceChannelName = (typeof ServiceChannels)[keyof typeof ServiceChannels];

// ============================================================================
// Platform channels -- operations only the Desktop main process can handle (Electron IPC)
// ============================================================================

/** Electron IPC channel name. Used only between preload <-> main. */
export const PlatformChannels = {
  ExecutePreinstalledToolsCommand: "spark:preinstalled-tools:command",
  GetPreinstalledToolsState: "spark:preinstalled-tools:get-state",
  PreinstalledToolsState: "spark:preinstalled-tools:state",
  /** renderer -> main: release the plugin UI sandbox (close ports, remove the protocol handler, clear the partition) */
  PluginSandboxDispose: "forge:plugin-sandbox-dispose",
  PluginSandboxCopyImage: "forge:plugin-sandbox-copy-image",
  PluginSandboxExecutionActive: "forge:plugin-sandbox-execution-active",
  /** renderer -> main: consume once the user gesture token of the plugin UI sandbox guest */
  PluginSandboxConsumeUserGesture: "forge:plugin-sandbox-consume-user-gesture",
  /** renderer -> main: query its own webContents id, as the owner of the sandbox registration */
  PluginSandboxOwnerWebContentsId: "forge:plugin-sandbox-owner-web-contents-id",
  /** Open the system directory picker */
  SelectDirectory: "spark:select-directory",
  /** Open the system multi-directory picker */
  SelectDirectories: "spark:select-directories",
  /** Open the system file picker */
  SelectFile: "spark:select-file",
  /** Open the system multi-file picker */
  SelectFiles: "spark:select-files",
  /** Renderer -> Main: write a host ~/.spark temporary text attachment */
  CreateTempTextAttachment: "spark:create-temp-text-attachment",
  /** Renderer -> Main: write the bytes of one version of a dwf artifact into a local copy ('Open as file') */
  MaterializeWorkflowArtifactFile: "spark:materialize-workflow-artifact-file",
  /** Renderer -> Main: save a file through the native Save As dialog */
  SaveFile: "spark:save-file",
  /** Renderer -> Main: export the current page's print media layout to PDF with the Chromium print engine */
  PrintToPdf: "spark:print-to-pdf",
  /** Renderer -> Main: check and, as needed, request the system microphone permission */
  MicrophoneAccess: "spark:microphone-access",
  /** Renderer -> Main: on macOS reset this App's microphone authorization record and request again */
  ResetMicrophoneAccess: "spark:reset-microphone-access",
  /** Renderer -> Main: open the system microphone permission / sound input settings page */
  OpenMicrophoneSettings: "spark:open-microphone-settings",
  /** Renderer -> Main: capture the built-in browser guest's current viewport as PNG in main (capturePage on the renderer side would crash) */
  CaptureBrowserGuestPage: "spark:capture-browser-guest-page",
  /** Main -> Renderer: forward the remote connection process log */
  RemoteConnectionLog: "spark:remote-connection-log",
  /** Main -> Renderer: a remote workspace session has been closed */
  RemoteSessionClosed: "spark:remote-session-closed",
  /** Main -> Renderer: the logical session after a Source auto-reconnect has changed generation and the port is ready */
  RemoteSessionReconnected: "spark:remote-session-reconnected",
  /** Check whether a directory is already open in another window, and if so activate that window */
  ActivateOrSetWorkspace: "spark:activate-or-set-workspace",
  /** Establish an SSH remote connection */
  ConnectRemote: "spark:connect-remote",
  /** Desktop Renderer -> Main: create a configuration-only attachment for an online Source */
  RequestSourceSettingsAttachment: "spark:request-source-settings-attachment",
  /** Cancel the remote connection in progress in the current window */
  CancelPendingRemoteConnection: "spark:cancel-pending-remote-connection",
  /** Renderer -> Main: bind the canonical workspace context of a remote logical session */
  BindRemoteWorkspaceSessionContext: "spark:bind-remote-workspace-session-context",
  /** Turn on Web remote control for the current workspace */
  StartWebRemoteControl: "spark:start-web-remote-control",
  /** Turn off Web remote control of the current window */
  StopWebRemoteControl: "spark:stop-web-remote-control",
  /** Query the Web remote control state of the current window */
  GetWebRemoteControlStatus: "spark:get-web-remote-control-status",
  /** Renderer -> Main: OAuth session change notification, carrying no credentials */
  WebRemoteControlAuthStateChanged: "spark:web-remote-control-auth-state-changed",
  /** Main -> Renderer: the Web remote control state of the current window changed */
  WebRemoteControlStatusChanged: "spark:web-remote-control-status-changed",
  /** Release the remote session in the current window */
  DisposeRemoteSession: "spark:dispose-remote-session",
  /** Renderer -> Main: Cafe mode has expired, close all remote sessions in the current window, and return the number closed */
  DisposeAllRemoteSessions: "spark:dispose-all-remote-sessions",
  /** Renderer -> Main: check whether the local Docker daemon is available */
  IsDockerAvailable: "spark:is-docker-available",
  /** Renderer -> Main: list the WSL distributions available on this machine */
  ListWSLDistros: "spark:list-wsl-distros",
  /** Renderer -> Main: list the Docker containers currently connectable */
  ListDockerContainers: "spark:list-docker-containers",
  /** Renderer -> Main: list the aliases in the SSH config usable for quickly filling the form */
  ListSSHConfigAliases: "spark:list-ssh-config-aliases",
  /** Renderer -> Main: load the CLI MCP configuration from the user directory */
  LoadMcpFromUserDirectory: "spark:load-mcp-from-user-directory",
  /** Renderer -> Main: save the CLI MCP configuration to the user directory */
  SaveMcpToUserDirectory: "spark:save-mcp-to-user-directory",
  /** Renderer -> Main: query the 'close to resident tray' capability (for greying out on Linux; spec: docs/desktop/linux-close-to-tray.md) */
  GetCloseToTrayCapability: "spark:get-close-to-tray-capability",
  /** Renderer logs are forwarded to the main process for unified storage */
  Log: "spark:log",
  /** Renderer -> Main: sync the workspace paths of all tabs in the current window */
  SyncWindowTabs: "spark:sync-window-tabs",
  /** Renderer -> Main: sync the workspaces of the current window that Web remote control can switch to */
  SyncWebRemoteControlWorkspaces: "spark:sync-web-remote-control-workspaces",
  /** Main -> Renderer: the phone asks to reconnect the remote workspace in the current window */
  WebRemoteControlReconnectWorkspace: "spark:web-remote-control-reconnect-workspace",
  /** Main -> Renderer: the phone asks to pin/archive a task or create a local project, and the Renderer executes by the same path as the sidebar */
  WebRemoteControlRendererAction: "spark:web-remote-control-renderer-action",
  /** Renderer -> Main: sync the unread task count of the current window */
  SyncWindowUnreadCount: "spark:sync-window-unread-count",
  /** Renderer -> Main: the active task of the current window, only updating Main's temporary focus mapping. */
  SyncActiveTaskSession: "spark:sync-active-task-session",
  /** Renderer -> Main: sync the app settings the main process needs to know immediately */
  SyncAppSettings: "spark:sync-app-settings",
  /** Renderer -> Main: the recording-state switch of the shortcut settings page; true = main temporarily removes configurable menu accelerators */
  SetShortcutRecordingActive: "spark:set-shortcut-recording-active",
  /** Main -> Renderer: focus the tab of the specified workspace path */
  FocusTab: "spark:focus-tab",
  /** Main -> Renderer: the menu triggers a new tab */
  NewTab: "spark:new-tab",
  /** Main -> Renderer: the menu or a shortcut requests closing the current context */
  CloseActiveContextRequest: "spark:close-active-context-request",
  /** Main -> Renderer: the built-in webview requests opening a new browser tab */
  OpenBrowserUrl: "spark:open-browser-url",
  /** Main -> Renderer: a built-in browser web permission / screen sharing source / device selection dialog request */
  EmbeddedBrowserPermissionPrompt: "spark:embedded-browser-permission-prompt",
  /** Renderer -> Main: the user's decision on a built-in browser permission dialog is passed back */
  EmbeddedBrowserPermissionResolve: "spark:embedded-browser-permission-resolve",
  /** Main -> Renderer: the agent's first browser command has built a controlled view, and notifies the renderer to automatically open a browser-use tab */
  BrowserViewReady: "spark:browser-view-ready",
  /** Main -> Renderer: the agent is operating a browser-use tab, and the renderer temporarily shows a status icon */
  BrowserViewOperation: "spark:browser-view-operation",
  /** Main -> Renderer: the browser visibility capability shows/hides the IAB right panel */
  BrowserViewVisibility: "spark:browser-view-visibility",
  /** Main -> Renderer: the Agent sets/resets the target tab viewport */
  BrowserViewViewportChanged: "spark:browser-view-viewport-changed",
  /** Main -> Renderer: before a screenshot, ask the owner renderer to prepare the background guest compositing surface. */
  BrowserViewScreenshotSurfacePrepare: "spark:browser-view-screenshot-surface-prepare",
  /** Renderer -> Main: the target guest's viewport has been stable for two consecutive animation frames. */
  BrowserViewScreenshotSurfaceReady: "spark:browser-view-screenshot-surface-ready",
  /** Main -> Renderer: the screenshot ended or preparation failed, release the temporary background compositing layer. */
  BrowserViewScreenshotSurfaceRelease: "spark:browser-view-screenshot-surface-release",
  /** Main -> Renderer: after the agent close command detaches the controlled guest, notify the renderer to unmount the corresponding tab */
  BrowserViewCloseTab: "spark:browser-view-close-tab",
  /** Main -> Renderer: on a budget eviction unmount the guest, but keep the logical tab shell. */
  BrowserViewSuspend: "spark:browser-view-suspend",
  /** Main -> Renderer: re-mount the guest for a suspended shell. */
  BrowserViewRestore: "spark:browser-view-restore",
  /** Main -> Renderer: the menu triggers a new task */
  NewTask: "spark:new-task",
  /** Main -> Renderer: the menu triggers opening a workspace */
  OpenWorkspace: "spark:open-workspace",
  /** Main -> Renderer: a deep link directly opens the specified local workspace directory */
  OpenWorkspacePath: "spark:open-workspace-path",
  /** Main -> Renderer: open the built-in feedback dialog */
  OpenFeedbackDialog: "spark:open-feedback-dialog",
  /** Main -> Renderer: open the My Tickets panel */
  OpenTicketsPanel: "spark:open-tickets-panel",
  /** Main -> Renderer: the window full-screen state changed */
  WindowFullscreenChanged: "spark:window-fullscreen-changed",
  /** Renderer -> Main: read the window maximized state and the system native rounded-corner capability */
  GetDesktopWindowChromeState: "spark:get-desktop-window-chrome-state",
  /** Main -> Renderer: the window maximized state and the system native rounded-corner capability changed */
  DesktopWindowChromeStateChanged: "spark:desktop-window-chrome-state-changed",
  /** Main -> Renderer: native cursor position inside the window (reaches the page even over drag regions) */
  WindowEdgeCursor: "spark:window-edge-cursor",
  /** Main -> Renderer: the safe margin of the native window control area changed */
  WindowControlsOverlayChanged: "spark:window-controls-overlay-changed",
  /** Preload -> Main: preload has synchronously read the current window control area safe margin */
  WindowControlsOverlayReady: "spark:window-controls-overlay-ready",
  /** Get a Resource Manager snapshot (CPU / memory, grouped by base services, built-in plugins, community plugins) */
  GetResourceUsageSnapshot: "spark:get-resource-usage-snapshot",
  SetResourceUsageSamplingActive: "spark:set-resource-usage-sampling-active",
  GetNetworkCaptureSnapshot: "spark:get-network-capture-snapshot",
  ClearNetworkCapture: "spark:clear-network-capture",
  /** Open the Resource Manager window (triggered from other windows) */
  OpenResourceManager: "spark:open-resource-manager",
  /** Resource Manager 'Storage' tab: start scanning the local .spark usage (main holds StorageService, traversed in a Worker thread) */
  StorageStartScan: "spark:storage-start-scan",
  /** Resource Manager 'Storage' tab: cancel the scan */
  StorageCancelScan: "spark:storage-cancel-scan",
  /** Resource Manager 'Storage' tab: read the most recent snapshot */
  StorageGetSnapshot: "spark:storage-get-snapshot",
  /** Resource Manager 'Storage' tab: clean up by category */
  StorageClean: "spark:storage-clean",
  /** Resource Manager 'Storage' tab: locate a path inside the data root in the system file manager */
  StorageRevealPath: "spark:storage-reveal-path",
  /** Main -> Resource Manager renderer: scan progress snapshot push */
  StorageScanProgress: "spark:storage-scan-progress",
  /** Renderer -> Main: open an external URL (used for OAuth redirect to the browser) */
  OpenExternal: "spark:open-external",
  /** Renderer -> Main: query whether a usable user community entry exists under the current language */
  CanOpenCommunity: "spark:can-open-community",
  /** Renderer -> Main: open a path in the system file manager */
  OpenInFileManager: "spark:open-in-file-manager",
  /** Renderer -> Main: open a local file with the system default app */
  OpenExternalFile: "spark:open-external-file",
  /** Renderer -> Main: open the Spark Computer Use permission guide */
  OpenCuaPermissionOnboarding: "spark:open-cua-permission-onboarding",
  /** Renderer -> Main: cancel a permission guide participant initiated by the current renderer */
  CancelCuaPermissionOnboarding: "spark:cancel-cua-permission-onboarding",
  /**
   * Renderer -> Main: warm up and cache the verified Helper path + bundle fingerprint.
   * Must be called when the drag floating window mounts -- no async I/O is allowed in the dragstart chain.
   */
  PrepareCuaHelperPermissionDrag: "spark:prepare-cua-helper-permission-drag",
  /** Renderer -> Main: synchronously drag the verified Helper.app out to the macOS permission list */
  StartCuaHelperPermissionDrag: "spark:start-cua-helper-permission-drag",
  /**
   * Renderer -> Main: the drag gesture ended.
   * Authorization is complete once dragged, and the floating window should give way (the user now needs to see the settings page and the system's restart prompt). It must wait for dragend rather than
   * close the window in dragstart: startDrag only hands the drag session to the OS and is non-blocking, and if the drag source
   * disappears immediately it may interrupt the drag in progress.
   */
  NotifyCuaHelperPermissionDragEnded: "spark:notify-cua-helper-permission-drag-ended",
  /** Renderer -> Main: report the OAuth state for deep link routing */
  OAuthRegisterState: "spark:oauth-register-state",
  /** Main -> Renderer: forward the deep link URL */
  OAuthCallback: "spark:oauth-callback",
  /** Main -> Renderer: forward the payment deep link URL */
  PaymentCallback: "spark:payment-callback",
  /** Main -> Renderer: an external share page requests importing a share code. */
  ShareImport: "spark:share-import",
  /** Renderer -> Main: the OAuth callback has been handled, and the post-startup flow can continue */
  OAuthCallbackHandled: "spark:oauth-callback-handled",
  /** Renderer -> Main: the renderer is ready and can receive cached deep links */
  RendererReady: "spark:renderer-ready",
  /** Renderer -> Main: sync the current renderer's telemetry context */
  SyncTelemetryContext: "spark:sync-telemetry-context",
  /** Renderer -> Main: report business events through the unified telemetry layer */
  ReportTelemetryEvent: "spark:report-telemetry-event",
  /** Renderer -> Main: report an ARMS custom event */
  ReportArmsCustomEvent: "spark:report-arms-custom-event",
  /** Renderer -> Main: read the Renderer user action Trace gray-release configuration. */
  GetRendererActionTraceConfig: "spark:get-renderer-action-trace-config",
  /** Main -> Renderer: the Renderer user action Trace gray-release configuration changed. */
  RendererActionTraceConfigChanged: "spark:renderer-action-trace-config-changed",
  /** Renderer -> Main: send a batch of finished ui_action. */
  ReportRendererActionTraceBatch: "spark:report-renderer-action-trace-batch",
  /** Renderer -> Main: the heap reading of the main window renderer every 60 seconds, one-way send, no receipt needed. */
  ReportRendererHeapSample: "spark:report-renderer-heap-sample",
  ReportLocalTtftBatch: "spark:report-local-ttft-batch",
  /** E2E preload -> Main: read the in-memory ring of the final sendCustom arguments. */
  ReadFinalArmsCustomEventsE2E: "spark:e2e:read-final-arms-custom-events",
  /** E2E preload -> Main: clear the in-memory ring of the final sendCustom arguments. */
  ClearFinalArmsCustomEventsE2E: "spark:e2e:clear-final-arms-custom-events",
  /** E2E preload -> Main: configure real network suppression only for the target event name. */
  ConfigureFinalArmsCustomEventsE2E: "spark:e2e:configure-final-arms-custom-events",
  /** Renderer -> Main: trigger a system notification for task completion/failure */
  ShowTaskNotification: "spark:show-task-notification",
  /** Main -> Preload: notify the renderer to play the task notification sound */
  TaskNotificationSound: "spark:task-notification-sound",
  /** Main -> Preload: the user clicked a system notification, carrying taskId so the renderer jumps to the corresponding task */
  TaskNotificationClick: "spark:task-notification-click",
  /** Renderer -> Main: pop up an extension system notification and return the result (section 18.1 H8) */
  ShowExtensionNotification: "spark:show-extension-notification",
  /** Main -> Preload: the user clicked an extension notification, carrying the plugin id and the view to open */
  ExtensionNotificationClick: "spark:extension-notification-click",
  /** Renderer -> Main: export logs (package ~/.spark/v2 and external agent logs into a zip and show it in Finder) */
  ExportLogs: "spark:export-logs",
  /** Renderer -> Main: capture the current window as a feedback attachment */
  CaptureWindowScreenshot: "spark:capture-window-screenshot",
  /**
   * Renderer -> Main: after the `<webview>` guest dom-ready, report webContentsId,
   * and main attaches that guest with BrowserGuestManager (fire-and-forget). The CDP-on-guest pivot.
   */
  BrowserViewAttachGuest: "spark:browser-view-attach-guest",
  /** A trusted host initiates navigation; main turns the local HTML into a preview address with a directory boundary. */
  BrowserViewLoadUrl: "spark:browser-view-load-url",
  /** Renderer -> Main: before rebuilding the `<webview>`, actively disconnect the old guest's CDP. */
  BrowserViewDownloadStarted: "spark:browser-view-download-started",
  BrowserViewDetachGuest: "spark:browser-view-detach-guest",
  /** Renderer -> Main: the user explicitly closes a Browser tab. */
  BrowserViewCloseTabFromRenderer: "spark:browser-view-close-tab-from-renderer",
  /** Renderer -> Main: report Browser tab residency/display facts. */
  BrowserViewReportResidency: "spark:browser-view-report-residency",
  /** Renderer -> Main: after the draft's first send, upgrade the owner of the draft human tab to the new session. */
  BrowserViewPromoteDraftTabs: "spark:browser-view-promote-draft-tabs",
  /** Renderer -> Main: the guest of the specified generation has been unmounted. */
  BrowserViewSuspendReady: "spark:browser-view-suspend-ready",
  /** Renderer -> Main: the user visits a suspended tab and requests restoration. */
  BrowserViewEnsureResident: "spark:browser-view-ensure-resident",
  /** Renderer -> Main: read the persisted logical shells of a workspace/task. */
  BrowserViewRestoreTabs: "spark:browser-view-restore-tabs",
  /** Renderer -> Main: free-size drag/switch writes back the target guest viewport */
  BrowserViewUpdateViewport: "spark:browser-view-update-viewport",
  /** Embedded Browser preload -> Main: synchronously request a trusted system dialog before a web page's native Dialog is created. */
  EmbeddedBrowserJavaScriptDialog: "spark:embedded-browser-javascript-dialog",
  /** Renderer -> Main: import the automatically discovered local Chrome Profile data into the built-in browser partition in one go. */
  ImportChromeBrowserData: "spark:import-chrome-browser-data",
  /** Renderer -> Main: clear the built-in browser cache or all site data. */
  ClearEmbeddedBrowserData: "spark:clear-embedded-browser-data",
  /** Renderer → Main: read the local usage ledger summary (Spark settings, "Model usage"). Read only. */
  GetSparkUsageSummary: "spark:get-usage-summary",
  /** Renderer -> Main: read the built-in browser's site permission records (settings page 'Website permissions') */
  GetEmbeddedBrowserSitePermissions: "spark:get-embedded-browser-site-permissions",
  /** Renderer -> Main: modify/delete a single site permission (state="ask" means delete) */
  SetEmbeddedBrowserSitePermission: "spark:set-embedded-browser-site-permission",
  /** Renderer -> Main: clear all site permission records */
  ClearEmbeddedBrowserSitePermissions: "spark:clear-embedded-browser-site-permissions",
  /** Renderer -> Main: reset all permission records of a single site (the 'Reset' of the site permission settings tab) */
  ResetEmbeddedBrowserSitePermission: "spark:reset-embedded-browser-site-permission",
  /** Main -> Renderer: notify that a new version has finished downloading and can be restarted to install */
  UpdateReady: "spark:update-ready",
  /** Main -> Renderer: the result feedback after the user manually clicks 'Check for updates' (for toast) */
  UpdateCheckResult: "spark:update-check-result",
  /** Main -> Renderer: continuous auto-update state changes (for the menu UI) */
  UpdateStateChanged: "spark:update-state-changed",
  /** Renderer -> Main: actively get the current auto-update state (compensates for lost events when the menu opens) */
  GetUpdateState: "spark:get-update-state",
  /** Renderer -> Main: start downloading the currently discovered auto-update */
  DownloadUpdate: "spark:download-update",
  /** Renderer -> Main: cancel the auto-update currently downloading */
  CancelUpdateDownload: "spark:cancel-update-download",
  /** Renderer -> Main: open the standalone auto-update window */
  OpenUpdateStatusWindow: "spark:open-update-status-window",
  /** Renderer -> Main: read the auto-update preference */
  GetAutoUpdatePreferences: "spark:get-auto-update-preferences",
  /** Renderer -> Main: write the 'automatically download and install updates' preference */
  SetAutoDownloadAndInstallUpdates: "spark:set-auto-download-and-install-updates",
  /** Renderer -> Main: query the number of sessions currently running on the desktop */
  GetDesktopSessionActivity: "spark:get-desktop-session-activity",
  /** Renderer -> Main: read the page zoom level of the current window */
  GetDesktopZoomLevel: "spark:get-desktop-zoom-level",
  /** Main -> Renderer: the page zoom level of the current window changed */
  DesktopZoomLevelChanged: "spark:desktop-zoom-level-changed",
  /** Renderer -> Main: read the dev-mode stdio tap proxy switch state */
  GetSparkStdioTapDevState: "spark:get-forge-stdio-tap-dev-state",
  /** Main -> Renderer: the local setting.json has been updated by the main process */
  SettingsChanged: "spark:settings-changed",
  /** Main -> Renderer: the app language has been switched */
  ApplicationLocaleChanged: "spark:application-locale-changed",
  /** Renderer -> Main: read the host system language */
  GetSystemLocale: "spark:get-system-locale",
  /** Main -> Renderer: the release notes after an update is installed */
  PostUpdateReleaseNotes: "spark:post-update-release-notes",
  /** Renderer -> Main: confirm the release notes have been read */
  AcknowledgePostUpdateReleaseNotes: "spark:ack-post-update-release-notes",
  /** Renderer -> Main: skip the currently discovered auto-update version */
  SkipUpdateVersion: "spark:skip-update-version",
  /** Renderer -> Main: the user confirms restarting to install the update */
  QuitAndInstallUpdate: "spark:quit-and-install-update",
  /** Renderer -> Main: get the list of editors/terminals installed on the system (with icons) */
  GetInstalledEditors: "spark:get-installed-editors",
  GetFileApplications: "spark:get-file-applications",
  OpenFileWithApplication: "spark:open-file-with-application",
  /** Renderer -> Main: get a system app icon by bundle id */
  GetApplicationIcon: "spark:get-application-icon",
  /** Renderer -> Main: open a path with the specified editor */
  OpenInEditor: "spark:open-in-editor",
  /** Renderer -> Main: execute a desktop window-level command */
  ExecuteDesktopCommand: "spark:execute-desktop-command",
  /** Renderer -> Main: sync the app menu language, used to rebuild the native menu */
  SetApplicationLocale: "spark:set-application-locale",
  /** Renderer -> Main: save the Agent reply language (an empty string clears it); Main writes it to disk and pushes it to each window Host */
  SetReplyLanguage: "spark:set-reply-language",
  /** Renderer -> Main: sync the title bar light/dark color, used for the color of native window control buttons */
  SetTitleBarTheme: "spark:set-title-bar-theme",
  /** Renderer -> Main: migrate the old Common MCP configuration */
  MigrateLegacyCommonMcp: "spark:migrate-legacy-common-mcp",
  /** Renderer -> Main: get the stable identifier of the current device (deviceMid) */
  GetDeviceId: "spark:get-device-id",
} as const;

export type PlatformChannelName = (typeof PlatformChannels)[keyof typeof PlatformChannels];

// ============================================================================
// Built-in WebView channels -- fixed guest preload <-> embedder renderer
// ============================================================================

/** The `sendToHost` / `ipc-message` channel of the Electron `<webview>`, which does not go through the main process. */
export const EmbeddedBrowserWebviewChannels = {
  /** When the Guest can no longer consume scrolling in some direction, hand the 2D delta over to the free-size canvas. */
  WheelBoundary: "spark:embedded-browser-wheel-boundary",
  /**
   * Page events of the design runtime (docs/browser-use/2026-11-03-browser-design-mode-spec.md): the page main world
   * `window.postMessage` an envelope with a namespace, and after validation the preload forwards the `events` array to the host.
   */
  DesignEvents: "spark:embedded-browser-design-events",
  /**
   * Cmd/Ctrl + Z is pressed on the page (Shift for redo) and the key's target at that moment is not an editable element: the preload isolated world accepts only isTrusted keys,
   * and page scripts cannot send this, so the design tool undoes / redoes the source write-back by it.
   */
  DesignUndoShortcut: "spark:embedded-browser-design-undo-shortcut",
} as const;

/** The design runtime postMessage envelope: `{ [messageKey]: 1, events: unknown[] }`; a message whose events exceed the cap (UTF-8 bytes) after serialization is dropped directly by the preload. */
export const EMBEDDED_BROWSER_DESIGN_BRIDGE = {
  messageKey: "__forgeDesign",
  maxMessageBytes: 256 * 1024,
} as const;

export interface EmbeddedBrowserWheelBoundaryPayload {
  deltaX: number;
  deltaY: number;
}

// ============================================================================
// Coding Plan WebView channels -- the official website page preload <-> App renderer
// ============================================================================

/**
 * The `sendToHost` / `ipc-message` channel of the Electron `<webview>` (partition=persist:spark-coding-plan).
 * The official website page calls through window.forgeBridge injected by the preload, which does not go through the main process.
 */
export const CodingPlanWebviewChannels = {
  /** After a successful purchase on the official website page, notify the App to refresh entitlements and close the webview. */
  PurchaseComplete: "spark:coding-plan-purchase-complete",
} as const;

/**
 * The main -> guest preload channel of the plugin UI sandbox guest (partition=plugin-sandbox:<id>).
 * The preload only hands the MessagePort group over to the trusted shell via window.postMessage, and exposes no contextBridge API.
 */
export const PluginSandboxChannels = {
  /** main -> guest: { sandboxId, initId, names } + port1[], by which the shell establishes the host ports */
  Init: "forge:plugin-sandbox-init",
} as const;

/** The payload passed back when the purchase completes. provider is isomorphic with the official website CodingPlanProvider / the auth-ready event detail.provider. */
export interface CodingPlanPurchaseCompletePayload {
  provider: "zai" | "bigmodel";
  /** The client timestamp, used for App-side deduplication/logging, and not taking part in equality checks. */
  timestamp: number;
}

/**
 * The value of the official website page's window.__forgeLang__, consistent with the App IntlProvider's Locale.
 * When the App locale changes, this variable is rewritten through executeJavaScript and a lang-change event is dispatched.
 */
export type CodingPlanWebviewLocale = "zh-CN" | "en-US";

/**
 * The detail of the official website page's lang-change event. The App dispatches, with executeJavaScript in the main world,
 * the `forge-coding-plan-lang-change` CustomEvent, and after the website side (forgeBridge.onLangChange or
 * a direct window.addEventListener) subscribes, it switches the copy.
 */
export interface CodingPlanWebviewLangChangeDetail {
  locale: CodingPlanWebviewLocale;
}

// ============================================================================
// Internal transport channels -- framework-level communication
// ============================================================================
/** Internal transport channels. Used for framework-level communication such as MessagePort forwarding. */
export const InternalChannels = {
  DatabaseStartupState: "spark:database-startup-state",
  DatabaseStartupControl: "spark:database-startup-control",
  /** main -> renderer forward a MessagePort (via webContents.postMessage) */
  ServicePort: "spark:service-port",
  /** main -> renderer forward the window Host's scoped MessagePort */
  ScopedServicePort: "spark:scoped-service-port",
  /** renderer -> main: the scoped MessagePort has been registered, and it is safe to switch the attachment */
  ScopedServicePortReady: "spark:scoped-service-port-ready",
  /** main -> renderer: when the ready ACK arrives the route no longer exists, and the window releases this attachment's registration */
  ScopedServicePortReleased: "spark:scoped-service-port-released",
  /** main -> renderer: the configuration-only MessagePort of an online Source */
  SourceSettingsServicePort: "spark:source-settings-service-port",
  /** preload -> renderer: the main process has confirmed the system notification was shown, and the renderer may play the notification sound */
  TaskNotificationSound: "spark:task-notification-sound",
  /** main -> host renderer: the MessagePort group (port2[]) of the plugin UI sandbox, payload { sandboxId, initId, names } */
  PluginSandboxPorts: "forge:plugin-sandbox-ports",
} as const;

/** @deprecated `/ws` already ignores this header; the constant is kept only for old client compatibility. */
export const SPARK_RPC_CLIENT_MODE_HEADER = "x-forge-rpc-client-mode";
/** desktop first requests it through the protected HTTP endpoint, then consumes it once at the `/ws/host` handshake. */
export const SPARK_RPC_HOST_CAPABILITY_HEADER = "x-forge-rpc-host-capability";

// ============================================================================
// Inter-process message types -- postMessage between main <-> host process
// ============================================================================

/** The initialization message type from main -> host process */
export const HostMessageTypes = {
  /** Main -> Host: return the encryption/decryption result only through the already bound private channel, without the system master key. */
  CredentialCipherResult: "credential-cipher-result",
  /** Main -> Host: the system key registration result when the data storage path is switched, containing only controlled error codes. */
  CredentialKeyShareResult: "credential-key-share-result",
  /** main -> Host: prepare the phone project directory, reusing only physical Sources that are already online. */
  PrepareProjectWorkspace: "prepare-project-workspace",
  DatabaseStartupControl: "database-startup-control",
  /** Initialize local services */
  InitLocal: "init-local",
  /** main -> window Host: establish a remote logical session in the current window */
  ConnectRemoteWorkspace: "connect-remote-workspace",
  /** main -> window Host: cancel a remote connection not yet complete */
  CancelRemoteWorkspaceConnect: "cancel-remote-workspace-connect",
  /** main -> window Host: bind the canonical workspace identity to a logical session */
  BindRemoteWorkspaceContext: "bind-remote-workspace-context",
  /** main -> window Host: cancel a workspace bind that has timed out */
  CancelRemoteWorkspaceBind: "cancel-remote-workspace-bind",
  /** main -> window Host: release a remote logical session */
  DisposeRemoteWorkspaceSession: "dispose-remote-workspace-session",
  /** main -> host: reuse existing services, exposing the services on a new RPC MessagePort */
  SetTerminalOwner: "set-terminal-owner",
  AttachServicePort: "attach-service-port",
  /** main -> host: precisely release one RPC MessagePort attachment */
  DetachServicePort: "detach-service-port",
  /** Window closed, clean up resources */
  Dispose: "dispose",
  /** Broadcast message relay */
  Broadcast: "broadcast",
  /** main -> host: the cross-window atomic claim result */
  BroadcastClaimResult: "broadcast-claim-result",
  /** main → host：task realtime invalidation delivery */
  TaskRealtimeDeliver: "task-realtime-deliver",
  /** main → host：task run lease acquire result */
  TaskRunLeaseResult: "task-run-lease-result",
  /** main → host：deliver owner-only task command */
  TaskOwnerCommandDeliver: "task-owner-command-deliver",
  /** main → host：deliver owner command result to requester */
  TaskOwnerCommandResult: "task-owner-command-result",
  /** main -> host: deliver a session message to the target session managed by that host */
  SessionMessageDeliver: "session-message-deliver",
  /** main -> host: write the session message delivery result back to the source session */
  SessionMessageDeliveryResult: "session-message-delivery-result",
  /** main -> host: the creation result of the feedback log archive */
  FeedbackLogArchiveResult: "feedback-log-archive-result",
  /** main -> host: scheduled task dispatch when due; an in-session cron reuses targetTaskId, and only historical unbound tasks create a session */
  CronRun: "cron-run",
  /** main -> host: idle-time task dispatch; the first run createTask creates a new session, and a continued run resumes with conversationId/sessionId */
  OffPeakRun: "off-peak-run",
  /** main -> host: the execution result of a browser-use command (passed back after the CDP execution finishes, correlated by requestId) */
  BrowserExecuteResult: "browser-execute-result",
  /** main -> host: the authorization result for a local video canonical path */
  LocalMediaPreviewPathAuthorizeResult: "local-media-preview-path-authorize-result",
  /** main -> host: the registration result of the plugin UI sandbox (PluginSandboxRegisterResultPayload) */
  PluginSandboxRegisterResult: "plugin-sandbox-register-result",
  /** Main -> Host: the producer focus fact derived from the global foreground Spark window. */
  CuaPipFocusChanged: "cua-pip-focus-changed",
  /** main -> host: require the Host to read the local Source now and sync the specified Remote Environment. */
  ProviderProvisioningExecute: "provider-provisioning-execute",
  /** main -> host: the result of the data sync page reading / retrying the Provisioning lane. */
  ProviderProvisioningLaneResult: "provider-provisioning-lane-result",
  /** main -> host: the Resource Manager asks the Host to sample the CPU and memory of its descendant processes (Agent / MCP / terminal) */
  ResourceUsageSnapshotRequest: "resource-usage-snapshot-request",
  ResourceUsageSnapshotCancel: "resource-usage-snapshot-cancel",
  NetworkCapture: "network-capture",
  /** main -> host: Main's live UI language change (the Host uses it for X-Client-Language of the Spark endpoint) */
  ApplicationLocaleChanged: "application-locale-changed",
  /** main -> host: Agent reply language change (held in Host memory, answering the CLI's session/readReplyLanguage) */
  ReplyLanguageChanged: "reply-language-changed",
} as const;

/** The feedback message types from host process -> main process */
export const HostResponseTypes = {
  /** Host -> Main: perform encryption/decryption on the credential directory bound to this Host. */
  CredentialCipherRequest: "credential-cipher-request",
  /**
   * Host -> Main: after the data storage path is switched, ask Main to register the system key of the currently bound directory to the target data root.
   * Only the target data root is passed, and Main derives the credential path itself; the key is not read out, and encryption/decryption of the target directory is not opened up.
   */
  CredentialKeyShareRequest: "credential-key-share-request",
  /** Host -> main: the admitted directory and scope; main does not interpret project business. */
  ProjectWorkspacePrepared: "project-workspace-prepared",
  DatabaseStartupState: "database-startup-state",
  /** window Host -> main: report the remote connection process log by requestId */
  RemoteWorkspaceConnectionLog: "remote-workspace-connection-log",
  /** window Host -> main: the remote logical session has been established */
  RemoteWorkspaceConnected: "remote-workspace-connected",
  /** window Host -> main: workspace canonical preparation is complete, and a new attachment can be safely established */
  RemoteWorkspaceContextBound: "remote-workspace-context-bound",
  /** window Host -> main: workspace canonical preparation failed */
  RemoteWorkspaceContextBindFailed: "remote-workspace-context-bind-failed",
  /** window Host -> main: the logical session changed generation after the Source transport reconnected */
  RemoteWorkspaceReconnected: "remote-workspace-reconnected",
  /** window Host -> main: the remote logical session failed to establish */
  RemoteWorkspaceConnectFailed: "remote-workspace-connect-failed",
  /** window Host -> main: a connected remote logical session closed */
  RemoteWorkspaceClosed: "remote-workspace-closed",
  /** host process log reporting */
  Log: "log",
  /** spawn a new agent child process inside the host */
  AgentProcessSpawned: "agent-process-spawned",
  /** the agent runtime inside the host passes the model execution gate for the first time */
  AgentProcessReady: "agent-process-ready",
  /** an agent child process inside the host exited */
  AgentProcessExited: "agent-process-exited",
  /** an agent child process inside the host failed to start */
  AgentProcessError: "agent-process-error",
  AgentProcessException: "agent-process-exception",
  /** host -> main: the CLI process's self-sampled CPU / RSS */
  AgentResourceSample: "agent-resource-sample",
  /** host -> main: the Host process's own self-sampled CPU / RSS / heap every 60 seconds (the heap source of the resource telemetry host role) */
  HostResourceSample: "host-resource-sample",
  /** host -> main: MCP process lifecycle and memory telemetry inside the CLI */
  McpTelemetry: "mcp-telemetry",
  McpResourceSamples: "mcp-resource-samples",
  ToolExecResource: "tool-exec-resource",
  /** After the automation Host's first input is accepted, report the newly created Session. */
  SessionCreateTelemetry: "session-create-telemetry",
  RemoteConversationTelemetry: "remote-conversation-telemetry",
  PluginTelemetry: "plugin-telemetry",
  /** host -> main: the Resource Manager sampling result (correlated by requestId) */
  ResourceUsageSnapshotResult: "resource-usage-snapshot-result",
  NetworkCaptureBatch: "network-capture-batch",
  /** the number of agent sessions currently executing a prompt inside the host changed */
  AgentRunningTaskCountChanged: "agent-running-task-count-changed",
  /** items inside the host that block exit changed (for example a worktree being created) */
  QuitBlockersChanged: "quit-blockers-changed",
  /** the number of tasks in the specified workspace inside the host that are not yet terminal changed */
  WorkspaceRunningTaskCountChanged: "workspace-running-task-count-changed",
  /** host -> main: the operation prompt state of a Windows desktop-local CUA turn */
  CuaOperationState: "cua-operation-state",
  /** host -> main: the workspace generation can now be safely attached */
  RemoteWorkspaceAcquired: "remote-workspace-acquired",
  /** Broadcast message */
  Broadcast: "broadcast",
  /** host -> main: request a cross-window atomic claim */
  BroadcastClaimRequest: "broadcast-claim-request",
  /** host -> main: commit a temporary claim reservation as a permanent claim */
  BroadcastClaimCommit: "broadcast-claim-commit",
  /** host -> main: release a not-yet-committed claim reservation by token */
  BroadcastClaimRelease: "broadcast-claim-release",
  /** host -> main: publish a task realtime invalidation */
  TaskRealtimePublish: "task-realtime-publish",
  /** host -> main: publish a task stream mirror op */
  TaskStreamOpPublish: "task-stream-op-publish",
  /** host -> main: request a task run lease */
  TaskRunLeaseAcquire: "task-run-lease-acquire",
  /** host -> main: release a task run lease */
  TaskRunLeaseRelease: "task-run-lease-release",
  /** host -> main: an observer asks the owner to execute a task command */
  TaskOwnerCommandRequest: "task-owner-command-request",
  /** host -> main: the owner returns a task command result */
  TaskOwnerCommandResult: "task-owner-command-result",
  /** host -> main: an Agent asks to send a message to another session */
  SessionMessageSendRequested: "session-message-send-requested",
  /** host -> main: declare that a Spark Agent session currently belongs to this host */
  SessionRouteAnnounce: "session-route-announce",
  /** host -> main: the target host has completed the local session message delivery */
  SessionMessageDeliverResult: "session-message-deliver-result",
  /** host -> main: ask main to reuse the log export logic to create a feedback log archive */
  FeedbackLogArchiveRequest: "feedback-log-archive-request",
  /** host -> main: the scheduled task dispatch result (on success backfill taskId/sessionId, on failure carry transient/permanent) */
  CronRunResult: "cron-run-result",
  /** host -> main: the idle-time task dispatch result (on success backfill conversationId/sessionId, on failure carry transient/permanent) */
  OffPeakRunResult: "off-peak-run-result",
  /** host -> main: a manual run has been persisted, please wake the scheduler immediately to claim the dispatch */
  CronSchedulerWakeRequest: "cron-scheduler-wake-request",
  /** host -> main: an idle-time task flipped to schedulable, please wake the scheduler immediately to claim the dispatch (independent of the cron message) */
  OffPeakSchedulerWakeRequest: "off-peak-scheduler-wake-request",
  /** host -> main: execute a browser-use command (main executes with WebContentsView+CDP, correlated by requestId) */
  BrowserExecuteRequest: "browser-execute-request",
  /** host -> main: request authorization for a local video path the Agent has precisely validated */
  LocalMediaPreviewPathAuthorizeRequest: "local-media-preview-path-authorize-request",
  /** host -> main: register the validated plugin UI HTML and CSP, in exchange for a sandbox handle (PluginSandboxRegisterRequestPayload) */
  PluginSandboxRegisterRequest: "plugin-sandbox-register-request",
  /** host -> main: an RPC network telemetry batch (channel.command success rate/latency) */
  NetworkTelemetryBatch: "network-telemetry-batch",
  /** host -> main: the local Provisioning Source was persisted successfully. */
  ProviderProvisioningSourceChanged: "provider-provisioning-source-changed",
  /** host -> main: one Remote Environment sync run has finished. */
  ProviderProvisioningExecutionResult: "provider-provisioning-execution-result",
  /** host -> main: the data sync page reads or retries the Provisioning lane by device. */
  ProviderProvisioningLaneRequest: "provider-provisioning-lane-request",
} as const;

// ============================================================================
// Platform channel type mapping -- request/response type safety
// ============================================================================

/** The request/response type mapping of platform channels */
export interface PlatformChannelMap {
  [PlatformChannels.SelectDirectory]: {
    request: void;
    response: string | null;
  };
  [PlatformChannels.SelectDirectories]: {
    request: void;
    response: string[];
  };
  [PlatformChannels.SelectFile]: {
    request: void;
    response: string | null;
  };
  [PlatformChannels.SelectFiles]: {
    request: void;
    response: string[];
  };
  [PlatformChannels.CreateTempTextAttachment]: {
    request: CreateTempTextAttachmentRequest;
    response: CreateTempTextAttachmentResult;
  };
  [PlatformChannels.MaterializeWorkflowArtifactFile]: {
    request: MaterializeWorkflowArtifactFileRequest;
    response: MaterializeWorkflowArtifactFileResult;
  };
  [PlatformChannels.SaveFile]: {
    request: SaveFileRequest;
    response: SaveFileResult;
  };
  [PlatformChannels.PrintToPdf]: {
    request: void;
    response: PrintPageToPdfResult;
  };
  [PlatformChannels.MicrophoneAccess]: {
    request: void;
    response: MicrophoneAccessResult;
  };
  [PlatformChannels.ResetMicrophoneAccess]: {
    request: void;
    response: MicrophoneAccessResetResult;
  };
  [PlatformChannels.OpenMicrophoneSettings]: {
    request: MicrophoneSettingsTarget;
    response: boolean;
  };
  [PlatformChannels.CaptureBrowserGuestPage]: {
    request: CaptureBrowserGuestPageRequest;
    response: CaptureBrowserGuestPageResult;
  };
  [PlatformChannels.RemoteConnectionLog]: {
    request: {
      label: string;
      requestId?: string;
      sessionId?: string;
      level: "info" | "warn" | "error";
      source: string;
      message: string;
      timestamp: string;
    };
    response: void;
  };
  [PlatformChannels.RemoteSessionClosed]: {
    request: RemoteSessionClosedEvent;
    response: void;
  };
  [PlatformChannels.RemoteSessionReconnected]: {
    request: RemoteSessionReconnectedEvent;
    response: void;
  };
  [PlatformChannels.ActivateOrSetWorkspace]: {
    request: string;
    response: { activated: boolean };
  };
  [PlatformChannels.OpenWorkspacePath]: {
    request: string;
    response: void;
  };
  [PlatformChannels.ConnectRemote]: {
    request: ConnectRemoteRequest;
    response: {
      success: boolean;
      error?: string;
      reasonCode?: string;
      retryable?: boolean;
      sessionId?: string;
    };
  };
  [PlatformChannels.RequestSourceSettingsAttachment]: {
    request: { sourceServerId: string };
    response: { attachmentId: string };
  };
  [PlatformChannels.CancelPendingRemoteConnection]: {
    request: CancelPendingRemoteConnectionRequest;
    response: void;
  };
  [PlatformChannels.BindRemoteWorkspaceSessionContext]: {
    request: BindRemoteWorkspaceSessionContextRequest;
    response: import("./platform.js").BindRemoteWorkspaceSessionContextIpcResult;
  };
  [PlatformChannels.StartWebRemoteControl]: {
    request: WebRemoteControlContext;
    response: WebRemoteControlStartOperationResult;
  };
  [PlatformChannels.StopWebRemoteControl]: {
    request: void;
    response: void;
  };
  [PlatformChannels.WebRemoteControlAuthStateChanged]: {
    request: WebRemoteControlAuthStateChange;
    response: void;
  };
  [PlatformChannels.GetWebRemoteControlStatus]: {
    request: void;
    response: WebRemoteControlStatus;
  };
  [PlatformChannels.WebRemoteControlStatusChanged]: {
    request: WebRemoteControlStatus;
    response: void;
  };
  [PlatformChannels.DisposeRemoteSession]: {
    request: string;
    response: void;
  };
  [PlatformChannels.DisposeAllRemoteSessions]: {
    request: void;
    response: number;
  };
  [PlatformChannels.IsDockerAvailable]: {
    request: void;
    response: boolean;
  };
  [PlatformChannels.ListWSLDistros]: {
    request: void;
    response: WSLDistro[];
  };
  [PlatformChannels.ListDockerContainers]: {
    request: void;
    response: DockerContainerInfo[];
  };
  [PlatformChannels.ListSSHConfigAliases]: {
    request: void;
    response: SSHConfigAliasOption[];
  };
  [PlatformChannels.LoadMcpFromUserDirectory]: {
    request: LoadCliMcpFromUserDirectoryRequest;
    response: LoadCliMcpFromUserDirectoryResult;
  };
  [PlatformChannels.SaveMcpToUserDirectory]: {
    request: SaveCliMcpToUserDirectoryRequest;
    response: { success: boolean; error?: string };
  };
  [PlatformChannels.MigrateLegacyCommonMcp]: {
    request: MigrateLegacyCommonMcpRequest;
    response: MigrateLegacyCommonMcpResult;
  };
  [PlatformChannels.Log]: {
    request: { level: "info" | "warn" | "error"; args: unknown[] };
    response: void;
  };
  [PlatformChannels.SyncWebRemoteControlWorkspaces]: {
    request: WebRemoteControlWorkspaceTarget[];
    response: void;
  };
  [PlatformChannels.WebRemoteControlReconnectWorkspace]: {
    request: WebRemoteControlReconnectWorkspaceRequest;
    response: WebRemoteControlReconnectWorkspaceResult;
  };
  [PlatformChannels.WebRemoteControlRendererAction]: {
    request: WebRemoteControlRendererActionRequest;
    response: WebRemoteControlRendererActionResult;
  };
  [PlatformChannels.SyncWindowUnreadCount]: {
    request: number;
    response: void;
  };
  [PlatformChannels.SyncAppSettings]: {
    request: Partial<AppSettings>;
    response: void;
  };
  [PlatformChannels.GetResourceUsageSnapshot]: {
    request: void;
    response: ResourceUsageSnapshot;
  };
  [PlatformChannels.SetResourceUsageSamplingActive]: {
    request: boolean;
    response: void;
  };
  [PlatformChannels.StorageStartScan]: {
    request: void;
    response: { jobId: string };
  };
  [PlatformChannels.StorageCancelScan]: {
    request: string;
    response: void;
  };
  [PlatformChannels.StorageGetSnapshot]: {
    request: void;
    response: StorageUsageSnapshot | null;
  };
  [PlatformChannels.StorageClean]: {
    request: StorageCleanRequest;
    response: StorageCleanResult;
  };
  [PlatformChannels.StorageRevealPath]: {
    request: string;
    response: void;
  };
  [PlatformChannels.OpenExternal]: {
    request: string;
    response: void;
  };
  [PlatformChannels.OpenBrowserUrl]: {
    request: EmbeddedBrowserOpenUrlRequest;
    response: void;
  };
  [PlatformChannels.EmbeddedBrowserPermissionPrompt]: {
    request: EmbeddedBrowserPermissionPromptEvent;
    response: void;
  };
  [PlatformChannels.EmbeddedBrowserPermissionResolve]: {
    request: EmbeddedBrowserPermissionResolveRequest;
    response: void;
  };
  [PlatformChannels.GetSparkUsageSummary]: {
    request: void;
    response: SparkUsageSummary;
  };
  [PlatformChannels.GetEmbeddedBrowserSitePermissions]: {
    request: void;
    response: EmbeddedBrowserSitePermissionsSnapshot;
  };
  [PlatformChannels.SetEmbeddedBrowserSitePermission]: {
    request: EmbeddedBrowserSitePermissionUpdateRequest;
    response: EmbeddedBrowserSitePermissionsSnapshot;
  };
  [PlatformChannels.ClearEmbeddedBrowserSitePermissions]: {
    request: void;
    response: EmbeddedBrowserSitePermissionsSnapshot;
  };
  [PlatformChannels.ResetEmbeddedBrowserSitePermission]: {
    request: EmbeddedBrowserSitePermissionResetRequest;
    response: EmbeddedBrowserSitePermissionsSnapshot;
  };
  [PlatformChannels.BrowserViewDownloadStarted]: {
    request: { webContentsId: number; urls: string[] };
    response: void;
  };
  [PlatformChannels.BrowserViewReady]: {
    request: {
      workspaceKey: string;
      remoteSessionId?: string;
      sessionId: string;
      tabId: string;
      browserId: string;
      browserGeneration: number;
    };
    response: void;
  };
  [PlatformChannels.BrowserViewVisibility]: {
    request: {
      visible: boolean;
      workspaceKey: string;
      remoteSessionId: string | undefined;
      sessionId: string;
      tabId?: string;
      browserId: string;
      browserGeneration: number;
    };
    response: void;
  };
  [PlatformChannels.BrowserViewViewportChanged]: {
    request: BrowserViewViewportChangedPayload;
    response: void;
  };
  [PlatformChannels.BrowserViewScreenshotSurfacePrepare]: {
    request: BrowserViewScreenshotSurfacePreparePayload;
    response: void;
  };
  [PlatformChannels.BrowserViewScreenshotSurfaceReady]: {
    request: BrowserViewScreenshotSurfaceReadyPayload;
    response: void;
  };
  [PlatformChannels.BrowserViewScreenshotSurfaceRelease]: {
    request: BrowserViewScreenshotSurfaceReleasePayload;
    response: void;
  };
  [PlatformChannels.BrowserViewCloseTab]: {
    request: BrowserViewCloseTabNotification;
    response: void;
  };
  [PlatformChannels.BrowserViewSuspend]: {
    request: BrowserViewResidencyTransitionPayload;
    response: void;
  };
  [PlatformChannels.BrowserViewRestore]: {
    request: BrowserViewResidencyTransitionPayload;
    response: void;
  };
  [PlatformChannels.CanOpenCommunity]: {
    request: Locale;
    response: boolean;
  };
  [PlatformChannels.OpenInFileManager]: {
    request: string;
    response: { success: boolean; error?: string };
  };
  [PlatformChannels.OpenExternalFile]: {
    request: string;
    response: { success: boolean; error?: string };
  };
  [PlatformChannels.OpenCuaPermissionOnboarding]: {
    request: OpenCuaPermissionOnboardingOptions | undefined;
    response: CuaAccessibilitySettingsResult;
  };
  [PlatformChannels.PrepareCuaHelperPermissionDrag]: {
    request: undefined;
    response: PrepareCuaHelperPermissionDragResult;
  };
  // One-way send (not invoke): dragstart must be initiated synchronously and cannot wait for an invoke round trip.
  [PlatformChannels.StartCuaHelperPermissionDrag]: {
    request: undefined;
    response: void;
  };
  [PlatformChannels.NotifyCuaHelperPermissionDragEnded]: {
    request: undefined;
    response: void;
  };
  [PlatformChannels.CancelCuaPermissionOnboarding]: {
    request: { operationId: string };
    response: void;
  };
  [PlatformChannels.OAuthRegisterState]: {
    request: OAuthStateRegistration;
    response: void;
  };
  [PlatformChannels.OAuthCallback]: {
    request: string;
    response: void;
  };
  [PlatformChannels.PaymentCallback]: {
    request: string;
    response: void;
  };
  [PlatformChannels.ShareImport]: {
    request: { shareCode: string };
    response: void;
  };
  [PlatformChannels.OAuthCallbackHandled]: {
    request: void;
    response: void;
  };
  [PlatformChannels.RendererReady]: {
    request: void;
    response: void;
  };
  [PlatformChannels.SyncTelemetryContext]: {
    request: TelemetryRendererContext;
    response: void;
  };
  [PlatformChannels.ReportTelemetryEvent]: {
    request: RendererTelemetryEventPayload;
    response: void;
  };
  [PlatformChannels.ReportArmsCustomEvent]: {
    request: ArmsCustomEventPayload;
    response: void;
  };
  [PlatformChannels.GetRendererActionTraceConfig]: {
    request: void;
    response: RendererActionTraceConfigV1;
  };
  [PlatformChannels.RendererActionTraceConfigChanged]: {
    request: RendererActionTraceConfigV1;
    response: void;
  };
  [PlatformChannels.ReportRendererActionTraceBatch]: {
    request: RendererActionTraceBatchV1;
    response: void;
  };
  // One-way send (not invoke): a side-path telemetry sample every 60 seconds, and the renderer does not wait for a receipt from main.
  [PlatformChannels.ReportRendererHeapSample]: {
    request: RendererHeapSample;
    response: void;
  };
  [PlatformChannels.ReadFinalArmsCustomEventsE2E]: {
    request: void;
    response: FinalArmsCustomEventE2EEntry[];
  };
  [PlatformChannels.ClearFinalArmsCustomEventsE2E]: {
    request: void;
    response: void;
  };
  [PlatformChannels.ConfigureFinalArmsCustomEventsE2E]: {
    request: ConfigureFinalArmsCustomEventE2ERequest;
    response: void;
  };
  [PlatformChannels.ShowTaskNotification]: {
    request: TaskNotificationPayload;
    response: void;
  };
  [PlatformChannels.TaskNotificationSound]: {
    request: void;
    response: void;
  };
  [PlatformChannels.TaskNotificationClick]: {
    request: string;
    response: void;
  };
  [PlatformChannels.ShowExtensionNotification]: {
    request: ExtensionNotificationPayload;
    response: NotificationsShowResult;
  };
  [PlatformChannels.ExtensionNotificationClick]: {
    request: ExtensionNotificationClick;
    response: void;
  };
  [PlatformChannels.WindowFullscreenChanged]: {
    request: boolean;
    response: void;
  };
  [PlatformChannels.GetDesktopWindowChromeState]: {
    request: void;
    response: DesktopWindowChromeState;
  };
  [PlatformChannels.DesktopWindowChromeStateChanged]: {
    request: DesktopWindowChromeState;
    response: void;
  };
  [PlatformChannels.WindowEdgeCursor]: {
    request: { x: number; y: number; inside: boolean };
    response: void;
  };
  [PlatformChannels.WindowControlsOverlayChanged]: {
    request: WindowControlsOverlayMetrics;
    response: void;
  };
  [PlatformChannels.WindowControlsOverlayReady]: {
    request: WindowControlsOverlayReadyPayload;
    response: void;
  };
  [PlatformChannels.ExportLogs]: {
    request: void;
    response: { success: boolean; path?: string; error?: string };
  };
  [PlatformChannels.CaptureWindowScreenshot]: {
    request: void;
    response: {
      dataBase64: string;
      filename: string;
      contentType: string;
      size: number;
    } | null;
  };
  // The CDP-on-guest pivot: the renderer `<webview>` reports the guest webContentsId -> main attaches.
  [PlatformChannels.BrowserViewAttachGuest]: {
    request: {
      key: string;
      webContentsId: number;
      active?: boolean;
      workspaceKey?: string;
      remoteSessionId?: string;
      sessionId?: string;
      residencyGeneration?: number;
    };
    response: void;
  };
  [PlatformChannels.BrowserViewDetachGuest]: {
    request: { key: string; webContentsId: number };
    response: boolean;
  };
  [PlatformChannels.BrowserViewCloseTabFromRenderer]: {
    request: BrowserViewCloseTabRequest;
    response: void;
  };
  [PlatformChannels.BrowserViewReportResidency]: {
    request: BrowserViewResidencyReportPayload;
    response: void;
  };
  [PlatformChannels.BrowserViewPromoteDraftTabs]: {
    request: BrowserViewPromoteDraftTabsRequest;
    response: string[];
  };
  [PlatformChannels.BrowserViewSuspendReady]: {
    request: { tabId: string; generation: number };
    response: void;
  };
  [PlatformChannels.BrowserViewEnsureResident]: {
    request: BrowserViewCloseTabRequest;
    response: void;
  };
  [PlatformChannels.BrowserViewRestoreTabs]: {
    request: BrowserViewRestoreTabsRequest;
    response: BrowserViewRestoredTabShell[];
  };
  [PlatformChannels.BrowserViewUpdateViewport]: {
    request: { tabId: string; viewport: BrowserViewportSize | null };
    response: void;
  };
  [PlatformChannels.EmbeddedBrowserJavaScriptDialog]: {
    request: {
      type: "alert" | "confirm";
      message: string;
    };
    response: {
      handled: boolean;
      value?: boolean;
    };
  };
  [PlatformChannels.UpdateReady]: {
    request: string;
    response: void;
  };
  [PlatformChannels.UpdateCheckResult]: {
    request: UpdateCheckResultPayload;
    response: void;
  };
  [PlatformChannels.UpdateStateChanged]: {
    request: UpdateStatePayload;
    response: void;
  };
  [PlatformChannels.GetUpdateState]: {
    request: void;
    response: UpdateStatePayload;
  };
  [PlatformChannels.DownloadUpdate]: {
    request: void;
    response: void;
  };
  [PlatformChannels.CancelUpdateDownload]: {
    request: void;
    response: void;
  };
  [PlatformChannels.OpenUpdateStatusWindow]: {
    request: void;
    response: void;
  };
  [PlatformChannels.GetAutoUpdatePreferences]: {
    request: void;
    response: {
      autoDownloadAndInstallUpdates: boolean;
    };
  };
  [PlatformChannels.SetAutoDownloadAndInstallUpdates]: {
    request: boolean;
    response: void;
  };
  [PlatformChannels.SettingsChanged]: {
    request: void;
    response: void;
  };
  [PlatformChannels.ApplicationLocaleChanged]: {
    request: Locale;
    response: void;
  };
  [PlatformChannels.GetSystemLocale]: {
    request: void;
    response: Locale;
  };
  [PlatformChannels.GetDesktopSessionActivity]: {
    request: void;
    response: {
      runningAgentSessionCount: number;
    };
  };
  [PlatformChannels.GetDesktopZoomLevel]: {
    request: void;
    response: DesktopZoomState;
  };
  [PlatformChannels.DesktopZoomLevelChanged]: {
    request: DesktopZoomState;
    response: void;
  };
  [PlatformChannels.PostUpdateReleaseNotes]: {
    request: PostUpdateReleaseNotesPayload;
    response: void;
  };
  [PlatformChannels.AcknowledgePostUpdateReleaseNotes]: {
    request: string;
    response: void;
  };
  [PlatformChannels.SkipUpdateVersion]: {
    request: string;
    response: void;
  };
  [PlatformChannels.QuitAndInstallUpdate]: {
    request: void;
    response: void;
  };
  [PlatformChannels.GetInstalledEditors]: {
    request: string | undefined;
    response: EditorInfo[];
  };
  [PlatformChannels.GetFileApplications]: {
    request: FileApplicationTarget;
    response: FileApplicationInfo[];
  };
  [PlatformChannels.OpenFileWithApplication]: {
    request: { applicationId: string; target: FileApplicationTarget };
    response: { success: boolean; error?: string };
  };
  [PlatformChannels.GetApplicationIcon]: {
    request: string | import("./platform.js").ApplicationIconRequest;
    response: import("./platform.js").ApplicationIconInfo | null;
  };
  [PlatformChannels.OpenInEditor]: {
    request: { editorId: string; path: string; options?: OpenInEditorOptions };
    response: { success: boolean; error?: string };
  };
  [PlatformChannels.CloseActiveContextRequest]: {
    request: void;
    response: void;
  };
  [PlatformChannels.ExecuteDesktopCommand]: {
    request: DesktopCommandId;
    // The return value passes straight through to the return of the main process handler (GetCuaOsSupport returns CuaOsSupport),
    // aligned with the Promise<unknown> of IPlatformService.executeDesktopCommand on the renderer side.
    response: unknown;
  };
  [PlatformChannels.SetApplicationLocale]: {
    request: Locale;
    response: void;
  };
  [PlatformChannels.SetReplyLanguage]: {
    request: string;
    response: void;
  };
  [PlatformChannels.SetTitleBarTheme]: {
    request: DesktopTitleBarTheme;
    response: void;
  };
}

/** One row of the local usage ledger, grouped by day, provider and model. Cost is null when no price is known. */
export interface SparkUsageSummaryRow {
  day: string;
  provider: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number | null;
  unpricedCalls: number;
  /** v116 item 36: "estimated at official price" total for free / local calls. The user paid nothing. null/absent = no known official price (tokens only). */
  estimatedUsd?: number | null;
  /** Which official price the estimate used (model, source, date). */
  estimateBasis?: string;
}

/** A daily-limit notice. Warnings only: nothing is ever stopped because of one. */
export interface SparkUsageWarning {
  level: "warn" | "over";
  scope: string;
  message: string;
}

export interface SparkUsageSummary {
  /** Today's (UTC day, same as the ledger) daily-limit notices. */
  warnings: SparkUsageWarning[];
  /** Where the ledger file is (so the user can open or export it). */
  ledgerPath: string;
  rows: SparkUsageSummaryRow[];
  /** True when the file was missing or had no readable lines. */
  empty: boolean;
}
