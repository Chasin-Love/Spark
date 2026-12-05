import { recordArmsCustomEventForE2E } from "@spark/ui";
import {
  DesktopCommandIds,
  buildLocalMediaPreviewUrl,
  resolveLocaleFromLanguageTag,
  unwrapRemoteWorkspaceBindResult,
  type IPlatformService,
} from "@spark/shared";

import { desktopBrowserPlatformBridge } from "./desktopBrowserPlatformBridge.js";
import { registerAppControlNavigationHandler } from "#src/app-control-navigation/renderer.js";
import { createDesktopPluginSandboxPlatform } from "./plugin-sandbox/desktopPluginSandboxPlatform.js";

export function createDesktopPlatform(options: {
  isLocalDevelopmentRuntime: boolean;
}): IPlatformService {
  return {
    onAppControlNavigation: (handler) =>
      registerAppControlNavigationHandler(
        {
          subscribe: (listener) => window.spark.onAppControlNavigationMessage(listener),
          register: (generation) =>
            window.spark.sendAppControlNavigation({ type: "register", generation }),
          unregister: (generation) =>
            window.spark.sendAppControlNavigation({ type: "unregister", generation }),
          reply: (message) => window.spark.sendAppControlNavigation({ type: "result", ...message }),
        },
        handler,
        crypto.randomUUID(),
      ),
    canSelectFilePath: true,
    canOpenLocalFiles: true,
    pluginSandbox: createDesktopPluginSandboxPlatform(),
    createLocalMediaPreviewUrl: buildLocalMediaPreviewUrl,
    isLocalDevelopmentRuntime: options.isLocalDevelopmentRuntime,
    selectDirectory: () => window.spark.selectDirectory(),
    selectDirectories: () => window.spark.selectDirectories(),
    selectFile: () => window.spark.selectFile(),
    selectFiles: () => window.spark.selectFiles?.() ?? Promise.resolve([]),
    createTempTextAttachment: (payload) => window.spark.createTempTextAttachment(payload),
    materializeWorkflowArtifactFile: (payload) =>
      window.spark.materializeWorkflowArtifactFile(payload),
    onRemoteConnectionLog: (handler) => window.spark.onRemoteConnectionLog(handler),
    onRemoteSessionClosed: (handler) => window.spark.onRemoteSessionClosed(handler),
    // A Source auto-reconnect replaces the logical session; the generation event is uniformly forwarded by the preload bridge.
    onRemoteSessionReconnected: (handler) =>
      window.spark.onRemoteSessionReconnected?.(handler) ?? (() => {}),
    activateOrSetWorkspace: (path) =>
      window.spark.activateOrSetWorkspace?.(path) ?? Promise.resolve({ activated: false }),
    connectRemote: (remoteOptions, requestId, context) =>
      window.spark.connectRemote(remoteOptions, requestId, context),
    requestSourceSettingsAttachment: (sourceServerId) =>
      window.spark.requestSourceSettingsAttachment?.(sourceServerId) ??
      Promise.reject(new Error("Source settings attachment bridge unavailable")),
    cancelPendingRemoteConnection: (requestId) =>
      window.spark.cancelPendingRemoteConnection?.(requestId) ?? Promise.resolve(),
    bindRemoteWorkspaceSessionContext: async (context) => {
      if (!window.spark.bindRemoteWorkspaceSessionContext) {
        throw new Error("Desktop bindRemoteWorkspaceSessionContext bridge unavailable");
      }
      // preload returns a structured result; restoring the error on the page side preserves code/retryable.
      return unwrapRemoteWorkspaceBindResult(
        await window.spark.bindRemoteWorkspaceSessionContext(context),
      );
    },
    startWebRemoteControl: (context) => window.spark.startWebRemoteControl(context),
    stopWebRemoteControl: () => window.spark.stopWebRemoteControl(),
    getWebRemoteControlStatus: () => window.spark.getWebRemoteControlStatus(),
    onWebRemoteControlStatusChanged: (handler) =>
      window.spark.onWebRemoteControlStatusChanged?.(handler) ?? (() => {}),
    disposeRemoteSession: (sessionId) => window.spark.disposeRemoteSession(sessionId),
    disposeAllRemoteSessions: () => window.spark.disposeAllRemoteSessions(),
    isDockerAvailable: () => window.spark.isDockerAvailable(),
    listWSLDistros: () => window.spark.listWSLDistros(),
    listDockerContainers: () => window.spark.listDockerContainers(),
    listSSHConfigAliases: () => window.spark.listSSHConfigAliases(),
    loadMcpFromUserDirectory: (payload) => window.spark.loadMcpFromUserDirectory(payload),
    saveMcpToUserDirectory: (payload) => window.spark.saveMcpToUserDirectory(payload),
    migrateLegacyCommonMcp: (payload) => window.spark.migrateLegacyCommonMcp(payload),
    openExternal: (url) => window.spark.openExternal(url),
    openFeedback: () => window.spark.executeDesktopCommand(DesktopCommandIds.OpenFeedback),
    openCommunity: () => window.spark.executeDesktopCommand(DesktopCommandIds.OpenCommunity),
    canOpenCommunity: (locale) => window.spark.canOpenCommunity(locale),
    openInFileManager: (path) => window.spark.openInFileManager(path),
    openExternalFile: (path) => window.spark.openExternalFile(path),
    openCuaPermissionOnboarding: window.spark.openCuaPermissionOnboarding
      ? (permissionOptions) =>
          window.spark.openCuaPermissionOnboarding?.(permissionOptions) ??
          Promise.resolve({ success: false, error: "not_supported" })
      : undefined,
    prepareCuaHelperPermissionDrag: window.spark.prepareCuaHelperPermissionDrag
      ? () =>
          window.spark.prepareCuaHelperPermissionDrag?.() ??
          Promise.resolve({ success: false, error: "not_supported" })
      : undefined,
    startCuaHelperPermissionDrag: window.spark.startCuaHelperPermissionDrag
      ? () => window.spark.startCuaHelperPermissionDrag?.()
      : undefined,
    notifyWebRemoteControlAuthStateChanged: (change) =>
      window.spark.notifyWebRemoteControlAuthStateChanged(change),
    registerOAuthState: (payload) => window.spark.registerOAuthState(payload),
    onOAuthCallback: (callback) => window.spark.onOAuthCallback(callback),
    onPaymentCallback: (callback) => window.spark.onPaymentCallback(callback),
    onShareImport: (callback) => window.spark.onShareImport?.(callback) ?? (() => {}),
    notifyRendererReady: () => window.spark.notifyRendererReady(),
    syncTelemetryContext: (context) => window.spark.syncTelemetryContext(context),
    reportTelemetryEvent: (payload) => window.spark.reportTelemetryEvent(payload),
    reportArmsCustomEvent: (payload) => {
      recordArmsCustomEventForE2E(payload);
      return window.spark.reportArmsCustomEvent(payload);
    },
    getRendererActionTraceConfig: window.spark.getRendererActionTraceConfig
      ? () => window.spark.getRendererActionTraceConfig!()
      : undefined,
    onRendererActionTraceConfigChanged: window.spark.onRendererActionTraceConfigChanged
      ? (callback) => window.spark.onRendererActionTraceConfigChanged!(callback)
      : undefined,
    reportLocalTtftBatch: (batch) => window.spark.reportLocalTtftBatch(batch),
    reportRendererActionTraceBatch: window.spark.reportRendererActionTraceBatch
      ? (batch) => window.spark.reportRendererActionTraceBatch!(batch)
      : undefined,
    reportRendererHeapSample: window.spark.reportRendererHeapSample
      ? (sample) => window.spark.reportRendererHeapSample!(sample)
      : undefined,
    showTaskNotification: (payload) => window.spark.showTaskNotification(payload),
    // Extension system notifications (section 18.1 H8): desktop-only; Web and phone remote control lack these two methods, and the Renderer treats them as unsupported.
    showExtensionNotification: (payload) => window.spark.showExtensionNotification(payload),
    onExtensionNotificationClick: (handler) => window.spark.onExtensionNotificationClick(handler),
    syncWindowTabs: (paths) => window.spark.syncWindowTabs(paths),
    syncWebRemoteControlWorkspaces: (workspaces) =>
      window.spark.syncWebRemoteControlWorkspaces?.(workspaces),
    onWebRemoteControlReconnectWorkspace: (handler) =>
      window.spark.onWebRemoteControlReconnectWorkspace?.(handler) ?? (() => {}),
    onWebRemoteControlRendererAction: (handler) =>
      window.spark.onWebRemoteControlRendererAction?.(handler) ?? (() => {}),
    syncWindowUnreadCount: (count) => window.spark.syncWindowUnreadCount(count),
    syncActiveTaskSession: (sessionId) => window.spark.syncActiveTaskSession(sessionId),
    syncAppSettings: (patch) => window.spark.syncAppSettings?.(patch),
    // With the bridge missing (an old preload upgrade window), fall back as supported, consistent with Windows today, and the settings switch stays usable.
    getCloseToTrayCapability: () =>
      window.spark.getCloseToTrayCapability?.() ??
      Promise.resolve({ supported: true, gnomeLikeWithoutTray: false }),
    setShortcutRecordingActive: (active) => window.spark.setShortcutRecordingActive?.(active),
    onFocusTab: (handler) => window.spark.onFocusTab(handler),
    onNewTab: (handler) => window.spark.onNewTab(handler),
    onCloseActiveContextRequest: (handler) =>
      window.spark.onCloseActiveContextRequest?.(handler) ?? (() => {}),
    onOpenBrowserUrl: (handler) => window.spark.onOpenBrowserUrl?.(handler) ?? (() => {}),
    onEmbeddedBrowserPermissionPrompt: (handler) =>
      window.spark.onEmbeddedBrowserPermissionPrompt?.(handler) ?? (() => {}),
    resolveEmbeddedBrowserPermissionPrompt: (request) =>
      window.spark.resolveEmbeddedBrowserPermissionPrompt?.(request),
    getSparkUsageSummary: () =>
      window.spark.getSparkUsageSummary?.() ?? Promise.resolve({ ledgerPath: "", rows: [], empty: true, warnings: [] }),
    getEmbeddedBrowserSitePermissions: () =>
      window.spark.getEmbeddedBrowserSitePermissions?.() ?? Promise.resolve({}),
    setEmbeddedBrowserSitePermission: (request) =>
      window.spark.setEmbeddedBrowserSitePermission?.(request) ?? Promise.resolve({}),
    clearEmbeddedBrowserSitePermissions: () =>
      window.spark.clearEmbeddedBrowserSitePermissions?.() ?? Promise.resolve({}),
    resetEmbeddedBrowserSitePermission: (request) =>
      window.spark.resetEmbeddedBrowserSitePermission?.(request) ?? Promise.resolve({}),
    onBrowserViewScreenshotSurfacePrepare: (handler) =>
      window.spark.onBrowserViewScreenshotSurfacePrepare?.(handler) ?? (() => {}),
    onBrowserViewScreenshotSurfaceRelease: (handler) =>
      window.spark.onBrowserViewScreenshotSurfaceRelease?.(handler) ?? (() => {}),
    browserViewScreenshotSurfaceReady: (payload) =>
      window.spark.browserViewScreenshotSurfaceReady?.(payload),
    ...desktopBrowserPlatformBridge,
    onNewTask: (handler) => window.spark.onNewTask(handler),
    onOpenWorkspace: (handler) => {
      // Dev-time or post-upgrade old windows may still run a preload that does not expose onOpenWorkspace,
      // and the renderer calling it directly would crash at startup. Here, like activateOrSetWorkspace, a compatibility fallback applies:
      // with the bridge missing, only the native menu callback is disabled, without affecting the app continuing to open.
      return window.spark.onOpenWorkspace?.(handler) ?? (() => {});
    },
    onOpenWorkspacePath: (handler) => window.spark.onOpenWorkspacePath?.(handler) ?? (() => {}),
    onOpenFeedbackDialog: (handler) => window.spark.onOpenFeedbackDialog?.(handler) ?? (() => {}),
    onOpenTicketsPanel: (handler) => window.spark.onOpenTicketsPanel?.(handler) ?? (() => {}),
    onWindowFullscreenChanged: (handler) => window.spark.onWindowFullscreenChanged(handler),
    getDesktopWindowChromeState: window.spark.getDesktopWindowChromeState
      ? () => window.spark.getDesktopWindowChromeState!()
      : undefined,
    onDesktopWindowChromeStateChanged: window.spark.onDesktopWindowChromeStateChanged
      ? (handler) => window.spark.onDesktopWindowChromeStateChanged!(handler)
      : undefined,
    onWindowEdgeCursor: (handler) => window.spark.onWindowEdgeCursor?.(handler) ?? (() => {}),
    getWindowControlsOverlayMetrics: () => window.spark.getWindowControlsOverlayMetrics?.() ?? null,
    onWindowControlsOverlayChanged: (handler) =>
      window.spark.onWindowControlsOverlayChanged?.(handler) ?? (() => {}),
    getDesktopZoomLevel: () =>
      window.spark.getDesktopZoomLevel?.() ?? Promise.resolve({ zoomLevel: 0 }),
    onDesktopZoomLevelChanged: (handler) =>
      window.spark.onDesktopZoomLevelChanged?.(handler) ?? (() => {}),
    onTaskNotificationClick: (handler) => window.spark.onTaskNotificationClick(handler),
    exportLogs: () => window.spark.exportLogs(),
    captureWindowScreenshot: () =>
      window.spark.captureWindowScreenshot?.() ?? Promise.resolve(null),
    onUpdateReady: (callback) => window.spark.onUpdateReady(callback),
    onUpdateCheckResult: (callback) => window.spark.onUpdateCheckResult(callback),
    onUpdateStateChanged: (callback) => window.spark.onUpdateStateChanged?.(callback) ?? (() => {}),
    getUpdateState: () =>
      window.spark.getUpdateState?.() ?? Promise.resolve({ kind: "idle", enabled: true }),
    downloadUpdate: () => window.spark.downloadUpdate?.() ?? Promise.resolve(),
    cancelUpdateDownload: () => window.spark.cancelUpdateDownload?.() ?? Promise.resolve(),
    openUpdateStatusWindow: () => window.spark.openUpdateStatusWindow?.() ?? Promise.resolve(),
    getAutoUpdatePreferences: () =>
      window.spark.getAutoUpdatePreferences?.() ??
      Promise.resolve({ autoDownloadAndInstallUpdates: false }),
    setAutoDownloadAndInstallUpdates: (enabled) =>
      window.spark.setAutoDownloadAndInstallUpdates?.(enabled) ?? Promise.resolve(),
    getDesktopSessionActivity: () =>
      window.spark.getDesktopSessionActivity?.() ??
      Promise.resolve({ runningAgentSessionCount: 0 }),
    getSparkStdioTapDevState: () =>
      window.spark.getSparkStdioTapDevState?.() ??
      Promise.resolve({ enabled: false, visible: false, logDir: "", statePath: "" }),
    executePreinstalledToolsCommand: (command) =>
      window.spark.executePreinstalledToolsCommand!(command),
    getPreinstalledToolsState: () => window.spark.getPreinstalledToolsState!(),
    onPreinstalledToolsState: (callback) =>
      window.spark.onPreinstalledToolsState?.(callback) ?? (() => {}),
    onSettingsChanged: (callback) => window.spark.onSettingsChanged?.(callback) ?? (() => {}),
    onApplicationLocaleChanged: (callback) =>
      window.spark.onApplicationLocaleChanged?.(callback) ?? (() => {}),
    onPostUpdateReleaseNotes: (callback) => window.spark.onPostUpdateReleaseNotes(callback),
    acknowledgePostUpdateReleaseNotes: (version) =>
      window.spark.acknowledgePostUpdateReleaseNotes(version),
    skipUpdateVersion: (version) => window.spark.skipUpdateVersion?.(version) ?? Promise.resolve(),
    quitAndInstallUpdate: () => window.spark.quitAndInstallUpdate(),
    getInstalledEditors: (filePath) => window.spark.getInstalledEditors(filePath),
    getFileApplications: (target) => window.spark.getFileApplications(target),
    openFileWithApplication: (applicationId, target) =>
      window.spark.openFileWithApplication(applicationId, target),
    getApplicationIcon: (bundleId) =>
      window.spark.getApplicationIcon?.(bundleId) ?? Promise.resolve(null),
    openInEditor: (editorId, path, editorOptions) =>
      window.spark.openInEditor(editorId, path, editorOptions),
    executeDesktopCommand: (command) => window.spark.executeDesktopCommand(command),
    setApplicationLocale: (locale) => window.spark.setApplicationLocale(locale),
    setReplyLanguage: (language) => window.spark.setReplyLanguage(language),
    getSystemLocale: () =>
      window.spark.getSystemLocale?.() ??
      Promise.resolve(resolveLocaleFromLanguageTag(navigator.language)),
    setTitleBarTheme: (theme) => window.spark.setTitleBarTheme(theme),
    getDeviceId: () =>
      (window as Window & { __SPARK_DEVICE_ID__?: string }).__SPARK_DEVICE_ID__ ?? "",
  };
}
