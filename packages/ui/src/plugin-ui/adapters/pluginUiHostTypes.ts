import type { McpUiAppCapabilities } from "@modelcontextprotocol/ext-apps/app-bridge";
import type {
  McpAppsDisplayMode,
  McpAppsHostTitleBar,
  McpAppsToolResultPayload,
  PluginSandboxHandle,
} from "@spark/shared/mcp-apps";
import type {
  PluginUiHostControllerDeps,
  PluginUiHostPhase,
  PluginUiHostScope,
} from "../app/pluginUiHostController.js";
import type { PluginUiPresentation } from "../contract.js";
export interface UsePluginUiHostInput {
  presentation: PluginUiPresentation;
  scope: PluginUiHostScope;
  theme: "light" | "dark";
  locale: string;
  displayMode: McpAppsDisplayMode;
  toolInput: Record<string, unknown> | undefined;
  toolResult: McpAppsToolResultPayload | undefined;
  /** Which call is being fed; when it changes (the panel switches to a new call), toolInput is pushed to the page as a tool-input notification. */
  toolCallId?: string;
  /** The host tool was stopped; when it becomes true, a tool-cancelled is sent to the page once. */
  toolCancelled?: boolean;
  hostVersion: string;
  /** The modes this instance can truly switch to; both are allowed by default. On change the page is notified via host-context-changed. */
  availableDisplayModes?: readonly McpAppsDisplayMode[];
  onDisplayModeRequest?: (mode: McpAppsDisplayMode) => McpAppsDisplayMode;
  onOpenExternal?: (url: string) => void;
  /** The container width, used for hostContext.containerDimensions; 0 when unknown. */
  width: number;
  /** The header of the fullscreen container; not passed for inline. */
  titleBar?: McpAppsHostTitleBar;
  /** When false, no sandbox is created (for example the side pane has already taken over the same scope); default true. */
  enabled?: boolean;
  /** Session interaction callbacks: when absent, the corresponding request replies -32601, and the capability declaration does not carry that item either. */
  interactions?: Pick<PluginUiHostControllerDeps, "onSendFollowUpMessage" | "onUpdateModelContext">;
}

export interface UsePluginUiHostResult {
  /** false when the platform or service does not support plugin UI, and the caller falls back to the ordinary MCP card. */
  pageKey: string;
  supported: boolean;
  phase: PluginUiHostPhase;
  handle: PluginSandboxHandle | null;
  height: number;
  error: string | null;
  /** The capabilities declared by the page's `ui/initialize`; undefined before the handshake, and at least {} after it. Display position and mode requests are both constrained by this. */
  appCapabilities: McpUiAppCapabilities | undefined;
  /** Destroys the current instance and prepares again (Agent run credential regeneration); triggered by the error-state button after a guest crash / load failure. */
  reload(): void;
}

export interface Page {
  readonly kind: "mcp";
  key: string;
  task: string;
  visible: boolean;
  snapshot(): UsePluginUiHostResult;
  subscribe(listener: () => void): () => void;
  start(): void;
  update(input: UsePluginUiHostInput): void;
  updateToolFeed(
    input: Pick<UsePluginUiHostInput, "toolCallId" | "toolInput" | "toolResult" | "toolCancelled">,
  ): void;
  bind(node: HTMLElement, sidebar: boolean): () => void;
  busy(): boolean;
  running(): boolean;
  /** The host calls its server's tools on behalf of the panel; rejected when the panel is not running. */
  callPanelTool(
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<import("@spark/services").PluginUiCallToolResult>;
  /** Sends a tool result back to the page through the panel notification channel; dropped by the controller when not attached. */
  notifyPanelToolResult(result: import("@spark/shared/mcp-apps").McpAppsToolResultPayload): void;
  suspend(force?: boolean): Promise<boolean>;
  destroy(): void;
}
