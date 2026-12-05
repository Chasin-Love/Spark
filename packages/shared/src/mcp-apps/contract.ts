/**
 * The MCP Apps protocol contract: constants, tool UI metadata types, sandbox handles and registration payloads shared by the agent, host, renderer and main.
 * The page <-> host wire protocol (`ui/*` methods, handshake, version negotiation, JSON-RPC) is defined by the official `@modelcontextprotocol/ext-apps`,
 * and only Spark's own extension keys and limits are kept here. Only types and constants; normalization and schema are in other files of the same directory, exported through index.ts.
 */

/** The MCP extension identifier (spec "Extension Identifier"); the same as the official SDK `EXTENSION_ID`. */
export const MCP_APPS_EXTENSION_ID = "io.modelcontextprotocol/ui";
/** The UI resource mimeType (spec MUST); the same as the official SDK `RESOURCE_MIME_TYPE`. */
export const MCP_APPS_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
/** The deprecated flat key `_meta["ui/resourceUri"]`; the spec requires the host to MUST also support it, the same as the official SDK `RESOURCE_URI_META_KEY`. */
export const MCP_APPS_LEGACY_RESOURCE_URI_META_KEY = "ui/resourceUri";

/**
 * The ui extension capability declaration in MCP client `initialize` (spec "Client (Host) Capabilities").
 * Uses type instead of interface: `ClientCapabilities.extensions` of the MCP SDK requires values to have a string index signature.
 */
export type McpAppsClientCapability = { mimeTypes: string[] };
/** The capability fragment the agent announces to each MCP server; put into `capabilities.extensions` of the `Client` constructor arguments. */
export function buildMcpAppsClientCapabilities(): {
  extensions: { [extensionId: string]: McpAppsClientCapability };
} {
  return { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APPS_RESOURCE_MIME_TYPE] } } };
}

/** The host hostInfo.name; hostInfo.version is only for page feature detection and has nothing to do with the app version. */
export const MCP_APPS_HOST_NAME = "zcode";
export const MCP_APPS_HOST_VERSION = "1";
/** The `ui/initialize` handshake timeout (counted from port arrival) and the wait limit of `ui/resource-teardown` before unloading. */
export const MCP_APPS_HANDSHAKE_TIMEOUT_MS = 15_000;
export const MCP_APPS_TEARDOWN_TIMEOUT_MS = 500;

export type McpAppsDisplayMode = "inline" | "fullscreen" | "pip";
export type McpAppsToolVisibility = "model" | "app";
export const MCP_APPS_DEFAULT_TOOL_VISIBILITY: readonly McpAppsToolVisibility[] = ["model", "app"];

/** The MCP Apps resource-level CSP (`McpUiResourceCsp`): four kinds of domains. The resource `_meta` is primary, and the tool-level `_meta.ui.csp` is a fallback only when the resource declares none. */
export interface McpToolUiCsp {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
}

/**
 * The resource-level `_meta["zcode/csp"]`: by default the host follows the spec block (only 'self' 'unsafe-inline'), and does not allow `'unsafe-eval'` /
 * `'wasm-unsafe-eval'`; a resource that needs eval / WebAssembly declares it explicitly here. The host announces the supported keys through
 * `hostCapabilities.experimental["zcode/csp"].flags`.
 */
export const MCP_APPS_CSP_RELAXATION_META_KEY = "zcode/csp";
export const MCP_APPS_CSP_RELAXATION_FLAGS = ["unsafeEval", "wasmUnsafeEval"] as const;
export type McpAppCspRelaxationFlag = (typeof MCP_APPS_CSP_RELAXATION_FLAGS)[number];
export type McpAppCspRelaxations = Partial<Record<McpAppCspRelaxationFlag, boolean>>;
export function buildMcpAppsCspExperimentalCapability(): {
  [MCP_APPS_CSP_RELAXATION_META_KEY]: { flags: McpAppCspRelaxationFlag[] };
} {
  return { [MCP_APPS_CSP_RELAXATION_META_KEY]: { flags: [...MCP_APPS_CSP_RELAXATION_FLAGS] } };
}

/**
 * The browser permissions a resource can declare (the four keys of the spec draft `UIResourceMeta.permissions`), in normalization order.
 * Host: anything not declared is always rejected; camera / microphone / geolocation pop up a native confirmation on first use, and clipboardWrite is allowed as declared.
 */
export const MCP_APPS_RESOURCE_PERMISSIONS = [
  "camera",
  "microphone",
  "geolocation",
  "clipboardWrite",
] as const;
export type McpAppsResourcePermission = (typeof MCP_APPS_RESOURCE_PERMISSIONS)[number];
/** Spec permission key -> the Permissions Policy feature name for the plugin iframe `allow`. */
export const MCP_APPS_IFRAME_ALLOW_TOKENS: Record<McpAppsResourcePermission, string> = {
  camera: "camera",
  microphone: "microphone",
  geolocation: "geolocation",
  clipboardWrite: "clipboard-write",
};
/** The same form as the official SDK `buildAllowAttribute`: `"camera; clipboard-write"`; an empty string when none are declared. */
export function buildMcpAppsIframeAllow(
  permissions: readonly McpAppsResourcePermission[] | undefined,
): string {
  if (!permissions?.length) return "";
  return MCP_APPS_RESOURCE_PERMISSIONS.filter((key) => permissions.includes(key))
    .map((key) => MCP_APPS_IFRAME_ALLOW_TOKENS[key])
    .join("; ");
}

/**
 * The `_meta` of the `ui://` HTML resource itself (the `resources/read` content item takes priority). `heightHint` / `minFrameHeight` are the initial height and
 * the minimum height (px); when `showInline` is true the card is forced to stay visible and does not go into the collapsed area.
 */
export interface McpAppResourceMeta {
  csp?: McpToolUiCsp;
  cspRelaxations?: McpAppCspRelaxations;
  /** The browser permissions declared in `_meta.ui.permissions` (the four spec keys; fixed order, deduplicated). */
  permissions?: McpAppsResourcePermission[];
  prefersBorder?: boolean;
  heightHint?: number;
  minFrameHeight?: number;
  showInline?: boolean;
  /** A resource-level explicit request to keep it in the background; by default it is not kept, and the actual reclaim is decided by the host. */
  backgroundRetention?: boolean;
}
/** The resource-level presentation info returned to the renderer with the sandbox handle; CSP and relaxations take effect only in main and are not returned. */
export type PluginSandboxResourceMeta = Omit<McpAppResourceMeta, "csp" | "cspRelaxations">;
/** The UI description after tool `_meta` normalization; when `resourceUri` is invalid the whole description does not exist. */
export interface McpToolUiDescriptor {
  resourceUri: string;
  visibility?: McpAppsToolVisibility[];
  preferredDisplayMode?: McpAppsDisplayMode;
  csp?: McpToolUiCsp;
  prefersBorder?: boolean;
  /** The panel id the tool result belongs to (manifest `ui.surfaces[].id`). */
  surface?: string;
  /** The tool-level `openai/widgetShowCodexWidgetInline`, forcing the card to stay visible. */
  showInline?: boolean;
}

/** The length and character set of `_meta.ui.surface` / manifest surface id (from the same source as sandboxId: it can enter a CSP host-source). */
export const MCP_APPS_SURFACE_ID_MAX_CHARS = 128;
export const MCP_APPS_SURFACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

export const MCP_APPS_UI_RESOURCE_SCHEME = "ui://";
export const MCP_APPS_RESOURCE_URI_MAX_CHARS = 2048;
/**
 * The persistence limit of `display.ui.structuredContent` / `widgetMeta` / `content` (UTF-8 bytes of the JSON text).
 * Over the limit the string is not truncated (half a JSON has no meaning): the field is omitted entirely, `truncated: true` is set and `truncatedBytes` records the discarded byte count;
 * on the page side `toolOutput` is null and `toolResponseMetadata["zcode/truncated"] = { bytes }`, and tools/call can be used to fetch it again.
 */
export const MCP_APPS_STRUCTURED_CONTENT_MAX_BYTES = 64 * 1024;
export const MCP_APPS_WIDGET_META_MAX_BYTES = 16 * 1024;
export const MCP_APPS_CONTENT_MAX_BYTES = 32 * 1024;
export const MCP_APPS_TRUNCATED_META_KEY = "zcode/truncated";
/** The host-side limit for accepted `ui://` HTML and the mimeType allowlist (the spec recognizes only ones with a profile; text/html without a profile is an intentionally lenient superset). */
// The official pdf-server example's single-file page (inline pdf.js) is already 4.3 MB, and 4 MiB would reject it; raised to 16 MiB.
export const MCP_APPS_HTML_MAX_BYTES = 16 * 1024 * 1024;
export const MCP_APPS_HTML_MIME_TYPES = [MCP_APPS_RESOURCE_MIME_TYPE, "text/html"] as const;
/**
 * The image blocks the page sends through ui/update-model-context and ui/message: an allowlist of three bitmap types, each at most 4 MiB after decoding;
 * anything off the allowlist or over the limit fails the whole request with -32602 `unsupported_content`.
 */
export const MCP_APPS_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MCP_APPS_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export {
  MCP_APPS_UI_READ_RESOURCE_MAX_BYTES,
  MCP_APPS_UI_READ_RESOURCE_MIME_ALLOWLIST,
  isMcpAppsUiReadResourceMimeAllowed,
} from "./resourceMime.js";

/**
 * Spark's extension keys inside `hostCapabilities.experimental`. The official SDK's zod strips unknown capability keys outside the standard bits,
 * so extensions always go in experimental (the spec's reserved slot), and pages feature-detect by key.
 */
export const MCP_APPS_WIDGET_STATE_EXPERIMENTAL_KEY = "zcode/widgetState";
export const MCP_APPS_RESOURCE_SUBSCRIBE_EXPERIMENTAL_KEY = "zcode/resourceSubscribe";
export const MCP_APPS_SURFACE_EXPERIMENTAL_KEY = "zcode/surface";
/**
 * The host allows a plugin document to create child frames internally (srcdoc / about:blank preview, declared frameDomains) without treating it as a page reload that revokes the instance.
 * An old host stops the page on a child frame navigation; a plugin needing a nested preview degrades by this key, rather than creating a frame and being released.
 */
export const MCP_APPS_NESTED_FRAMES_EXPERIMENTAL_KEY = "zcode/nestedFrames";
/**
 * The Spark extension method `ui/set-widget-state { widgetState }` (MCP Apps has no widgetState): the page hands the UI state to the host
 * renderer to keep in memory (not persisted; it can be restored on remount within the session); the initial value is sent down with the handshake through the `zcode/widgetState` key of hostContext.
 */
export const MCP_APPS_SET_WIDGET_STATE_METHOD = "ui/set-widget-state";
export const MCP_APPS_WIDGET_STATE_CONTEXT_KEY = "zcode/widgetState";

/** The name of the only MessageChannel between the host renderer <-> relay shell; raw JSON-RPC (the official AppBridge / App) runs over it. */
export const PLUGIN_SANDBOX_PORT_NAME = "plugin-sandbox-rpc";

/** The minimal structural type of MessagePort; the host renderer's Transport and the relay shell both depend only on these members. */
export interface PluginSandboxTransportPort {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  start?(): void;
  close(): void;
}

/** A port event from main -> host renderer (transferred through preload `window.postMessage`). */
export interface PluginSandboxPortsEvent {
  sandboxId: string;
  initId: number;
  port: PluginSandboxTransportPort;
}
/**
 * The sandbox platform port available to the renderer, mounted as the optional field `IPlatformService.pluginSandbox`; undefined on web, and the UI falls back accordingly.
 * Registering a sandbox is not here: the host completes it through parentPort, and the renderer gets only the handle.
 */
export interface PluginSandboxPlatformPort {
  /** The restricted sandbox atomic-move adapter installed by preload. */
  supportsRetainedMove?: boolean;
  /** Available only to host operations; Main checks the owner/generation and then copies the current page content. */
  copyImage?(input: PluginSandboxCaptureRequest): Promise<void>;
  /** Keeps reversible background execution only for the MCP guest of the specified generation; it does not change throttling of the window or other pages. */
  setExecutionActive?(sandboxId: string, initId: number, active: boolean): Promise<void>;
  /** The host window webContents id; prepareSandbox uses it as the owner, and main checks it at will-attach. */
  getOwnerWebContentsId(): Promise<number>;
  /**
   * Releases the sandbox. With initId only the captured registration is released: a new page uses a new Agent credential and sandboxId,
   * and the two IPC paths differ (host parentPort vs ipcMain), so a late-arriving old dispose cannot kill a new registration by mistake.
   */
  disposeSandbox(sandboxId: string, initId?: number): Promise<void>;
  consumeUserGesture(sandboxId: string): Promise<boolean>;
  onPorts(handler: (event: PluginSandboxPortsEvent) => void): () => void;
}

export interface PluginSandboxCaptureRequest {
  sandboxId: string;
  initId: number;
  captureRect: { x: number; y: number; width: number; height: number };
  viewportSize: { width: number; height: number };
}

/**
 * The sandbox scope. A tool card is by toolCallId, and a panel (manifest `ui.surfaces[]`) is by surfaceId;
 * both map to one string scopeId for the registry idempotency key and widgetState routing, so main / host need not know the concept of a "panel".
 */
export type PluginUiScopeRef =
  | { kind: "toolCall"; toolCallId: string }
  | { kind: "surface"; surfaceId: string };
export function buildPluginSandboxScopeId(scope: PluginUiScopeRef): string {
  return scope.kind === "toolCall" ? `tool:${scope.toolCallId}` : `surface:${scope.surfaceId}`;
}

interface PluginSandboxRegisterRequestBase {
  instance: import("./instance.js").McpAppInstance;
  requestId: string;
  /** Workspace isolation; old calls may omit it, and new host registrations must carry the actual workspace scope through. */
  workspacePath?: string;
  workspaceIdentity?: string;
  ownerWebContentsId: number;
  /** The result of `buildPluginSandboxScopeId`: `tool:<toolCallId>` or `surface:<surfaceId>`; for an extension view it is `extension-view:<instance id>`. */
  scopeId: string;
  html: string;
  /** The effective CSP: resource-level first, tool-level as fallback (already merged by the host plugin-ui-bridge). */
  csp?: McpToolUiCsp;
  /** The relaxations declared by the resource-level `_meta["zcode/csp"]`. */
  cspRelaxations?: McpAppCspRelaxations;
  /** The browser permissions the resource declares; main uses them to relax Permissions-Policy and iframe allow, and hands permission requests to the gate. */
  permissions?: McpAppsResourcePermission[];
  prefersBorder?: boolean;
  /** The resource-level size hint, returned as is in the handle to the renderer. */
  heightHint?: number;
  minFrameHeight?: number;
  /** The resource-level force-stay-visible marker, returned to the renderer in the handle's resourceMeta. */
  showInline?: boolean;
  backgroundRetention?: boolean;
}

/**
 * The message payload for host -> main registering sandbox content (the same pattern as LocalMediaPreviewPathAuthorize*).
 * Only an extension view (docs/plugins/extension-host.md section 8) does not belong to a session: it does not fill sessionId, nor forge a session id;
 * MCP App and Gen UI must still carry a session. Runtime validation is in the registration schema of validation.ts and the Main registry.
 */
export type PluginSandboxRegisterRequestPayload = PluginSandboxRegisterRequestBase &
  (
    | {
        contentKind?: undefined;
        sessionId: string;
        pluginId: string;
        /** The runtime name of the MCP server the resource belongs to; the sandbox partition is derived from it (pages of the same server share one persistent store). */
        serverName: string;
      }
    | {
        /** Gen UI has Host provenance and never impersonates an MCP plugin. */
        contentKind: "gen-ui";
        sessionId: string;
        pluginId?: undefined;
        serverName?: undefined;
      }
    | {
        /** Extension view: the Window Host issues the credential, and appIdentity is derived from the plugin; there is no session or MCP server name. */
        contentKind: "extension";
        sessionId?: undefined;
        pluginId: string;
        serverName?: undefined;
      }
  );

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** The registration input used inside the host: with the transport-layer requestId removed. */
export type PluginSandboxRegisterInput = DistributiveOmit<
  PluginSandboxRegisterRequestPayload,
  "requestId"
>;
export interface PluginSandboxHandle {
  instance: import("./instance.js").McpAppInstance;
  sandboxId: string;
  initId: number;
  shellUrl: string;
  partition: string;
  /** Resource-level presentation info (prefersBorder / heightHint / minFrameHeight / showInline); omitted when the resource declares none. */
  resourceMeta?: PluginSandboxResourceMeta;
}
export type PluginSandboxRegisterResultPayload =
  | ({ requestId: string; ok: true } & PluginSandboxHandle)
  | { requestId: string; ok: false; error: string };
