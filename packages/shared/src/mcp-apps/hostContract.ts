/**
 * The second half of the MCP Apps host-side contract: the ui/download-file item, tool-input / tool-result payloads, and the host-provided titleBar and style variables.
 * hostInfo / hostCapabilities / hostContext use the official SDK's `McpUiHostCapabilities` / `McpUiHostContext` directly, and are not redefined.
 */

/**
 * One item of `ui/download-file { contents }`: the MCP standard EmbeddedResource (inline text / blob)
 * or ResourceLink (only a uri, and the host fetches the content through `resources/read` of the same plugin server).
 */
export type McpAppsDownloadFileItem =
  | {
      type: "resource";
      resource: { uri: string; name?: string; mimeType?: string; text?: string; blob?: string };
    }
  | { type: "resource_link"; uri: string; name?: string; mimeType?: string };
/** The per-call item count limit of ui/download-file and the decoded per-file limit (the same value as the desktop saveFile's 50 MiB). */
export const MCP_APPS_DOWNLOAD_FILE_MAX_ITEMS = 16;
export const MCP_APPS_DOWNLOAD_FILE_MAX_BYTES = 50 * 1024 * 1024;

/** An MCP content block (text / image / resource...); the host only passes it through and does not interpret non-text blocks. */
export type McpAppsContentBlock = Record<string, unknown>;

/** The payload of `ui/notifications/tool-input` and `tool-result` (the same shape as the official SDK notification params). */
export interface McpAppsToolInputPayload {
  arguments?: Record<string, unknown>;
}
export interface McpAppsToolResultPayload {
  content?: McpAppsContentBlock[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: Record<string, unknown>;
}

/** The panel header the host draws above the page viewport; given only in fullscreen (hostContext allows extra keys). */
export interface McpAppsHostTitleBar {
  height: number;
  leftInset: number;
  viewportLeftInset: number;
}
/** MCP Apps standard style variables (key names in the official `McpUiStyleVariableKey`); the values are CSS text the page can use directly. */
export type McpAppsStyleVariables = Record<string, string>;
