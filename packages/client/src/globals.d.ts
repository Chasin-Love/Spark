import type {
  DesktopCommandId,
  DesktopZoomState,
  DesktopWindowChromeState,
  DesktopTitleBarTheme,
  CuaAccessibilitySettingsResult,
  OpenCuaPermissionOnboardingOptions,
  PrepareCuaHelperPermissionDragResult,
  AppSettings,
  BrowserViewOperationPayload,
  BrowserViewScreenshotSurfacePreparePayload,
  BrowserViewScreenshotSurfaceReadyPayload,
  BrowserViewScreenshotSurfaceReleasePayload,
  BrowserViewViewportChangedPayload,
  BrowserViewCloseTabNotification,
  BrowserViewCloseTabRequest,
  BrowserViewPromoteDraftTabsRequest,
  BrowserViewResidencyReportPayload,
  BrowserViewResidencyTransitionPayload,
  BrowserViewRestoredTabShell,
  BrowserViewRestoreTabsRequest,
  BrowserViewportSize,
  ChromeBrowserDataImportResult,
  DockerContainerInfo,
  EmbeddedBrowserOpenUrlRequest,
  EmbeddedBrowserPermissionPromptEvent,
  EmbeddedBrowserPermissionResolveRequest,
  EmbeddedBrowserSitePermissionUpdateRequest,
  EmbeddedBrowserSitePermissionResetRequest,
  EmbeddedBrowserSitePermissionsSnapshot,
  EditorInfo,
  ApplicationIconInfo,
  ApplicationIconRequest,
  Locale,
  WebRemoteControlContext,
  WebRemoteControlReconnectWorkspaceRequest,
  WebRemoteControlReconnectWorkspaceResult,
  WebRemoteControlRendererActionRequest,
  WebRemoteControlRendererActionResult,
  WebRemoteControlStartOperationResult,
  WebRemoteControlStatus,
  WebRemoteControlWorkspaceTarget,
  OAuthStateRegistration,
  WebRemoteControlAuthStateChange,
  PostUpdateReleaseNotesPayload,
  RemoteConnectionRuntimeLog,
  RemoteSessionClosedEvent,
  RemoteTarget,
  SSHConfigAliasOption,
  RendererTelemetryEventPayload,
  RendererActionTraceBatchV1,
  RendererActionTraceConfigV1,
  RendererHeapSample,
  TelemetryRendererContext,
  TaskNotificationPayload,
  WindowScreenshotResult,
  EmbeddedBrowserDataClearResult,
  WSLDistro,
  UpdateCheckResultPayload,
  UpdateStatePayload,
  OpenInEditorOptions,
} from "@spark/shared";

/**
 * window.spark type definitions -- only the platform operations that need the main process
 *
 * Credential management moved to ICredentialService (over RPC) and no longer goes through this interface.
 */
declare global {
  interface Window {
    /** Plugin UI sandbox preload namespace; undefined under the old preload. */
    sparkPluginSandbox?: {
      supportsRetainedMove?: boolean;
      setExecutionActive?(sandboxId: string, initId: number, active: boolean): Promise<void>;
      copyImage?(
        input: import("@spark/shared/mcp-apps").PluginSandboxCaptureRequest,
      ): Promise<void>;
      getOwnerWebContentsId(): Promise<number>;
      disposeSandbox(sandboxId: string, initId?: number): Promise<void>;
      consumeUserGesture(sandboxId: string): Promise<boolean>;
    };
    spark: {
      connectRemote(
        options: RemoteTarget,
        requestId?: string,
        context?: {
          workspacePath: string;
          workspaceIdentity?: string;
          connectTrigger?: import("@spark/shared").RemoteWorkspaceConnectTrigger;
        },
      ): Promise<{ success: boolean; error?: string; sessionId?: string }>;
      requestSourceSettingsAttachment?(sourceServerId: string): Promise<{ attachmentId: string }>;
      /** Cancels the current window's not-yet-established remote connection */
      cancelPendingRemoteConnection?(requestId?: string): Promise<void>;
      /**
 * Binds the canonical workspace context of a remote logical session.
 * On failure it does not reject but returns `{ success: false, reasonCode }`: an Error thrown across the
 * contextBridge loses code/retryable. Callers must restore it with `unwrapRemoteWorkspaceBindResult`.
       */
      bindRemoteWorkspaceSessionContext?(context: {
        remoteSessionId: string;
        workspacePath: string;
        workspaceIdentity?: string;
      }): Promise<import("@spark/shared").BindRemoteWorkspaceSessionContextIpcResult>;
      /** Enables Web remote control for the current workspace */
      startWebRemoteControl(
        context: WebRemoteControlContext,
      ): Promise<WebRemoteControlStartOperationResult>;
      /** Disables Web remote control for the current window */
      stopWebRemoteControl(): Promise<void>;
      /** Queries the current window's Web remote-control state */
      getWebRemoteControlStatus(): Promise<WebRemoteControlStatus>;
      /** Subscribes to the current window's Web remote-control state changes */
      onWebRemoteControlStatusChanged?(
        handler: (status: WebRemoteControlStatus) => void,
      ): () => void;
      /** Releases the remote sessions in the current window */
      disposeRemoteSession(sessionId: string): Promise<void>;
      /** Cafe mode expiry: closes all remote sessions in the current window and returns the count */
      disposeAllRemoteSessions(): Promise<number>;
      /** Checks whether the local Docker daemon is available */
      isDockerAvailable(): Promise<boolean>;
      /** Lists the WSL distributions available locally */
      listWSLDistros(): Promise<WSLDistro[]>;
      /** Lists the currently connectable Docker containers */
      listDockerContainers(): Promise<DockerContainerInfo[]>;
      /** Lists the SSH config aliases on this machine usable for quick form filling */
      listSSHConfigAliases(): Promise<SSHConfigAliasOption[]>;
      /** Renderer logs go over IPC to the main process for unified storage */
      log(level: "info" | "warn" | "error", args: unknown[]): void;
      /** Opens the system directory picker; returns the selected path or null */
      selectDirectory(): Promise<string | null>;
      /** Opens the system multi-directory picker; returns an empty array on cancel */
      selectDirectories(): Promise<string[]>;
      /** Opens the system file picker; returns the selected file path or null */
      selectFile(): Promise<string | null>;
      /** Opens the system multi-file picker; returns the selected file paths; empty array on cancel */
      selectFiles?(): Promise<string[]>;
      /** Saves a file through the system native Save-As dialog */
      saveFile?(
        payload: import("@spark/shared").SaveFileRequest,
      ): Promise<import("@spark/shared").SaveFileResult>;
      /** Exports the current page's print-media layout as PDF (Chromium print engine, vector text) */
      printPageToPdf?(): Promise<import("@spark/shared").PrintPageToPdfResult>;
      /** Captures the built-in browser guest's current viewport as PNG in main (renderer-side <webview>.capturePage crashes) */
      captureBrowserGuestPage?(
        payload: import("@spark/shared").CaptureBrowserGuestPageRequest,
      ): Promise<import("@spark/shared").CaptureBrowserGuestPageResult>;
      /** Resolves the real local path of a Web File from system drag-drop / file input */
      getPathForFile?(file: File): string | null;
      /** "Open as file" for a dwf artifact: writes one version's bytes to a local copy and returns its path */
      materializeWorkflowArtifactFile(
        payload: import("@spark/shared").MaterializeWorkflowArtifactFileRequest,
      ): Promise<import("@spark/shared").MaterializeWorkflowArtifactFileResult>;
      /** Subscribes to the current window's remote-connection progress logs; returns a disposer */
      onRemoteConnectionLog(handler: (entry: RemoteConnectionRuntimeLog) => void): () => void;
      /** Subscribes to remote workspace session close events; returns a disposer */
      onRemoteSessionClosed(handler: (event: RemoteSessionClosedEvent) => void): () => void;
      /** Checks whether the directory is already open in another window */
      activateOrSetWorkspace?(path: string): Promise<{ activated: boolean }>;
      /** Syncs all of the current window's tab workspace paths to the main process */
      syncWindowTabs(paths: string[]): void;
      /** Syncs the workspaces Web remote control may switch to in the current window */
      syncWebRemoteControlWorkspaces?(workspaces: WebRemoteControlWorkspaceTarget[]): void;
      /** Syncs the task snapshots Web remote control may display in the current window */
      /** Registers the callback for mobile Web remote-control workspace reconnect requests */
      onWebRemoteControlReconnectWorkspace?(
        handler: (
          request: WebRemoteControlReconnectWorkspaceRequest,
        ) => Promise<WebRemoteControlReconnectWorkspaceResult>,
      ): () => void;
      /** Registers the callback for mobile remote-control actions (pin/archive/new local project) */
      onWebRemoteControlRendererAction?(
        handler: (
          request: WebRemoteControlRendererActionRequest,
        ) => Promise<WebRemoteControlRendererActionResult>,
      ): () => void;
      /** Syncs the current window's unread task count to the main process */
      syncWindowUnreadCount(count: number): void;
      syncActiveTaskSession(sessionId: string | null): void;
      /** Syncs the app settings the main process must know immediately */
      syncAppSettings?(patch: Partial<AppSettings>): void;
      /** Queries close-to-tray capability (Linux grey-out check; spec: docs/desktop/linux-close-to-tray.md) */
      getCloseToTrayCapability?(): Promise<import("@spark/shared").DesktopCloseToTrayCapability>;
      /** Registers the callback for main-process requests to focus a specific workspace tab; returns a disposer */
      onFocusTab(handler: (path: string) => void): () => void;
      /** Registers the callback for main-process new-tab triggers; returns a disposer */
      onNewTab(handler: () => void): () => void;
      /** Registers the callback for the built-in browser webview asking to open a new page; returns a disposer */
      onOpenBrowserUrl?(handler: (request: EmbeddedBrowserOpenUrlRequest) => void): () => void;
      /** Registers the callback for built-in browser page permission/origin-selection/device-selection popup requests; returns a disposer */
      onEmbeddedBrowserPermissionPrompt?(
        handler: (event: EmbeddedBrowserPermissionPromptEvent) => void,
      ): () => void;
      /** Returns the user's decision on a built-in browser permission popup */
      resolveEmbeddedBrowserPermissionPrompt?(
        request: EmbeddedBrowserPermissionResolveRequest,
      ): void;
      /** Reads the built-in browser site-permission records (Settings "Site permissions") */
      getEmbeddedBrowserSitePermissions?(): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
      /** Modifies/deletes a single site permission */
      setEmbeddedBrowserSitePermission?(
        request: EmbeddedBrowserSitePermissionUpdateRequest,
      ): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
      /** Clears all site-permission records */
      clearEmbeddedBrowserSitePermissions?(): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
      /** Resets all permission records of one site */
      resetEmbeddedBrowserSitePermission?(
        request: EmbeddedBrowserSitePermissionResetRequest,
      ): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
      onBrowserViewReady?(
        handler: (payload: {
          workspaceKey: string;
          remoteSessionId?: string;
          sessionId: string;
          tabId: string;
          browserId: string;
          browserGeneration: number;
        }) => void,
      ): () => void;
      onBrowserViewOperation?(handler: (payload: BrowserViewOperationPayload) => void): () => void;
      onBrowserViewVisibility?(
        handler: (payload: {
          visible: boolean;
          workspaceKey: string;
          remoteSessionId: string | undefined;
          sessionId: string;
          tabId?: string;
          browserId: string;
          browserGeneration: number;
        }) => void,
      ): () => void;
      onBrowserViewViewportChanged?(
        handler: (payload: BrowserViewViewportChangedPayload) => void,
      ): () => void;
      onBrowserViewScreenshotSurfacePrepare?(
        handler: (payload: BrowserViewScreenshotSurfacePreparePayload) => void,
      ): () => void;
      onBrowserViewScreenshotSurfaceRelease?(
        handler: (payload: BrowserViewScreenshotSurfaceReleasePayload) => void,
      ): () => void;
      browserViewScreenshotSurfaceReady?(payload: BrowserViewScreenshotSurfaceReadyPayload): void;
      onBrowserViewCloseTab?(
        handler: (payload: BrowserViewCloseTabNotification) => void,
      ): () => void;
      onBrowserViewSuspend?(
        handler: (payload: BrowserViewResidencyTransitionPayload) => void,
      ): () => void;
      onBrowserViewRestore?(
        handler: (payload: BrowserViewResidencyTransitionPayload) => void,
      ): () => void;
      /** Registers the callback for main-process new-task triggers; returns a disposer */
      onNewTask(handler: () => void): () => void;
      /** Registers the callback for main-process open-workspace triggers; returns a disposer */
      onOpenWorkspace?(handler: () => void): () => void;
      /** Registers the callback for main-process opening a local workspace directory directly via deep link; returns a disposer */
      onOpenWorkspacePath?(handler: (path: string) => void): () => void;
      /** Registers the window fullscreen-state change callback; returns a disposer */
      onWindowFullscreenChanged(handler: (isFullscreen: boolean) => void): () => void;
      /** Reads window maximized state and the system's native rounded-corner capability */
      getDesktopWindowChromeState?(): Promise<DesktopWindowChromeState>;
      /** Subscribes to window maximized state and native rounded-corner capability changes */
      onDesktopWindowChromeStateChanged?(
        handler: (state: DesktopWindowChromeState) => void,
      ): () => void;
      onWindowEdgeCursor?(
        handler: (cursor: { x: number; y: number; inside: boolean }) => void,
      ): () => void;
      /** Reads the current desktop window's page-zoom level */
      getDesktopZoomLevel?(): Promise<DesktopZoomState>;
      /** Subscribes to the current desktop window's page-zoom level changes */
      onDesktopZoomLevelChanged?(handler: (state: DesktopZoomState) => void): () => void;
      /** Registers the callback for jumping to the task after the user clicks a system notification; returns a disposer */
      onTaskNotificationClick(handler: (taskId: string) => void): () => void;
      /** Opens an external URL */
      openExternal(url: string): void;
      /** Queries whether a user community entry is available in the current language */
      canOpenCommunity(locale: Locale): Promise<boolean>;
      /** Opens the given path in the system file manager */
      openInFileManager(path: string): Promise<{ success: boolean; error?: string }>;
      /** Opens a local file with the system default application */
      openExternalFile(path: string): Promise<{ success: boolean; error?: string }>;
      /** Opens the Spark Computer Use full-permission guide */
      openCuaPermissionOnboarding?(
        options?: OpenCuaPermissionOnboardingOptions,
      ): Promise<CuaAccessibilitySettingsResult>;
      /** Cancels only the onboarding participant this renderer started with operationId. */
      cancelCuaPermissionOnboarding?(operationId: string): void;
      /** Pre-warms and caches the verified Helper path so dragstart can startDrag synchronously */
      prepareCuaHelperPermissionDrag?(): Promise<PrepareCuaHelperPermissionDragResult>;
      /** Drags Helper.app from the permission popover into the macOS permission list */
      startCuaHelperPermissionDrag?(): void;
      /** Reports OAuth state for deep-link routing */
      registerOAuthState(payload: OAuthStateRegistration): void;
      notifyWebRemoteControlAuthStateChanged(change: WebRemoteControlAuthStateChange): void;
      /** Registers the OAuth deep-link callback; returns a disposer */
      onOAuthCallback(cb: (url: string) => void): () => void;
      /** Registers the payment deep-link callback; returns a disposer */
      onPaymentCallback(cb: (url: string) => void): () => void;
      /** Tells the main process the renderer is ready */
      notifyRendererReady(): void;
      /** Syncs the current renderer's telemetry context to the main process */
      syncTelemetryContext(context: TelemetryRendererContext): void;
      /** Reports business telemetry events uniformly through the main process */
      reportTelemetryEvent(payload: RendererTelemetryEventPayload): Promise<void>;
      /** Reads the Desktop Renderer user-action Trace rollout config. */
      getRendererActionTraceConfig?(): Promise<RendererActionTraceConfigV1>;
      /** Subscribes to Renderer user-action Trace rollout config changes. */
      onRendererActionTraceConfigChanged?(
        callback: (config: RendererActionTraceConfigV1) => void,
      ): () => void;
      /** Sends a finished ui_action batch; Main returns no business result. */
      reportRendererActionTraceBatch?(batch: RendererActionTraceBatchV1): void;
      /** The main window renderer's 60-second heap reading; one-way send, no receipt from Main. */
      reportRendererHeapSample?(sample: RendererHeapSample): void;
      /** Triggers the system notification for a task state */
      showTaskNotification(payload: TaskNotificationPayload): void;
      /** Exports logs: zips ~/.spark/v2 and external agent logs and reveals it in Finder */
      exportLogs(): Promise<{
        success: boolean;
        path?: string;
        error?: string;
      }>;
      /** Captures the current window, to attach a live shot to error feedback */
      captureWindowScreenshot?(): Promise<WindowScreenshotResult | null>;
      browserViewAttachGuest?(payload: {
        key: string;
        webContentsId: number;
        active?: boolean;
        workspaceKey?: string;
        remoteSessionId?: string;
        sessionId?: string;
        residencyGeneration?: number;
      }): Promise<void>;
      /** Lets main precisely disconnect the old guest's CDP before rebuilding the `<webview>`. */
      browserViewDetachGuest?(payload: { key: string; webContentsId: number }): Promise<boolean>;
      browserViewCloseTab?(payload: BrowserViewCloseTabRequest): Promise<void>;
      browserViewReportResidency?(payload: BrowserViewResidencyReportPayload): Promise<void>;
      browserViewPromoteDraftTabs?(payload: BrowserViewPromoteDraftTabsRequest): Promise<string[]>;
      browserViewSuspendReady?(payload: { tabId: string; generation: number }): Promise<void>;
      browserViewEnsureResident?(payload: BrowserViewCloseTabRequest): Promise<void>;
      browserViewRestoreTabs?(
        payload: BrowserViewRestoreTabsRequest,
      ): Promise<BrowserViewRestoredTabShell[]>;
      /** Renderer free-size written back to main. */
      browserViewUpdateViewport?(payload: {
        tabId: string;
        viewport: BrowserViewportSize | null;
      }): Promise<void>;
      /** One-time import of built-in browser data from auto-discovered Chrome Profiles. */
      importChromeBrowserData?(
        options?: import("@spark/shared").ChromeBrowserDataImportOptions,
      ): Promise<ChromeBrowserDataImportResult>;
      /** Clears built-in browser cache or all site data. */
      clearEmbeddedBrowserData?(mode: "cache" | "all"): Promise<EmbeddedBrowserDataClearResult>;
      /** Registers the callback for a new version finishing download; returns a disposer */
      onUpdateReady(callback: (version: string) => void): () => void;
      /** Registers the callback for "check for updates manually" results; returns a disposer */
      onUpdateCheckResult(callback: (payload: UpdateCheckResultPayload) => void): () => void;
      /** Registers auto-update ongoing-state changes; returns a disposer */
      onUpdateStateChanged?(callback: (payload: UpdateStatePayload) => void): () => void;
      /** Actively reads the current auto-update state */
      getUpdateState?(): Promise<UpdateStatePayload>;
      /** Starts downloading the currently discovered update */
      downloadUpdate?(): Promise<void>;
      /** Cancels the update currently downloading */
      cancelUpdateDownload?(): Promise<void>;
      /** Opens or focuses the standalone update window */
      openUpdateStatusWindow?(): Promise<void>;
      /** Reads auto-update preferences */
      getAutoUpdatePreferences?(): Promise<{
        autoDownloadAndInstallUpdates: boolean;
      }>;
      /** Writes the "automatically download and install updates" preference */
      setAutoDownloadAndInstallUpdates?(enabled: boolean): Promise<void>;
      /** Skips the currently discovered update version */
      skipUpdateVersion?(version: string): Promise<void>;
      /** Registers app-language changes; returns a disposer */
      onApplicationLocaleChanged?(callback: (locale: Locale) => void): () => void;
      /** Subscribes to notifications after the main process modifies settings */
      onSettingsChanged?(callback: () => void): () => void;
      /** Queries how many sessions are running on the desktop */
      getDesktopSessionActivity?(): Promise<{
        runningAgentSessionCount: number;
      }>;
      /** Registers the post-update-install release notes; returns a disposer */
      onPostUpdateReleaseNotes(
        callback: (payload: PostUpdateReleaseNotesPayload) => void,
      ): () => void;
      /** Marks the current release notes as read */
      acknowledgePostUpdateReleaseNotes(version: string): Promise<void>;
      /** The user confirms restarting to install the update */
      quitAndInstallUpdate(): Promise<void>;
      /** Gets the installed editor/terminal list (with icons) */
      getInstalledEditors(filePath?: string): Promise<EditorInfo[]>;
      /** Gets a system app icon by compatible bundle id or structured locator */
      getApplicationIcon?(
        request: string | ApplicationIconRequest,
      ): Promise<ApplicationIconInfo | null>;
      /** Opens a path with the given editor */
      openInEditor(
        editorId: string,
        path: string,
        options?: OpenInEditorOptions,
      ): Promise<{ success: boolean; error?: string }>;
      /** Executes a desktop window-level command */
      executeDesktopCommand(command: DesktopCommandId): Promise<void>;
      /** Syncs the app menu language */
      setApplicationLocale(locale: Locale): Promise<void>;
      /** Saves the Agent reply language (empty string clears) */
      setReplyLanguage(language: string): Promise<void>;
      /** Reads the host system language */
      getSystemLocale?(): Promise<Locale>;
      /** Syncs the title-bar light/dark color */
      setTitleBarTheme(theme: DesktopTitleBarTheme): Promise<void>;
    };
  }
}
