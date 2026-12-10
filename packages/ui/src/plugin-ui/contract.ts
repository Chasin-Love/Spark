import type {
  McpAppsAppToolCallRequest,
  McpAppsDisplayMode,
  McpToolUiCsp,
  PluginSandboxHandle,
  PluginUiScopeRef,
} from "@spark/shared/mcp-apps";
import { buildPluginSandboxScopeId } from "@spark/shared/mcp-apps";
import type { AttachmentRef, ConversationInputSource } from "@spark/shared/forge-protocol-v4";
import type { ReactNode } from "react";
import type { PluginUiImageBlock } from "./domain/pluginUiImageBlocks.js";

/**
 * The plugin UI presentation info read from ToolCallRow.display.ui; isomorphic with the agent-side `display.ui` schema,
 * parsed by `readPluginUiPresentation`, and a parse failure returns null and falls back to the ordinary McpToolCallBlock.
 */
export interface PluginUiPresentation {
  /** display.serverName: the namespaced server when the UI calls a tool back, with ownership validated on the agent side. */
  serverName: string;
  pluginId: string;
  resourceUri: string;
  preferredDisplayMode?: McpAppsDisplayMode;
  prefersBorder?: boolean;
  csp?: McpToolUiCsp;
  structuredContent?: string;
  widgetMeta?: string;
  /** The JSON text of the raw content array; when absent tool-result falls back to the plain tool output text. */
  content?: string;
  truncated?: boolean;
  truncatedBytes?: number;
  /** MCP result isError (a v4 row is still success); tool-result carries isError, and the panel does not use it to overwrite a success snapshot. */
  isError?: true;
  /** Tool-level forced resident (display.ui.showInline). */
  showInline?: true;
  /** The panel id that the tool result belongs to; when it hits a panel tab already open in the same session, the result is routed into the panel. */
  surface?: string;
}

/**
 * The request to open a sidebar plugin-ui tab; a tool card gives toolCallId, and a panel entry (launcher / surface routing) gives surfaceId + serverName.
 * Exactly one of the two.
 */
export type PluginUiOpenTarget =
  | { toolCallId: string; surfaceId?: never; serverName?: string }
  | { surfaceId: string; serverName: string; toolCallId?: never };

export type OpenPluginUiSideTabRequest = PluginUiOpenTarget & {
  /** The identity of a manually created document window; unchanged when tabs are restored. */
  instanceId?: string;
  parentSessionId: string;
  pluginId: string;
  resourceUri: string;
  title: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
};

/** The main navigation selects the surface first, and the real session is filled in after the root draft is ready. */
export type DraftPluginUiOpenRequest = Omit<
  OpenPluginUiSideTabRequest,
  "parentSessionId" | "toolCallId" | "surfaceId" | "serverName"
> & {
  surfaceId: string;
  serverName: string;
};

/**
 * Sidebar tab; a tool card id is `plugin-ui:<ws>:<session>:<pluginId>:<toolCallId>`, and a panel is `plugin-ui:<ws>:<session>:<pluginId>:surface:<surfaceId>`;
 * visible by parentSessionId scope.
 */
export interface PluginUiSidePaneTab {
  instanceId?: string;
  id: string;
  type: "plugin-ui";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
  parentSessionId: string;
  toolCallId?: string;
  surfaceId?: string;
  serverName?: string;
  pluginId: string;
  resourceUri: string;
  title: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
}

export const PLUGIN_UI_CARD_DEFAULT_HEIGHT_PX = 240;
/** The DOM position belongs to the view and the page instance belongs to the window owner; moving across containers can only go through the keep-alive hosting layer. */
export interface SandboxPagePlacement {
  node: HTMLElement;
  kind: "flow" | "inline" | "sidebar";
  container?: HTMLElement;
  layer?: number;
}
export const PLUGIN_UI_CARD_MIN_HEIGHT_PX = 80;
export const PLUGIN_UI_CARD_MAX_HEIGHT_PX = 1200;
/**
 * The sidebar panel header (the TabsList of AnimatedSidePanePanel, `!h-12` = 48px). In fullscreen, hostContext.titleBar
 * tells the plugin page the height above the viewport that the host occupies; the page viewport itself does not overlap it, so the insets are all 0.
 */
export const PLUGIN_UI_SIDE_PANE_TITLE_BAR = {
  height: 48,
  leftInset: 0,
  viewportLeftInset: 0,
} as const;

/** The scope of a request / tab: surfaceId takes precedence, otherwise toolCallId; missing both is treated as an invalid request. */
export function readPluginUiScopeRef(
  input: Pick<OpenPluginUiSideTabRequest, "toolCallId" | "surfaceId" | "instanceId">,
): PluginUiScopeRef | null {
  if (input.surfaceId)
    return {
      kind: "surface",
      surfaceId: input.instanceId
        ? `${input.surfaceId}:instance:${input.instanceId}`
        : input.surfaceId,
    };
  if (input.toolCallId) return { kind: "toolCall", toolCallId: input.toolCallId };
  return null;
}

/** All host bindings use the same workspace identity; the path is used only for execution and display. */
export interface PluginUiSessionScope {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  sessionId: string;
}

/**
 * The session actions that SessionPane registers for plugin UI. Since 4a-0 only sending a follow-up message remains: widgetState is host memory
 * (`app/pluginUiWidgetStateStore`) and is no longer persisted via session commands.
 */
export interface PluginUiSessionActions {
  /** images first become an AttachmentRef through the session's attachment upload entry, then are sent along with sendText. */
  sendFollowUp(input: {
    prompt: string;
    source: ConversationInputSource;
    images?: readonly PluginUiImageBlock[];
  }): Promise<void>;
}

/** Adapts the existing SessionPane send entry, without reimplementing admission / owner / ACK. */
export interface PluginUiSessionCommandPort {
  sendText(
    prompt: string,
    options: { source: ConversationInputSource; attachments?: AttachmentRef[] },
  ): Promise<"sent" | "blocked" | "confirmationRequired" | undefined>;
  /** Inline image → session attachment reference (through v4 attachmentPut, the same path as the composer pasting a screenshot). */
  uploadAttachment(input: {
    fileName: string;
    mime: string;
    dataBase64: string;
  }): Promise<AttachmentRef>;
}

export type PluginUiOpenSurfaceRequest = PluginUiOpenTarget & {
  pluginId: string;
  resourceUri: string;
  title: string;
};

export interface PluginUiToolBinding {
  scope: PluginUiSessionScope & { toolCallId: string };
  onOpenSidePane?: (request: PluginUiOpenSurfaceRequest) => void;
}

export function buildPluginUiSessionKey(target: PluginUiSessionScope): string {
  return JSON.stringify([
    target.workspaceIdentity?.trim() || target.workspacePath,
    target.sessionId,
  ]);
}

export function buildPluginUiSurfaceKey(
  target: PluginUiSessionScope & { pluginId: string; serverName?: string; resourceUri?: string },
  scope: PluginUiScopeRef,
): string {
  // Fix: surfaceId is named by the plugin itself, so it must isolate the workspace, session and plugin at the same time.
  return JSON.stringify([
    buildPluginUiSessionKey(target),
    target.pluginId,
    target.serverName ?? "",
    target.resourceUri ?? "",
    buildPluginSandboxScopeId(scope),
  ]);
}

export function buildPluginUiSidePaneTabId(request: OpenPluginUiSideTabRequest): string {
  const scope = readPluginUiScopeRef(request);
  if (!scope) throw new Error("plugin-ui side tab needs toolCallId or surfaceId");
  return [
    "plugin-ui",
    request.workspaceIdentity?.trim() || request.workspacePath,
    request.parentSessionId,
    request.pluginId,
    request.serverName ?? "",
    request.resourceUri,
    ...(scope.kind === "toolCall" ? [scope.toolCallId] : ["surface", scope.surfaceId]),
  ]
    .map(encodeURIComponent)
    .join(":");
}

export interface PluginUiSidePaneViewProps {
  /** Derived from the host page, the sidebar expanded state and the current tab, and does not substitute geometric intersection of the keep-alive DOM. */
  visible: boolean;
  scopeRef: PluginUiScopeRef;
  host: {
    pageKey: string;
    handle: PluginSandboxHandle | null;
    phase: "idle" | "preparing" | "mounted" | "running" | "error" | "disposed";
    height: number;
    error: string | null;
    /** The error-state "Reload". */
    reload(): void;
  };
  loadingLabel: string;
  errorLabel: string;
  retryLabel: string;
  onWidthChange(width: number): void;
}

export interface PluginUiToolCallViewProps {
  supported: boolean;
  fallback: ReactNode;
  surface?: string;
  preferredDisplayMode: McpAppsDisplayMode;
  sidePaneActive: boolean;
  inlineAllowed: boolean;
  pluginId: string;
  pluginName: string;
  pluginIcon?: string;
  host: PluginUiSidePaneViewProps["host"];
  prefersBorder: boolean;
  /** Superseded by a newer successful result of the same logical UI; only the ordinary tool result is kept, with no sandbox built and no auto-opening of the sidebar. */
  superseded: boolean;
  /** Manual pin / collapse (undefined follows the default rule); when absent and there is no entry the button is not shown. */
  pinned?: boolean;
  pinLabel: string;
  unpinLabel: string;
  onTogglePin?: () => void;
  loadingLabel: string;
  errorLabel: string;
  retryLabel: string;
  openedLabel: string;
  openLabel: string;
  openButtonLabel: string;
  onWidthChange(width: number): void;
  onOpenSidePane?: () => void;
}

/**
 * The entry for a sandbox instance to receive server resource notifications. The host registers by (session, plugin, scopeId, generation=initId),
 * and the `pluginUi.resourceUpdated / resourceListChanged` deltas in the projection are routed to the corresponding instance by subscribers.
 */
export interface PluginUiResourceNotificationTarget {
  notifyInstanceClosed?(): void;
  notifyResourceUpdated(uri: string): void;
  notifyResourceListChanged(): void;
  /** The instance mailbox of App-Provided Tools: a model-initiated page tool call arrives at this instance. */
  notifyAppToolCall(call: McpAppsAppToolCallRequest): void;
}

/** The document viewer's manual entry creates a standalone window; tool calls continue to use the original explicit surface routing. */
export function documentViewerInstance(resourceUri: string): { instanceId?: string } {
  return /^ui:\/\/(documents|pdf|presentations|spreadsheets)\/panel\.html$/.test(resourceUri)
    ? { instanceId: crypto.randomUUID() }
    : {};
}
