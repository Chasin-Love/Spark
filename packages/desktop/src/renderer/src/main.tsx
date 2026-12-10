import "@spark/shared/storage-key-migration";
/* eslint-disable max-lines -- The Desktop renderer bridge aggregates platform, remote attachment and startup orchestration contracts. */
import { DatabaseStartupAdmission } from "./databaseStartupAdmission.js";
import { initializeDesktopLocalTtft } from "./local-ttft/contract.js";
import { createRoot } from "react-dom/client";
import { useEffect } from "react";
import {
  AppErrorBoundary,
  Root,
  GlobalDatabaseStartupLoading,
  UpdateStatusWindowRoot,
  SparkIntlProvider,
  getRemoteWorkspaceSession,
  registerBaseWorkspaceServices,
  registerRemoteWorkspaceSession,
  unregisterRemoteWorkspaceSession,
  createRemoteWorkspaceDisconnectedError,
  playTaskNotificationSound,
  setStreamClientId,
  setReactErrorArmsReporter,
} from "@spark/ui";
import "@spark/ui/styles.css";
import { connectViaMessagePort, createMessagePortServiceConnection } from "@spark/client";
import {
  InternalChannels,
  DesktopCommandIds,
  databaseStartupStateSchema,
  type DatabaseStartupControl,
  parseLaunchMarks,
  LAUNCH_MARKS_QUERY_KEY,
  type LaunchMarks,
  DEFAULT_LOCALE,
  isLocale,
} from "@spark/shared";
import type { Locale } from "@spark/shared";
import type { IServiceAccessor } from "@spark/services";
import { createDesktopPlatform } from "./desktopPlatform.js";
import { startPerformanceTimelineCleanup } from "./performanceTimelineCleanup.js";
import { initializeDesktopUserActionTrace } from "./userActionTraceBootstrap.js";
import { buildRemoteWorkspaceSessionServicesForRegistration } from "./remoteWorkspaceSessionServices.js";
import { handleSourceSettingsServicePortMessage } from "./sourceSettingsServicePortBridge.js";
import {
  notifyRemoteWorkspaceServicePortReady,
  parseRemoteWorkspaceServicePortMessage,
  parseRemoteWorkspaceServicePortReleasedMessage,
  type RemoteWorkspaceServicePortRegistration,
} from "./remoteWorkspaceServicePortBridge.js";

type DesktopRendererImportMetaEnv = {
  VITE_SPARK_E2E_STORE_BRIDGE?: string;
};

startPerformanceTimelineCleanup();

// T4: the renderer bundle starts executing. Also parse main-injected T0-T3 from the loadURL query.
const rendererStartedAt = Date.now();
const launchMarks: LaunchMarks | null = parseLaunchMarks(
  new URLSearchParams(window.location.search).get(LAUNCH_MARKS_QUERY_KEY),
);
(
  window as Window & {
    __SPARK_RENDERER_START__?: number;
    __SPARK_LAUNCH_MARKS__?: LaunchMarks | null;
  }
).__SPARK_RENDERER_START__ = rendererStartedAt;
(window as Window & { __SPARK_LAUNCH_MARKS__?: LaunchMarks | null }).__SPARK_LAUNCH_MARKS__ =
  launchMarks;
registerE2EStoreBridgesIfEnabled();

function registerE2EStoreBridgesIfEnabled() {
  const env = ((import.meta as ImportMeta & { env?: DesktopRendererImportMetaEnv }).env ??
    {}) as DesktopRendererImportMetaEnv;
  if (env.VITE_SPARK_E2E_STORE_BRIDGE !== "1") {
    return;
  }

  void import("@spark/ui/e2e-store-bridge").then(({ registerE2EStoreBridges }) => {
    registerE2EStoreBridges();
  });
}

// Initialize the theme: default Zai dark, later taken over by the useTheme hook
{
  const saved = localStorage.getItem("spark-theme") || "zai-dark";
  const resolved =
    saved === "system"
      ? window.matchMedia("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light"
      : saved === "dark" || saved === "zai-dark"
        ? "dark"
        : "light";
  const appliedTheme =
    saved === "system"
      ? resolved === "dark"
        ? "zai-dark"
        : "zai-light"
      : saved === "dark"
        ? "zai-dark"
        : saved === "light"
          ? "zai-light"
          : saved;
  if (resolved === "dark") document.documentElement.classList.add("dark");
  document.documentElement.classList.toggle("theme-zai-light", appliedTheme === "zai-light");
  document.documentElement.classList.toggle("theme-zai-dark", appliedTheme === "zai-dark");
}

const isMacDesktop = navigator.userAgent.includes("Mac");
const isWindowsDesktop = navigator.userAgent.includes("Windows");
const isLinuxDesktop = !isMacDesktop && !isWindowsDesktop;
// The macOS hidden native title bar still participates in mouse drag hit-testing; deep overlays need a platform marker to avoid its height.
document.documentElement.classList.toggle("platform-mac-desktop", isMacDesktop);
// Windows' native titleBarOverlay shares the top-right corner with the renderer, and without Root's
// isWindowsDesktop prop, a deep overlay would put the close button inside the native window-control hit zone. The root-node platform marker only describes
// Desktop chrome; it never lets an ordinary Windows Web misuse the title bar safe area.
document.documentElement.classList.toggle("platform-windows-desktop", isWindowsDesktop);
// Linux's window title bar is renderer-drawn, and an in-app Dialog overlay covering the whole webContents
// would intercept the title bar click zone along with it. Mark the desktop Linux root node with the platform marker, so UI overlays avoid the title bar only on Linux.
document.documentElement.classList.toggle("platform-linux-desktop", isLinuxDesktop);
const isLocalDevelopmentRuntime =
  (
    globalThis as typeof globalThis & {
      __SPARK_LOCAL_DEVELOPMENT_RUNTIME__?: boolean;
    }
  ).__SPARK_LOCAL_DEVELOPMENT_RUNTIME__ === true;

function readBooleanFlag(name: string, defaultValue: boolean): boolean {
  const value = new URLSearchParams(window.location.search).get(name);
  if (value == null) return defaultValue;
  return value !== "false" && value !== "0";
}

function readStringFlag(name: string): string | undefined {
  const value = new URLSearchParams(window.location.search).get(name);
  return value == null || value.trim() === "" ? undefined : value;
}

const restoreSession = readBooleanFlag("restoreSession", true);
const supportsSettings = readBooleanFlag("supportsSettings", true);
const initialWorkspaceAbsPath = readStringFlag("initialWorkspacePath");
const initialWorkspacePurpose = readStringFlag("initialWorkspacePurpose");
const unavailableWorkspacePath = readStringFlag("unavailableWorkspacePath");
const windowKind = readStringFlag("windowKind");
const initialLocaleFlag = readStringFlag("locale");
const initialLocale: Locale = isLocale(initialLocaleFlag) ? initialLocaleFlag : DEFAULT_LOCALE;
let baseServicesForRemoteSessions: IServiceAccessor | null = null;
const pendingRemoteWorkspaceServicePorts: RemoteWorkspaceServicePortRegistration[] = [];
// Registration object -> attachment: the release notification acts only on the registration of that moment; a WeakMap reclaims automatically as the session deregisters.
const remoteSessionAttachmentIds = new WeakMap<object, string>();

const desktopPlatform = createDesktopPlatform({ isLocalDevelopmentRuntime });
const restartAfterCrash = () =>
  desktopPlatform.executeDesktopCommand(DesktopCommandIds.RestartAfterCrash);
initializeDesktopLocalTtft(desktopPlatform);
initializeDesktopUserActionTrace({
  platform: desktopPlatform,
  isLocalDevelopmentRuntime,
});

/**
 * Wait for preload to forward the MessagePort via window.postMessage.
 *
 * A MessagePort cannot cross contextBridge (native methods would be lost),
 * so preload uses window.postMessage + transfer to pass the port as-is to the renderer.
 * A local window's port comes from a utilityProcess, and a remote window's likewise; the renderer need not distinguish.
 */
// An anonymous function used to register addEventListener("message"), so reload/HMR re-registered it,
// causing multiple createRoot mounts on the same DOM node. A flag prevents duplicate initialization.
let appInitialized = false;
const databaseStartupAdmission = new DatabaseStartupAdmission();
const appRoot =
  windowKind === "update-status" ? null : createRoot(document.getElementById("root")!);
const sendStartupControl = (control: DatabaseStartupControl) =>
  window.postMessage({ type: InternalChannels.DatabaseStartupControl, control }, "*");
function renderDatabaseStartup(): void {
  appRoot?.render(
    <AppErrorBoundary
      isDesktop
      isMacDesktop={isMacDesktop}
      isWindowsDesktop={isWindowsDesktop}
      onRestart={restartAfterCrash}
    >
      <SparkIntlProvider
        initialLocale={initialLocaleFlag ? initialLocale : undefined}
        resolveSystemLocale={desktopPlatform.getSystemLocale}
      >
        <StartupReadyNotifier />
        <GlobalDatabaseStartupLoading
          state={databaseStartupAdmission.state}
          onRetry={() => {
            if (databaseStartupAdmission.state)
              sendStartupControl({
                action: "retry",
                attemptId: databaseStartupAdmission.state.attemptId,
              });
          }}
          onCopy={(details) => navigator.clipboard.writeText(details)}
          onExportLogs={() => desktopPlatform.exportLogs()}
          onExit={() => sendStartupControl({ action: "exit" })}
        />
      </SparkIntlProvider>
    </AppErrorBoundary>,
  );
}
function enterAppIfPrepared(): void {
  if (appInitialized) return;
  const port = databaseStartupAdmission.takeReadyPort();
  if (port) initializeBusinessRoot(port);
}
const firstStartupStateTimer =
  windowKind === "update-status"
    ? undefined
    : setTimeout(() => {
        if (databaseStartupAdmission.state) return;
        const now = Date.now();
        databaseStartupAdmission.state = {
          schemaVersion: 1,
          startupId: "unavailable",
          attemptId: "startup-channel-unavailable",
          sequence: 0,
          startedAt: rendererStartedAt,
          updatedAt: now,
          phase: "failed",
          errorCode: "startup_status_timeout",
          disk: [],
        };
        renderDatabaseStartup();
      }, 30_000);

function registerRemoteWorkspaceServicePort(params: RemoteWorkspaceServicePortRegistration) {
  if (!baseServicesForRemoteSessions) {
    return;
  }

  const remoteConnection = createMessagePortServiceConnection(params.port);
  const remoteServices = remoteConnection.services;
  const services = buildRemoteWorkspaceSessionServicesForRegistration({
    baseServices: baseServicesForRemoteSessions,
    remoteServices,
    targetKind: params.target.kind,
    sourceServerId: params.sourceServerId,
  });
  const session = {
    sessionId: params.sessionId,
    ...(params.sourceServerId ? { sourceServerId: params.sourceServerId } : {}),
    ...(params.workspacePath ? { workspacePath: params.workspacePath } : {}),
    ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
    ...(params.workspacePurpose ? { workspacePurpose: params.workspacePurpose } : {}),
    target: params.target,
    services,
    dispose: (reason?: Error) =>
      remoteConnection.dispose(reason ?? createRemoteWorkspaceDisconnectedError()),
  };
  remoteSessionAttachmentIds.set(session, params.attachmentId);
  registerRemoteWorkspaceSession(session);
  // The canonical workspace bind regenerates the remote-scoped port.
  // Ready can be confirmed only after the store registers the new services; callers after the bind IPC returns may re-read and use the new-generation services.
  notifyRemoteWorkspaceServicePortReady(params);
}

function releaseRemoteWorkspaceServicePort(params: { attachmentId: string; sessionId: string }) {
  const session = getRemoteWorkspaceSession(params.sessionId);
  // Release only the registration the notification names; when the same session has been overwritten by a later attachment it is unaffected.
  if (session && remoteSessionAttachmentIds.get(session) === params.attachmentId) {
    unregisterRemoteWorkspaceSession(params.sessionId);
  }
}

function flushPendingRemoteWorkspaceServicePorts(): void {
  if (!baseServicesForRemoteSessions || pendingRemoteWorkspaceServicePorts.length === 0) {
    return;
  }

  const pending = pendingRemoteWorkspaceServicePorts.splice(0);
  for (const entry of pending) {
    registerRemoteWorkspaceServicePort(entry);
  }
}

function StartupReadyNotifier() {
  useEffect(() => {
    // T5: React's first commit. Feeds startup's phased timing, the react_commit segment.
    (window as Window & { __SPARK_REACT_COMMIT_AT__?: number }).__SPARK_REACT_COMMIT_AT__ =
      Date.now();
    // When the HTML startup shell's pop animation ends, React's first screen may not have committed yet, and removing the shell directly would expose blankness.
    // Here index.html is notified after React commits, and the startup shell then uniformly judges both animation and React ready before exiting.
    window.dispatchEvent(new Event("forge-react-startup-ready"));
  }, []);

  return null;
}

function handleServicePortMessage(event: MessageEvent): void {
  if (event.source === window && event.data?.type === InternalChannels.DatabaseStartupState) {
    const result = databaseStartupStateSchema.safeParse(event.data.state);
    if (!result.success || appInitialized) return;
    const next = result.data;
    if (!databaseStartupAdmission.acceptState(next)) return;
    if (firstStartupStateTimer) clearTimeout(firstStartupStateTimer);
    renderDatabaseStartup();
    enterAppIfPrepared();
    return;
  }

  if (event.data === InternalChannels.TaskNotificationSound) {
    void playTaskNotificationSound();
    return;
  }

  if (handleSourceSettingsServicePortMessage(event)) return;

  const remoteWorkspacePort = parseRemoteWorkspaceServicePortMessage(event);
  if (remoteWorkspacePort) {
    if (!baseServicesForRemoteSessions) {
      // On a renderer reload, main may first re-deliver the remote port, then the local ServicePort.
      // The early remote port must not be dropped directly, or with the SSH host still alive the UI would enter the disconnected proxy.
      pendingRemoteWorkspaceServicePorts.push(remoteWorkspacePort);
      return;
    }

    registerRemoteWorkspaceServicePort(remoteWorkspacePort);
    return;
  }

  const releasedRemoteWorkspacePort = parseRemoteWorkspaceServicePortReleasedMessage(event);
  if (releasedRemoteWorkspacePort) {
    releaseRemoteWorkspaceServicePort(releasedRemoteWorkspacePort);
    return;
  }

  if (
    event.source !== window ||
    event.data?.type !== InternalChannels.ServicePort ||
    appInitialized
  )
    return;
  const port = event.ports[0];
  if (!port) return;
  databaseStartupAdmission.acceptPort({ databaseStartupId: event.data.databaseStartupId }, port);
  enterAppIfPrepared();
}

function initializeBusinessRoot(port: MessagePort): void {
  appInitialized = true;
  const services = connectViaMessagePort(port, {
    sourceServerManagementService: true,
    deviceSyncStateService: true,
    managedWorktreeService: true,
    // The extension facade registers only with the desktop local Host (docs/plugins/extension-host.md).
    extensionsService: true,
  });
  baseServicesForRemoteSessions = services;
  registerBaseWorkspaceServices(services);
  flushPendingRemoteWorkspaceServicePorts();
  const settingService = supportsSettings ? services.settingService : undefined;

  // Initialize a stable device ID, ensuring every hook uses the correct value before first render
  setStreamClientId(desktopPlatform.getDeviceId());

  // Exceptions caught by React error boundaries do not bubble to window.onerror, and the RUM Browser SDK does not receive them by default.
  // The reporter must be injected before createRoot: the root-level AppErrorBoundary's job is exactly to catch Root's own
  // render crash, and relying on a Root effect to inject it would lose the report when Root crashes on its very first frame.
  setReactErrorArmsReporter(desktopPlatform);

  appRoot?.render(
    <AppErrorBoundary
      isDesktop
      isMacDesktop={isMacDesktop}
      isWindowsDesktop={isWindowsDesktop}
      onRestart={restartAfterCrash}
    >
      <SparkIntlProvider
        settingService={settingService}
        broadcastService={services.broadcastService}
        resolveSystemLocale={desktopPlatform.getSystemLocale}
      >
        <StartupReadyNotifier />
        <Root
          services={services}
          platform={desktopPlatform}
          isDesktop
          assistantCodeCommentCardsEnabled
          isMacDesktop={isMacDesktop}
          isWindowsDesktop={isWindowsDesktop}
          restoreSession={restoreSession}
          supportsSettings={supportsSettings}
          initialWorkspaceAbsPath={initialWorkspaceAbsPath}
          initialWorkspacePurpose={
            initialWorkspacePurpose === "conversation" ? "conversation" : "project"
          }
          unavailableWorkspacePath={unavailableWorkspacePath}
        />
      </SparkIntlProvider>
    </AppErrorBoundary>,
  );
}

window.addEventListener("message", handleServicePortMessage);
if (windowKind !== "update-status") {
  renderDatabaseStartup();
  sendStartupControl({ action: "snapshot" });
}

if (windowKind === "update-status") {
  createRoot(document.getElementById("root")!).render(
    <AppErrorBoundary
      isDesktop
      isMacDesktop={isMacDesktop}
      isWindowsDesktop={isWindowsDesktop}
      onRestart={restartAfterCrash}
    >
      <StartupReadyNotifier />
      <UpdateStatusWindowRoot
        platform={desktopPlatform}
        initialLocale={initialLocale}
        onRequestClose={() => window.close()}
      />
    </AppErrorBoundary>,
  );
}
