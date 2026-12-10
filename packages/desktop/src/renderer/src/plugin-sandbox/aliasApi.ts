import type {
  CallToolResult,
  Implementation,
  ListResourceTemplatesResult,
  ListResourcesResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import type {
  McpUiDisplayMode,
  McpUiHostCapabilities,
  McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import type { McpAppsDownloadFileItem } from "@spark/shared/mcp-apps";

/** The public shape of `window.zcode` / `window.openai`; the implementation lives in aliasRuntime / openaiAlias, and both sides depend only on this. */
export interface SparkAliasApi {
  readonly toolInput: Record<string, unknown> | null;
  readonly toolOutput: unknown;
  readonly toolResponseMetadata: Record<string, unknown> | null;
  readonly toolCancelled: { reason?: string } | null;
  readonly theme: "light" | "dark" | null;
  readonly locale: string | null;
  readonly displayMode: McpUiDisplayMode | null;
  readonly maxHeight: number | null;
  readonly safeArea: McpUiHostContext["safeAreaInsets"] | null;
  readonly userAgent: string | null;
  /** The handshake result exposed as-is (synonymous with the official SDK's getHostVersion / getHostCapabilities / getHostContext); null before the handshake. */
  readonly hostInfo: Implementation | null;
  readonly hostCapabilities: McpUiHostCapabilities | null;
  readonly hostContext: McpUiHostContext | null;
  readonly protocolVersion: string | null;
  callTool(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  /** Read a resource of the same plugin server (MCP `resources/read`), result in MCP shape; blobs are base64. */
  readResource(uri: string): Promise<ReadResourceResult>;
  listResources(input?: { cursor?: string }): Promise<ListResourcesResult>;
  listResourceTemplates(input?: { cursor?: string }): Promise<ListResourceTemplatesResult>;
  /**
   * Subscribe to resource changes (a Spark extension; the host announces `experimental["zcode/resourceSubscribe"]`; the server must declare resources.subscribe).
   * Changes carry only the uri and the page calls readResource itself; the host auto-unsubscribes when the sandbox is destroyed.
   */
  subscribeResource(uri: string): Promise<void>;
  unsubscribeResource(uri: string): Promise<void>;
  onResourceUpdated(listener: (uri: string) => void): () => void;
  onResourceListChanged(listener: () => void): () => void;
  requestDisplayMode(input: { mode: McpUiDisplayMode }): Promise<{ mode: McpUiDisplayMode }>;
  openExternal(input: { href: string }): void;
  /** Ask the host to save a file (`<a download>` is blocked in the sandbox); any cancel / failure resolves `{ isError: true }`. */
  downloadFile(contents: McpAppsDownloadFileItem[]): Promise<{ isError?: boolean }>;
  notifyIntrinsicHeight(height: number): void;
  /** UI state: the initial value comes down with the handshake via a hostContext extension key; readable locally right after setWidgetState. */
  readonly widgetState: unknown;
  /**
   * The Spark extension `ui/set-widget-state` (the host announces `experimental["zcode/widgetState"]`): host-memory kept, valid within the session,
   * no cross-process restore promised; rejects -32601 when the host lacks it. To give the model information, use updateModelContext.
   */
  setWidgetState(widgetState: unknown): Promise<void>;
  /** Send a follow-up message as the user; without a user gesture the host pops a confirmation, and user cancel rejects. */
  sendFollowUpMessage(input: {
    prompt: string;
    structuredContent?: Record<string, unknown>;
  }): Promise<void>;
  /** Context attached to the next prompt round (visible and deletable in the composer). */
  updateModelContext(input: {
    content?: Array<Record<string, unknown>>;
    structuredContent?: Record<string, unknown>;
  }): Promise<void>;
  /** Called back after every tool-input / tool-result / tool-cancelled / host-context-changed / setWidgetState. */
  subscribe(listener: () => void): () => void;
  /** Trigger the handshake explicitly; when never called, the first access of any member triggers it. */
  ready(): Promise<void>;
}

/** The `window.openai` compatibility intersection: compat-interface members, all forwarding to the same instance; unsupported members stay undefined. */
export interface OpenAiCompatApi {
  readonly toolInput: Record<string, unknown> | null;
  readonly toolOutput: unknown;
  readonly toolResponseMetadata: Record<string, unknown> | null;
  readonly widgetState: unknown;
  readonly theme: "light" | "dark" | null;
  readonly locale: string | null;
  readonly displayMode: McpUiDisplayMode | null;
  readonly maxHeight: number | null;
  readonly safeArea: McpUiHostContext["safeAreaInsets"] | null;
  readonly userAgent: string | null;
  setWidgetState(state: unknown): Promise<void>;
  callTool(name: string, args?: Record<string, unknown>): Promise<CallToolResult>;
  sendFollowUpMessage(input: { prompt: string }): Promise<void>;
  requestDisplayMode(input: { mode: McpUiDisplayMode }): Promise<{ mode: McpUiDisplayMode }>;
  openExternal(input: { href: string }): void;
  notifyIntrinsicHeight(height: number): void;
}
