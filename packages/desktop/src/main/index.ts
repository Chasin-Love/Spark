import { resolvePreinstalledToolsRelease } from "@spark/shared/preinstalled-tools";
import {
  spawnPreinstalledToolsProcess,
  loadPreinstalledToolsCatalog,
  type PreinstalledToolsProcessHandle,
} from "@desktop/preinstalled-tools/index.js";
import {
  BROWSER_LOCAL_PREVIEW_PRIVILEGES,
  installBrowserLocalPreview,
} from "@desktop/main/browser-local-preview/index.js";
import { createRemoteConversationTelemetryDispatcher } from "@spark/shared/conversation-telemetry";
import { installRequestSecurityDiagnostics } from "./request-security-edition/index.js";
import { createLocalTtftExporter } from "./localTtftExporter.js";
/* eslint-disable max-lines */
import "./desktopEarlyDataBaseDirBootstrap.js";
import "./desktopEarlyChromiumHardwareAccelerationBootstrap.js";
import { powerMonitor, powerSaveBlocker } from "electron";
import { crashCapturePaths } from "./appCrashCaptureBootstrap.js";
import { armsInitPromise, armsRumInitialized } from "./appARMSBootstrap.js";
import {
  onLocalDatabaseStartupReady,
  configureDatabaseStartupQuit,
} from "./databaseStartupRelay.js";
import armsRum from "@arms/rum-electron";
import { createArmsUserIdentitySync } from "./armsUserIdentity.js";
import { ensureDesktopDeviceMidSync } from "./desktopDeviceMid.js";
import {
  createDesktopContextPromptRollout,
  createElectronDesktopContextPromptConfigFetcher,
} from "./desktopContextPromptRollout.js";
import { buildBrowserViewCloseTabNotification } from "./browserView/browserCloseTabNotification.js";
import { BrowserGuestManager } from "./browserView/browserGuestManager.js";
import { createElectronBrowserWebmRecorder } from "./browserView/electronBrowserWebmRecorder.js";
import { installBrowserRestoreBootstrapProtocol } from "./browserView/browserRestoreBootstrapProtocol.js";
import {
  createLocalMediaPreviewPathRegistry,
  installLocalMediaPreviewProtocol,
  registerLocalMediaPreviewScheme,
} from "./localMediaPreviewProtocol.js";
import { createDesktopBrowserScreenshotSurfaceCoordinator } from "./browserView/browserScreenshotSurfaceCoordinatorWiring.js";
import { EMBEDDED_BROWSER_PARTITION } from "./browserDataManager.js";
import { migrateLegacyPartitionDirectories } from "./partitionMigration.js";
import { EmbeddedBrowserJavaScriptDialogController } from "./embeddedBrowserJavaScriptDialog.js";
import {
  browserOperationResetsResizeBaseline,
  resolveBrowserOperationTabId,
} from "./browserView/browserOperationIndicator.js";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  nativeImage,
  net,
  protocol,
  session,
  shell,
  webContents,
} from "electron";
import { randomUUID } from "node:crypto";
import type { UtilityProcess as ElectronUtilityProcess } from "electron";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { homedir, hostname } from "node:os";
import {
  createCredentialService,
  createSettingService,
  createTelemetryCore,
  createTelemetryMarketingParamsLoader,
  createTelemetryUserIdLoader,
  createTelemetryAuthorizationLoader,
  buildRuntimeProcessEnvPatch,
  captureLoginShellEnvSnapshot,
  getAppConfigDir,
  getConversationWorkspaceDir,
  getDataBaseDir,
  getExportLogDir,
  getSparkDataRootDir,
  normalizeRuntimeProcessEnv,
  setDataBaseDir,
  migrateApplicationStorage,
  resolveDefaultSparkAgentCommand,
  startupStorage,
} from "@spark/services/node";
import {
  desktopMenuMessageIds,
  type HostQuitBlocker,
  type Locale,
  type AppSettings,
  type appSettingsPatchSchema,
  PlatformChannels,
  SPARK_ENV,
  SPARK_PRODUCT_FLAVOR,
  SPARK_AUTO_UPDATE_ENABLED,
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  DEFAULT_LOCALE,
  toZhOrEnLocale,
  TEST_SPARK_ENDPOINT_ORIGIN,
  SPARK_VERSION,
  buildSparkEndpointUrls,
  resolveWebRemoteControlRelayWsUrl,
  gateVendorOrigin,
  resolveSparkEndpointOrigin,
  shouldEnableE2ETestBridge,
  type UpdateStatePayload,
  type TelemetryEventPayload,
  HostMessageTypes,
  InternalChannels,
} from "@spark/shared";
import { logger, webRemoteControlRelayLogger, flushLocalTtftLogs } from "./logger.js";
import { markMainLaunchAppReady } from "./desktopLaunchMarks.js";
import { createCuaPipFocusRouter, resolveCuaPipWindowKey } from "./cuaPipFocusRouter.js";
import { createDesktopTelemetryFetch } from "./desktopTelemetryFetch.js";
import {
  acknowledgePostUpdateReleaseNotes,
  getAutoUpdaterState,
  hydratePendingPostUpdateReleaseNotes,
  initAutoUpdater,
  onAutoUpdaterStateChanged,
  refreshAutoUpdaterReleaseChannel,
  resolveUpdateFeedSourceFromStartupConfig,
  syncAutoUpdaterStateToWindow,
  syncPostUpdateReleaseNotesToWindow,
  syncReadyUpdateToWindow,
} from "./autoUpdater.js";
import { BroadcastHub } from "./broadcastHub.js";
import { TaskRealtimeBus } from "./taskRealtimeBus.js";
import { createAppLaunchGate } from "./appLaunchGate.js";
import { createAppLaunchCoordinator } from "./appLaunchCoordinator.js";
import { createAppTelemetryRuntime } from "./appTelemetryRuntime.js";
import { createRendererActionTraceBroker } from "./rendererActionTraceBroker.js";
import { createRendererActionTraceExporter } from "./rendererActionTraceExporter.js";
import { registerRendererActionTraceIpc } from "./rendererActionTraceIpc.js";
import { createRendererActionTraceRollout } from "./rendererActionTraceRollout.js";
import {
  resolveAppShutdownPolicy,
  selectAppShutdownPolicy,
  type AppShutdownKind,
} from "./appShutdownPolicy.js";
import { createPrimaryWindowCoordinator } from "./primaryWindowCoordinator.js";
import { createTempTextAttachment } from "./tempTextAttachment.js";
import { flushMainE2ECoverage } from "./e2eCoverage.js";
import { resolveStartupWindowBootstrap, type StartupWindowBootstrap } from "./startupWorkspace.js";
import {
  createStartupDeepLinkConsumptionGate,
  type ExplicitStartupWorkspaceRequest,
  resolveExplicitStartupWorkspaceBootstrap,
} from "./startupWorkspaceDeepLinkGate.js";
import { createWebRemoteControlManager } from "./webRemoteControlManager.js";
import { readBootstrapApplicationLocale } from "./desktopApplicationLocaleBootstrap.js";
import {
  createMobileLogSink,
  createWebRemoteControlDeviceStorage,
  pullAndExportMobileLogs,
  runWebRemoteControlActionInRenderer,
  type MobileLogSink,
} from "#src/main/web-remote-relay/index.js";
import { createWebRemoteControlFeatureGate } from "./webRemoteControlFeatureGate.js";
import { reconnectWebRemoteControlWorkspaceInRenderer } from "./webRemoteControlRendererReconnect.js";
import { sendWebRemoteControlStatusChangedToWindow } from "./webRemoteControlStatusEvents.js";
import {
  executeDesktopCommand,
  showRendererCrashDialog,
} from "@desktop/main/desktopCommandHandlers.js";
import { clampDesktopZoomLevel, resolveDesktopZoomLevelFromFactor } from "./desktopZoom.js";
import {
  getDesktopMenuLabel as getDesktopMenuLabelByLocale,
  rebuildApplicationMenu,
  resolveSystemApplicationLocale,
  updateSparkStdioTapDevMenuState,
} from "./desktopApplicationMenu.js";
import { applyAppIcon, guardWindowNavigation } from "./desktopWindowChrome.js";
import { resolveWindowsAppUserModelIdForFlavor } from "../../scripts/desktop-product-identity.mjs";
import type { DesktopWindowSize } from "./desktopWindowSize.js";
import { installMainWindowCsp, resolveMainWindowCspMode } from "./mainWindowCsp.js";
import { existsSync } from "node:fs";
import { applyWindowsTaskbarIcon } from "./windowsTaskbarIcon.js";
import { maybeWarnArchitectureMismatch } from "./desktopArchitectureGuard.js";
import { maybeBlockStartupForForceUpdate } from "./forceUpdateGuard.js";
import { createDesktopTray, updateWindowsDesktopTrayMenu } from "./desktopTray.js";
import {
  createCloseToTrayCapabilityMonitor,
  resolveCloseToTrayBootstrapValue,
  resolveCloseToTrayRuntimeValue,
  resolveCloseToTraySupported,
} from "./desktopTraySupport.js";
import { createWindowsCuaOperationIndicator } from "./windowsCuaOperationIndicator.js";
import {
  configureDockMenu,
  createWindow,
  focusWorkspaceInExistingWindow,
  showCurrentWindowFromDock,
  syncApplicationUnreadBadge,
  handleDesktopWindowCloseRequest,
} from "./desktopWindowLifecycle.js";
import { resolveSparkBuiltinProviderConfigFilePath } from "./desktopProviderConfig.js";
import {
  getCredentialsDir,
  isDockerDaemonAvailable,
  listSSHConfigAliases,
  listAvailableDockerContainers,
  listAvailableWSLDistros,
  loadHostProcessEnvFromLocalFiles,
  resolveBundledGlmBinaryPath,
  resolveBundledSparkAgentNodeBundlePath,
  resolveRemoteAssetDirs,
  resolveSparkEndpointEnvBaseOrigin,
  desktopRuntimeEnv,
  resolvePreinstalledEntryShimPath,
  runtimeApplicationName,
  runtimeHomePath,
  runtimeSessionDataPath,
  runtimeUserDataPath,
  shouldUseElectronDefaultUserDataPath,
} from "./desktopRuntimeEnv.js";
import {
  disposeHostProcess,
  disposeHostProcessAndWait,
  listDisposingHostProcesses,
  loadWindow,
  spawnHostProcess,
} from "./desktopHostProcess.js";
import { spawnCronScheduler, type CronSchedulerHandle } from "./desktopCronScheduler.js";
import { createExtensionHostSupervisor } from "#src/main/extensionHostSupervisor.js";
import {
  clearOAuthRoutesForWindow,
  handleDeepLink,
  handleOpenWorkspacePath,
  registerDeepLinkProtocol,
  resolveExternalWorkspaceOpenDialogCopy,
} from "./desktopOAuthDeepLink.js";
import { handleSecondInstanceWorkspaceRequest } from "./desktopSecondInstanceDeepLink.js";
import { installFinderOpenFolderWorkflow } from "./desktopFinderOpenFolderWorkflow.js";
import { installWindowsOpenFolderContextMenu } from "./desktopWindowsOpenFolderContextMenu.js";
import {
  createDeepLinkSingleInstanceData,
  extractWorkspaceOpenPath,
  extractDeepLinkUrlFromArgs,
  extractOpenWorkspacePathFromArgs,
  isWorkspaceOpenUrl,
} from "./desktopDeepLinkUrl.js";
import { createRemoteWorkspaceSessionManager } from "./desktopRemoteSessions.js";
import {
  reportRemoteConnectionStateChangedToArms,
  reportRemoteDisconnectToArms,
  stopRemoteUsageArmsPeriodicSampling,
} from "./desktopRemoteUsageArmsTelemetry.js";
import { resolveCanonicalWslTarget } from "./desktopWslTargetResolver.js";
import {
  listRegisteredHostAgentProcessIds,
  setBrowserUseGuestWebContentsIdsProvider,
} from "./resourceManagerWindow.js";
import { createWebRemoteControlSharedHostAttachments } from "./webRemoteControlSharedHostAttachments.js";
import { createDesktopHelpConfigReader } from "./desktopHelpConfig.js";
import { registerPlatformIpcHandlers } from "./desktopMainIpcPlatform.js";
import { createExecutableFileOpenConfirmer } from "@desktop/main/file-open-apps/index.js";
import { registerAppControlNavigationIpc } from "#src/app-control-navigation/main.js";
import {
  loadCliMcpFromUserDirectory,
  migrateLegacyCommonMcp,
  saveCliMcpToUserDirectory,
} from "./mcpUserDirectory/index.js";
import { registerRemoteIpcHandlers } from "./desktopMainIpcRemote.js";
import {
  configureDesktopStabilityTelemetry,
  getStabilityLifecycleScene,
  notifyStabilityAppExit,
  notifyStabilityLifecycle,
  reportAgentProcessExitToArms,
  reportAgentProcessReadyToArms,
  reportAgentProcessStartToArms,
  reportAgentProcessSpawnErrorToArms,
  reportAgentProcessExceptionToArms,
  registerDesktopStabilityMonitors,
  registerStabilityMainWindow,
  scheduleReportPerfAppStartAfterMainViewReady,
} from "./desktopStabilityTelemetry.js";
import {
  configureDesktopResourceTelemetry,
  registerDesktopResourceTelemetry,
  resolveResourceUsageScene,
  stopDesktopResourceTelemetry,
} from "./desktopResourceTelemetry.js";
import { registerRendererHeapSampleIpc } from "./processResourceRendererHeapSource.js";
import {
  registerDesktopSparkDataSizeTelemetry,
  stopDesktopSparkDataSizeTelemetry,
} from "./desktopSparkDataSizeTelemetry.js";
import { configureDesktopMcpTelemetry, reportMcpTelemetryToArms } from "./desktopMcpTelemetry.js";
import {
  configureDesktopNetworkTelemetry,
  registerDesktopNetworkTelemetry,
  stopDesktopNetworkTelemetry,
} from "./desktopNetworkTelemetry.js";
import { applyDesktopChromiumNetworkPolicies } from "./desktopNetworkPolicy.js";
import { applyEmbeddedBrowserPermissionPolicy } from "./embeddedBrowserPermissionPolicy.js";
import { createEmbeddedBrowserSitePermissionStore } from "./embeddedBrowserSitePermissionStore.js";
import {
  createEmbeddedBrowserPermissionUiBridge,
  setActiveEmbeddedBrowserPermissionUiBridge,
} from "./embeddedBrowserPermissionUiBridge.js";
import { mapSparkEnvToArmsRumEnv } from "@spark/shared";
import {
  findWindowsProcessesReferencingResourceMarkers,
  probeWindowsPackagedResourceWritable,
  resolveWindowsPackagedResourceLockMarkers,
  runWindowsUpdateProcessCleanup,
  snapshotWindowsPackagedResources,
  WINDOWS_UPDATE_LOCK_RELEASE_GRACE_MS,
} from "./windowsInstallResourceLocks.js";
import { mainMemoryDiagnosticsRegistry } from "./mainMemoryDiagnostics.js";
import {
  PLUGIN_SANDBOX_PRIVILEGED_SCHEME,
  getPluginSandboxHost,
  installPluginSandboxHost,
} from "./pluginSandbox/index.js";
import {
  enablePrivateFileKeyFallback,
  observeCredentialKeyFailures,
} from "@spark/shared/credential-security";

// Fix cause: in 3.18.2, when a Windows user's Credential Manager is full, CredWrite fails and the log shows only the uniform
// "System credential storage is unavailable", with no way to tell module loading, system-store read/write or the file layer apart,
// and troubleshooting needs multiple rounds of user-side probes. Main is the system store's sole owner and registers an observer before the first credential access:
// Each key-load failure records one controlled diagnostic (stage + error code), without keys, paths or native error bodies.
observeCredentialKeyFailures((diagnostic) =>
  logger.warn("[credential] Failed to load the key from the system credential store", diagnostic),
);

// Bug cause: the system credential store may be unavailable - Linux has no Secret Service or the keyring is locked, Windows
// Credential Manager is full, macOS' authorization prompt was denied or the login keychain is locked. When Main cannot get the system key, the failure cached to
// process exit, so login saves failed forever; after a directory bound to the system store lost its key, the user could not log in until manually deleting credentials.
// Fix: Main enables it (all platforms) before the first credential access: directories with no bound source fall back to a private file key; when a bound source's key
// definitely cannot be obtained, back up and clear the credential store in the background and unbind, and the user just logs in again. No UI prompt, logs only.
// Host/built-in CLI follow Main via the credential bridge; standalone CLI and Server do not enable it.
const fallbackEnabled = enablePrivateFileKeyFallback({
  onFallback: (diagnostic) =>
    logger.warn("[credential] The system credential store is unavailable, switched to a private file key", {
      ...diagnostic,
      platform: process.platform,
    }),
  onReset: ({ status, ...event }) => {
    const detail = { ...event, platform: process.platform };
    if (status === "reset") {
      logger.info("[credential] The credential key is unavailable, backed up and reset the credential store", detail);
      // Decision (item 6, A): reset on its own, keep a backup, and tell the user. Never blocks startup.
      void app
        .whenReady()
        .then(() => dialog.showMessageBox({
          type: "info",
          title: "Spark",
          message: "Your saved logins were reset",
          detail:
            "Windows no longer had the key that unlocks your saved logins, so Spark started a fresh login store. " +
            "A full copy of the old file was kept in the same folder (its name contains \"key-unavailable\"). " +
            "Add your logins again where you need them.",
          buttons: ["OK"],
        }))
        .catch(() => undefined);
    }
    else if (status === "failed") logger.warn("[credential] The automatic credential store reset failed", detail);
    else logger.info("[credential] The automatic credential store reset was abandoned (the in-lock recheck no longer holds)", detail);
  },
});
if (!fallbackEnabled) {
  logger.warn("[credential] The credentials were accessed before the fallback was turned on, this process keeps the system credential store rules");
}

registerLocalMediaPreviewScheme(protocol, [
  PLUGIN_SANDBOX_PRIVILEGED_SCHEME,
  BROWSER_LOCAL_PREVIEW_PRIVILEGES,
]);
import { shouldOpenFixedRemoteDebuggingPort } from "./desktopSafetyPolicy.js";

const localMediaPreviewPathRegistry = createLocalMediaPreviewPathRegistry();

// e2e's remote debugging port is managed by Chromedriver; fixing it to 9229 here
// would fight the already-open Spark Dev under dev for the port, timing out to a white screen before the WebDriver session is created.
// Only local dev runs open the remote debugging port by default, and e2e is allowed to hand it to Chromedriver via an environment variable.
if (shouldOpenFixedRemoteDebuggingPort({ isPackaged: app.isPackaged, env: process.env })) {
  app.commandLine.appendSwitch("remote-debugging-port", "9229");
}

app.setName(runtimeApplicationName);
if (runtimeHomePath) {
  app.setPath("home", runtimeHomePath);
}
if (!shouldUseElectronDefaultUserDataPath) {
  if (!runtimeUserDataPath || !runtimeSessionDataPath) {
    throw new Error(
      "Desktop runtime data paths are required when Electron default userData is disabled",
    );
  }
  app.setPath("userData", runtimeUserDataPath);
  app.setPath("sessionData", runtimeSessionDataPath);
}
migrateLegacyPartitionDirectories((message) => logger.info(message));
process.title = runtimeApplicationName;
// Shows which folders this run really uses (proof for "is this the new build / old data").
logger.info(
  `[spark-paths] app=${runtimeApplicationName} userData=${app.getPath("userData")} dataRoot=${join(homedir(), ".spark")} appPath=${app.getAppPath()}`,
);

process.on("unhandledRejection", (reason) => {
  logger.error("unhandledRejection:", reason);
});

// Spark icon wiring: on Windows the taskbar needs a multi-size .ico (a 1024px PNG can fall back to the
// default Electron icon). Use build/icon.ico (packaged copy: resources/tray_icon.ico), PNG as fallback.
const windowsIcoPath = app.isPackaged
  ? join(process.resourcesPath, "tray_icon.ico")
  : join(import.meta.dirname, "../../build/icon.ico");
const windowsPngPath = app.isPackaged
  ? join(process.resourcesPath, "icon_windows.png")
  : join(import.meta.dirname, "../../build/icon_windows.png");
const iconPath =
  process.platform === "win32"
    ? existsSync(windowsIcoPath)
      ? windowsIcoPath
      : windowsPngPath
    : app.isPackaged
      ? join(process.resourcesPath, "icon.png")
      : join(import.meta.dirname, "../../build/icon.png");
const linuxDesktopIntegrationIconPath =
  process.platform === "linux"
    ? app.isPackaged
      ? join(process.resourcesPath, "icon_512x512.png")
      : join(import.meta.dirname, "../../build/icons/512x512.png")
    : iconPath;
// Cold-start race fix: the initial value is the persisted UI language in setting.json (read synchronously), not DEFAULT_LOCALE.
// It used to be assigned only after whenReady's async settings read, so requests sent before that (remote-control notification/status, telemetry, etc.)
// all carried X-Client-Language=zh-CN. On first launch with no settings file, it is settled by system language after app ready.
const bootstrapApplicationLocale = readBootstrapApplicationLocale();
let currentApplicationLocale: Locale = bootstrapApplicationLocale ?? DEFAULT_LOCALE;
// Whether the UI language is settled (one of persisted setting / system language / renderer push). Until settled,
// requests with an optional language header never carry X-Client-Language - DEFAULT_LOCALE must not impersonate the user's language.
let applicationLocaleResolved = bootstrapApplicationLocale !== undefined;
/**
 * The real-time value of the Agent reply language (docs/i18n/agent-reply-language.md). Every window has its own Local Host,
 * so Main holds it, persists it, and pushes it to all Hosts; a Host honors only the InitLocal initial value and reply-language-changed.
 * At startup, read the initial value from setting.json before spawning any Host.
 */
let currentReplyLanguage: string | null = null;
function resolveKnownApplicationLocale(): Locale | undefined {
  return applicationLocaleResolved ? currentApplicationLocale : undefined;
}
let closeToTrayOnWindows = true;
// CR-01: the tray instance creation result (module-level, read by the close-window branch). The DBus capability probe passing does not mean the Electron
// Tray was created successfully; before hiding the window the final user entry must be confirmed to really exist, or hiding means losing contact.
let desktopTrayReady = false;
// The close-to-resident-tray capability monitor (spec: docs/desktop/linux-close-to-tray.md).
// The Linux close-window branch is a synchronous callback and can only read the cache; before the first post-startup probe completes, take the safe default "unavailable".
const closeToTrayCapabilityMonitor = createCloseToTrayCapabilityMonitor({
  platform: process.platform,
});
// keep-awake: the global switch keepAwakeWhileRunning. When on, the main process holds a
// powerSaveBlocker("prevent-app-suspension"), blocking system idle sleep (it cannot prevent lid-close/manual sleep).
// No longer bound to the off-peak task activity count - the settings page "General" and the Automations entry mirror the same config.
let keepAwakeWhileRunning = false;
let powerSaveBlockerId: number | null = null;
function reconcileKeepAwakeBlocker(): void {
  const shouldBlock = keepAwakeWhileRunning;
  if (shouldBlock && powerSaveBlockerId === null) {
    powerSaveBlockerId = powerSaveBlocker.start("prevent-app-suspension");
    logger.info(`[keep-awake] powerSaveBlocker started id=${powerSaveBlockerId}`);
  } else if (!shouldBlock && powerSaveBlockerId !== null) {
    try {
      powerSaveBlocker.stop(powerSaveBlockerId);
    } catch {
      // Ignore: the id may have expired.
    }
    logger.info(`[keep-awake] powerSaveBlocker stopped id=${powerSaveBlockerId}`);
    powerSaveBlockerId = null;
  }
}

const embeddedBrowserDialogController = new EmbeddedBrowserJavaScriptDialogController({
  iconPath,
  getLocale: () => currentApplicationLocale,
  logger,
});
ipcMain.on(PlatformChannels.EmbeddedBrowserJavaScriptDialog, (event, payload: unknown) => {
  event.returnValue = embeddedBrowserDialogController.handleDialogRequest(
    event.sender.id,
    event.senderFrame?.url ?? "",
    payload,
  );
});
// browser-use CDP-on-guest pivot: the main process manages `<webview>` guests'
// webContents + CDP by key, providing the executor a ControlledView. Every execute/attach egress goes through here.
// BrowserGuestManager is a main singleton, but the tab owner carries window/workspace/session/generation;
// create/close deliver only to the owner window, and the old all-window broadcast that caused cross-window attach is forbidden.
const browserScreenshotSurfaceCoordinator = createDesktopBrowserScreenshotSurfaceCoordinator({
  fromId: (windowId) => BrowserWindow.fromId(windowId),
  fromWebContentsId: (webContentsId) => webContents.fromId(webContentsId) ?? null,
  log: (message) => logger.debug(message),
  warn: (message) => logger.warn(message),
});
const browserGuestManager = new BrowserGuestManager(
  (msg) => logger.debug(msg),
  undefined,
  (tabId, owner) => {
    const win = owner ? BrowserWindow.fromId(owner.windowId) : null;
    if (win && !win.isDestroyed()) {
      win.webContents.send(
        PlatformChannels.BrowserViewCloseTab,
        buildBrowserViewCloseTabNotification(tabId, owner),
      );
    }
  },
  (tabId, owner) => {
    const win = BrowserWindow.fromId(owner.windowId);
    if (win && !win.isDestroyed()) {
      win.webContents.send(PlatformChannels.BrowserViewReady, {
        workspaceKey: owner.workspaceKey,
        ...(owner.remoteSessionId ? { remoteSessionId: owner.remoteSessionId } : {}),
        sessionId: owner.sessionId,
        tabId,
        browserId: owner.browserId,
        browserGeneration: owner.browserGeneration,
      });
    }
  },
  (visible, owner, tabId) => {
    const win = BrowserWindow.fromId(owner.windowId);
    if (win && !win.isDestroyed()) {
      win.webContents.send(PlatformChannels.BrowserViewVisibility, {
        visible,
        workspaceKey: owner.workspaceKey,
        remoteSessionId: owner.remoteSessionId,
        sessionId: owner.sessionId,
        ...(tabId ? { tabId } : {}),
        browserId: owner.browserId,
        browserGeneration: owner.browserGeneration,
      });
    }
  },
  (viewport, owner, tabId) => {
    const win = BrowserWindow.fromId(owner.windowId);
    if (win && !win.isDestroyed()) {
      win.webContents.send(PlatformChannels.BrowserViewViewportChanged, {
        workspaceKey: owner.workspaceKey,
        ...(owner.remoteSessionId ? { remoteSessionId: owner.remoteSessionId } : {}),
        sessionId: owner.sessionId,
        tabId,
        browserId: owner.browserId,
        browserGeneration: owner.browserGeneration,
        viewport,
      });
    }
  },
  (base64Png, target) => {
    const source = nativeImage.createFromBuffer(Buffer.from(base64Png, "base64"));
    if (source.isEmpty()) return undefined;
    const resized = source.resize({
      width: target.width,
      height: target.height,
      quality: "best",
    });
    if (resized.isEmpty()) return undefined;
    return resized.toPNG().toString("base64");
  },
  browserScreenshotSurfaceCoordinator,
  {
    // Browser shell/pageState do not restore across processes, keeping the "full quit means cleared" semantics
    // and avoiding a restored shell double-attaching with a new webview. So no recoveryStore is injected;
    // the in-process residency event stays for the existing IPC compatibility layer.
    onSuspendTabRequested: (payload) => {
      const tabOwner = browserGuestManager.getTabOwner(payload.tabId);
      const win = tabOwner ? BrowserWindow.fromId(tabOwner.windowId) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(PlatformChannels.BrowserViewSuspend, payload);
      }
    },
    onRestoreTabRequested: (payload) => {
      const tabOwner = browserGuestManager.getTabOwner(payload.tabId);
      const win = tabOwner ? BrowserWindow.fromId(tabOwner.windowId) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(PlatformChannels.BrowserViewRestore, payload);
      }
    },
    onResidencyChanged: (payload) => {
      const tabOwner = browserGuestManager.getTabOwner(payload.tabId);
      const win = tabOwner ? BrowserWindow.fromId(tabOwner.windowId) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(PlatformChannels.BrowserViewRestore, payload);
      }
    },
    onRecoveryOrphanCloseRequested: ({ tabId, reason }) => {
      const tabOwner = browserGuestManager.getTabOwner(tabId);
      const win = tabOwner ? BrowserWindow.fromId(tabOwner.windowId) : null;
      if (win && !win.isDestroyed()) {
        win.webContents.send(PlatformChannels.BrowserViewCloseTab, {
          tabId,
          reason,
        });
      }
    },
    warn: (message) => logger.warn(message),
    recording: {
      createRecorder: (input) =>
        createElectronBrowserWebmRecorder(input, (message) => logger.debug(message)),
    },
  },
  // The transparent presentation of a hidden-window screenshot: showInactive + opacity 0 actively requests frames during capture.
  (windowId) => BrowserWindow.fromId(windowId),
);
setBrowserUseGuestWebContentsIdsProvider(() => browserGuestManager.listGuestWebContentsIds());

// browser-use: execute browser commands with diagnostic logs (shared by the two spawnHostProcess wirings).
// Entry/exit logs help locate stall points (like navigate loadURL hanging, CDP errors, etc.).
// CDP-on-guest pivot: execute goes through browserGuestManager (win is no longer passed - the guest is already associated by attachGuest).
async function runBrowserCommandOnView(params: {
  win: BrowserWindow;
  requestId: string;
  browserId?: string;
  browserGeneration?: number;
  controlScopeId?: string;
  sessionId: string;
  turnId?: string;
  workspaceKey?: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  clientMode?: "desktop-continuous" | "web-remote-replayable";
  sessionContext?: "live" | "cached";
  command: unknown;
}): Promise<{ ok: boolean; [k: string]: unknown }> {
  const endDialogAutomation = embeddedBrowserDialogController.beginAutomation(params.win.id);
  const command = params.command as { method?: string; tabId?: unknown } | null;
  const method = command?.method ?? "?";
  const workspaceKey =
    params.workspaceIdentity?.trim() ||
    params.workspaceKey ||
    params.workspacePath ||
    params.sessionId;
  const requestedTabId = resolveBrowserOperationTabId(command);
  const resetsResizeBaseline = browserOperationResetsResizeBaseline(command);
  const sendOperation = (tabId: string) => {
    if (params.win.isDestroyed()) return;
    params.win.webContents.send(PlatformChannels.BrowserViewOperation, {
      workspaceKey,
      ...(params.remoteSessionId ? { remoteSessionId: params.remoteSessionId } : {}),
      sessionId: params.sessionId,
      tabId,
      browserId: params.browserId ?? "legacy-iab",
      browserGeneration: params.browserGeneration ?? 0,
      resetsResizeBaseline,
    });
  };
  // Interaction note: the vast majority of Tab APIs carry an explicit tabId, so the action icon can light up before the command really executes;
  // newTab / default-tab compatibility calls wait for the manager's real meta.tabId and then resend, avoiding guessed tab identity.
  if (requestedTabId) sendOperation(requestedTabId);
  logger.debug(
    `[browser-use] execute start browserId=${params.browserId ?? "legacy-iab"} sessionId=${params.sessionId} method=${method}`,
  );
  try {
    const result = await browserGuestManager.execute(
      {
        requestId: params.requestId,
        controlScopeId: params.controlScopeId,
        browserId: params.browserId ?? "legacy-iab",
        browserGeneration: params.browserGeneration ?? 0,
        windowId: params.win.id,
        workspaceKey,
        sessionId: params.sessionId,
        ...(params.turnId ? { turnId: params.turnId } : {}),
        ...(params.remoteSessionId ? { remoteSessionId: params.remoteSessionId } : {}),
        clientMode: params.clientMode ?? "desktop-continuous",
      },
      params.command as Parameters<typeof browserGuestManager.execute>[1],
    );
    logger.debug(
      `[browser-use] execute done sessionId=${params.sessionId} method=${method} ok=${result.ok} elapsedMs=${(result as { elapsedMs?: number }).elapsedMs ?? "?"}`,
    );
    if (!requestedTabId) {
      const resolvedTabId = resolveBrowserOperationTabId(command, result);
      if (resolvedTabId) sendOperation(resolvedTabId);
    }
    return result;
  } catch (error) {
    logger.error(
      `[browser-use] execute threw sessionId=${params.sessionId} method=${method}:`,
      error,
    );
    throw error;
  } finally {
    endDialogAutomation();
  }
}
let currentDesktopZoomLevel = 0;
let currentDesktopWindowSize: DesktopWindowSize | undefined;
const preloadPath = join(import.meta.dirname, "../preload/index.cjs");
const settingsFile = join(homedir(), ".spark", "v2", "setting.json");
let activeAppShutdownPolicy = resolveAppShutdownPolicy("normal", process.platform);
let activeAppShutdownKind: AppShutdownKind | null = null;
const WINDOWS_AGENT_FORCE_KILL_TIMEOUT_MS = 2_000;

const broadcastHub = new BroadcastHub();
const taskRealtimeBus = new TaskRealtimeBus({ logger });
// Memory diagnostic counters: desktopResourceTelemetry collects once every 60s
// into the main log. The will-download listener count observes whether defaultSession leaks listeners after windows close.
mainMemoryDiagnosticsRegistry.register("taskBus", () => taskRealtimeBus.collectMemoryDiagnostics());
mainMemoryDiagnosticsRegistry.register("broadcast", () => broadcastHub.collectMemoryDiagnostics());
mainMemoryDiagnosticsRegistry.register("guest", () =>
  browserGuestManager.collectMemoryDiagnostics(),
);
mainMemoryDiagnosticsRegistry.register("app", () => ({
  windows: BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).length,
  willDownloadListeners: session.defaultSession.listenerCount("will-download"),
}));
const hostProcessLocalEnv = loadHostProcessEnvFromLocalFiles();
interface RuntimeProcessEnvPreparation {
  patchPromise: Promise<Record<string, string>>;
  fallbackPatch: Record<string, string>;
}

let runtimeProcessEnvPrewarmSequence = 0;
function createRuntimeProcessEnvPreparation(): RuntimeProcessEnvPreparation {
  const prewarmId = ++runtimeProcessEnvPrewarmSequence;
  const startedAt = Date.now();
  // Windows process.env keeps Path's original case, and after spreading into a plain object it is no longer case-insensitive.
  // dotenv merges first, the real process environment merges second, then unify into a single PATH, keeping the old Host-inherited priority semantics.
  const baseEnv = normalizeRuntimeProcessEnv(
    {
      ...hostProcessLocalEnv,
      ...process.env,
    },
    process.platform,
  );
  const fallbackPatch = buildRuntimeProcessEnvPatch(baseEnv, null, {
    platform: process.platform,
  });
  const patchPromise = captureLoginShellEnvSnapshot({
    baseEnv,
    platform: process.platform,
  }).then(
    (snapshot) => {
      const patch = buildRuntimeProcessEnvPatch(baseEnv, snapshot, {
        platform: process.platform,
      });
      if (process.platform !== "win32" && !snapshot) {
        logger.warn(
          `[startup] login shell env unavailable id=${prewarmId}; using shell-free fallback after ${Date.now() - startedAt}ms`,
        );
        return patch;
      }
      logger.info(
        `[startup] runtime process env prepared asynchronously id=${prewarmId} in ${Date.now() - startedAt}ms`,
      );
      return patch;
    },
    (error) => {
      logger.warn(
        `[startup] runtime process env prewarm failed id=${prewarmId}; using shell-free fallback`,
        error,
      );
      return fallbackPatch;
    },
  );
  return { patchPromise, fallbackPatch };
}

// The first window starts collecting at Main import; later windows refresh individually, avoiding permanently reusing the shell snapshot from process start.
let initialRuntimeProcessEnvPreparation: RuntimeProcessEnvPreparation | null =
  createRuntimeProcessEnvPreparation();
function takeRuntimeProcessEnvPreparation(): RuntimeProcessEnvPreparation {
  const initialPreparation = initialRuntimeProcessEnvPreparation;
  if (initialPreparation) {
    initialRuntimeProcessEnvPreparation = null;
    return initialPreparation;
  }
  return createRuntimeProcessEnvPreparation();
}
const forceQuitRef = { current: false };
const explicitQuitRef = { current: false };
let appQuitPreparationInFlight: Promise<void> | null = null;
let hasPreparedAppQuit = false;
const windowWorkspaceMap = new Map<number, Set<string>>();
const windowTaskRealtimeHostIdMap = new Map<number, string>();
const windowUnreadCountMap = new Map<number, number>();
const windowHostProcessMap = new Map<number, ElectronUtilityProcess>();
const cuaPipFocusRouter = createCuaPipFocusRouter({
  send: (windowId, event) => {
    windowHostProcessMap.get(windowId)?.postMessage({
      type: HostMessageTypes.CuaPipFocusChanged,
      event,
    });
  },
});
const hostRunningTaskCountMap = new Map<ElectronUtilityProcess, number>();
const hostQuitBlockersMap = new Map<ElectronUtilityProcess, HostQuitBlocker[]>();
const windowsCuaOperationIndicator = createWindowsCuaOperationIndicator({
  platform: process.platform,
  getLocale: () => currentApplicationLocale,
  logger,
});

// The resident cron scheduler process handle; spawned after app ready, destroyed before exit.
let cronScheduler: CronSchedulerHandle | null = null;
let preinstalledToolsProcess: PreinstalledToolsProcessHandle | undefined;
// The app's single extension process supervisor (docs/plugins/extension-host.md section 12.1).
// Created before any window, so every Window Host can be registered; the extension process spawns only when the first Window Host is ready.
// Read the settings page's network egress once before every extension process start (section 18.1 H3); the read happens at spawn time, later than mainSettingService init.
let extensionHostSupervisor: ReturnType<typeof createExtensionHostSupervisor> | null =
  createExtensionHostSupervisor({
    logger,
    readNetworkSettings: async () => {
      const settings = await mainSettingService.get();
      return {
        httpProxy: settings.httpProxy,
        noProxy: settings.httpProxyNoProxy,
        caCertPath: settings.httpProxyCaCertPath,
      };
    },
  });
// host -> main scheduled-task dispatch results, handed to the scheduler for settlement. Forwarded via a module variable to avoid spawn-order coupling.
function forwardCronRunResult(
  result: Parameters<CronSchedulerHandle["handleCronRunResult"]>[0],
): void {
  cronScheduler?.handleCronRunResult(result);
}
function forwardOffPeakRunResult(
  result: Parameters<CronSchedulerHandle["handleOffPeakRunResult"]>[0],
): void {
  cronScheduler?.handleOffPeakRunResult(result);
}
function wakeCronScheduler(automationId: string): void {
  cronScheduler?.wake(automationId);
}
function wakeOffPeakScheduler(offPeakTaskId?: string): void {
  // Reuse the same scheduler-wake channel (one tick covers both the cron and off-peak branches), differing only in log label.
  cronScheduler?.wake(`offpeak:${offPeakTaskId ?? "sync"}`);
}
// Pick a local host to execute the dispatch: this phase's local workspace has any local window host's createTask spawn/reuse the agent by path.
function resolveCronDispatchHost(): ElectronUtilityProcess | null {
  const first = windowHostProcessMap.values().next();
  return first.done ? null : first.value;
}
const disposingHostProcessTimers = new WeakMap<
  ElectronUtilityProcess,
  ReturnType<typeof setTimeout>
>();
const webRemoteControlManagerRef = {
  current: null as ReturnType<typeof createWebRemoteControlManager> | null,
};
let updateStatusWindow: BrowserWindow | null = null;
const closingUpdateStatusWindows = new WeakSet<BrowserWindow>();
const UPDATE_STATUS_WINDOW_WIDTH = 512;
const UPDATE_STATUS_WINDOW_COMPACT_HEIGHT = 205;
const UPDATE_STATUS_WINDOW_PROGRESS_HEIGHT = 224;
const UPDATE_STATUS_WINDOW_READY_HEIGHT = UPDATE_STATUS_WINDOW_PROGRESS_HEIGHT - 54;
const UPDATE_STATUS_WINDOW_TRAFFIC_LIGHT_POSITION = { x: 10, y: 10 } as const;
const mainSettingService = createSettingService();
const webRemoteControlCredentialService = createCredentialService();
const appLaunchGate = createAppLaunchGate();
const appLaunchCoordinator = createAppLaunchCoordinator(appLaunchGate);
const appTelemetryCredentialService = createCredentialService();
const autoUpdateCredentialService = createCredentialService();
async function resolveCurrentSparkEndpointOrigin() {
  return resolveSparkEndpointOrigin({
    env: SPARK_ENV,
    envBaseOrigin: resolveSparkEndpointEnvBaseOrigin(hostProcessLocalEnv),
    overrideOrigin: (await mainSettingService.get()).sparkEndpointOrigin,
    gateEnv: { ...hostProcessLocalEnv, ...process.env },
  });
}
let desktopContextPromptRollout: ReturnType<typeof createDesktopContextPromptRollout> | undefined;
function resolveDesktopContextPromptEnabledForHost(): boolean {
  const rollout = desktopContextPromptRollout;
  if (!rollout) {
    return false;
  }
  // Host creation also triggers an expiry refresh but only reads the current snapshot; a network request must not block Local/Remote Host.
  void rollout.refresh();
  return rollout.getSnapshot().enabled;
}

// The bounded rollout-decision gate before the first Host is created. The Host/Agent presentation surface freezes at process start
// (services/node.ts top-level const + CLI --surface), while the rollout request is a side path that does not block the Host. If the first
// Host fork precedes the request's resolve, a success (enabled:true) has no reachable effect path on the already-frozen Host/Agent.
// Give the "success result" a bounded effect path here: await one decision (<=2s) before the first Host fork; on failure/timeout continue with the current
// snapshot (desktopContextPrompt fail-open). first-only permanently
// latches - later Host forks await the already-resolved promise (nearly 0ms), and each resolve*ForHost()
// synchronously reads the refreshed live snapshot.
const DESKTOP_FIRST_HOST_SPAWN_DECISION_TIMEOUT_MS = 2_000;
let firstHostSpawnDecisionPromise: Promise<void> | null = null;
function awaitFirstHostSpawnDecision(): Promise<void> {
  if (firstHostSpawnDecisionPromise) {
    return firstHostSpawnDecisionPromise;
  }
  firstHostSpawnDecisionPromise = (async () => {
    const rollout = desktopContextPromptRollout;
    if (!rollout) {
      return;
    }
    try {
      const decision = await rollout.awaitFirstDecision(
        DESKTOP_FIRST_HOST_SPAWN_DECISION_TIMEOUT_MS,
      );
      logger.info("[desktop-context-prompt] first host spawn decision resolved", {
        enabled: decision.enabled,
        configVersion: decision.configVersion,
      });
    } catch (error) {
      // awaitFirstDecision never rejects (refresh internally catches + falls back to the snapshot on timeout); this is only a backstop.
      logger.warn("[desktop-context-prompt] first host spawn decision failed, fail-open", {
        error,
      });
    }
  })();
  return firstHostSpawnDecisionPromise;
}
const appTelemetryCore = createTelemetryCore({
  loadUserId: createTelemetryUserIdLoader(appTelemetryCredentialService),
  loadAuthorization: createTelemetryAuthorizationLoader(appTelemetryCredentialService),
  loadMarketingParams: createTelemetryMarketingParamsLoader(appTelemetryCredentialService),
  resolveSparkEndpointOrigin: resolveCurrentSparkEndpointOrigin,
  // Telemetry's language takes Main's real-time UI language, not the renderer's Intl system language; it does not overwrite before settled.
  resolveClientLanguage: resolveKnownApplicationLocale,
  fetchImpl: createDesktopTelemetryFetch({
    fetch: (input, init) => net.fetch(input instanceof URL ? input.toString() : input, init),
  }),
});
const appTelemetryRuntime = createAppTelemetryRuntime({
  telemetryCore: appTelemetryCore,
  appLaunchCoordinator,
});

const reportRemoteConversationTelemetry = createRemoteConversationTelemetryDispatcher(
  async (event) => {
    const locale = Intl.DateTimeFormat().resolvedOptions();
    const context = appTelemetryRuntime.getLatestRendererContext() ?? {
      clientTimezone: locale.timeZone,
      // The UI language is used even without a renderer context; TelemetryCore overwrites by UI language again at send time.
      clientLanguage: currentApplicationLocale,
      screenResolution: "",
    };
    await appTelemetryCore.reportEvent({ ...event, context });
  },
  appTelemetryCore.trackPendingReport,
);

function reportRemoteUsageEventForRenderer(rendererId: number, event: TelemetryEventPayload): void {
  const context =
    appTelemetryRuntime.getRendererContext(rendererId) ??
    appTelemetryRuntime.getLatestRendererContext();
  if (!context) {
    logger.warn("[remote-usage-telemetry] renderer context unavailable", {
      elementName: event.elementName,
      rendererId,
    });
    return;
  }
  // The final failure is recorded as one redacted warning by TelemetryCore; here only the remote-connection main chain is isolated.
  void appTelemetryCore.reportEvent({ context, ...event }).catch(() => {});
}

function syncAppTelemetryInteractiveState(): void {
  appTelemetryRuntime.setInteractive(
    getApplicationWindowsExcludingCuaIndicator().some(
      (win) => !win.isDestroyed() && win.isVisible() && win.isFocused(),
    ),
  );
  // Sign-out/account switching happens in the host child process with no immediate signal to main; refresh ARMS user.name as a backstop on window focus.
  // Skip when the SDK is uninitialized (telemetry off or init failed): an uninitialized setConfig throws synchronously,
  // and throwing inside browser-window-focus/blur would interrupt window creation.
  if (armsRumInitialized) {
    void armsUserIdentitySync.refresh();
  }
}

app.on("browser-window-focus", (_event, win) => {
  syncAppTelemetryInteractiveState();
  rebuildMenu();
  // Host-less Spark windows like Settings/Update also count as foreground: the router first clears the old workspace Host to null,
  // then silently drops the new Host-less window fact, avoiding the old session's PiP continuing to show.
  cuaPipFocusRouter.focusWindow(resolveCuaPipWindowKey(win));
});
app.on("browser-window-blur", (_event, win) => {
  syncAppTelemetryInteractiveState();
  cuaPipFocusRouter.blurWindow(resolveCuaPipWindowKey(win));
});
app.on("browser-window-created", (_event, win) => {
  const windowKey = resolveCuaPipWindowKey(win);
  win.once("closed", () => cuaPipFocusRouter.removeWindow(windowKey));
});

const remoteSessionManager = createRemoteWorkspaceSessionManager({
  logger,
  windowHostProcessMap,
  resolveRemoteAssetDirs: () =>
    resolveRemoteAssetDirs({ locale: currentApplicationLocale }, hostProcessLocalEnv),
  resolveWslTarget: resolveCanonicalWslTarget,
  reportRemoteConnectionStateChanged: reportRemoteConnectionStateChangedToArms,
  reportRemoteDisconnect: reportRemoteDisconnectToArms,
  webRemoteControlManagerRef,
});

// Reuse the existing read-only account entry; HTTP runs on main's Node fetch and does not trigger a host OAuth sign-out.
const loadRemoteControlUserId = createTelemetryUserIdLoader(webRemoteControlCredentialService);
const loadRemoteControlAuthorization = createTelemetryAuthorizationLoader(
  webRemoteControlCredentialService,
);
const webRemoteControlSharedHostAttachments = createWebRemoteControlSharedHostAttachments({
  windowHostProcessMap,
  attachRemoteWorkspaceSessionHost: remoteSessionManager.attachRemoteWorkspaceSessionHost,
  logger,
});
const deviceMid = ensureDesktopDeviceMidSync();
// Help and rollout share the current credential source but each maintains its own trimmed config cache.
const readHelpConfig = createDesktopHelpConfigReader({
  resolveZcodeJwtToken: () => autoUpdateCredentialService.load("sparkjwttoken"),
  appVersion: SPARK_VERSION || app.getVersion(),
  deviceMid,
  getClientLanguage: () => currentApplicationLocale,
  resolveEndpointOrigin: resolveCurrentSparkEndpointOrigin,
});
// The same /api/v1/client/configs fetcher serves both rollouts (request params and auth are identical,
// each caching/deduping independently, and the server distinguishes features by data.configs.<key>).
const electronClientConfigsFetcher = createElectronDesktopContextPromptConfigFetcher({
  resolveZcodeJwtToken: () => autoUpdateCredentialService.load("sparkjwttoken"),
  appVersion: SPARK_VERSION || app.getVersion(),
  deviceMid,
  getClientLanguage: () => currentApplicationLocale,
  resolveEndpointOrigin: resolveCurrentSparkEndpointOrigin,
});
desktopContextPromptRollout = createDesktopContextPromptRollout({
  fetchConfig: electronClientConfigsFetcher,
  logger,
});
const rendererActionTraceRollout = createRendererActionTraceRollout({
  fetchConfig: electronClientConfigsFetcher,
  logger,
});
const localTtftExporter = createLocalTtftExporter({
  env: { ...hostProcessLocalEnv, ...process.env },
  version: SPARK_VERSION || app.getVersion(),
  logger,
});
ipcMain.on(PlatformChannels.ReportLocalTtftBatch, (_event, batch: unknown) =>
  localTtftExporter.enqueue(batch),
);
const rendererActionTraceBroker = createRendererActionTraceBroker({
  exporter: createRendererActionTraceExporter({
    ...hostProcessLocalEnv,
    ...process.env,
  }),
  logger,
});
let disposeRendererActionTraceIpc: (() => void) | undefined;
const armsUserIdentitySync = createArmsUserIdentitySync({
  deviceMid,
  setUser: (user) => armsRum.setConfig("user", user),
});
const webRemoteControlAppVersion = SPARK_VERSION || app.getVersion();
// Vendor master switch: the static default origin is the inert address unless SPARK_ALLOW_VENDOR_ENDPOINTS=1.
const gatedDefaultSparkEndpointOrigin = gateVendorOrigin(DEFAULT_SPARK_ENDPOINT_ORIGIN, {
  ...hostProcessLocalEnv,
  ...process.env,
});
const defaultSparkEndpointUrls = buildSparkEndpointUrls(gatedDefaultSparkEndpointOrigin, {
  appVersion: webRemoteControlAppVersion,
});
const webRemoteControlRelayWsEnvOverride =
  process.env["SPARK_WEB_REMOTE_CONTROL_RELAY_WS_URL"]?.trim();
const webRemoteControlUrlEnvOverride = process.env["SPARK_WEB_REMOTE_CONTROL_URL"]?.trim();

function extractOpenWorkspacePathFromDeepLinkUrl(url: string): string | null {
  try {
    const parsedUrl = new URL(url);
    return isWorkspaceOpenUrl(parsedUrl) ? extractWorkspaceOpenPath(parsedUrl) : null;
  } catch {
    return null;
  }
}

const startupOpenWorkspaceArgPath = extractOpenWorkspacePathFromArgs(process.argv);
const startupProtocolUrl = extractDeepLinkUrlFromArgs(process.argv);
const startupDeepLinkWorkspacePath = startupOpenWorkspaceArgPath
  ? null
  : extractOpenWorkspacePathFromDeepLinkUrl(startupProtocolUrl ?? "");
const startupDeepLinkConsumptionGate = createStartupDeepLinkConsumptionGate(startupProtocolUrl);
let startupOpenWorkspaceRequest: ExplicitStartupWorkspaceRequest | null =
  startupOpenWorkspaceArgPath
    ? { path: startupOpenWorkspaceArgPath, source: "open-workspace-arg" }
    : startupDeepLinkWorkspacePath
      ? { path: startupDeepLinkWorkspacePath, source: "deep-link" }
      : null;

// The phone real-time log's on-disk directory: placed under logs/, so "export logs" picks it up automatically.
function getMobileRealtimeLogDir(): string {
  return join(getAppConfigDir(), "logs", "mobile");
}
let mobileLogSink: MobileLogSink | undefined;
// Created when the first mobile-log arrives: the data directory is final only after startup, so the path must not be frozen at module load.
function getMobileLogSink(): MobileLogSink {
  mobileLogSink ??= createMobileLogSink({ rootDir: getMobileRealtimeLogDir(), logger });
  return mobileLogSink;
}

const webRemoteControlManager = createWebRemoteControlManager({
  mobileLogSink: { append: (target, events) => getMobileLogSink().append(target, events) },
  getEndpointUrls: async () => {
    const derived = buildSparkEndpointUrls(await resolveCurrentSparkEndpointOrigin(), {
      appVersion: webRemoteControlAppVersion,
    });
    return {
      ...derived,
      relayWsUrl: resolveWebRemoteControlRelayWsUrl({
        endpointOrigin: derived.origin,
        overrideUrl: webRemoteControlRelayWsEnvOverride,
      }),
      remoteUrl: webRemoteControlUrlEnvOverride || derived.remoteUrl,
    };
  },
  relayWsUrl: resolveWebRemoteControlRelayWsUrl({
    endpointOrigin: gatedDefaultSparkEndpointOrigin,
    overrideUrl: webRemoteControlRelayWsEnvOverride,
  }),
  mobileRemoteControlUrl: webRemoteControlUrlEnvOverride || defaultSparkEndpointUrls.remoteUrl,
  // Remote-control notification polling starts at module load, and carries no language header before the UI language settles (no default-Chinese impersonation).
  getClientLanguage: resolveKnownApplicationLocale,
  deviceMid,
  deviceName: hostname(),
  appVersion: webRemoteControlAppVersion,
  getLogin: async () => {
    const userId = await loadRemoteControlUserId();
    const authorization = await loadRemoteControlAuthorization(userId);
    return authorization ? { userId, jwt: authorization.slice("Bearer ".length) } : undefined;
  },
  deviceStorage: createWebRemoteControlDeviceStorage({
    deleteLegacyCredential: () =>
      webRemoteControlCredentialService.delete("web-remote-control:external-relay:pass_hash"),
    loadSettings: () => mainSettingService.get(),
    patchSettings: (patch) => mainSettingService.update(patch),
  }),
  startupRestoreStorageProvider: {
    load: async () => (await mainSettingService.get()).webRemoteControlLastEnabledContext,
    save: async (context) => {
      await mainSettingService.update({
        webRemoteControlLastEnabledContext: {
          workspacePath: context.workspacePath,
          workspaceIdentity: context.workspaceIdentity,
          initialTaskId: context.initialTaskId,
        },
      });
    },
    clear: async () => {
      await mainSettingService.update({
        webRemoteControlLastEnabledContext: undefined,
      });
    },
  },
  featureGate: createWebRemoteControlFeatureGate(),
  logger,
  relayMessageLogger: webRemoteControlRelayLogger,
  platformHandlers: {
    isDockerAvailable: () => isDockerDaemonAvailable(),
    listWSLDistros: () => listAvailableWSLDistros(),
    listDockerContainers: () => listAvailableDockerContainers(),
    listSSHConfigAliases: () => listSSHConfigAliases(),
    createTempTextAttachment: (payload) => createTempTextAttachment(payload),
    loadMcpFromUserDirectory: (payload) => loadCliMcpFromUserDirectory(payload),
    saveMcpToUserDirectory: async (payload) => {
      try {
        await saveCliMcpToUserDirectory(payload);
        return { success: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[web-remote-control] MCP save failed", message);
        return { success: false, error: message };
      }
    },
    migrateLegacyCommonMcp: (payload) => migrateLegacyCommonMcp(payload),
  },
  reconnectWorkspace: reconnectWebRemoteControlWorkspaceInRenderer,
  runRendererAction: runWebRemoteControlActionInRenderer,
  prepareProjectWorkspace: async (windowId, project, requestId) => {
    const win = BrowserWindow.fromId(windowId);
    if (!win || win.isDestroyed()) throw new Error("The project navigation window was closed");
    return remoteSessionManager.prepareProjectWorkspace(win, project, requestId);
  },
  cancelProjectPreparation: (windowId, requestId) => {
    const win = BrowserWindow.fromId(windowId);
    if (win && !win.isDestroyed())
      remoteSessionManager.cancelPendingRemoteWorkspaceSessionsForWindow(
        win.webContents.id,
        "mobile-navigation-superseded",
        requestId,
      );
  },
  reportRendererTelemetryEvent: (event) => {
    void appTelemetryCore.reportEvent(event).catch(() => {});
  },
  reportRemoteUsageEvent: (windowId, event) => {
    const win = BrowserWindow.fromId(windowId);
    if (!win || win.webContents.isDestroyed()) {
      return;
    }
    reportRemoteUsageEventForRenderer(win.webContents.id, event);
  },
  onStatusChanged: (windowId, status) => {
    sendWebRemoteControlStatusChangedToWindow(BrowserWindow.fromId(windowId), status);
  },
  attachWorkspaceHost: webRemoteControlSharedHostAttachments.attachWorkspaceHost,
  setTerminalOwner: webRemoteControlSharedHostAttachments.setTerminalOwner,
  releaseWorkspaceHostAttachment: webRemoteControlSharedHostAttachments.releaseAttachment,
  disposeWorkspaceHostAttachmentsForWindow: (windowId) =>
    webRemoteControlSharedHostAttachments.disposeWindow(windowId),
  disposeWorkspaceHostAttachmentsForRemoteSession: (remoteSessionId) =>
    webRemoteControlSharedHostAttachments.disposeRemoteSession(remoteSessionId),
});
webRemoteControlManagerRef.current = webRemoteControlManager;
webRemoteControlManager.startNotifications();
broadcastHub.onMobilePushRun = (run) => webRemoteControlManager.observeNotificationRun(run);
// The owner must confirm synchronously when the event arrives; the switch and locale are read asynchronously by MobilePushConnection after confirmation.
broadcastHub.onMobilePushEvent = (event) =>
  webRemoteControlManager.sendNotification(event, () =>
    mainSettingService.get().then(
      (settings) => ({
        enabled: settings.mobilePushEnabled !== false,
        // The phone push contract has only Chinese and English copy; non-Chinese UI languages push English.
        locale: toZhOrEnLocale(settings.locale),
      }),
      () => {
        logger.warn("[mobile-push] notification settings unavailable");
        throw new Error("settings_unavailable");
      },
    ),
  );
app
  .whenReady()
  .then(() => powerMonitor.on("resume", () => void webRemoteControlManager.refreshNotifications()));
app.on("will-quit", () => webRemoteControlManager.disposeNotifications());

let forceUpdateMainWindowCreationBlocked = false;

function resolveExternalWorkspaceConfirmationCopy() {
  const effectiveLocale =
    currentApplicationLocale === DEFAULT_LOCALE && app.isReady()
      ? resolveSystemApplicationLocale()
      : currentApplicationLocale;
  return resolveExternalWorkspaceOpenDialogCopy(effectiveLocale);
}

function focusForceUpdateGateWindow() {
  const gateWindow = getApplicationWindowsExcludingCuaIndicator()[0];
  if (!gateWindow) {
    return;
  }

  if (gateWindow.isMinimized()) {
    gateWindow.restore();
  }
  if (!gateWindow.isVisible()) {
    gateWindow.show();
  }
  gateWindow.focus();
}

const primaryWindowCoordinator = createPrimaryWindowCoordinator({
  listWindows: getApplicationWindowsExcludingCuaIndicator,
  resolveStartupWindowBootstrap: () => {
    if (startupOpenWorkspaceRequest) {
      const request = startupOpenWorkspaceRequest;
      startupOpenWorkspaceRequest = null;
      startupDeepLinkConsumptionGate.markStartupRequestConsumed(request);
      const explicitBootstrap = resolveExplicitStartupWorkspaceBootstrap(request, {
        confirmationCopy: resolveExternalWorkspaceConfirmationCopy(),
        logger,
      });
      if (explicitBootstrap) {
        return Promise.resolve(explicitBootstrap);
      }
    }

    return resolveStartupWindowBootstrap({
      settingsFile,
      // dataBaseDir may be overridden during the bootstrap settings phase, so its value must be taken when the startup workspace is actually resolved.
      conversationWorkspaceDir: getConversationWorkspaceDir(),
      logger,
    });
  },
  createWindow: (startupBootstrap) => {
    logger.info("[b4diag] launch-controller createWindow invoked");
    createWindowInstance(startupBootstrap);
  },
  canCreateWindow: (reason) => {
    if (!forceUpdateMainWindowCreationBlocked) {
      return true;
    }

    // After a forced upgrade hits, Dock/tray/activate/deep link must not bypass the app-ready gate to create the old-version main UI.
    logger.warn(`[force-update] Blocked the main window creation entry: ${reason}`);
    focusForceUpdateGateWindow();
    return false;
  },
  logger,
});

function markForceQuit(reason: string) {
  if (forceQuitRef.current) {
    return;
  }

  forceQuitRef.current = true;
  logger.info(`[app-quit] forceQuit enabled (${reason})`);
}

function markExplicitQuit(reason: string) {
  explicitQuitRef.current = true;
  logger.info(`[app-quit] explicit quit requested (${reason})`);
}

function syncCloseToTrayOnWindows(value: unknown) {
  if (typeof value !== "boolean") {
    return;
  }

  closeToTrayOnWindows = value;
  logger.info(`[settings] closeToTrayOnWindows=${value}`);
}

function syncImmediateAppSettings(patch: ReturnType<typeof appSettingsPatchSchema.parse>) {
  syncCloseToTrayOnWindows(patch.closeToTrayOnWindows);

  if (typeof patch.keepAwakeWhileRunning === "boolean") {
    keepAwakeWhileRunning = patch.keepAwakeWhileRunning;
    reconcileKeepAwakeBlocker();
  }

  if (typeof patch.receivePreviewUpdates === "boolean") {
    // receivePreviewUpdates is written into setting.json by the renderer host.
    // The main process's auto-updater does not subscribe to host settings changes, so it must refresh the manifest channel via this immediate syncAppSettings channel.
    refreshAutoUpdaterReleaseChannel(
      patch.receivePreviewUpdates,
      "settings receivePreviewUpdates changed",
    );
  }

  if (patch.shortcutBindings !== undefined) {
    // Shortcut rebinding:
    // the persist has finished (useSettings.update awaits settingService.update before entering this channel),
    // so rebuild the app menu accelerators here and notify all windows to refresh the settings snapshot - other windows'
    // useAppKeyboard effective tables and the settings page update along. Precedent: setAutoDownloadAndInstallUpdates' all-window broadcast.
    rebuildMenu();
    for (const win of getApplicationWindowsExcludingCuaIndicator()) {
      if (!win.isDestroyed()) {
        win.webContents.send(PlatformChannels.SettingsChanged);
      }
    }
  }
}

async function getAutoUpdatePreferences() {
  const settings = await mainSettingService.get();
  return {
    autoDownloadAndInstallUpdates: settings.autoDownloadAndInstallUpdates ?? false,
  };
}

/**
 * Save the Agent reply language (empty string clears). Persist first: an invalid value (settings schema validation, <=256) or a failed write throws to the settings page,
 * with memory and all Hosts keeping the old value; on success, update memory and push. With consecutive saves the write queue finishes in order, and memory ends up equal to the later value.
 */
async function applyReplyLanguage(raw: string) {
  const language = raw.trim() || null;
  // An in-process call does not go through RPC, so undefined is not swallowed: the field is empty after merging and is deleted from setting.json.
  await mainSettingService.update({ replyLanguage: language ?? undefined });
  currentReplyLanguage = language;
  for (const child of windowHostProcessMap.values()) {
    child.postMessage({ type: HostMessageTypes.ReplyLanguageChanged, replyLanguage: language });
  }
  for (const win of getApplicationWindowsExcludingCuaIndicator()) {
    if (!win.isDestroyed()) {
      win.webContents.send(PlatformChannels.SettingsChanged);
    }
  }
}

async function setAutoDownloadAndInstallUpdates(enabled: boolean) {
  await mainSettingService.update({
    autoDownloadAndInstallUpdates: enabled,
  });
  syncImmediateAppSettings({
    autoDownloadAndInstallUpdates: enabled,
  });
  for (const win of getApplicationWindowsExcludingCuaIndicator()) {
    if (!win.isDestroyed()) {
      win.webContents.send(PlatformChannels.SettingsChanged);
    }
  }
}

async function prepareAppQuit(reason: string, kind: AppShutdownKind = "normal"): Promise<void> {
  const selection = selectAppShutdownPolicy(activeAppShutdownKind, kind, process.platform);
  activeAppShutdownKind = selection.kind;
  activeAppShutdownPolicy = selection.policy;
  if (selection.upgraded && (hasPreparedAppQuit || appQuitPreparationInFlight)) {
    // An update request may arrive later than the normal exit barrier. The already-created 4s timer cannot be extended by changing global policy;
    // explicitly keep the existing budget and let the update continue into fail-open resource scanning and the installer.
    logger.warn(
      `[app-quit] update install joined an existing normal shutdown barrier (${reason}); existing timers keep their original budget`,
    );
  }
  if (hasPreparedAppQuit) {
    return;
  }
  if (appQuitPreparationInFlight) {
    await appQuitPreparationInFlight;
    return;
  }

  markForceQuit(reason);
  windowsCuaOperationIndicator.dispose();
  browserScreenshotSurfaceCoordinator.dispose();
  // Bug root cause: after resource samples moved to a 5-minute window, exiting still calling stop directly would clear not-yet-full windows.
  // On exit, only drain the existing role / Agent in-memory windows; start no new sampling, directory scan or external probe.
  stopDesktopResourceTelemetry({ flushPendingWindows: true });
  stopDesktopSparkDataSizeTelemetry();
  stopDesktopNetworkTelemetry();
  stopRemoteUsageArmsPeriodicSampling();
  disposeRendererActionTraceIpc?.();
  disposeRendererActionTraceIpc = undefined;
  notifyStabilityAppExit(
    getStabilityLifecycleScene() === "update_install" ? "update_install" : "app_quit",
    logger,
    { exitCode: 0, exitKind: "normal" },
  );

  const preinstalledToolsToDispose = preinstalledToolsProcess;
  preinstalledToolsProcess = undefined;
  const cronSchedulerToDispose = cronScheduler;
  cronScheduler = null;
  const extensionHostToDispose = extensionHostSupervisor;
  extensionHostSupervisor = null;

  const hostProcesses = [
    ...new Set([...windowHostProcessMap.values(), ...listDisposingHostProcesses()]),
  ];
  logger.info(
    `[app-quit] waiting for host process cleanup (${reason}), kind=${activeAppShutdownKind}, hosts=${hostProcesses.length}, forceKillDelayMs=${activeAppShutdownPolicy.forceKillDelayMs}, waitTimeoutMs=${activeAppShutdownPolicy.waitTimeoutMs}`,
  );

  appQuitPreparationInFlight = Promise.all([
    preinstalledToolsToDispose?.dispose(),
    // Starting a window-size write after the exit barrier finished could leave setting.json.lock behind before app.exit.
    // The size is already saved on resize debounce or maximized-state change; the exit barrier creates no new size write.
    // Fix cause: Main used to not wait for in-flight /event/report, so even a normal exit dropped events outright.
    // Enter the existing barrier in parallel with other owners, waiting at most 2 seconds, avoiding telemetry serially inflating the exit budget.
    appTelemetryCore.flushPendingReports({ timeoutMs: 2_000 }),
    localTtftExporter.shutdown(),
    flushLocalTtftLogs(),
    rendererActionTraceBroker.shutdown().catch((error) => {
      logger.warn(`[app-quit] renderer action trace shutdown failed (${reason}):`, error);
    }),
    // The old flow waited for Cron's 1.5s deadline first, then started the Host timer, serially inflating the declared
    // 4.5s/9s total exit budget. The two owner kinds have no shutdown dependency, so they enter the same barrier in parallel.
    (async () => {
      try {
        await cronSchedulerToDispose?.dispose();
      } catch (error) {
        logger.warn(`[app-quit] cron scheduler dispose failed (${reason}):`, error);
      }
    })(),
    // The extension process has no shutdown dependency with Host or Cron and enters the same barrier in parallel; it force-kills itself within 1.5 seconds, not inflating the exit budget.
    (async () => {
      try {
        await extensionHostToDispose?.dispose();
      } catch (error) {
        logger.warn(`[app-quit] extension host dispose failed (${reason}):`, error);
      }
    })(),
    // remote sessions, attachments and transports are all held by the window Host; clean up
    // Main's request associations here first, then the per-window single Host's shutdown barrier below releases the real connections and Agent.
    remoteSessionManager.disposeAllAndWaitForAppShutdown(reason),
    ...hostProcesses.map((child, index) =>
      disposeHostProcessAndWait(
        child,
        `${reason}-${index + 1}`,
        disposingHostProcessTimers,
        logger,
        {
          forceKillDelayMs: activeAppShutdownPolicy.forceKillDelayMs,
          waitTimeoutMs: activeAppShutdownPolicy.waitTimeoutMs,
        },
      ),
    ),
  ])
    .then(() => {
      logger.info(`[app-quit] host process cleanup completed (${reason})`);
    })
    .catch((error) => {
      logger.error(`[app-quit] host process cleanup failed (${reason}):`, error);
    })
    .finally(() => {
      // before-quit is a synchronous event. If main just sent Dispose and kept quitting,
      // the host would be taken down before the agent process tree's SIGTERM/SIGKILL backstop finished, and zcode-cli would be adopted by init as a leftover process.
      // Intercept the first exit here, waiting for the host cleanup to finish before letting the second app.quit through.
      hasPreparedAppQuit = true;
      appQuitPreparationInFlight = null;
    });

  await appQuitPreparationInFlight;
}

function exitPreparedApp(reason: string): never | void {
  logger.info(`[app-quit] exiting prepared app (${reason})`);
  if (process.env.SPARK_E2E_RUN_ID?.trim()) {
    flushMainE2ECoverage((error) => {
      logger.warn("[e2e-coverage] main coverage flush failed", error);
    });
    // While ChromeDriver is executing deleteSession, Electron app.exit(0)
    // and in-process process.kill may both be swallowed by the Electron lifecycle. Only when the E2E
    // run identity is explicit and prepareAppQuit has finished host/agent reclaim does this start a standalone system
    // command to terminate the current PID; it does not scan by name and affects neither product exit nor the next session.
    const killer =
      process.platform === "win32"
        ? spawn("taskkill", ["/PID", String(process.pid), "/F"], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          })
        : spawn("kill", ["-9", String(process.pid)], {
            detached: true,
            stdio: "ignore",
          });
    killer.unref();
    return;
  }
  app.exit(0);
}

function getRunningAgentSessionCount() {
  return [...hostRunningTaskCountMap.values()].reduce((total, count) => total + count, 0);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, Math.max(ms, 0));
    timer.unref?.();
  });
}

async function execWithTimeout(
  file: string,
  args: string[],
  timeoutMs: number,
  spawnOptions: { windowsHide?: boolean; encoding?: BufferEncoding } = {},
): Promise<{
  timedOut: boolean;
  code?: number | null;
  signal?: NodeJS.Signals | null;
  error?: string;
}> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const child = execFile(file, args, {
      windowsHide: spawnOptions.windowsHide,
      encoding: spawnOptions.encoding,
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(child.pid!, "SIGKILL");
      } catch {
        // The process may have exited on its own, ignore
      }
    }, timeoutMs);
    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut, code, signal });
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ timedOut, error: error.message });
    });
  });
}

async function forceTerminateWindowsAgentProcesses(pids: number[]): Promise<
  Array<{
    pid: number;
    timedOut: boolean;
    code?: number | null;
    signal?: NodeJS.Signals | null;
    error?: string;
  }>
> {
  const uniquePids = [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
  return Promise.all(
    uniquePids.map((pid) =>
      execWithTimeout(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        WINDOWS_AGENT_FORCE_KILL_TIMEOUT_MS,
        {
          windowsHide: true,
        },
      ).then((result) => ({ pid, ...result })),
    ),
  );
}

function logWindowsPackagedResourceSnapshot(stage: string) {
  logger.info(
    `[auto-update] Windows packaged resources snapshot (${stage}): ${JSON.stringify(
      snapshotWindowsPackagedResources(process.resourcesPath),
    )}`,
  );
}

function logWindowsPackagedResourceWritableProbe(stage: string) {
  const probes = probeWindowsPackagedResourceWritable(process.resourcesPath);
  const failed = probes.filter((probe) => probe.exists && !probe.writable);
  logger.info(
    `[auto-update] Windows packaged resources writable probe (${stage}): ${JSON.stringify(probes)}`,
  );
  if (failed.length > 0) {
    logger.warn(
      `[auto-update] Windows packaged resource dirs are not writable (${stage}): ${JSON.stringify(
        failed,
      )}`,
    );
  }
}

function logWindowsBundledRuntimeIntegrityDiagnostic() {
  if (process.platform !== "win32" || !app.isPackaged) {
    return;
  }

  const binaryPaths = {
    glm: resolveBundledGlmBinaryPath() ?? resolveBundledSparkAgentNodeBundlePath(),
  };
  const missingProviders = Object.entries(binaryPaths)
    .filter(([, binaryPath]) => !binaryPath)
    .map(([provider]) => provider);
  if (missingProviders.length === 0) {
    return;
  }

  // A missing bundled runtime does not necessarily affect the user's current provider, so at startup only log silently.
  // This both lets the next user log confirm whether install assets are corrupted, and avoids a startup interruption over an unused provider's absence.
  logger.warn(
    `[startup] Windows bundled runtime missing providers: ${missingProviders.join(", ")} resources=${JSON.stringify(
      snapshotWindowsPackagedResources(process.resourcesPath),
    )}`,
  );
}

async function prepareWindowsProcessesForUpdateInstall() {
  const trackedAgentCount = listRegisteredHostAgentProcessIds().length;

  logger.info(`[auto-update] preparing Windows update install: trackedAgent=${trackedAgentCount}`);
  logWindowsPackagedResourceSnapshot("before-dispose");

  const resourceLockMarkers = resolveWindowsPackagedResourceLockMarkers(process.resourcesPath);
  // prepareAppQuit has already reclaimed the per-window single Host with the same barrier, force-killing at 7.5 seconds and
  // closing out at 9 seconds; the Windows-specific phase must neither append another wait round nor force-kill by the Host/Agent PIDs
  // recorded before exit, because PIDs may already be reused. Here only runtime processes a live scan still shows referencing bundled resources are cleaned;
  // the current main/renderer final exit is left to the updater and NSIS.
  const cleanup = await runWindowsUpdateProcessCleanup({
    resourceLockMarkers,
    lockReleaseGraceMs: WINDOWS_UPDATE_LOCK_RELEASE_GRACE_MS,
    scan: findWindowsProcessesReferencingResourceMarkers,
    terminate: forceTerminateWindowsAgentProcesses,
    delay,
  });

  logger.info(
    `[auto-update] Windows resource lock scan: matches=${cleanup.initialLockProcesses.length} trackedAgent=${trackedAgentCount} details=${JSON.stringify(
      cleanup.initialLockProcesses,
    )}`,
  );
  for (const error of cleanup.errors) {
    logger.warn(`[auto-update] Windows process cleanup degraded: ${error}`);
  }

  if (cleanup.terminationPids.length === 0) {
    logWindowsPackagedResourceWritableProbe("no-lock-processes");
    return;
  }

  // A few Windows users end up with bundled agent files missing from the install directory after an update.
  // The usual root cause is that when NSIS overwrites directories like resources/glm, old agent/helper processes or antivirus-spawned leftover processes still hold handles;
  // killing only agent pids the host reported misses unregistered or already-detached descendants. Before the update, rescan once by command line for the install asset paths here
  // and force-clean process trees still referencing bundled resources, reducing the chance a half-update corrupts the environment.
  logger.info(
    `[auto-update] Windows taskkill results: ${JSON.stringify(cleanup.terminationResults)}`,
  );
  logger.info(
    `[auto-update] Windows resource lock release grace elapsed: ${WINDOWS_UPDATE_LOCK_RELEASE_GRACE_MS}ms`,
  );

  if (cleanup.remainingLockProcesses.length > 0) {
    logger.warn(
      `[auto-update] Windows resource lock processes still alive after taskkill: ${JSON.stringify(
        cleanup.remainingLockProcesses,
      )}`,
    );
  }
  logWindowsPackagedResourceWritableProbe("after-taskkill");
}

/** The number of tasks starting in a new worktree; hosts defaults to all Hosts (docs/git/worktree.md section 6.4). */
function getCreatingWorktreeCount(
  hosts: Iterable<ElectronUtilityProcess> = hostQuitBlockersMap.keys(),
) {
  let count = 0;
  for (const host of hosts)
    for (const blocker of hostQuitBlockersMap.get(host) ?? [])
      if (blocker.kind === "worktree-creating") count += blocker.count;
  return count;
}

function shouldConfirmAppQuit() {
  // Ordinary sessions in dev often need an Electron restart, so intercept only under production to avoid interrupting debugging.
  // A worktree being created cannot recover after close, so every environment asks for confirmation.
  return (
    (SPARK_ENV === "production" && getRunningAgentSessionCount() > 0) ||
    getCreatingWorktreeCount() > 0
  );
}

function worktreeCreatingDetailLine(count: number, isZh: boolean): string | null {
  if (count <= 0) return null;
  return `Tasks starting in new worktrees: ${count}. They will be lost after closing.`;
}

/** When only one window is closing: confirm only if that window's Host has a worktree being created, otherwise let it through directly. */
function confirmWindowCloseWithQuitBlockers(win: BrowserWindow): boolean {
  const host = windowHostProcessMap.get(win.id);
  const count = host ? getCreatingWorktreeCount([host]) : 0;
  if (count === 0) return true;
  const isZh = currentApplicationLocale === "zh-CN";
  const result = dialog.showMessageBoxSync(win, {
    type: "question",
    buttons: ["Close", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Confirm Close",
    message: "Close this window?",
    detail: worktreeCreatingDetailLine(count, isZh) ?? "",
    icon: nativeImage.createFromPath(iconPath),
  });
  return result === 0;
}

function confirmAppQuit(originWindow?: BrowserWindow | null) {
  if (!shouldConfirmAppQuit()) {
    logger.info(`[app-quit] quit confirmation skipped in ${SPARK_ENV}`);
    return true;
  }

  const isZh = currentApplicationLocale === "zh-CN";
  const runningAgentSessionCount = getRunningAgentSessionCount();
  const detailLines = [
    runningAgentSessionCount > 0
      ? `In-progress sessions: ${runningAgentSessionCount}. They will be interrupted after quitting.`
      : null,
    worktreeCreatingDetailLine(getCreatingWorktreeCount(), isZh),
  ].filter((line): line is string => line !== null);
  const targetWindow =
    originWindow && !originWindow.isDestroyed()
      ? originWindow
      : (BrowserWindow.getFocusedWindow() ??
        getApplicationWindowsExcludingCuaIndicator()[0] ??
        null);
  const dialogOptions = {
    type: "question" as const,
    buttons: ["Quit", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    title: "Confirm Quit",
    message: "Quit Spark?",
    detail: detailLines.join("\n"),
    icon: nativeImage.createFromPath(iconPath),
  };

  const result = targetWindow
    ? dialog.showMessageBoxSync(targetWindow, dialogOptions)
    : dialog.showMessageBoxSync(dialogOptions);
  return result === 0;
}

async function executeDesktopCommandForApp(
  command: Parameters<typeof executeDesktopCommand>[0]["command"],
  senderWindow?: BrowserWindow | null,
) {
  return executeDesktopCommand({
    fetchHelpConfig: readHelpConfig,
    command,
    senderWindow,
    logger,
    updateSparkStdioTapDevMenuState,
    onDesktopZoomChanged: (zoomLevel) => {
      currentDesktopZoomLevel = clampDesktopZoomLevel(zoomLevel);
      rebuildMenu();
    },
    settingService: mainSettingService,
    onSparkEndpointChanged: handleSparkEndpointChanged,
    zcodeEndpointEnvBaseOrigin: resolveSparkEndpointEnvBaseOrigin(hostProcessLocalEnv),
    onRelaunchApp: async () => {
      await prepareAppQuit("desktop-command-relaunch");
      app.relaunch();
      app.quit();
    },
    beforeClearAllData: () => prepareAppQuit("desktop-command-clear-all-data"),
    credentialsDir: getCredentialsDir(),
    currentApplicationLocale,
    pullMobileLogs: (windowId) =>
      pullAndExportMobileLogs(windowId, {
        findTarget: (id) => webRemoteControlManager.findMobileLogPullTarget(id),
        pull: (id, query, onShard) => webRemoteControlManager.pullMobileLogs(id, query, onShard),
        exportDir: getExportLogDir(),
        realtimeLogDir: getMobileRealtimeLogDir(),
        locale: currentApplicationLocale,
        showMessage: async (options) => {
          const parent = senderWindow && !senderWindow.isDestroyed() ? senderWindow : undefined;
          const result = parent
            ? await dialog.showMessageBox(parent, options)
            : await dialog.showMessageBox(options);
          return result.response;
        },
        showItemInFolder: (path) => shell.showItemInFolder(path),
        logger,
      }),
  });
}

async function resolveSparkEndpointSelection(): Promise<"production" | "test" | "custom"> {
  if (SPARK_ENV === "production") {
    return "production";
  }
  const origin = await resolveCurrentSparkEndpointOrigin();
  if (origin === DEFAULT_SPARK_ENDPOINT_ORIGIN) {
    return "production";
  }
  if (origin === TEST_SPARK_ENDPOINT_ORIGIN) {
    return "test";
  }
  return "custom";
}

async function handleSparkEndpointChanged() {
  rebuildMenu();
  for (const win of getApplicationWindowsExcludingCuaIndicator()) {
    await webRemoteControlManagerRef.current?.suspend(win.id, "endpoint-changed");
  }
}

/** Shortcut settings page recording state (renderer syncs via SetShortcutRecordingActive); when true, the menu strips configurable accelerators. */
let shortcutRecordingActive = false;
/** The webContents id that initiated recording; on window close/crash the renderer sends no reset IPC, and the main side closes out from this. */
let shortcutRecordingOwnerWebContentsId: number | null = null;

function setShortcutRecordingActive(active: boolean, ownerWebContentsId: number | null = null) {
  if (active) {
    shortcutRecordingOwnerWebContentsId = ownerWebContentsId;
  }
  if (shortcutRecordingActive === active) {
    return;
  }
  shortcutRecordingActive = active;
  if (!active) {
    shortcutRecordingOwnerWebContentsId = null;
  }
  rebuildMenu();
}

/**
 * Recording state is cross-process temporary global state, and closeout must not rely on renderer cooperation - closing the window mid-recording
 * or a renderer crash runs neither React cleanup nor the reset IPC, leaving the flag true forever, after which every
 * rebuildMenu (language switch/zoom/settings sync) builds accelerator-less menus affecting all windows.
 * Reset by the initiating webContents inside the existing window-destroy cleanup.
 */
function resetShortcutRecordingForWebContents(webContentsId: number) {
  if (!shortcutRecordingActive || shortcutRecordingOwnerWebContentsId !== webContentsId) {
    return;
  }
  shortcutRecordingOwnerWebContentsId = null;
  shortcutRecordingActive = false;
  rebuildMenu();
}

function rebuildMenu() {
  void Promise.all([resolveSparkEndpointSelection(), mainSettingService.get()]).then(
    ([zcodeEndpointSelection, settings]) => {
      rebuildApplicationMenu({
        currentApplicationLocale,
        zcodeEndpointSelection,
        executeDesktopCommand: executeDesktopCommandForApp,
        currentZoomLevel: resolveFocusedDesktopZoomLevel(),
        // Menu accelerators follow the user's shortcut settings (shortcutBindings user overrides)
        shortcutBindings: settings.shortcutBindings,
        // Shortcut recording state: strip configurable accelerators, preventing a key from triggering the original command directly while recording a menu-channel command
        // (the macOS system menu consumes the key before the renderer, so a renderer-side preventDefault cannot intercept it).
        disableShortcutAccelerators: shortcutRecordingActive,
      });
    },
  );
  updateWindowsDesktopTrayMenu();
}

function resolveFocusedDesktopZoomLevel(): number {
  const focusedWindow = BrowserWindow.getFocusedWindow();
  if (!focusedWindow || focusedWindow.isDestroyed()) {
    return 0;
  }
  return resolveDesktopZoomLevelFromFactor(focusedWindow.webContents.getZoomFactor());
}

function getApplicationWindowsExcludingCuaIndicator(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && !windowsCuaOperationIndicator.ownsWindow(win),
  );
}

function getMainApplicationWindows(): BrowserWindow[] {
  return getApplicationWindowsExcludingCuaIndicator().filter(
    (win) => win !== updateStatusWindow && !closingUpdateStatusWindows.has(win),
  );
}

function syncUpdateStatusWindowChrome(win: BrowserWindow) {
  if (win.isDestroyed() || process.platform !== "darwin") {
    return;
  }
  // The standalone update window's traffic-light position cannot rely only on the BrowserWindow constructor parameters.
  // After window show / resize, macOS may keep using the hidden titlebar's default coordinates,
  // so explicitly write the higher button position on every layout sync.
  win.setWindowButtonPosition(UPDATE_STATUS_WINDOW_TRAFFIC_LIGHT_POSITION);
}

function resolveUpdateStatusWindowHeight(state: UpdateStatePayload) {
  if (state.kind === "download-progress") {
    return UPDATE_STATUS_WINDOW_PROGRESS_HEIGHT;
  }
  if (state.kind === "update-downloaded") {
    return UPDATE_STATUS_WINDOW_READY_HEIGHT;
  }
  return UPDATE_STATUS_WINDOW_COMPACT_HEIGHT;
}

function shouldUseUpdateStatusWindowContentSize(): boolean {
  return process.platform === "linux";
}

function syncUpdateStatusWindowLayout(win: BrowserWindow) {
  if (win.isDestroyed()) {
    return;
  }
  const state = getAutoUpdaterState();
  const height = resolveUpdateStatusWindowHeight(state);
  const bounds = shouldUseUpdateStatusWindowContentSize()
    ? win.getContentBounds()
    : win.getBounds();
  if (!shouldUseUpdateStatusWindowContentSize()) {
    win.setMinimumSize(UPDATE_STATUS_WINDOW_WIDTH, height);
    win.setMaximumSize(UPDATE_STATUS_WINDOW_WIDTH, height);
  }
  if (bounds.width !== UPDATE_STATUS_WINDOW_WIDTH || bounds.height !== height) {
    // After the standalone update window reused the in-page Dialog's 240px height, a normal state has only two lines of content,
    // and the footer would eat the remaining grid rows into a large blank; tighten the window height per state, fitting the content to its real density.
    // Canceling a download returns from download-progress to update-available; sync min/max here before setSize,
    // avoiding macOS keeping the download-state height on a non-resizable BrowserWindow, leaving the dialog un-shrunk.
    if (shouldUseUpdateStatusWindowContentSize()) {
      // Linux's system title bar occupies BrowserWindow outer-frame height.
      // Continuing to lock the outer frame with setSize would cut the WebContents' real height short, clipping the bottom buttons.
      win.setContentSize(UPDATE_STATUS_WINDOW_WIDTH, height);
    } else {
      win.setSize(UPDATE_STATUS_WINDOW_WIDTH, height);
    }
  }
  syncUpdateStatusWindowChrome(win);
}

function openUpdateStatusWindow() {
  if (
    updateStatusWindow &&
    !updateStatusWindow.isDestroyed() &&
    !closingUpdateStatusWindows.has(updateStatusWindow)
  ) {
    if (updateStatusWindow.isMinimized()) {
      updateStatusWindow.restore();
    }
    updateStatusWindow.show();
    updateStatusWindow.focus();
    syncAutoUpdaterStateToWindow(updateStatusWindow);
    syncReadyUpdateToWindow(updateStatusWindow);
    syncPostUpdateReleaseNotesToWindow(updateStatusWindow);
    syncUpdateStatusWindowLayout(updateStatusWindow);
    return;
  }

  const parentWindow =
    getMainApplicationWindows().find((candidate) => candidate.isFocused()) ??
    getMainApplicationWindows()[0] ??
    undefined;
  const win = new BrowserWindow({
    width: UPDATE_STATUS_WINDOW_WIDTH,
    height: resolveUpdateStatusWindowHeight(getAutoUpdaterState()),
    useContentSize: shouldUseUpdateStatusWindowContentSize(),
    ...(shouldUseUpdateStatusWindowContentSize()
      ? {}
      : {
          minWidth: UPDATE_STATUS_WINDOW_WIDTH,
          minHeight: UPDATE_STATUS_WINDOW_READY_HEIGHT,
          maxWidth: UPDATE_STATUS_WINDOW_WIDTH,
          maxHeight: UPDATE_STATUS_WINDOW_PROGRESS_HEIGHT,
        }),
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    show: false,
    // The update status has moved from an in-page Dialog to a standalone BrowserWindow.
    // A standalone window should keep system window controls, not carry over the borderless transparent config from the in-page dialog era.
    frame: true,
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hidden" as const,
          trafficLightPosition: UPDATE_STATUS_WINDOW_TRAFFIC_LIGHT_POSITION,
        }
      : process.platform === "win32"
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: true,
          }
        : {}),
    transparent: false,
    backgroundColor: "#ffffff",
    title: "",
    icon: iconPath,
    parent: parentWindow,
    modal: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      additionalArguments: [`--device-id=${deviceMid}`],
    },
  });
  // The update window keeps system window controls but must not allow resize or fullscreen.
  // Lock once more explicitly beyond the constructor parameters, avoiding platforms differing in default titlebar-control capabilities.
  win.setResizable(false);
  win.setMinimizable(true);
  win.setMaximizable(false);
  win.setFullScreenable(false);
  if (process.platform === "darwin") {
    syncUpdateStatusWindowChrome(win);
  }
  syncUpdateStatusWindowLayout(win);

  updateStatusWindow = win;
  // close precedes native window destruction; an immediate reopen must neither reuse the old window nor pick it as the new window's parent.
  win.once("close", () => {
    closingUpdateStatusWindows.add(win);
  });
  const disposeAutoUpdaterStateListener = onAutoUpdaterStateChanged(() => {
    if (!closingUpdateStatusWindows.has(win)) syncUpdateStatusWindowLayout(win);
  });
  const showUpdateStatusWindow = () => {
    if (closingUpdateStatusWindows.has(win) || win.isDestroyed()) {
      return;
    }
    if (!win.isVisible()) {
      win.center();
      syncUpdateStatusWindowChrome(win);
      win.show();
      syncUpdateStatusWindowChrome(win);
    }
    win.moveTop();
    win.focus();
    win.setAlwaysOnTop(true, "floating");
    setTimeout(() => {
      if (!win.isDestroyed()) {
        win.setAlwaysOnTop(false);
      }
    }, 250);
    logger.info(
      `[auto-update] update status window shown visible=${win.isVisible()} focused=${win.isFocused()} bounds=${JSON.stringify(win.getBounds())}`,
    );
  };
  // The update status window also mounts the window.spark preload, and its navigation guard shares the main window's judgment.
  guardWindowNavigation(win.webContents, logger);
  win.webContents.on("dom-ready", () => {
    logger.info("[auto-update] update status window dom-ready");
    syncAutoUpdaterStateToWindow(win);
    syncReadyUpdateToWindow(win);
    syncPostUpdateReleaseNotesToWindow(win);
    // The update window does not reliably fire ready-to-show under dev or some macOS render paths.
    // Also try showing after load finishes, avoiding a loaded-but-hidden window that makes the update entry look unresponsive.
    setTimeout(showUpdateStatusWindow, 0);
  });
  win.once("ready-to-show", () => {
    showUpdateStatusWindow();
  });
  win.on("closed", () => {
    // The download is held by main's autoUpdater; closing the small window only releases display listeners and must not cancel or restart the download.
    disposeAutoUpdaterStateListener();
    if (updateStatusWindow === win) {
      updateStatusWindow = null;
    }
  });

  void loadWindow(win, "index", {
    restoreSession: false,
    supportsSettings: false,
    windowKind: "update-status",
    locale: currentApplicationLocale,
  }).catch((error: unknown) => {
    // The user may close the window before the page finishes loading; the load is then aborted and must not become an unhandled Promise rejection.
    if (!closingUpdateStatusWindows.has(win) && !win.isDestroyed()) {
      logger.warn("[auto-update] update status window load failed:", error);
    }
  });
}

function createWindowInstance(startupBootstrap: StartupWindowBootstrap = {}) {
  logger.info("[b4diag] createWindowInstance entered");
  const runtimeProcessEnvPreparation = takeRuntimeProcessEnvPreparation();
  const win = createWindow({
    iconPath,
    preloadPath,
    logger,
    forceQuitRef,
    handleBeforeClose: (win, label) =>
      handleDesktopWindowCloseRequest({
        platform: process.platform,
        forceQuit: forceQuitRef.current,
        explicitQuitRequested: explicitQuitRef.current,
        closeToTray: closeToTrayOnWindows,
        // An empty cache is treated as unavailable: before hiding, backstop-confirm the tray really renders, guarding against GNOME's silent failure losing contact.
        // CR-01: hiding requires both the DBus probe and the Tray instance creation to have succeeded; with either missing, take the confirm-exit path as unavailable.
        closeToTraySupported: resolveCloseToTraySupported({
          platform: process.platform,
          desktopTrayReady,
          capabilitySupported: closeToTrayCapabilityMonitor.getSync()?.supported,
        }),
        isLastWindow: getMainApplicationWindows().length === 1,
        label,
        logger,
        shouldConfirmQuit: shouldConfirmAppQuit(),
        confirmQuit: () => confirmAppQuit(win),
        confirmWindowClose: () => confirmWindowCloseWithQuitBlockers(win),
        requestQuit: () => {
          markForceQuit(`last-window-close:${label}`);
          app.quit();
        },
        hideWindow: () => win.hide(),
      }),
    windowHostProcessMap,
    onHostProcessReady: (windowKey) => {
      cuaPipFocusRouter.refreshWindow(windowKey);
      // Register the new Window Host; once its services are ready (window-ready), the supervisor matchmakes the extension process.
      const host = windowHostProcessMap.get(windowKey);
      if (host) extensionHostSupervisor?.trackWindowHost(host);
    },
    awaitFirstHostSpawnDecision,
    spawnHostProcess: (win, label, initMessage) =>
      spawnHostProcess(
        win,
        label,
        {
          ...initMessage,
          browserBackendIdentity: browserGuestManager.getBackendIdentity(win.id),
          zcodeBuiltinProviderConfigFilePath: resolveSparkBuiltinProviderConfigFilePath(),
        },
        {
          hostProcessLocalEnv,
          desktopContextPromptEnabled: resolveDesktopContextPromptEnabledForHost,
          logger,
          broadcastHub,
          taskRealtimeBus,
          windowHostProcessMap,
          hostRunningTaskCountMap,
          hostQuitBlockersMap,
          onCuaOperationStateChanged: (source, event) =>
            windowsCuaOperationIndicator.handleState(source, event),
          onCuaOperationStateSourceExited: (source) =>
            windowsCuaOperationIndicator.clearSource(source),
          onAgentProcessExited: (event) => reportAgentProcessExitToArms(event, logger),
          onAgentProcessError: (event) => reportAgentProcessSpawnErrorToArms(event, logger),
          onAgentProcessException: (event) => reportAgentProcessExceptionToArms(event, logger),
          onAgentProcessReady: (event) => reportAgentProcessReadyToArms(event, logger),
          onAgentProcessSpawned: (event) => reportAgentProcessStartToArms(event, logger),
          onMcpTelemetry: (message) =>
            reportMcpTelemetryToArms(message.event, message.runtimeSurface),
          onPluginTelemetry: (message) => {
            void appTelemetryCore.reportEvent(message.event).catch(() => {});
          },
          onRemoteConversationTelemetry: (message) => {
            void reportRemoteConversationTelemetry(message.event);
          },
          onSessionCreateTelemetry: (message) => {
            void appTelemetryCore.reportEvent(message.event).catch(() => {});
          },
          onCronRunResult: forwardCronRunResult,
          onOffPeakRunResult: forwardOffPeakRunResult,
          onCronSchedulerWakeRequested: wakeCronScheduler,
          onOffPeakSchedulerWakeRequested: wakeOffPeakScheduler,
          authorizeLocalMediaPreviewPath: localMediaPreviewPathRegistry.authorize,
          registerPluginSandbox: (input) => {
            const host = getPluginSandboxHost();
            if (!host) throw new Error("Plugin UI sandbox host is not installed.");
            const { requestId: _requestId, ...registerInput } = input;
            return host.registerFromHost(registerInput);
          },
          // browser-use: main executes commands with WebContentsView+CDP (replacing the T4 placeholder).
          handleBrowserExecuteRequest: ({ win: browserWin, ...request }) =>
            runBrowserCommandOnView({ win: browserWin, ...request }),
          // The data-sync page's "model providers" category: both the latest result and retry take the Main coordinator's lane as the single data source.
          providerProvisioningLanes: {
            getStatus: (sourceServerId, laneOptions) =>
              remoteSessionManager.getProviderProvisioningLaneStatus(sourceServerId, laneOptions),
            retry: (sourceServerId) =>
              remoteSessionManager.retryProviderProvisioning(sourceServerId),
          },
        },
        {
          taskRealtime: {
            workspaceKeys: windowWorkspaceMap.get(win.id) ?? [],
            onHostId: (hostId) => {
              windowTaskRealtimeHostIdMap.set(win.id, hostId);
            },
          },
        },
      ),
    disposeHostProcess: (child, label, forceKillDelayMs) =>
      disposeHostProcess(
        child,
        label,
        disposingHostProcessTimers,
        logger,
        label.includes("window-closed")
          ? activeAppShutdownPolicy.forceKillDelayMs
          : forceKillDelayMs,
      ),
    syncAutoUpdaterStateToWindow,
    syncReadyUpdateToWindow,
    syncPostUpdateReleaseNotesToWindow,
    webRemoteControlManager,
    disposeRemoteWorkspaceSessionsForWindow:
      remoteSessionManager.disposeRemoteWorkspaceSessionsForWindow,
    reattachRemoteWorkspaceSessionsForWindow:
      remoteSessionManager.reattachRemoteWorkspaceSessionsForWindow,
    bootstrap: {
      restoreSession: startupBootstrap.restoreSession,
      initialWorkspacePath: startupBootstrap.initialWorkspacePath,
      initialWorkspacePurpose: startupBootstrap.initialWorkspacePurpose,
      unavailableWorkspacePath: startupBootstrap.unavailableWorkspacePath,
    },
    agentWarmupTargets: startupBootstrap.agentWarmupTargets,
    // startupBootstrap only marks whether the active workspace is unavailable, but the local Host builds background indexes for all
    // restored workspaces. Always inject the canonical fallback, covering the case of a deleted non-active historical directory.
    agentSpawnFallbackCwd: getConversationWorkspaceDir(),
    deviceMid,
    remoteAssets: resolveRemoteAssetDirs({ locale: currentApplicationLocale }, hostProcessLocalEnv),
    runtimeProcessEnvPatchPromise: runtimeProcessEnvPreparation.patchPromise,
    runtimeProcessEnvFallbackPatch: runtimeProcessEnvPreparation.fallbackPatch,
    initialDesktopZoomLevel: currentDesktopZoomLevel,
    initialWindowSize: currentDesktopWindowSize,
    currentApplicationLocale: () => currentApplicationLocale,
    currentReplyLanguage: () => currentReplyLanguage,
    resolveBrowserViewOwner: (webContentsId) =>
      browserGuestManager.getTabOwnerByWebContentsId(webContentsId) ?? undefined,
    persistWindowSize: async (state) => {
      currentDesktopWindowSize = state;
      await mainSettingService.update({ desktopWindowSize: state });
    },
  });
  // [b4diag] instrumentation: window creation and paint lifecycle. Strip by grepping b4diag.
  try {
    logger.info("[b4diag] window created", { id: win.id, bounds: win.getBounds(), visible: win.isVisible() });
    win.on("show", () => logger.info("[b4diag] window shown", { id: win.id, bounds: win.getBounds() }));
    win.once("ready-to-show", () => logger.info("[b4diag] ready-to-show", { id: win.id }));
    win.webContents.on("dom-ready", () => logger.info("[b4diag] dom-ready", { id: win.id }));
    win.webContents.on("did-finish-load", () => logger.info("[b4diag] did-finish-load", { id: win.id }));
    win.webContents.on("did-fail-load", (_event, code, desc, url) =>
      logger.error("[b4diag] did-fail-load", { id: win.id, code, desc, url }));
    win.webContents.on("render-process-gone", (_event, details) =>
      logger.error("[b4diag] render-process-gone", { id: win.id, reason: details.reason, exitCode: details.exitCode }));
    win.on("unresponsive", () => logger.error("[b4diag] window unresponsive", { id: win.id }));
  } catch (error) {
    logger.error("[b4diag] instrumentation hook failed", error);
  }
  const taskbarIconOptions = {
    platform: process.platform,
    isPackaged: app.isPackaged,
    icoPath: join(import.meta.dirname, "../../build/icon.ico"),
    appId: resolveWindowsAppUserModelIdForFlavor(SPARK_PRODUCT_FLAVOR, {
      isPackaged: app.isPackaged,
    }),
    relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`,
    relaunchDisplayName: "Spark",
    fileExists: existsSync,
    warn: (message: string, error: unknown) => logger.warn(message, error),
  };
  const taskbarIconApplied = applyWindowsTaskbarIcon(win, taskbarIconOptions);
  if (process.platform === "win32" && !app.isPackaged) {
    // Diagnostic for the dev taskbar icon: the log shows whether the icon call ran and with which ids.
    logger.info(
      `[taskbar-icon] applied=${taskbarIconApplied} appId=${taskbarIconOptions.appId} ico=${taskbarIconOptions.icoPath}`,
    );
    // Windows can build the taskbar button before the window is shown; set the details again on the
    // first show so the button picks up the Spark icon (harmless if it is already right).
    win.once("show", () => {
      applyWindowsTaskbarIcon(win, taskbarIconOptions);
    });
  }
  registerStabilityMainWindow(win);
  // App-level recovery is offered only for the main business window; web guests and auxiliary windows are still handled by their own owners.
  win.webContents.on("render-process-gone", (_event, details) => {
    // Electron's forcefullyCrashRenderer reports killed + a non-zero exit code on some platforms;
    // not every killed can count as a normal exit, or a real renderer crash would still have no restart entry.
    if (details.reason === "clean-exit" || (details.reason === "killed" && details.exitCode === 0))
      return;
    void showRendererCrashDialog({
      window: win,
      locale: currentApplicationLocale,
      isQuitting: () =>
        forceQuitRef.current || hasPreparedAppQuit || appQuitPreparationInFlight !== null,
      logger,
    });
  });
  return win;
}

registerDeepLinkProtocol(logger, { iconPath: linuxDesktopIntegrationIconPath });
app.on("open-url", (event, url) => {
  event.preventDefault();
  const workspacePath = extractOpenWorkspacePathFromDeepLinkUrl(url);
  if (workspacePath && forceUpdateMainWindowCreationBlocked) {
    logger.warn("[force-update] Ignored an open-url workspace request during the forced update");
    focusForceUpdateGateWindow();
    return;
  }
  if (workspacePath && getApplicationWindowsExcludingCuaIndicator().length === 0) {
    // A macOS cold-start Finder Service fires open-url first, then creates the first window.
    // Record the target directory by deep-link source; the confirm gate still runs before first-window bootstrap.
    startupOpenWorkspaceRequest = { path: workspacePath, source: "deep-link" };
    if (app.isReady()) {
      void primaryWindowCoordinator.ensurePrimaryWindow("open-url-workspace");
    }
    return;
  }
  handleDeepLink(url, logger, {
    confirmationCopy: resolveExternalWorkspaceConfirmationCopy(),
    resolveApplicationWindow: () => getApplicationWindowsExcludingCuaIndicator()[0] ?? null,
  });
});
const gotTheLock = app.requestSingleInstanceLock(createDeepLinkSingleInstanceData(process.argv));
if (!gotTheLock) {
  app.quit();
}
app.on("second-instance", (_event, argv, _workingDirectory, additionalData) => {
  if (
    handleSecondInstanceWorkspaceRequest({
      additionalData,
      argv,
      focusForceUpdateGateWindow,
      forceUpdateBlocked: forceUpdateMainWindowCreationBlocked,
      handleDeepLink: (url, options) => handleDeepLink(url, logger, options),
      handleOpenWorkspacePath: (path, options) =>
        handleOpenWorkspacePath(path, logger, {
          allowWithoutReadyWindow: true,
          ...options,
          resolveApplicationWindow:
            options?.resolveApplicationWindow ??
            (() => getApplicationWindowsExcludingCuaIndicator()[0] ?? null),
        }),
      resolveApplicationWindow: () => getApplicationWindowsExcludingCuaIndicator()[0] ?? null,
      logger,
      workspaceConfirmationCopy: resolveExternalWorkspaceConfirmationCopy(),
    })
  ) {
    return;
  }

  const win = getApplicationWindowsExcludingCuaIndicator()[0];
  if (win) {
    if (win.isMinimized()) {
      win.restore();
    }
    if (!win.isVisible()) {
      win.show();
    }
    win.focus();
  } else if (app.isReady()) {
    // Item 14: a second launch found the first instance alive but with no window (tray-only or window creation failed).
    // Before this, the second launch quit silently and nothing appeared, so the user had to kill the process by hand.
    void primaryWindowCoordinator.ensurePrimaryWindow("second-instance-no-window");
  }
});

app.whenReady().then(async () => {
  markMainLaunchAppReady();
  logger.info("[b4diag] whenReady startup entered");
  installRequestSecurityDiagnostics(session.defaultSession.webRequest, logger);
  installMainWindowCsp(session.defaultSession, {
    mode: resolveMainWindowCspMode(process.env["SPARK_CSP_MODE"]),
    devOrigin:
      !app.isPackaged && process.env["ELECTRON_RENDERER_URL"]
        ? new URL(process.env["ELECTRON_RENDERER_URL"]).origin
        : undefined,
  });
  installLocalMediaPreviewProtocol(session.defaultSession.protocol, {
    isPathAuthorized: localMediaPreviewPathRegistry.isAuthorized,
  });
  // Plugin UI sandbox: registry + renderer-callable IPC; the scheme's privileged registration already finished before ready with zcode-media.
  installPluginSandboxHost({
    preloadPath: join(import.meta.dirname, "../preload/pluginSandbox.cjs"),
    rendererDir: join(import.meta.dirname, "../renderer"),
    aliasDir: join(import.meta.dirname, "../plugin-sandbox"),
    // Gen UI / MCP App's camera/microphone permission prompts follow the UI language (they used to follow the system language).
    getApplicationLocale: () => currentApplicationLocale,
    resolveNetworkSettings: () => mainSettingService.get(),
    // In dev mode out/renderer has no shell artifact, so proxy from the renderer dev server (same approach as cua-permission-panel).
    ...(!app.isPackaged && process.env["ELECTRON_RENDERER_URL"]
      ? { devServerUrl: process.env["ELECTRON_RENDERER_URL"] }
      : {}),
    logger: console,
    // e2e L05 (quota): the registry capacity may shrink only inside an e2e run.
    ...(process.env.SPARK_E2E_RUN_ID?.trim() &&
    Number.isInteger(Number(process.env.SPARK_E2E_PLUGIN_SANDBOX_MAX_ENTRIES)) &&
    Number(process.env.SPARK_E2E_PLUGIN_SANDBOX_MAX_ENTRIES) > 0
      ? { registryMaxEntries: Number(process.env.SPARK_E2E_PLUGIN_SANDBOX_MAX_ENTRIES) }
      : {}),
  });
  installBrowserLocalPreview(session.fromPartition(EMBEDDED_BROWSER_PARTITION), (message) =>
    logger.warn(message),
  );
  installBrowserRestoreBootstrapProtocol(
    session.fromPartition(EMBEDDED_BROWSER_PARTITION).protocol,
  );
  // Bootstrap: read the custom data directory from the settings file, effective before all host processes start
  let loadedBootstrapLocale = false;
  let bootstrapSettings: AppSettings | undefined;
  try {
    bootstrapSettings = await mainSettingService.get();
    if (bootstrapSettings.dataBaseDir) {
      setDataBaseDir(bootstrapSettings.dataBaseDir);
    }
    if (bootstrapSettings.locale) {
      loadedBootstrapLocale = true;
      currentApplicationLocale = bootstrapSettings.locale;
      applicationLocaleResolved = true;
    }
    currentReplyLanguage = bootstrapSettings.replyLanguage ?? null;
    // Linux default-value reset migration (spec: docs/desktop/linux-close-to-tray.md): the shared migration has no platform
    // concept and had classified existing Linux users as true, but Linux previously had no settings entry, so an existing true is no explicit user
    // choice; force-reset to default-off and record the marker on first launch, respecting the user's choice afterwards.
    const closeToTrayBootstrap = resolveCloseToTrayBootstrapValue({
      platform: process.platform,
      stored: bootstrapSettings.closeToTrayOnWindows,
      linuxMigrationInitialized: bootstrapSettings.closeToTrayLinuxMigrationInitialized,
    });
    // CR-02: the persist must be awaited before startup continues, or the renderer settings page would read the file's old value.
    // On write failure, startup is not blocked, but the in-memory value falls back to the file's current value (resolveCloseToTrayRuntimeValue):
    // when the persistence layer is unwritable, keep "the file is the single source of truth", avoiding the dual data source of main treating it as false
    // while the settings page shows true; the migration retries on next launch, keeping the old migration-incomplete behavior during the failure.
    let closeToTrayMigrationPersisted = true;
    if (closeToTrayBootstrap.needsLinuxMigration) {
      try {
        await mainSettingService.update({
          closeToTrayOnWindows: false,
          closeToTrayLinuxMigrationInitialized: true,
        });
      } catch (error) {
        closeToTrayMigrationPersisted = false;
        logger.warn("[settings] failed to persist linux close-to-tray default migration", error);
      }
    }
    closeToTrayOnWindows = resolveCloseToTrayRuntimeValue({
      platform: process.platform,
      stored: bootstrapSettings.closeToTrayOnWindows,
      linuxMigrationInitialized: bootstrapSettings.closeToTrayLinuxMigrationInitialized,
      migrationPersisted: closeToTrayMigrationPersisted,
    });
    keepAwakeWhileRunning = bootstrapSettings.keepAwakeWhileRunning ?? false;
    currentDesktopZoomLevel = clampDesktopZoomLevel(bootstrapSettings.desktopZoomLevel ?? 0);
    currentDesktopWindowSize = bootstrapSettings.desktopWindowSize;
    // Global keep-awake: if the setting is already on at startup, hold the powerSaveBlocker immediately, without waiting for a settings-change event.
    reconcileKeepAwakeBlocker();
  } catch {
    // A read failure does not affect startup; use the default homedir
  }

  // On first launch with no persisted language yet, finish the same system fallback first, avoiding the CDN using default Chinese.
  if (!loadedBootstrapLocale) {
    currentApplicationLocale = resolveSystemApplicationLocale();
  }
  applicationLocaleResolved = true;

  // The manifest belongs only to the preinstalled process; its async read must not become a startup barrier for Host or chat.
  const preinstalledToolsConfiguration = loadPreinstalledToolsCatalog(logger).then((tools) => ({
    dataRoot: getSparkDataRootDir(),
    release: resolvePreinstalledToolsRelease({
      runtimeEnv: desktopRuntimeEnv,
      productFlavor: SPARK_PRODUCT_FLAVOR,
    }),
    tools,
    windowsEntryShim: resolvePreinstalledEntryShimPath(),
  }));
  preinstalledToolsProcess = spawnPreinstalledToolsProcess({
    configuration: preinstalledToolsConfiguration,
    hostProcessLocalEnv,
    logger,
    windows: getMainApplicationWindows,
  });

  // The scheduler also opens tasks-index; wait for the Host's unified preparation, avoiding a migration racing ahead of the startup page.
  configureDatabaseStartupQuit(() => {
    markExplicitQuit("database-startup-exit");
    app.quit();
  });
  onLocalDatabaseStartupReady(() => {
    try {
      cronScheduler = spawnCronScheduler({
        hostProcessLocalEnv,
        logger,
        resolveDispatchHost: resolveCronDispatchHost,
        // keep-awake is now purely setting-driven; the count report stays for later diagnostics/quota uses and no longer drives the blocker.
        onOffPeakActiveCountChanged: () => {},
      });
    } catch (error) {
      logger.error("[cron-scheduler] failed to spawn scheduler process:", error);
    }
  });

  if (process.platform === "win32") {
    // Packaged form must use the same AUMID as the NSIS shortcut, or the Shell treats them as different apps.
    // Use the build-time product identity, independent of the user machine's environment; dev keeps its separate identity.
    app.setAppUserModelId(
      resolveWindowsAppUserModelIdForFlavor(SPARK_PRODUCT_FLAVOR, { isPackaged: app.isPackaged }),
    );
  }

  applyAppIcon(iconPath);
  // Electron's net.request is usable only after app ready; the rollout request remains a side-path prewarm and does not block the first Host.
  // The prewarm once started before the persisted language was read, so X-Client-Language would carry the default language and enter the 1-hour cache;
  // it must start only after currentApplicationLocale is settled.
  void desktopContextPromptRollout?.refresh();
  installFinderOpenFolderWorkflow({
    platform: process.platform,
    locale: currentApplicationLocale,
    homeDir: app.getPath("home"),
    logger,
  });
  await installWindowsOpenFolderContextMenu({
    platform: process.platform,
    executablePath: process.execPath,
    argv: process.argv,
    isDefaultApp: Boolean(process.defaultApp),
    locale: currentApplicationLocale,
    logger,
  });
  try {
    await applyDesktopChromiumNetworkPolicies(session, bootstrapSettings ?? {}, logger);
  } catch (error) {
    logger.warn("[desktop-network] Chromium network policy bootstrap failed:", error);
  }

  // The built-in browser permission gate (the CNVD unauthorized-access fix): registration must complete before any guest attach.
  // The dialog bridge wires policy decision points to the main window UI; the store persists "allow/block when visiting this site" consent records.
  const embeddedBrowserPermissionUiBridge = createEmbeddedBrowserPermissionUiBridge({ logger });
  embeddedBrowserPermissionUiBridge.registerResolveListener();
  setActiveEmbeddedBrowserPermissionUiBridge(embeddedBrowserPermissionUiBridge);
  try {
    await applyEmbeddedBrowserPermissionPolicy(session.fromPartition(EMBEDDED_BROWSER_PARTITION), {
      logger,
      prompt: embeddedBrowserPermissionUiBridge.promptPermission,
      devicePicker: embeddedBrowserPermissionUiBridge.devicePicker,
      onDisplayMediaRequest: embeddedBrowserPermissionUiBridge.onDisplayMediaRequest,
      store: createEmbeddedBrowserSitePermissionStore(
        join(app.getPath("userData"), "embedded-browser-site-permissions.json"),
      ),
    });
  } catch (error) {
    logger.warn("[embedded-browser-permission] policy bootstrap failed:", error);
  }

  await hydratePendingPostUpdateReleaseNotes(mainSettingService);
  logWindowsBundledRuntimeIntegrityDiagnostic();

  // Start the automatic update check (runs in the background, does not block the main UI)
  // A Preview identity never auto-updates no matter which backend it connects to: the stable feed distributes only the release Spark installer,
  // offering no updates to the Preview channel. Builds without auto-update enabled likewise never update
  // (see docs/desktop/build-time-optional-capabilities.md).
  void initAutoUpdater({
    enabled: SPARK_AUTO_UPDATE_ENABLED && false, // Spark: no auto update; it would contact the vendor update server.
    onBeforeQuitAndInstall: async () => {
      notifyStabilityLifecycle("update_install");
      await prepareAppQuit("auto-update quitAndInstall", "update-install");
      if (process.platform === "win32") {
        await prepareWindowsProcessesForUpdateInstall();
      }
    },
    settingService: mainSettingService,
    locale: currentApplicationLocale,
    deviceMid,
    resolveEndpointOrigin: resolveCurrentSparkEndpointOrigin,
    resolveZcodeJwtToken: () => autoUpdateCredentialService.load("sparkjwttoken"),
    updateFeedSource: resolveUpdateFeedSourceFromStartupConfig({
      argv: process.argv,
      env: process.env,
    }),
  });

  if (process.platform === "darwin" || process.platform === "win32") {
    app.clearRecentDocuments();
  }

  rebuildMenu();
  configureDockMenu(
    () =>
      getDesktopMenuLabelByLocale(
        currentApplicationLocale,
        desktopMenuMessageIds.dockShowCurrentWindow,
      ),
    () => showCurrentWindowFromDock(primaryWindowCoordinator),
  );
  const desktopTrayOptions = {
    getLocale: () => currentApplicationLocale,
    showCurrentWindow: () =>
      primaryWindowCoordinator.ensurePrimaryWindow("tray-show-current-window"),
    executeDesktopCommand: executeDesktopCommandForApp,
    quitApp: () => {
      markExplicitQuit("tray-quit");
      app.quit();
    },
    logger,
  };
  // CR-01: whether the tray instance was created successfully must be part of the hideable capability. The DBus watcher only proves the desktop
  // may have a host, and new Tray() can still throw on a missing icon / unready session; hiding the window then would cost the user the
  // only entry (losing contact). trayReady is set from the creation result, and both the close-window branch and the settings-page capability query read it.
  if (process.platform === "win32") {
    desktopTrayReady = createDesktopTray(desktopTrayOptions) !== null;
  }

  const ensureLinuxDesktopTray = async (): Promise<void> => {
    if (process.platform !== "linux" || desktopTrayReady) {
      return;
    }
    // Linux tray creation follows capability, not the settings switch (spec: docs/desktop/linux-close-to-tray.md):
    // on a desktop without StatusNotifierWatcher (GNOME by default) new Tray() fails silently, and registering a DBus name nothing renders
    // is meaningless; create after the capability probe passes. A user who installed the extension also reaches this make-up creation via the settings-page query.
    const capability = await closeToTrayCapabilityMonitor.refresh();
    if (capability.supported) {
      desktopTrayReady = createDesktopTray({ ...desktopTrayOptions, platform: "linux" }) !== null;
      // When tray make-up creation succeeds, replay the current unread count: unreads existing before creation must not wait for the next count change to appear on the badge.
      if (desktopTrayReady) {
        syncApplicationUnreadBadge(windowUnreadCountMap);
      }
    }
  };
  if (process.platform === "linux") {
    void ensureLinuxDesktopTray().catch((error: unknown) => {
      logger.warn("[desktop-tray] linux tray capability probe failed", error);
    });
  }

  registerAppControlNavigationIpc(ipcMain, (contents) => BrowserWindow.fromWebContents(contents));
  // The platform and remote-control IPC groups share one confirmer, and executable-type file opening follows the current app setting's language.
  const confirmExecutableFileOpen = createExecutableFileOpenConfirmer(
    () => currentApplicationLocale,
  );
  registerPlatformIpcHandlers({
    fetchHelpConfig: readHelpConfig,
    logger,
    confirmExecutableFileOpen,
    // CDP-on-guest pivot: the renderer `<webview>` dom-ready reports the guest webContentsId -> attach.
    attachBrowserGuest: (key, webContentsId, options) => {
      const result = browserGuestManager.attachGuest(key, webContentsId, options);
      if (result.ok && options?.windowId !== undefined) {
        embeddedBrowserDialogController.bindGuest(key, webContentsId, options.windowId);
      }
      return result;
    },
    updateBrowserGuestViewport: (tabId, viewport, windowId) =>
      browserGuestManager.updateViewportFromRenderer(tabId, viewport, windowId),
    reportBrowserScreenshotSurfaceReady: (windowId, senderWebContentsId, payload) => {
      logger.debug("[browser-screenshot-surface] renderer ready", {
        windowId,
        senderWebContentsId,
        requestId: payload.requestId,
        tabId: payload.tabId,
        webContentsId: payload.webContentsId,
        viewport: payload.viewport,
        surfaceScale: payload.surfaceScale,
      });
      browserScreenshotSurfaceCoordinator.handleReady({
        windowId,
        senderWebContentsId,
        payload,
      });
    },
    browserViewResidencyHandlers: {
      detachBrowserGuest: (key, webContentsId, windowId) =>
        browserGuestManager.detachGuestBeforeReplacement(key, webContentsId, windowId),
      closeBrowserTab: (payload) => browserGuestManager.closeTabFromRenderer(payload),
      reportBrowserTabResidency: (payload) => browserGuestManager.reportResidency(payload),
      promoteDraftBrowserTabs: (payload) => browserGuestManager.promoteDraftTabs(payload),
      acknowledgeBrowserTabSuspend: (payload) => browserGuestManager.acknowledgeSuspend(payload),
      ensureBrowserTabResident: (payload) =>
        browserGuestManager.ensureResidentFromRenderer(payload),
      restoreBrowserTabs: (payload) => browserGuestManager.restoreTabs(payload),
    },
    applyReplyLanguage,
    applyApplicationLocale: async (locale) => {
      currentApplicationLocale = locale;
      applicationLocaleResolved = true;
      // The Host's Spark endpoint requests take this as the real-time language; the setting.json write may lag or fail and cannot be the source.
      for (const child of windowHostProcessMap.values()) {
        child.postMessage({ type: HostMessageTypes.ApplicationLocaleChanged, locale });
      }
      windowsCuaOperationIndicator.refreshContent();
      rebuildMenu();
      for (const win of getApplicationWindowsExcludingCuaIndicator()) {
        if (!win.isDestroyed()) {
          win.webContents.send(PlatformChannels.ApplicationLocaleChanged, currentApplicationLocale);
        }
      }
      installFinderOpenFolderWorkflow({
        platform: process.platform,
        locale: currentApplicationLocale,
        homeDir: app.getPath("home"),
        logger,
      });
      // The Windows Explorer context menu is registry-persistent, and a renderer language switch does not refresh it automatically.
      // Rewrite the menu copy on locale change here, same as the macOS Finder Service, avoiding it keeping the old language.
      await installWindowsOpenFolderContextMenu({
        platform: process.platform,
        executablePath: process.execPath,
        argv: process.argv,
        isDefaultApp: Boolean(process.defaultApp),
        locale: currentApplicationLocale,
        logger,
      });
      configureDockMenu(
        () =>
          getDesktopMenuLabelByLocale(
            currentApplicationLocale,
            desktopMenuMessageIds.dockShowCurrentWindow,
          ),
        () => showCurrentWindowFromDock(primaryWindowCoordinator),
      );
    },
    focusWorkspaceInExistingWindow: (path, extra) =>
      focusWorkspaceInExistingWindow(path, windowWorkspaceMap, extra),
    windowWorkspaceMap,
    windowUnreadCountMap,
    resolveSystemLocale: resolveSystemApplicationLocale,
    currentApplicationLocale: () => currentApplicationLocale,
    executeDesktopCommand: executeDesktopCommandForApp,
    acknowledgePostUpdateReleaseNotes: (version) =>
      acknowledgePostUpdateReleaseNotes(version, mainSettingService),
    syncActiveTaskSession: (windowId, sessionId) =>
      cuaPipFocusRouter.updateActiveSession(windowId, sessionId),
    syncTaskRealtimeWorkspaceKeys: (windowId, workspaceKeys) => {
      const hostId = windowTaskRealtimeHostIdMap.get(windowId);
      if (hostId) {
        taskRealtimeBus.updateHostWorkspaceKeys(hostId, workspaceKeys);
      }
    },
    getUpdateState: getAutoUpdaterState,
    openUpdateStatusWindow,
    getAutoUpdatePreferences,
    setAutoDownloadAndInstallUpdates,
    getDesktopSessionActivity: () => ({
      runningAgentSessionCount: getRunningAgentSessionCount(),
    }),
    syncWebRemoteControlWorkspaces: (windowId, workspaces) => {
      webRemoteControlManager.syncAvailableWorkspaces(windowId, workspaces);
      void webRemoteControlManager.restorePreviouslyEnabled(windowId, workspaces);
    },
    syncAppSettings: syncImmediateAppSettings,
    // Settings-page grayed-out query: the monitor carries a stale cache, and reinstalling the AppIndicator extension then reopening the settings page refreshes it.
    // Settings-page grayed-out query: first ensure the tray instance is ready (the first query after the user installs the extension triggers make-up creation), then return the final capability merged with
    // trayReady, avoiding the inconsistency of the settings page showing enableable while closing actually takes the confirm-exit path (CR-01).
    refreshCloseToTrayCapability: async () => {
      await ensureLinuxDesktopTray();
      const capability = await closeToTrayCapabilityMonitor.refresh();
      return {
        supported: resolveCloseToTraySupported({
          platform: process.platform,
          desktopTrayReady,
          capabilitySupported: capability.supported,
        }),
        gnomeLikeWithoutTray: capability.gnomeLikeWithoutTray,
      };
    },
    setShortcutRecordingActive,
    deviceMid,
  });

  disposeRendererActionTraceIpc = registerRendererActionTraceIpc({
    rollout: rendererActionTraceRollout,
    broker: rendererActionTraceBroker,
    env: process.env,
    logger,
  });

  registerRemoteIpcHandlers({
    logger,
    confirmExecutableFileOpen,
    appTelemetryRuntime,
    onOAuthCallbackHandledSideEffect: () => {
      if (armsRumInitialized) {
        void armsUserIdentitySync.refresh();
      }
    },
    appTelemetryCore,
    reportRemoteUsageEvent: reportRemoteUsageEventForRenderer,
    armsCustomContext: {
      deviceMid,
      platform: process.platform,
      appVersion: SPARK_VERSION,
      armsEnv: mapSparkEnvToArmsRumEnv(desktopRuntimeEnv),
    },
    finalArmsCustomEventE2EEnabled: shouldEnableE2ETestBridge(process.env),
    webRemoteControlManager,
    createRemoteWorkspaceSession: remoteSessionManager.createRemoteWorkspaceSession,
    getRemoteConnectionStats: remoteSessionManager.getRemoteConnectionStats,
    disposeRemoteWorkspaceSession: remoteSessionManager.disposeRemoteWorkspaceSession,
    disposeAllRemoteWorkspaceSessionsForWindow:
      remoteSessionManager.disposeAllRemoteWorkspaceSessionsForWindow,
    cancelPendingRemoteWorkspaceSessionsForWindow:
      remoteSessionManager.cancelPendingRemoteWorkspaceSessionsForWindow,
    bindRemoteWorkspaceSessionContext: remoteSessionManager.bindRemoteWorkspaceSessionContext,
    confirmRendererAttachmentReady: remoteSessionManager.confirmRendererAttachmentReady,
    attachSourceSettings: (sender, sourceServerId) => {
      const child = windowHostProcessMap.get(sender.id);
      if (!child) throw new Error("Desktop Window Host is unavailable");
      const { port1, port2 } = new MessageChannelMain();
      const attachmentId = `source-settings-${randomUUID()}`;
      child.postMessage(
        {
          type: HostMessageTypes.AttachServicePort,
          requestId: randomUUID(),
          attachmentId,
          clientMode: "desktop-continuous",
          scope: { kind: "source-settings", sourceServerId },
        },
        [port2],
      );
      sender.postMessage(
        InternalChannels.SourceSettingsServicePort,
        { attachmentId, sourceServerId },
        [port1],
      );
      return { attachmentId };
    },
    isDockerDaemonAvailable,
    listAvailableWSLDistros,
    listAvailableDockerContainers,
    listSSHConfigAliases,
  });

  // Wait for ARMS to finish init (including renderer injection listening), avoiding the first window's dom-ready preceding SDK registration and losing reports
  await armsInitPromise;

  // Write user.name for the first time after ARMS init completes (recording device_mid); skip when the SDK is uninitialized (no local endpoint or
  // init failed), avoiding writing config to an uninitialized SDK.
  if (armsRumInitialized) {
    void armsUserIdentitySync.refresh();
  }

  // Spark: with no ARMS endpoint the SDK is never initialized (armsRumInitialized === false), and armsRum.setConfig
  // throws "Config not initialized". That throw used to reject this whenReady callback and abort startup before the
  // first window was created. Telemetry configuration is best-effort: skip it when RUM is off, and never let it
  // abort startup when it fails.
  const configureTelemetrySafely = (label: string, configure: () => void) => {
    if (!armsRumInitialized) {
      logger.info(`[startup] telemetry config skipped (RUM off): ${label}`);
      return;
    }
    try {
      configure();
    } catch (error) {
      logger.error(`[startup] telemetry config failed (ignored): ${label}`, error);
    }
  };
  const telemetryArmsEnv = mapSparkEnvToArmsRumEnv(desktopRuntimeEnv);
  configureTelemetrySafely("stability", () =>
    configureDesktopStabilityTelemetry({
      deviceMid,
      platform: process.platform,
      appVersion: SPARK_VERSION,
      armsEnv: telemetryArmsEnv,
    }),
  );
  configureTelemetrySafely("resource", () =>
    configureDesktopResourceTelemetry({
      deviceMid,
      platform: process.platform,
      appVersion: SPARK_VERSION,
      armsEnv: telemetryArmsEnv,
    }),
  );
  configureTelemetrySafely("mcp", () =>
    configureDesktopMcpTelemetry({
      deviceMid,
      appVersion: SPARK_VERSION,
      armsEnv: telemetryArmsEnv,
    }),
  );
  configureTelemetrySafely("network", () =>
    configureDesktopNetworkTelemetry({
      deviceMid,
      platform: process.platform,
      appVersion: SPARK_VERSION,
      armsEnv: telemetryArmsEnv,
    }),
  );
  logger.info("[startup] telemetry configuration step passed");
  registerDesktopStabilityMonitors(logger, crashCapturePaths);
  registerDesktopResourceTelemetry(logger);
  // The main window renderer's 60-second heap sample entry; resident with the App lifecycle, registered only once.
  registerRendererHeapSampleIpc();
  const defaultDataBaseDir = process.env.HOME?.trim() || homedir();
  registerDesktopSparkDataSizeTelemetry({
    context: {
      appVersion: SPARK_VERSION,
      armsEnv: mapSparkEnvToArmsRumEnv(desktopRuntimeEnv),
      dataRootKind:
        resolve(getDataBaseDir()) === resolve(defaultDataBaseDir) ? "default" : "custom",
      deviceMid,
      platform: process.platform,
    },
    getSystemIdleTimeSeconds: () => powerMonitor.getSystemIdleTime(),
    isAppBackground: () => resolveResourceUsageScene() === "background",
    isSparkBusy: () => getRunningAgentSessionCount() > 0,
    logger,
    rootPath: getSparkDataRootDir(),
    stateFile: join(app.getPath("userData"), "spark-data-size-telemetry.json"),
  });
  registerDesktopNetworkTelemetry(logger);

  // A local unpacked dev build (app.isPackaged === false) must skip the remote force-update gate.
  // Reason: the force-update gate only checks SPARK_ENV === "production", but a dev build (e.g. dev:desktop:cua
  // testing computer use against the real backend) points at the production backend while its version lags the online release (feature
  // branches do not bump versions), so the release minimalVersion would misjudge it as "needs forced upgrade" and it would quit seconds after start. force-update
  // is a safety gate for packaged released clients and is meaningless to an unpacked dev runtime. Packaged builds have app.isPackaged === true,
  // and the gate works as usual with zero effect on real users.
  const skipForceUpdateForLocalDevRuntime = !app.isPackaged;
  const forceUpdateGuardResult =
    false && SPARK_PRODUCT_FLAVOR === "production" && !skipForceUpdateForLocalDevRuntime // Spark: a forced update must never block startup
      ? await maybeBlockStartupForForceUpdate({
          resolveZcodeJwtToken: () => autoUpdateCredentialService.load("sparkjwttoken"),
          locale: currentApplicationLocale,
          logger,
          endpointOrigin: await resolveCurrentSparkEndpointOrigin(),
          onBlocked: () => {
            forceUpdateMainWindowCreationBlocked = true;
          },
        })
      : { blocked: false };
  if (SPARK_PRODUCT_FLAVOR !== "production") {
    logger.info("[force-update] Preview skips the remote forced update check");
  } else if (skipForceUpdateForLocalDevRuntime) {
    logger.info("[force-update] A local dev build (unpackaged) skips the remote forced update check");
  }
  if (forceUpdateGuardResult.blocked) {
    return;
  }

  logger.info("[startup] Creating the main window");
  await primaryWindowCoordinator.ensurePrimaryWindow("app-ready");

  const primaryWindow = getApplicationWindowsExcludingCuaIndicator()[0];
  if (primaryWindow) {
    scheduleReportPerfAppStartAfterMainViewReady(primaryWindow.webContents, logger);
  }

  // After startup, check whether the CPU architecture matches (e.g. an x64 build mistakenly installed on Apple silicon running translated via Rosetta),
  // and on a hit, asynchronously prompt to install the native-architecture build, without blocking the main UI.
  void maybeWarnArchitectureMismatch({
    locale: currentApplicationLocale,
    logger,
    parentWindow: getApplicationWindowsExcludingCuaIndicator()[0] ?? null,
    icon: nativeImage.createFromPath(iconPath),
  }).catch((error) => {
    logger.warn("[architecture] The architecture detection dialog failed:", error);
  });

  const protocolUrl = extractDeepLinkUrlFromArgs(process.argv);
  if (protocolUrl && startupDeepLinkConsumptionGate.shouldHandleReadyProtocolUrl(protocolUrl)) {
    handleDeepLink(protocolUrl, logger, {
      confirmationCopy: resolveExternalWorkspaceConfirmationCopy(),
      resolveApplicationWindow: () => getApplicationWindowsExcludingCuaIndicator()[0] ?? null,
    });
  }
});

app.on("browser-window-created", (_, win) => {
  const windowWebContentsId = win.webContents.id;
  win.on("closed", () => {
    browserScreenshotSurfaceCoordinator.handleWindowDestroyed(win.id);
    browserGuestManager.closeWindow(win.id);
    windowWorkspaceMap.delete(win.id);
    windowTaskRealtimeHostIdMap.delete(win.id);
    if (windowUnreadCountMap.delete(win.id)) {
      syncApplicationUnreadBadge(windowUnreadCountMap);
    }
    // When Electron enters the closed callback, win.webContents may already be destroyed.
    // Taking win.webContents.id on the spot here used to throw "Object has been destroyed" during window-close wrap-up.
    // Cache the webContents id at window creation instead, ensuring OAuth route cleanup no longer touches a destroyed object.
    clearOAuthRoutesForWindow(windowWebContentsId);
    // On window close/crash mid-recording the renderer sends no reset IPC, so reset the recording state here by the initiating webContents,
    // preventing menu accelerators from being stripped forever.
    resetShortcutRecordingForWebContents(windowWebContentsId);
  });
  // When the renderer crashes but the window survives, closed does not fire; the crash path resets by owner too
  // (naturally idempotent when the owner does not match).
  win.webContents.on("render-process-gone", () => {
    resetShortcutRecordingForWebContents(windowWebContentsId);
  });
});
app.on("window-all-closed", () => {
  if (process.platform === "darwin") {
    // macOS: keep app running when all windows are closed
    return;
  }

  app.quit();
});
app.on("before-quit", (event) => {
  // Windows last-window close confirms early during the close phase and marks forceQuit;
  // macOS Cmd+Q / menu quit does not go through that window-close confirmation, so an app-level confirmation backstop must stay in before-quit.
  if (!forceQuitRef.current && shouldConfirmAppQuit() && !confirmAppQuit()) {
    event.preventDefault();
    // An explicit quit like tray exit that gets canceled by the confirmation dialog must not keep explicitQuit,
    // or the user's next Windows close-button click would bypass the "hide to tray" setting and wrongly trigger the full-exit path.
    explicitQuitRef.current = false;
    return;
  }

  if (!hasPreparedAppQuit) {
    localMediaPreviewPathRegistry.clear();
    event.preventDefault();
    void prepareAppQuit("app-before-quit").finally(() => {
      const remainingWindows = getApplicationWindowsExcludingCuaIndicator();
      logger.info(
        `[app-quit] preparation finished, resuming quit with windows=${remainingWindows.length}`,
      );
      // When ChromeDriver triggers app.quit only after closing the last renderer,
      // the first before-quit is intercepted by the async host cleanup; by the time cleanup finishes the window may still be
      // in closing state, and a re-entered app.quit is ignored by Electron, leaving ChromeDriver waiting
      // about 70 seconds. Bind the final exit to the real closed event here, instead of guessing with a timeout.
      if (remainingWindows.length === 0) {
        exitPreparedApp("no-windows-after-preparation");
        return;
      }

      let exitRequested = false;
      const exitAfterLastWindowClosed = () => {
        if (exitRequested || getApplicationWindowsExcludingCuaIndicator().length > 0) {
          return;
        }
        exitRequested = true;
        logger.info("[app-quit] all windows closed after preparation, exiting app");
        exitPreparedApp("all-windows-closed-after-preparation");
      };
      for (const win of remainingWindows) {
        win.once("closed", exitAfterLastWindowClosed);
      }
      app.quit();
    });
  }
});
app.on("activate", () => {
  void primaryWindowCoordinator.ensurePrimaryWindow("app-activate");
});
