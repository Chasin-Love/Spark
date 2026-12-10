import type { SparkPluginUiSurface } from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import type { McpToolUiCsp, PluginSandboxHandle } from "@spark/shared/mcp-apps";
import { createServiceDescriptor } from "../descriptors.js";

/** Workspace addressing consistent with the other sparkAgentService methods: identity uses workspaceIdentity, path uses workspacePath. */
export interface PluginUiWorkspaceTarget {
  workspacePath: string;
  workspaceIdentity?: string;
}

/** The ownership scope shared by UI-initiated plugin MCP requests: the same session, the same plugin, the same namespaced server. */
export interface PluginUiPluginScope extends PluginUiWorkspaceTarget {
  instance: import("@spark/shared/mcp-apps").McpAppInstance;
  sessionId: string;
  pluginId: string;
  /** The namespaced server (`plugin:<name>:<server>`) that display.ui / the manifest surface belongs to; ownership is verified by the agent-side catalog. */
  serverName: string;
}

export interface PluginUiPrepareSandboxParams extends Omit<PluginUiPluginScope, "instance"> {
  /** Sandbox scope id (`buildPluginSandboxScopeId`): `tool:<toolCallId>` for tool cards, `surface:<surfaceId>` for panels. */
  scopeId: string;
  resourceUri: string;
  /** The webContents id of the host window that initiated the request; main uses it to verify webview attach ownership. */
  ownerWebContentsId: number;
  /**
   * A tool-level declaration from display.ui. It is only a fallback: the `ui://` resource item's own `_meta` (csp / prefersBorder /
   * size hints) is authoritative, and the bridge parses and prefers it when reading the resource; the product decision is to fully trust plugin declarations.
   */
  csp?: McpToolUiCsp;
  prefersBorder?: boolean;
}

export interface PluginUiCallToolParams extends PluginUiPluginScope {
  toolName: string;
  arguments?: Record<string, unknown>;
  /** A host-generated call id; when a card is unmounted it is canceled to the agent's MCP client via cancelToolCall. */
  callId: string;
}
export interface PluginUiCancelToolCallParams extends PluginUiPluginScope {
  callId: string;
}

export interface PluginUiCallToolResult {
  content: Array<Record<string, unknown>>;
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** A page-initiated `resources/read`; the result shape matches MCP `resources/read`, so the page can consume it directly. */
export interface PluginUiReadResourceParams extends PluginUiPluginScope {
  uri: string;
}
export interface PluginUiResourceContent {
  uri: string;
  mimeType?: string;
  text?: string;
  /** base64。 */
  blob?: string;
}
export interface PluginUiReadResourceResult {
  contents: PluginUiResourceContent[];
}

/** Page-initiated resources/list and resources/templates/list; the result has the same shape as MCP, and the cursor is passed through. */
export interface PluginUiListResourcesParams extends PluginUiPluginScope {
  cursor?: string;
}
export interface PluginUiResourceDescriptor {
  uri: string;
  name?: string;
  title?: string;
  description?: string;
  mimeType?: string;
  _meta?: Record<string, unknown>;
}
export interface PluginUiListResourcesResult {
  resources: PluginUiResourceDescriptor[];
  nextCursor?: string;
}
export interface PluginUiListResourceTemplatesResult {
  resourceTemplates: Array<Omit<PluginUiResourceDescriptor, "uri"> & { uriTemplate: string }>;
  nextCursor?: string;
}
/**
 * Subscribe / unsubscribe. Subscriber identity = session + sandbox scope + instance generation (initId),
 * the agent side ref-counts by (server, uri); dispose unsubscribes only its own generation. When the server does not support subscriptions the agent replies -32001.
 */
export interface PluginUiResourceSubscriptionParams extends PluginUiPluginScope {
  scopeId: string;
  generation: number;
  uri: string;
}

/** Workspace-level panel entries (manifest `ui.surfaces[]`), from the agent's `plugins/listUiSurfaces`. */
export type PluginUiSurfaceEntry = SparkPluginUiSurface;

/**
 * The plugin UI bridge. The UI depends only on this descriptor and does not call sparkAgentService directly (M5 3-3 platform capability surface convergence).
 * `prepareSandbox` is idempotent on (ownerWebContentsId, workspaceKey, sessionId, pluginId, scopeId): repeated calls return the same
 * sandboxId and an incrementing initId; concurrent calls on the same key merge only the resource read while each registration proceeds (H15-a, each caller gets its own initId),
 * and sequential calls still re-read to get the latest HTML.
 * The handle's `resourceMeta` carries resource-level prefersBorder / heightHint / minFrameHeight (H02).
 */
export interface IPluginUiBridgeService {
  validateInstance(params: PluginUiPluginScope): Promise<void>;
  recycleInstance(params: PluginUiPluginScope): Promise<boolean>;
  closeInstance(params: PluginUiPluginScope): Promise<void>;
  prepareSandbox(params: PluginUiPrepareSandboxParams): Promise<PluginSandboxHandle>;
  callTool(
    params: PluginUiCallToolParams,
    options?: { signal?: AbortSignal },
  ): Promise<PluginUiCallToolResult>;
  /**
   * Cancel an in-flight call that has a callId. The renderer -> host RPC cannot carry an AbortSignal,
   * so cancellation is an explicit request; the agent side aborts to the MCP client. Returning false means already completed or not registered.
   */
  cancelToolCall(params: PluginUiCancelToolCallParams): Promise<{ cancelled: boolean }>;
  readResource(params: PluginUiReadResourceParams): Promise<PluginUiReadResourceResult>;
  /** Resource list / templates / subscriptions are limited to the same plugin server just like readResource, with ownership verified by the agent. */
  listResources(params: PluginUiListResourcesParams): Promise<PluginUiListResourcesResult>;
  listResourceTemplates(
    params: PluginUiListResourcesParams,
  ): Promise<PluginUiListResourceTemplatesResult>;
  subscribeResource(params: PluginUiResourceSubscriptionParams): Promise<void>;
  unsubscribeResource(params: PluginUiResourceSubscriptionParams): Promise<void>;
  /** Panel entries of enabled plugins; the UI re-fetches after a plugin is enabled/disabled (no caching). */
  listSurfaces(params: PluginUiWorkspaceTarget): Promise<PluginUiSurfaceEntry[]>;
}

export const IPluginUiBridgeService = createServiceDescriptor<IPluginUiBridgeService>(
  ServiceChannels.PluginUiBridge,
);
