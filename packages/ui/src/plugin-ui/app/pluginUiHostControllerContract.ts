import type { Transport } from "@modelcontextprotocol/client";
import type {
  McpUiAppCapabilities,
  McpUiDisplayMode,
  McpUiHostCapabilities,
  McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import type {
  IPluginUiAppToolsService,
  IPluginUiBridgeService,
  IPluginUiSamplingService,
} from "@spark/services";
import type {
  McpAppsToolInputPayload,
  McpAppsToolResultPayload,
  PluginSandboxHandle,
  PluginSandboxPlatformPort,
  PluginSandboxTransportPort,
  PluginUiScopeRef,
} from "@spark/shared/mcp-apps";
import type { PluginUiPresentation, PluginUiResourceNotificationTarget } from "../contract.js";
import type { PluginUiHostBridge } from "./pluginUiHostBridge.js";
import { type PluginUiInteractionCallbacks } from "./pluginUiInteractionPorts.js";

/**
 * Host-side orchestration: prepareSandbox → take the handle and attach the webview → wait for the port matching initId → `AppBridge(null)` connects the Transport →
 * after `initialized`, feed tool-input / tool-result → respond to the page's tools/call / resources/* / open-link / size-changed.
 * All IO is injected via deps; the page manager owns the controller, and the hook only registers the display anchor.
 */
export type PluginUiHostPhase = "idle" | "preparing" | "mounted" | "running" | "error" | "disposed";

export interface PluginUiHostScope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  sessionId: string;
  /** A tool card `{ kind: "toolCall" }` or a panel `{ kind: "surface" }`; mapped to the sandbox scopeId and takes part in the idempotency key. */
  scope: PluginUiScopeRef;
}

/** Content fed on the page side; read once at `initialized`, and later changes go through notify*. */
export interface PluginUiToolFeed {
  toolInput?: McpAppsToolInputPayload;
  toolResult?: McpAppsToolResultPayload;
  toolCancelled?: boolean;
}

export interface PluginUiHostControllerDeps extends PluginUiInteractionCallbacks {
  onBusyChange?(): void;
  /** Page tools and sampling initiated by the model; excludes the page's own autonomous polling. */
  onActivity?(): void;
  onInstanceClosed?(): void;
  createTransport(port: PluginSandboxTransportPort): Transport;
  bridge: Pick<
    IPluginUiBridgeService,
    | "closeInstance"
    | "recycleInstance"
    | "validateInstance"
    | "prepareSandbox"
    | "callTool"
    | "cancelToolCall"
    | "readResource"
    | "listResources"
    | "listResourceTemplates"
    | "subscribeResource"
    | "unsubscribeResource"
  >;
  /** The App-Provided Tools channel; when absent (web / remote) page tools are not discovered or registered. */
  sampling?: IPluginUiSamplingService;
  appTools?: IPluginUiAppToolsService;
  platform: PluginSandboxPlatformPort;
  /**
   * Registers the resource notification entry by Agent instance generation; the host routes server notifications in the projection here.
   * When absent nothing is registered (the page can still subscribe, but receives no notifications).
   */
  resourceNotifications?: {
    register(
      generation: number,
      target: PluginUiResourceNotificationTarget,
      instance: PluginSandboxHandle["instance"],
    ): () => void;
  };
  /** ID generation for UI-initiated calls; defaults to crypto.randomUUID. */
  createCallId?: () => string;
  /** The timer for handshake timeout / teardown wait; defaults to setTimeout. Returns a cancel function. */
  setTimer?: (callback: () => void, ms: number) => () => void;
  scope: PluginUiHostScope;
  presentation: PluginUiPresentation;
  /** Read once at `initialized`, to guarantee the latest tool input / result. */
  getToolFeed(): PluginUiToolFeed;
  /** The initial widgetState value (host in-memory store, sole owner); read once when the port arrives, and undefined = none. */
  getWidgetState(): unknown;
  /** Read when the port arrives and the AppBridge is created, generating the capability declaration from the interactions truly available at that moment. */
  getHostCapabilities(): McpUiHostCapabilities;
  initialHostContext: McpUiHostContext;
  /** Reads the current presentation choice; the sidebar and the tool row share the page, and the controller is not rebuilt when the display position changes. */
  getPreferredDisplayMode?: () => PluginUiPresentation["preferredDisplayMode"];
  hostVersion: string;
  onPhase(
    phase: PluginUiHostPhase,
    detail?: { handle?: PluginSandboxHandle; error?: string },
  ): void;
  onHeight(height: number): void;
  /** `ui/request-display-mode`: returns the actual mode after the host's verdict (an inline instance opening the sidebar and a sidebar instance closing its tab both happen here). */
  onDisplayModeRequest(mode: McpUiDisplayMode): McpUiDisplayMode;
  onOpenExternal(url: string): void;
  /** Once after `initialized`: the appCapabilities declared by the page (may be undefined). */
  onAppCapabilities?: (capabilities: McpUiAppCapabilities | undefined) => void;
  log?: (message: string, detail?: Record<string, unknown>) => void;
  /** Defaults to `new AppBridge(null, …)`; tests inject a fake bridge. */
  createAppBridge?: (
    hostInfo: { name: string; version: string },
    hostCapabilities: McpUiHostCapabilities,
    hostContext: McpUiHostContext,
  ) => PluginUiHostBridge;
  handshakeTimeoutMs?: number;
  teardownTimeoutMs?: number;
}

export interface PluginUiHostController {
  isBusy(): boolean;
  tryRecycle(): Promise<boolean>;
  start(): void;
  updateHostContext(patch: Partial<McpUiHostContext>): void;
  /** Pushes ui/notifications/tool-input when the panel switches to a new call. */
  notifyToolInput(input: McpAppsToolInputPayload): void;
  notifyToolResult(result: McpAppsToolResultPayload): void;
  /** The host tool was stopped → ui/notifications/tool-cancelled. */
  notifyToolCancelled(): void;
  /**
   * The host calls a tool of its server once on behalf of the panel (with the panel instance's ownership, via mcp/uiCallTool).
   * The result is returned only to the caller and is not automatically fed to the page; when it needs to be shown, the caller forwards it to notifyToolResult.
   * A call before the panel is prepared / attached throws or its result is unreachable, and the caller sequences it itself.
   */
  callPanelTool(
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<import("@spark/services").PluginUiCallToolResult>;
  dispose(): Promise<void>;
  readonly phase: PluginUiHostPhase;
}
