import type {
  PreinstalledToolsState,
  PreinstalledToolsCommand,
} from "@spark/shared/preinstalled-tools";
/* eslint-disable max-lines -- the cross-platform platform contract centrally declares renderer capabilities; OAuth and browser lifecycle must keep the desktop/web type contract, and this MR does not split the platform boundary.*/
import type {
  DockerConnectOptions,
  RemoteTarget,
  SSHConnectOptions,
  WSLConnectOptions,
} from "./remoteTarget.js";
import type { PluginSandboxPlatformPort } from "./mcp-apps/contract.js";
import type {
  LoadCliMcpFromUserDirectoryRequest,
  LoadCliMcpFromUserDirectoryResult,
  MigrateLegacyCommonMcpRequest,
  MigrateLegacyCommonMcpResult,
  SaveCliMcpToUserDirectoryRequest,
} from "./mcp.js";
import type { OAuthStateRegistration } from "./oauth.js";
import type {
  WebRemoteControlAuthStateChange,
  WebRemoteControlContext,
  WebRemoteControlReconnectWorkspaceResult,
  WebRemoteControlStartOperationResult,
  WebRemoteControlStatus,
  WebRemoteControlReconnectWorkspaceRequest,
  WebRemoteControlWorkspaceTarget,
} from "./web-remote-control.js";
import type {
  WebRemoteControlRendererActionRequest,
  WebRemoteControlRendererActionResult,
} from "#src/web-remote-relay/index.js";
import type { AppSettings, Locale } from "./protocol.js";
import type {
  ExtensionNotificationClick,
  ExtensionNotificationPayload,
  NotificationsShowResult,
} from "#src/extension-host/notifications.js";
import type {
  ArmsCustomEventPayload,
  RendererTelemetryEventPayload,
  TelemetryRendererContext,
} from "./telemetry.js";
import type {
  RendererActionTraceBatchV1,
  RendererActionTraceConfigV1,
} from "./rendererActionTrace.js";
import type { RendererHeapSample } from "./validation.js";
import type {
  CuaAccessibilitySettingsResult,
  OpenCuaPermissionOnboardingOptions,
  PrepareCuaHelperPermissionDragResult,
} from "./cuaAccessibilitySettings.js";
import type { BrowserViewportSize } from "./browser-use/command-metadata.js";
import type {
  PostUpdateReleaseNotesPayload,
  UpdateCheckResultPayload,
  UpdateStatePayload,
} from "./update.js";
export type {
  PostUpdateReleaseNotesPayload,
  UpdateCheckResultPayload,
  UpdateStatePayload,
} from "./update.js";

export interface AppNavigationTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}
export type AppNavigationResult =
  | { status: "opened"; uiTarget?: string }
  | { status: "unavailable"; reason?: string; uiTarget?: string };
export type AppNavigationHandler = (
  target: AppNavigationTarget,
  signal: AbortSignal,
) => Promise<AppNavigationResult>;

export interface TaskNotificationPayload {
  taskId: string;
  status: "completed" | "failed" | "permission_request" | "elicitation_request" | "feedback_update";
  requestId?: string;
  title: string;
  body: string;
}

/** Main delivers a browser-use operation that can locate a real tab to its origin renderer. */
export interface BrowserViewOperationPayload {
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  tabId: string;
  browserId: string;
  browserGeneration: number;
  /** The current model command will open, activate or change the Browser layout, and the renderer should rebuild the resize observation baseline. */
  resetsResizeBaseline?: boolean;
}

export type BrowserTabResidencyState =
  | "live-visible"
  | "live-background"
  | "suspend-pending"
  | "suspended"
  | "restoring";

/** Used only to create a residency restore guest that has not yet committed its first navigation entry. */
export const BROWSER_VIEW_RESTORE_BOOTSTRAP_URL = "zcode-browser-restore://pending";

/** The Renderer reports the display facts of the tab shell; windowId must be bound by main to a trusted IPC sender. */
export interface BrowserViewResidencyReportPayload {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  selected: boolean;
  visible: boolean;
  currentTask: boolean;
  loading: boolean;
  restoreUrl?: string | null;
  title?: string | null;
  faviconUrl?: string | null;
}

export interface BrowserViewResidencyTransitionPayload {
  tabId: string;
  workspaceKey: string;
  remoteSessionId: string | undefined;
  sessionId: string;
  browserId: string;
  browserGeneration: number;
  generation: number;
  residency: Extract<
    BrowserTabResidencyState,
    "live-visible" | "live-background" | "suspended" | "restoring"
  >;
}

export interface BrowserViewCloseTabRequest {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
}

export const BROWSER_VIEW_DRAFT_SESSION_ID = "unscoped";

export interface BrowserViewPromoteDraftTabsRequest {
  tabIds: string[];
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
}

export const LOCAL_MEDIA_PREVIEW_SCHEME = "zcode-media";
export const BROWSER_LOCAL_PREVIEW_SCHEME = "zcode-html";

/** Restores only the display / external-open address; directory authorization and signature verification are always executed by main. */
export function browserPreviewSourceUrl(input: string): string {
  try {
    const url = new URL(input);
    if (url.protocol !== `${BROWSER_LOCAL_PREVIEW_SCHEME}:`) return input;
    const [, directory, ...segments] = url.pathname.split("/");
    const root = new URL(decodeURIComponent(directory ?? ""));
    if (root.protocol !== "file:" || root.host || !root.pathname.endsWith("/")) return input;
    const source = new URL(segments.join("/"), root);
    if (!source.href.startsWith(root.href)) return input;
    source.search = url.search;
    source.hash = url.hash;
    return source.href;
  } catch {
    return input;
  }
}

export function buildLocalMediaPreviewUrl(path: string): string {
  const url = new URL(`${LOCAL_MEDIA_PREVIEW_SCHEME}://local/preview`);
  url.searchParams.set("path", path);
  return url.toString();
}

/**
 * The main->renderer close notification.
 *
 * An old payload has only tabId, and the renderer can only look it up in the side pane state of the 'currently active workspace';
 * when the user has switched to another workspace the notification is silently dropped, leaving an unclosable ghost tab in the persisted state of the original workspace.
 * With the owner scope attached, the renderer can directly locate the side pane of the corresponding workspace and delete the tab from memory.
 * The scope fields may be omitted: internal paths such as recovery-orphan have only tabId, and the renderer then falls back to 'current workspace only' semantics.
 */
export interface BrowserViewCloseTabNotification {
  tabId: string;
  workspaceKey?: string;
  remoteSessionId?: string;
  sessionId?: string;
  reason?: "recovery-orphan";
}

/** Restore the logical shell first across restarts; the renderer must not mount all guests at once initially. */
export interface BrowserViewRestoredTabShell {
  tabId: string;
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId: string;
  browserId: string;
  browserGeneration: number;
  origin: "agent" | "user";
  restoreUrl: string | null;
  title: string | null;
  faviconUrl: string | null;
  openedAt: number;
  lastSelectedAt: number | null;
}

export interface BrowserViewRestoreTabsRequest {
  workspaceKey: string;
  remoteSessionId?: string;
  sessionId?: string;
}

/** Main delivers an Agent viewport change, targeted, to the origin renderer of the target tab. */
export interface BrowserViewViewportChangedPayload extends BrowserViewOperationPayload {
  viewport: BrowserViewportSize | null;
}

// The old default budget of 1500ms is not enough on a slow machine or in a background window to wait for consecutive stable frames; main and the renderer
// share this default, and the prepare payload carries the actual override value, to keep the deadlines on the two ends from drifting apart again.
export const BROWSER_SCREENSHOT_SURFACE_PREPARE_TIMEOUT_MS = 3_000;

/** The transient requirement of the screenshot/recording handshake on the renderer preview ratio; when absent the user's current preview is kept. */
export type BrowserViewSurfaceScaleMode = "current" | "unscaled";

/** Main asks the owner renderer to prepare the background guest compositing surface before the screenshot. */
export interface BrowserViewScreenshotSurfacePreparePayload extends BrowserViewOperationPayload {
  requestId: string;
  webContentsId: number;
  viewport: BrowserViewportSize;
  /** A natural viewport does not use the guest layout compensation of metrics; when absent the original emulation behavior is kept (including recording). */
  viewportMode?: "natural" | "emulated";
  /** `unscaled` forces a real 100% surface only within the lease lifecycle, and does not write back to the user's Fit/fixed ratio. */
  surfaceScaleMode?: BrowserViewSurfaceScaleMode;
  /** The prepare timeout Main actually uses now; when an old payload lacks it the renderer falls back to the shared default. */
  timeoutMs?: number;
}

/** The owner renderer confirms that both the target guest's logical viewport and the native preview surface ratio are stable. */
export interface BrowserViewScreenshotSurfaceReadyPayload extends BrowserViewScreenshotSurfacePreparePayload {
  surfaceScale: number;
}

/** Main notifies the owner renderer to release the temporary background screenshot compositing surface. */
export type BrowserViewScreenshotSurfaceReleasePayload = Omit<
  BrowserViewScreenshotSurfacePreparePayload,
  "viewport" | "viewportMode" | "surfaceScaleMode" | "timeoutMs"
>;

export type BrowserGuestAttachRejectReason =
  | "not-found"
  | "destroyed"
  | "not-webview"
  | "closed"
  | "window-mismatch"
  | "workspace-mismatch"
  | "session-mismatch"
  | "remote-session-mismatch"
  | "residency-suspended"
  | "residency-generation-mismatch";

/** The binding result main returns after the Renderer reports a guest; a rejection must not be disguised again as a ready timeout with no return. */
export type BrowserGuestAttachResult =
  | { ok: true; guestGeneration: number }
  | { ok: false; reason: BrowserGuestAttachRejectReason; recoveryRequested: boolean };

/** Installed editor/terminal information*/
export interface EditorInfo {
  /** The editor identifier (e.g. "vscode", "zed", "terminal")*/
  id: string;
  /** The display name*/
  name: string;
  /** The icon base64 data URL*/
  iconDataUrl: string;
}

/** The application the system registers for the current file type; the id is resolved only by the host, and cannot be executed as a command. */
export interface FileApplicationInfo {
  id: string;
  name: string;
  iconDataUrl?: string;
  isDefault: boolean;
}

export interface FileApplicationTarget {
  path: string;
  pathKind: "file" | "directory";
  workspaceIdentity?: string;
  remoteTarget?: OpenInEditorRemoteTarget;
}

export interface ApplicationIconInfo {
  iconDataUrl: string;
}

export type ApplicationIconLocator =
  | { kind: "darwin-bundle-id"; value: string }
  | { kind: "windows-executable-path"; value: string }
  | { kind: "windows-aumid"; value: string };

export interface ApplicationIconRequest {
  locators: ApplicationIconLocator[];
}

export type OpenInEditorRemoteTarget =
  | Pick<SSHConnectOptions, "kind" | "host" | "port" | "username" | "sshConfigAlias">
  | Pick<WSLConnectOptions, "kind" | "distro" | "user">
  | Pick<DockerConnectOptions, "kind" | "container">;

export interface OpenInEditorOptions {
  remoteTarget?: OpenInEditorRemoteTarget;
  workspaceIdentity?: string;
  pathKind?: "file" | "directory";
}

export interface CreateTempTextAttachmentRequest {
  text: string;
  filename?: string;
}

export interface CreateTempTextAttachmentResult {
  filename: string;
  localPath: string;
  mimeType: "text/plain";
  sizeBytes: number;
}

/**
 * dwf artifact 'open as file': land the bytes of one version of an artifact as a copy on the host machine
 * （docs/dynamic-workflow/authoring.md「How the user sees them」）。
 *
 * WARNING, terminology: artifact = the output a script publishes to the user via `artifact.*`, not the engine's `RunSettlement.artifact`.
 */
export interface MaterializeWorkflowArtifactFileRequest {
  runId: string;
  artifactId: string;
  /** Which version these bytes belong to; copies go in per-version directories, one copy per version. */
  version: number;
  /** The expected file name (with extension, and the extension decides which App the system uses to open it); the host will sanitize it once more. */
  fileName: string;
  bytes: Uint8Array;
}

export interface MaterializeWorkflowArtifactFileResult {
  /** The absolute path of the copy on the host machine. */
  localPath: string;
}

export type SaveFileRequest =
  | {
      data: ArrayBuffer;
      sourceUrl?: never;
      suggestedName: string;
    }
  | {
      data?: never;
      sourceUrl: string;
      suggestedName: string;
    };

export interface SaveFileResult {
  /** On desktop it means the file has been written; on Web it only means the download was handed to the browser, and the final write to disk is not confirmed. */
  canceled?: boolean;
  error?: string;
  path?: string;
  success: boolean;
}

export interface PrintPageToPdfResult {
  success: boolean;
  /** The PDF bytes; present on success*/
  data?: ArrayBuffer;
  /** "print_in_progress" | "print_failed" */
  error?: string;
}

/**
 * The result of the system microphone permission check (docs/chat/composer-voice-input.md, 'Microphone permission').
 * - granted: getUserMedia can be called
 * - denied: the system refused, and the user needs to enable it in system settings
 * - unsupported: the system has no permission interface (Linux), decided by the error from getUserMedia
 */
export type MicrophoneAccessResult = "granted" | "denied" | "unsupported";

/**
 * The macOS 're-authorize' result (docs/chat/composer-voice-input.md, 'Permission guidance overlay').
 * - granted: permission obtained
 * - denied: after the reset the user still chose to deny in the system dialog
 * - restart-required: after the reset the current process still reads denied, and the dialog appears only after restarting Spark
 * - failed: cannot reset (non-macOS, MDM restriction, tccutil failure), so enable it from the system settings page instead
 */
export type MicrophoneAccessResetResult = "granted" | "denied" | "restart-required" | "failed";

/** privacy: the system microphone privacy page; sound: the system sound input device page */
export type MicrophoneSettingsTarget = "privacy" | "sound";

/** The crop region within the guest viewport, all in guest CSS px; the viewport width and height are used to convert the pixel ratio of the actual frame. */
export interface CaptureBrowserGuestPageClip {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface CaptureBrowserGuestPageRequest {
  /** The guest webContents id of the built-in browser `<webview>` (the renderer gets it from `getWebContentsId()`)*/
  webContentsId: number;
  /** Only one block within the viewport (element screenshot); when not passed, the whole visible viewport is returned */
  clip?: CaptureBrowserGuestPageClip;
}

export interface CaptureBrowserGuestPageResult {
  success: boolean;
  /** The PNG bytes; present on success*/
  data?: ArrayBuffer;
  /** "guest_not_found" | "guest_not_owned" | "capture_in_progress" | "capture_timeout" | "capture_failed" | "clip_out_of_view" */
  error?: string;
}

export function createOpenInEditorRemoteTarget(
  target: RemoteTarget,
): OpenInEditorRemoteTarget | undefined {
  switch (target.kind) {
    case "ssh":
      // openInEditor needs only the connection identifiers to construct a VS Code Remote-SSH URI,
      // and credential fields such as password/privateKeyPassphrase should not continue to pass through the renderer/preload/main IPC.
      return {
        kind: "ssh",
        host: target.host,
        port: target.port,
        username: target.username,
        ...(target.sshConfigAlias?.trim() ? { sshConfigAlias: target.sshConfigAlias.trim() } : {}),
      };
    case "wsl": {
      const user = target.user?.trim();
      return {
        kind: "wsl",
        distro: target.distro,
        ...(user ? { user } : {}),
      };
    }
    case "docker":
      return {
        kind: "docker",
        container: target.container,
      };
    case "server":
      return undefined;
  }
}

export interface WSLDistro {
  name: string;
  isDefault: boolean;
  state: string;
  version: 1 | 2 | null;
}

export interface DockerContainerInfo {
  id: string;
  image: string;
  name: string;
  state: string;
  status: string;
}

export interface SSHConfigAliasOption {
  alias: string;
  host?: string;
  port?: number;
  username?: string;
  privateKeyPath?: string;
  source?: string;
}

export interface SparkStdioTapDevState {
  enabled: boolean;
  visible: boolean;
  logDir: string;
  statePath: string;
}

export type DesktopTitleBarTheme = "light" | "dark" | "system";

export interface WindowScreenshotResult {
  dataBase64: string;
  filename: string;
  contentType: string;
  size: number;
}

export type ChromeBrowserDataImportError =
  | "chrome_profile_not_found"
  | "chrome_profile_ambiguous"
  | "chrome_executable_not_found"
  | "chrome_cookie_access_denied"
  | "chrome_cookie_elevation_required"
  | "chrome_cookie_elevation_cancelled"
  | "chrome_cookie_helper_verification_failed"
  | "chrome_cookie_app_bound_decryption_failed"
  | "chrome_cookie_protection_unsupported"
  | "chrome_profile_locked"
  | "chrome_local_storage_import_failed"
  | "chrome_import_not_supported"
  | "chrome_browser_data_import_unavailable"
  | "chrome_data_import_failed"
  | "chrome_default_profile_not_found";

export interface ChromeBrowserDataImportOptions {
  /** A Windows App-Bound Cookie can trigger UAC only after this explicit confirmation; it must not be persisted as a global authorization. */
  allowElevatedChromeDecryption?: boolean;
  /** Sites (host names) to import; empty or missing imports every site. */
  sites?: string[];
}

/** A Chrome browser data import returns only counts and status; Cookie/LocalStorage values and decryption material must not cross processes. */
export interface ChromeBrowserDataImportResult {
  success: boolean;
  cookies: {
    imported: number;
    skipped: number;
    failed: number;
  };
  localStorage: {
    originsImported: number;
    entriesImported: number;
    originsSkipped: number;
    originsFailed: number;
    error?: ChromeBrowserDataImportError;
  };
  /** On partial success keep the actionable problems; must not contain the absolute Profile path or site data. */
  issues?: ChromeBrowserDataImportError[];
  error?: ChromeBrowserDataImportError;
}

export interface EmbeddedBrowserDataClearResult {
  success: boolean;
  error?: string;
}

export interface WindowControlsOverlayMetrics {
  leftPaddingPx?: number;
  rightPaddingPx?: number;
  titleBarHeightPx?: number;
}

export interface WindowControlsOverlayReadyPayload {
  zoomLevel: number;
  metrics: WindowControlsOverlayMetrics;
}

export interface DesktopZoomState {
  zoomLevel: number;
}

/**
 * The desktop 'close to resident tray' capability (spec: docs/desktop/linux-close-to-tray.md).
 * On Linux it depends on whether the session DBus has a StatusNotifierWatcher (KDE/XFCE have it natively,
 * and GNOME needs the AppIndicator extension); Windows is fixed supported=true; macOS/Web are not queried.
 */
export interface DesktopCloseToTrayCapability {
  /** Whether close to resident tray is available */
  supported: boolean;
  /** Whether it is a GNOME-family desktop with no tray; the settings page uses this to append the 'install the AppIndicator extension' hint */
  gnomeLikeWithoutTray: boolean;
}

export interface DesktopWindowChromeState {
  isMaximized: boolean;
  /** The major version of the local macOS; null when not macOS or when it cannot be parsed. */
  macOSMajorVersion?: number | null;
  supportsNativeRoundedCorners: boolean;
  /**
   * Spark: a maximized frameless Windows window sits partly outside the work area (invisible resize border).
   * These are the hidden pixels per side in DIP, plus the content size, so the renderer can pad the frame back inside the screen.
   */
  overscan?: { left: number; top: number; right: number; bottom: number; contentWidth: number; contentHeight: number } | null;
}

export interface RemoteServiceSession {
  sessionId: string;
}

export interface RemoteConnectionRuntimeLog {
  label: string;
  requestId?: string;
  sessionId?: string;
  level: "info" | "warn" | "error";
  source: string;
  message: string;
  timestamp: string;
}

export interface RemoteSessionClosedEvent {
  sessionId: string;
  reason: "host-exit";
  exitCode: number | null;
  signal: string | null;
  error?: string;
  /** true = the Source transport is still within the automatic recovery budget, and the UI must not close out as a terminal failure. */
  recoverable?: boolean;
  recoveryAttempt?: number;
  recoveryLimit?: number;
  recoveryBudgetExhausted?: boolean;
  reasonCode?: string;
  retryable?: boolean;
}

export interface RemoteSessionReconnectedEvent {
  previousSessionId: string;
  sessionId: string;
  workspacePath: string;
  workspaceIdentity: string;
}

export interface EmbeddedBrowserOpenUrlRequest {
  url: string;
  disposition: "default" | "foreground-tab" | "background-tab" | "new-window" | "other";
  /** The browser-use tab ownership that triggered the popup; when an old-version event lacks it the renderer handles it compatibly by the current scope. */
  workspaceKey?: string;
  remoteSessionId?: string;
  sessionId?: string;
  browserId?: string;
  browserGeneration?: number;
  sourceTabId?: string;
}

export interface EmbeddedBrowserPermissionDeviceOption {
  deviceId: string;
  name?: string;
  vendorId?: number;
  productId?: number;
  serialNumber?: string;
}

export interface EmbeddedBrowserPermissionScreenOption {
  sourceId: string;
  name: string;
  /** The source type: whole screen / window, judged by main from the desktopCapturer source id prefix. */
  kind: "screen" | "window";
  thumbnailDataUrl?: string;
}

/** The built-in browser permission popup request from Main to Renderer; kind decides which kind of popup the renderer shows. */
export type EmbeddedBrowserPermissionPromptEvent =
  | {
      requestId: string;
      kind: "permission";
      origin: string;
      permission: string;
      mediaTypes?: string[];
      /** The guest webContents id that initiated the request; the renderer uses it to render only in the owning tab,
       *  to avoid a background tab's request showing in the current tab and causing a mistaken approval.*/
      guestWebContentsId?: number;
    }
  | {
      requestId: string;
      kind: "screen-share";
      origin: string;
      screens: EmbeddedBrowserPermissionScreenOption[];
      /** Screen sharing has no tab-anchoring semantics, and is always omitted (rendered as the fallback). */
      guestWebContentsId?: number;
    }
  | {
      requestId: string;
      kind: "device";
      origin: string;
      /** select-hid-device / select-usb-device / select-serial-port / select-bluetooth-device */
      permission: string;
      devices: EmbeddedBrowserPermissionDeviceOption[];
      /** The guest webContents id that initiated the request (obtainable for serial/bluetooth; hid/usb are limited by the frame and
       *  omitted, so the renderer renders as the fallback).*/
      guestWebContentsId?: number;
    };

export type EmbeddedBrowserPermissionResolution =
  | { action: "allow-always" }
  | { action: "allow-session" }
  | { action: "block-always" }
  | { action: "dismiss" }
  | { action: "share-screen"; sourceId: string }
  | { action: "select-device"; deviceId: string }
  | { action: "cancel" };

export interface EmbeddedBrowserPermissionResolveRequest {
  requestId: string;
  resolution: EmbeddedBrowserPermissionResolution;
}

export type EmbeddedBrowserSitePermissionsSnapshot = Record<
  string,
  Record<string, "allow" | "deny">
>;

export interface EmbeddedBrowserSitePermissionUpdateRequest {
  origin: string;
  permission: string;
  /** "ask" means delete this record and go back to asking every time. */
  state: "allow" | "deny" | "ask";
}

export interface EmbeddedBrowserSitePermissionResetRequest {
  origin: string;
}

export interface ConnectRemoteRequest {
  target: RemoteTarget;
  requestId?: string;
  workspacePath?: string;
  workspaceIdentity?: string;
  connectTrigger?: import("./remoteUsageTelemetry.js").RemoteWorkspaceConnectTrigger;
  confirmSourceServerInstall?: boolean;
}

export interface CancelPendingRemoteConnectionRequest {
  requestId?: string;
}

export interface BindRemoteWorkspaceSessionContextRequest {
  remoteSessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  workspacePurpose?: import("./workspacePurpose.js").WorkspacePurpose;
}

export interface BindRemoteWorkspaceSessionContextResult {
  sourceServerId?: string;
  remoteSessionId: string;
  workspacePath: string;
  workspaceIdentity: string;
  workspacePurpose?: import("./workspacePurpose.js").WorkspacePurpose;
  /** A Desktop-only in-place tab regeneration hint; it is not a task routing identity, and the phone replayable client ignores it. */
  previousWorkspaceIdentity?: string;
}

export type BindRemoteWorkspaceSessionContextIpcResult =
  | { success: true; result: BindRemoteWorkspaceSessionContextResult }
  | {
      success: false;
      error: string;
      reasonCode?: string;
      retryable?: boolean;
    };

/**
 * Restore the structured result of the bind IPC into a success result, or an Error carrying code/retryable.
 * Cause of the bug: an Error thrown by preload loses its custom properties across contextBridge, and the renderer is left with only the message;
 * preload must return the structured result as is, and this function is called on the renderer side.
 */
export function unwrapRemoteWorkspaceBindResult(
  result: BindRemoteWorkspaceSessionContextIpcResult,
): BindRemoteWorkspaceSessionContextResult {
  if (result.success) return result.result;
  const error = new Error(result.error) as Error & { code?: string; retryable?: boolean };
  if (result.reasonCode) error.code = result.reasonCode;
  if (result.retryable !== undefined) error.retryable = result.retryable;
  throw error;
}

export const DesktopCommandIds = {
  NewTask: "newTask",
  OpenWorkspace: "openWorkspace",
  CloseActiveContext: "closeActiveContext",
  CloseWindow: "closeWindow",
  MinimizeWindow: "minimizeWindow",
  ToggleMaximizeWindow: "toggleMaximizeWindow",
  ToggleFullScreen: "toggleFullScreen",
  ResetWindowSize: "resetWindowSize",
  ResetZoom: "resetZoom",
  ZoomIn: "zoomIn",
  ZoomOut: "zoomOut",
  ShowAbout: "showAbout",
  OpenChangelog: "openChangelog",
  CheckForUpdates: "checkForUpdates",
  RelaunchApp: "relaunchApp",
  RestartAfterCrash: "restartAfterCrash",
  OpenFeedback: "openFeedback",
  OpenCommunity: "openCommunity",
  ExportLogs: "exportLogs",
  PullMobileLogs: "pullMobileLogs",
  ToggleDevTools: "toggleDevTools",
  OpenResourceManager: "openResourceManager",
  ToggleSparkStdioTapDevProxy: "toggleSparkStdioTapDevProxy",
  SetSparkEndpointProduction: "setSparkEndpointProduction",
  SetSparkEndpointTest: "setSparkEndpointTest",
  SetSparkEndpointCustom: "setSparkEndpointCustom",
  ResetSparkEndpoint: "resetSparkEndpoint",
  ClearAllData: "clearAllData",
  ClearCodingPlanWebviewStorage: "clearCodingPlanWebviewStorage",
  GetCuaOsSupport: "getCuaOsSupport",
} as const;

export type DesktopCommandId = (typeof DesktopCommandIds)[keyof typeof DesktopCommandIds];

/**
 * The operating system support state of the CUA Helper (the result of the macOS version threshold check, which the main process sends
 * to the renderer through GetCuaOsSupport).
 * - supported: meets the threshold (including non-version factors, for example treated leniently when parsing fails).
 * - macos-below-minimum: macOS is below the committed floor (Helper LSMinimumSystemVersion 12.0),
 *   and on a lower version the Helper is refused launch by LaunchServices -10825, and the symptom is authorization repeatedly not responding.
 * - not-applicable: a non-darwin platform, with no concept of a macOS version threshold.
 */
export type CuaOsSupport =
  | { kind: "supported" }
  | { kind: "macos-below-minimum"; minimumMacOs: string; currentMacOs: string }
  | { kind: "not-applicable" };

/**
 * The platform operations interface: replaces direct access to window.spark
 *
 * Defines the operations that need the host environment (Electron main / Web server) to take part.
 * Desktop and Web each provide a different implementation, and the UI layer consumes it uniformly through this interface.
 *
 * Design principle: put in only operations that 'must cross the process boundary and are not suitable as an RPC service',
 * such as native dialogs and window lifecycle control.
 * Business services (files, terminal, credentials and so on) go through the RPC channel of IServiceAccessor.
 */
export interface IPlatformService {
  getPreinstalledToolsState?(): Promise<PreinstalledToolsState>;
  executePreinstalledToolsCommand?(command: PreinstalledToolsCommand): Promise<void>;
  onPreinstalledToolsState?(callback: (state: PreinstalledToolsState) => void): () => void;
  /** Whether opening the default app and directory operations for this client's local files is supported; Web does not have this capability. */
  canOpenLocalFiles?: boolean;

  /** Whether the current platform's file picker can return a local absolute path the agent can access */
  canSelectFilePath?: boolean;

  /**
   * The plugin UI sandbox platform port. Implemented only on desktop;
   * web / phone remote control are undefined, and plugin-ui falls back to an ordinary MCP tool card accordingly.
   */
  pluginSandbox?: PluginSandboxPlatformPort;

  /** Open the system directory picker, returning the selected path or null */
  selectDirectory(): Promise<string | null>;

  /** Open the system multi-directory picker, returning local paths the Host can access; cancel returns an empty array, and Web does not provide it */
  selectDirectories?(): Promise<string[]>;

  /** Open the system file picker, returning the selected file path or null */
  selectFile(): Promise<string | null>;

  /** Open the system multi-file picker, returning the selected file paths; cancel returns an empty array */
  selectFiles?(): Promise<string[]>;

  /** Desktop writes through the native Save As dialog; Web starts a download in the current browser. */
  saveFile?(payload: SaveFileRequest): Promise<SaveFileResult>;

  /**
   * Use the Chromium print engine to output the print media layout of the current webContents as a PDF (vector text).
   * The page size is decided by the @page CSS injected by the renderer (preferCSSPageSize); implemented only on Desktop.
   */
  printPageToPdf?(): Promise<PrintPageToPdfResult>;

  /**
   * The microphone system permission (implemented only on Desktop). On macOS when not yet asked, the system authorization pops up.
   * openSettings opens only a fixed system settings address, and returning false means the current system has no page to jump to.
   */
  microphone?: {
    ensureAccess(): Promise<MicrophoneAccessResult>;
    /** macOS: reset Spark's own microphone authorization record and request again; other systems return failed */
    resetAccess(): Promise<MicrophoneAccessResetResult>;
    openSettings(target: MicrophoneSettingsTarget): Promise<boolean>;
  };

  /**
   * Capture the currently visible viewport of the built-in browser guest as a PNG in the main process. The renderer-side `<webview>.capturePage()`
   * makes the renderer crash natively (V8 FATAL), and like the Agent screenshot the frame can only be taken by main; implemented only on Desktop.
   */
  captureBrowserGuestPage?(
    payload: CaptureBrowserGuestPageRequest,
  ): Promise<CaptureBrowserGuestPageResult>;

  /**
   * Resolve the host local path from a browser File object; only the Desktop preload can implement this safely.
   * Web/phone return null, to keep the UI layer from depending on Electron's non-standard File.path.
   */
  getPathForFile?(file: unknown): string | null;

  /** Convert a Desktop local video path authorized by the Agent into a host URL the media element can read. */
  createLocalMediaPreviewUrl?(path: string): string;

  /**
   * Create a text attachment file in the host's ~/.spark temp directory.
   * Phone remote control must write to the desktop host through the shared-host/platform proxy, to keep large text out of the prompt payload.
   */
  createTempTextAttachment?(
    payload: CreateTempTextAttachmentRequest,
  ): Promise<CreateTempTextAttachmentResult>;

  /**
   * Write the bytes of one version of a dwf artifact as a copy on the host machine (written only when the path is empty), and return its path.
   * Implemented only on Desktop: phone remote control and the ordinary Web client have no ability to 'open a file with a local App', and when absent no entry is shown.
   */
  materializeWorkflowArtifactFile?(
    payload: MaterializeWorkflowArtifactFileRequest,
  ): Promise<MaterializeWorkflowArtifactFileResult>;

  /** Subscribe to the remote connection process logs in the current window, returning a disposer */
  onRemoteConnectionLog(handler: (entry: RemoteConnectionRuntimeLog) => void): () => void;

  /** Subscribe to the remote workspace session close event, returning a disposer */
  onRemoteSessionClosed(handler: (event: RemoteSessionClosedEvent) => void): () => void;

  /** Subscribe to the logical session regeneration event after the Source transport auto-reconnects. */
  onRemoteSessionReconnected?(handler: (event: RemoteSessionReconnectedEvent) => void): () => void;

  /** Check whether a directory is already open in another window; if so, activate that window and switch to the corresponding tab */
  activateOrSetWorkspace(path: string): Promise<{ activated: boolean }>;

  /** Establish a remote connection (Desktop: create a remote session in the current window; Web: HTTP API) */
  connectRemote(
    options: RemoteTarget,
    requestId?: string,
    context?: {
      workspacePath?: string;
      workspaceIdentity?: string;
      connectTrigger?: import("./remoteUsageTelemetry.js").RemoteWorkspaceConnectTrigger;
      confirmSourceServerInstall?: boolean;
    },
  ): Promise<{
    success: boolean;
    error?: string;
    reasonCode?: string;
    retryable?: boolean;
    sessionId?: string;
    /** The online connection target reused directly this time; the credential takes no part in authentication and must not be persisted. */
    reusedConnectionTarget?: RemoteTarget;
    /** The actual connection route confirmed by the Host while waiting for install/upgrade. */
    profileId?: string;
    /** WSL install/upgrade waiting uses the identity resolved this time; a failed preview also must not re-pick the system default. */
    resolvedWslTarget?: Required<WSLConnectOptions>;
  }>;

  /** Desktop-only: request the no-workspace-config attachment of an online Source. */
  requestSourceSettingsAttachment?(sourceServerId: string): Promise<{ attachmentId: string }>;

  /** Cancel a remote connection in the current window that has not finished establishing (optional: the Web platform may ignore it) */
  cancelPendingRemoteConnection?(requestId?: string): Promise<void>;

  /** Bind the canonical workspace identity to an already created remote logical session. */
  bindRemoteWorkspaceSessionContext?(
    context: BindRemoteWorkspaceSessionContextRequest,
  ): Promise<BindRemoteWorkspaceSessionContextResult>;

  /** Enable the Web remote control capability for the current workspace */
  startWebRemoteControl(
    context: WebRemoteControlContext,
  ): Promise<WebRemoteControlStartOperationResult>;

  /** Disable the Web remote control capability already enabled in the current window */
  stopWebRemoteControl(): Promise<void>;

  /** Query the Web remote control state of the current window */
  getWebRemoteControlStatus(): Promise<WebRemoteControlStatus>;

  /** The desktop OAuth session notification; main independently re-reads the credential and then decides whether to restore remote control. */
  notifyWebRemoteControlAuthStateChanged?(change: WebRemoteControlAuthStateChange): void;

  /** Subscribe to Web remote control state changes of the current window; an old platform may not implement it, and the UI keeps polling as a fallback */
  onWebRemoteControlStatusChanged?(handler: (status: WebRemoteControlStatus) => void): () => void;

  /** Release the remote session already created in the current window */
  disposeRemoteSession(sessionId: string): Promise<void>;

  /** Cafe mode expired: close all remote sessions in the current window, returning the count (provided only on desktop). */
  disposeAllRemoteSessions?(): Promise<number>;

  /** Check whether the local Docker daemon is available */
  isDockerAvailable(): Promise<boolean>;

  /** List the WSL distributions available on this machine */
  listWSLDistros(): Promise<WSLDistro[]>;

  /** List the Docker containers that can currently be connected */
  listDockerContainers(): Promise<DockerContainerInfo[]>;

  /** List the aliases in this machine's SSH config that can be used for quick form filling */
  listSSHConfigAliases(): Promise<SSHConfigAliasOption[]>;

  /** Read the native MCP user directory config in the host environment; phone remote control forwards through the connected desktop host. */
  loadMcpFromUserDirectory?(
    payload?: LoadCliMcpFromUserDirectoryRequest,
  ): Promise<LoadCliMcpFromUserDirectoryResult>;

  /** Write the native MCP user directory config in the host environment; the ordinary Web has no host and returns unsupported. */
  saveMcpToUserDirectory?(
    payload: SaveCliMcpToUserDirectoryRequest,
  ): Promise<{ success: boolean; error?: string }>;

  /** Migrate the old Common MCP config; executable only in the host environment, and phone remote control forwards through the desktop attachment. */
  migrateLegacyCommonMcp?(
    payload?: MigrateLegacyCommonMcpRequest,
  ): Promise<MigrateLegacyCommonMcpResult>;

  /** Open an external URL (used for the OAuth jump browser) */
  openExternal(url: string): void;

  /** Read the real App icon by the system app identifier; non-Desktop platforms may not implement it. */
  getApplicationIcon?(
    request: string | ApplicationIconRequest,
  ): Promise<ApplicationIconInfo | null>;

  /** Open the feedback entry, with the platform resolving the final address itself */
  openFeedback(): Promise<void>;

  /** Subscribe to the event of the main process opening the built-in feedback dialog (Desktop) */
  onOpenFeedbackDialog?(handler: () => void): () => void;

  /** Subscribe to the event of the main process opening the My Tickets panel (Desktop) */
  onOpenTicketsPanel?(handler: () => void): () => void;

  /** Open the user community entry, with the platform resolving the channel for the current language itself */
  openCommunity(): Promise<void>;

  /** Query whether a usable user community entry exists for the current language */
  canOpenCommunity(locale: Locale): Promise<boolean>;

  /** Open the specified path in the system file manager */
  openInFileManager(path: string): Promise<{ success: boolean; error?: string }>;

  /** Open a local file with the system default app; the ordinary Web platform returns unsupported. */
  openExternalFile?(path: string): Promise<{ success: boolean; error?: string }>;

  /** Open the full permission guidance of Spark Computer Use. Desktop only. */
  openCuaPermissionOnboarding?(
    options?: OpenCuaPermissionOnboardingOptions,
  ): Promise<CuaAccessibilitySettingsResult>;
  /** Cancel the onboarding participant that this renderer started with an operationId. Desktop only. */
  cancelCuaPermissionOnboarding?(operationId: string): void;
  /**
   * Pre-warm and cache the verified Helper path + fingerprint, so that the following dragstart can call startDrag synchronously.
   * Must be called when the drag floating window mounts: Electron native drag requires calling
   * startDrag synchronously within the dragstart event chain, and cannot wait for async I/O like install/verify (otherwise the OS drag gesture window is missed). Desktop only.
   */
  prepareCuaHelperPermissionDrag?(): Promise<PrepareCuaHelperPermissionDragResult>;
  /** Drag Helper.app from the permission floating window into the macOS permission list. Desktop only. */
  startCuaHelperPermissionDrag?(): void;

  /** Report the OAuth state to the main process, for deep link routing */
  registerOAuthState(payload: OAuthStateRegistration): void;

  /**
   * Register the OAuth deep link callback listener
   * @returns a disposer function, which after being called removes only the current callback
   */
  onOAuthCallback(callback: (url: string) => void): () => void;

  /**
   * Register the payment deep link callback listener
   * @returns a disposer function, which after being called removes only the current callback
   */
  onPaymentCallback(callback: (url: string) => void): () => void;

  /** Register the `spark://share/import?code=...` import intent. */
  onShareImport?(callback: (payload: { shareCode: string }) => void): () => void;

  /** Notify the main process that the renderer is ready, triggering the forwarding of the cached cold-start deep link */
  notifyRendererReady(): void;

  /** Trigger the system notification for a task state, with the host environment deciding whether to actually show it */
  showTaskNotification(payload: TaskNotificationPayload): void;

  /**
   * The extension's system notification (docs/plugins/extension-host.md section 18.1 H8): Main judges window focus and platform support before popping it up,
   * and returns whether it popped up and the reason. Web and phone remote control do not implement it.
   */
  showExtensionNotification?(
    payload: ExtensionNotificationPayload,
  ): Promise<NotificationsShowResult>;

  /** The user clicked an extension notification: Main restores and focuses the window and then calls back, carrying the view to open. Returns a disposer. */
  onExtensionNotificationClick?(handler: (click: ExtensionNotificationClick) => void): () => void;

  /** Sync the current UI context, for the host startup / daily-active events; Web may not implement it. */
  syncTelemetryContext?(context: TelemetryRendererContext): void;

  /** Report UI-side telemetry events uniformly through the host environment */
  reportTelemetryEvent(payload: RendererTelemetryEventPayload): Promise<void>;

  /** Report ARMS custom events through the host environment; the Web side is currently an empty implementation */
  reportArmsCustomEvent(payload: ArmsCustomEventPayload): Promise<void>;

  /** Read the current gray-release config of the Desktop Renderer user action Trace; Web/phone do not implement it. */
  getRendererActionTraceConfig?(): Promise<RendererActionTraceConfigV1>;
  /** Subscribe to the Renderer user action Trace config pushed by Main; Web/phone do not implement it. */
  onRendererActionTraceConfigChanged?(
    callback: (config: RendererActionTraceConfigV1) => void,
  ): () => void;
  /** Renderer -> Main: send a finished ui_action batch; strictly side-channel, fire-and-forget. */
  reportRendererActionTraceBatch?(batch: RendererActionTraceBatchV1): void;
  reportLocalTtftBatch?(batch: import("./local-ttft/contract.js").LocalTtftBatch): void;

  /**
   * Renderer -> Main: the heap reading of the main window renderer every 60 seconds, which goes into the `renderer_main` role event. One-way send, fire-and-forget;
   * the Web side and phone remote control have no bridge, and not implementing it is a no-op.
   */
  reportRendererHeapSample?(sample: RendererHeapSample): void;

  /** Sync the workspace paths of all tabs in the current window to the main process (for cross-window deduplication) */
  syncWindowTabs(paths: string[]): void;

  /** Sync the workspaces in the current window that Web remote control is allowed to switch; the Web fallback may ignore it */
  syncWebRemoteControlWorkspaces?(workspaces: WebRemoteControlWorkspaceTarget[]): void;

  /** Register the callback for the Web remote control phone side requesting a workspace reconnect, returning a disposer */
  onWebRemoteControlReconnectWorkspace?(
    handler: (
      request: WebRemoteControlReconnectWorkspaceRequest,
    ) => Promise<WebRemoteControlReconnectWorkspaceResult>,
  ): () => void;

  /** Register the callback for phone remote control actions (pin / archive / new local project), returning a disposer; the Web fallback does not implement it */
  onWebRemoteControlRendererAction?(
    handler: (
      request: WebRemoteControlRendererActionRequest,
    ) => Promise<WebRemoteControlRendererActionResult>,
  ): () => void;

  /** Sync the unread task count of the current window to the host environment, for aggregating the Dock / taskbar badge */
  syncWindowUnreadCount(count: number): void;
  /** The active task of the current window changed; Main publishes the global PiP focus only when that window is in the foreground. */
  syncActiveTaskSession(sessionId: string | null): void;

  /** Sync the app settings that the main process needs to perceive immediately; the Web fallback may ignore it */
  syncAppSettings?(patch: Partial<AppSettings>): void;

  /**
   * Query the 'close to resident tray' capability; on desktop the main process probes and returns it, and Web/phone remote control have no bridge and do not implement it.
   * The settings page uses it to decide whether the switch on Linux is greyed out.
   */
  getCloseToTrayCapability?(): Promise<DesktopCloseToTrayCapability>;

  /** The switch for the recording state of the shortcut settings page; on desktop main uses it to temporarily detach the configurable menu accelerators, and Web may ignore it */
  setShortcutRecordingActive?(active: boolean): void;

  /** Register the callback for the main process asking to focus a workspace tab, returning a disposer */
  onFocusTab(handler: (path: string) => void): () => void;

  /** Register the callback for the main process triggering a new tab, returning a disposer */
  onNewTab(handler: () => void): () => void;

  /** Register the callback for the main process asking to close the current context, returning a disposer */
  onCloseActiveContextRequest?(handler: () => void): () => void;

  /** Register the callback for the built-in browser webview asking to open a new page, returning a disposer */
  onOpenBrowserUrl?(handler: (request: EmbeddedBrowserOpenUrlRequest) => void): () => void;
  /** Register the built-in browser web page permission popup request (main -> renderer), returning a disposer */
  onEmbeddedBrowserPermissionPrompt?(
    handler: (event: EmbeddedBrowserPermissionPromptEvent) => void,
  ): () => void;
  /** Send back the user's decision on the built-in browser permission popup (renderer -> main) */
  resolveEmbeddedBrowserPermissionPrompt?(request: EmbeddedBrowserPermissionResolveRequest): void;
  /** Read the local usage ledger summary (Spark settings, "Model usage"). */
  getSparkUsageSummary?(): Promise<import("./channels.js").SparkUsageSummary>;
  /** Read the built-in browser site permission records (the settings page 'Site permissions') */
  getEmbeddedBrowserSitePermissions?(): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
  /** Modify/delete a single site permission; returns the updated snapshot */
  setEmbeddedBrowserSitePermission?(
    request: EmbeddedBrowserSitePermissionUpdateRequest,
  ): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
  /** Clear all site permission records */
  clearEmbeddedBrowserSitePermissions?(): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
  /** Reset all permission records of a single site (delete all persistent decisions under that origin); returns the updated snapshot */
  resetEmbeddedBrowserSitePermission?(
    request: EmbeddedBrowserSitePermissionResetRequest,
  ): Promise<EmbeddedBrowserSitePermissionsSnapshot>;
  /** Register the callback for when the agent's first browser command builds the controlled view (automatically opening a browser-use tab), returning a disposer */
  onBrowserViewDownloadStarted?(
    handler: (payload: { webContentsId: number; urls: string[] }) => void,
  ): () => void;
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

  /** Refresh the tab operation state when browser-use hits a real tab, returning a disposer. */
  onBrowserViewOperation?(handler: (payload: BrowserViewOperationPayload) => void): () => void;

  /** Browser visibility capability: explicitly show/hide the current IAB browser-use pane. */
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

  /** The single-tab sync event between Agent setViewportSize and the renderer's free size. */
  onBrowserViewViewportChanged?(
    handler: (payload: BrowserViewViewportChangedPayload) => void,
  ): () => void;

  /** Register the callback for main preparing the background guest compositing surface before a screenshot, returning a disposer. */
  onBrowserViewScreenshotSurfacePrepare?(
    handler: (payload: BrowserViewScreenshotSurfacePreparePayload) => void,
  ): () => void;

  /** Register the callback for main releasing the background guest compositing surface after a screenshot completes, returning a disposer. */
  onBrowserViewScreenshotSurfaceRelease?(
    handler: (payload: BrowserViewScreenshotSurfaceReleasePayload) => void,
  ): () => void;

  /** Report the screenshot compositing surface of the target guest that has been stable across consecutive animation frames. */
  browserViewScreenshotSurfaceReady?(payload: BrowserViewScreenshotSurfaceReadyPayload): void;

  onBrowserViewCloseTab?(handler: (payload: BrowserViewCloseTabNotification) => void): () => void;

  /** Main asks the renderer to unmount the guest and keep the logical shell. */
  onBrowserViewSuspend?(
    handler: (payload: BrowserViewResidencyTransitionPayload) => void,
  ): () => void;

  /** Main asks the renderer to remount the guest for a suspended shell. */
  onBrowserViewRestore?(
    handler: (payload: BrowserViewResidencyTransitionPayload) => void,
  ): () => void;

  /** Register the callback for the main process triggering a new task, returning a disposer */
  onNewTask(handler: () => void): () => void;

  /** Register the callback for the main process triggering opening a workspace, returning a disposer */
  onOpenWorkspace(handler: () => void): () => void;

  /** Register the callback for the main process directly opening a local workspace directory through a deep link, returning a disposer */
  onOpenWorkspacePath?(handler: (path: string) => void): () => void;

  /** Register the callback for window fullscreen state changes, returning a disposer */
  onWindowFullscreenChanged(handler: (isFullscreen: boolean) => void): () => void;

  /** Read the current desktop window maximized state and the system native rounded-corner capability */
  getDesktopWindowChromeState?(): Promise<DesktopWindowChromeState>;

  /** Register the callback for changes in the desktop window maximized state and the system native rounded-corner capability */
  onDesktopWindowChromeStateChanged?(
    handler: (state: DesktopWindowChromeState) => void,
  ): () => void;

  /**
   * Subscribe to the native cursor position (window content coordinates) near the top/left edges.
   * Electron sends no pointer events to the page over drag regions, so edge auto-hide needs this.
   */
  onWindowEdgeCursor?(
    handler: (cursor: { x: number; y: number; inside: boolean }) => void,
  ): () => void;

  /** Synchronously read the current native window control area safe inset, for first-screen startup state initialization */
  getWindowControlsOverlayMetrics?(): WindowControlsOverlayMetrics | null;

  /** Register the callback for native window control area safe inset changes, returning a disposer */
  onWindowControlsOverlayChanged?(
    handler: (metrics: WindowControlsOverlayMetrics) => void,
  ): () => void;

  /** Synchronously read the page zoom level of the current desktop window; the Web fallback may return the default 0 */
  getDesktopZoomLevel?(): Promise<DesktopZoomState>;

  /** Register the callback for page zoom level changes of the current desktop window, returning a disposer */
  onDesktopZoomLevelChanged?(handler: (state: DesktopZoomState) => void): () => void;

  /** Register the callback for jumping to the corresponding task after the user clicks a system notification, returning a disposer */
  onTaskNotificationClick(handler: (taskId: string) => void): () => void;

  /** Explicit App navigation capability: registered only when the desktop navigation owner is mounted, returning the real navigation commit result. */
  onAppControlNavigation?(handler: AppNavigationHandler): () => void;

  /** Export logs: package ~/.spark/v2 and external agent logs into a zip and show it in the system file browser */
  exportLogs(): Promise<{ success: boolean; path?: string; error?: string }>;

  /** Capture the current window, for carrying the on-site picture in error feedback; the Web fallback may return null */
  captureWindowScreenshot?(): Promise<WindowScreenshotResult | null>;

  /** A guest hosted by the trusted host navigation itself; main is responsible for the directory authorization of local HTML. */
  browserViewLoadUrl?(payload: { webContentsId: number; url: string }): Promise<void>;

  /** Reported by the `<webview>` guest; active=true means the agent's commands without a tabId preferentially read the currently visible page. */
  browserViewAttachGuest?(payload: {
    key: string;
    webContentsId: number;
    active?: boolean;
    workspaceKey?: string;
    remoteSessionId?: string;
    /** The conversation ownership of a human browser tab; when missing, main must keep it unclaimable, to avoid leaks across conversations. */
    sessionId?: string;
    residencyGeneration?: number;
  }): Promise<BrowserGuestAttachResult>;

  /** Before rebuilding the `<webview>`, have main precisely disconnect the CDP of the old guest; when false the old node must not be destroyed. */
  browserViewDetachGuest?(payload: { key: string; webContentsId: number }): Promise<boolean>;

  /** The user explicitly closes a Browser tab; it uses a different IPC authority from budget suspend. */
  browserViewCloseTab?(payload: BrowserViewCloseTabRequest): Promise<void>;

  /** Report selected/visible/loading and the restore metadata. */
  browserViewReportResidency?(payload: BrowserViewResidencyReportPayload): Promise<void>;

  /** First send of a draft: upgrade the main owner of the draft human tab from unscoped to the new conversation; returns the upgraded tabId. */
  browserViewPromoteDraftTabs?(payload: BrowserViewPromoteDraftTabsRequest): Promise<string[]>;

  /** The renderer has unmounted the guest at the specified generation. */
  browserViewSuspendReady?(payload: { tabId: string; generation: number }): Promise<void>;

  /** When the user selects a suspended tab, request main to restore it single-flight. */
  browserViewEnsureResident?(payload: BrowserViewCloseTabRequest): Promise<void>;

  /** Read the persisted logical shells at workspace/task startup. */
  browserViewRestoreTabs?(
    payload: BrowserViewRestoreTabsRequest,
  ): Promise<BrowserViewRestoredTabShell[]>;

  /** The renderer writes the free size back to main; null means restore the host's natural viewport. */
  browserViewUpdateViewport?(payload: {
    tabId: string;
    viewport: BrowserViewportSize | null;
  }): Promise<void>;

  /** Import Cookies and LocalStorage in one shot from an automatically discovered local Chrome Profile. */
  importChromeBrowserData?(
    options?: ChromeBrowserDataImportOptions,
  ): Promise<ChromeBrowserDataImportResult>;

  /** Clean the built-in browser persistent partition; cache mode keeps authentication data, and all mode cleans all site data. */
  clearEmbeddedBrowserData?(mode: "cache" | "all"): Promise<EmbeddedBrowserDataClearResult>;

  /** Register the callback for when a new version has finished downloading, whose parameter is the new version number, returning a disposer */
  onUpdateReady(callback: (version: string) => void): () => void;

  /** Register the callback for the result of 'manually check for updates' (for toast feedback), returning a disposer */
  onUpdateCheckResult(callback: (payload: UpdateCheckResultPayload) => void): () => void;

  /** Register the callback for continuous state changes of auto update, returning a disposer */
  onUpdateStateChanged?(callback: (payload: UpdateStatePayload) => void): () => void;

  /** Actively read the current auto update state, to compensate for async events lost when the menu opens */
  getUpdateState?(): Promise<UpdateStatePayload>;

  /** The user confirms in the update popup to start downloading the currently discovered version */
  downloadUpdate(): Promise<void>;

  /** The user cancels in the update popup the update currently downloading */
  cancelUpdateDownload(): Promise<void>;

  /** Open the standalone desktop update window; a non-desktop side may not implement it and falls back to the embedded popup */
  openUpdateStatusWindow?(): Promise<void>;

  /** Read the desktop auto update preference; a non-desktop side may return the default */
  getAutoUpdatePreferences?(): Promise<{
    autoDownloadAndInstallUpdates: boolean;
  }>;

  /** Write the 'automatically download and install updates later' preference; a non-desktop side may no-op */
  setAutoDownloadAndInstallUpdates?(enabled: boolean): Promise<void>;

  /** The user skips the currently discovered version; the main process is responsible for persisting it by the current channel */
  skipUpdateVersion(version: string): Promise<void>;

  /** Query the number of sessions currently running on desktop; a non-desktop side may return 0 */
  getDesktopSessionActivity?(): Promise<{
    runningAgentSessionCount: number;
  }>;

  /** The switch state of the dev-environment stdio tap proxy; non-desktop platforms may not implement it */
  getSparkStdioTapDevState?(): Promise<SparkStdioTapDevState>;

  /** Whether it is a local dev run shape; desktop injects it with !app.isPackaged, and the Web side may omit it. */
  isLocalDevelopmentRuntime?: boolean;

  /** The notification after the settings file is updated by a desktop menu command, which the renderer uses to refresh the settings snapshot. */
  onSettingsChanged?(callback: () => void): () => void;

  /** The app language change resolved by the desktop main process; used when an independent lightweight window has no settingService. */
  onApplicationLocaleChanged?(callback: (locale: Locale) => void): () => void;

  /** The host system language; on desktop read by the main process, and the Web side may fall back to navigator.language. */
  getSystemLocale?(): Promise<Locale>;

  /** Register the release notes after an update completes, returning a disposer */
  onPostUpdateReleaseNotes(callback: (payload: PostUpdateReleaseNotesPayload) => void): () => void;

  /** Mark the current version's release notes as read, allowing the main process to clean the persisted state */
  acknowledgePostUpdateReleaseNotes(version: string): Promise<void>;

  /** The user confirms restarting to install the update */
  quitAndInstallUpdate(): Promise<void>;

  /** Get the installed editors/terminals; when a file path is passed, append the local apps of the matching type (with icons). */
  getInstalledEditors(filePath?: string): Promise<EditorInfo[]>;

  /** The system-associated apps for a local file; Web/remote/directories do not provide local apps. */
  getFileApplications?(target: FileApplicationTarget): Promise<FileApplicationInfo[]>;

  /** After re-confirming the system association, use that app to open the local file. */
  openFileWithApplication?(
    applicationId: string,
    target: FileApplicationTarget,
  ): Promise<{ success: boolean; error?: string }>;

  /** Open a path with the specified editor */
  openInEditor(
    editorId: string,
    path: string,
    options?: OpenInEditorOptions,
  ): Promise<{ success: boolean; error?: string }>;

  /** Execute desktop window-level commands (title bar menu, zoom, window control and so on). 
   *  The return value passes straight through the return of the main process handler (most commands have no return value;
   *  GetCuaOsSupport returns CuaOsSupport), so it is loosened to unknown.*/
  executeDesktopCommand(command: DesktopCommandId): Promise<unknown>;

  /** Sync the app menu language, driving the main process to rebuild the native menu */
  setApplicationLocale(locale: Locale): Promise<void>;

  /**
   * Save the Agent reply language (an empty string clears it); after Main writes to disk it pushes to each window Host.
   * Implemented only on desktop: Web remote control does not write local settings, and the settings page shows a local hint by the missing method.
   */
  setReplyLanguage?(language: string): Promise<void>;

  /** Sync the desktop title bar light/dark color, driving the color scheme of the native window control buttons */
  setTitleBarTheme(theme: DesktopTitleBarTheme): Promise<void>;

  /** Get the stable identifier of the current device 
   *
   * - Desktop: SHA-256 based on the userData path, always stable and unique
   * - Phone (Web remote control): a physical attribute fingerprint (browserPlatform | screen.width | screen.height | colorDepth),
   *   resistant to browser/network/language/timezone changes, and changing only when the phone is changed
   */
  getDeviceId(): string;
}
