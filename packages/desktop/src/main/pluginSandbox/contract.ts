import type {
  McpAppCspRelaxations,
  McpAppsResourcePermission,
  PluginSandboxHandle,
  PluginSandboxPlatformPort,
  PluginSandboxRegisterInput,
} from "@spark/shared/mcp-apps";
import { createHash } from "node:crypto";

/** Privileged scheme and URL / partition derivation rules. */
export const PLUGIN_SANDBOX_SCHEME = "zcode-sandbox";
export const PLUGIN_SANDBOX_SHELL_HOST_PREFIX = "shell-";
export const PLUGIN_SANDBOX_PLUGIN_HOST_PREFIX = "plugin-";
/**
 * `persist:` keeps localStorage / IndexedDB across cards and restarts (the official viewUUID + localStorage page-state pattern holds).
 * `v2` stabilizes both the top-level shell and the plugin origin; v1 stays until the user clears all data, with no implicit migration.
 */
export const PLUGIN_SANDBOX_PARTITION_PREFIX = "persist:plugin-sandbox-v2-";

export function buildPluginSandboxShellUrl(sandboxId: string, appIdentity: string): string {
  return `${PLUGIN_SANDBOX_SCHEME}://${PLUGIN_SANDBOX_SHELL_HOST_PREFIX}${appIdentity}/instance/${sandboxId}/`;
}
export function buildPluginSandboxPluginOrigin(appIdentity: string): string {
  return `${PLUGIN_SANDBOX_SCHEME}://${PLUGIN_SANDBOX_PLUGIN_HOST_PREFIX}${appIdentity}`;
}
/** The Agent trusted App identity already carries source, workspace, environment and known account; a page's self-reported source is not accepted. */
export function buildPluginSandboxPartition(input: { appIdentity: string }): string {
  const hash = createHash("sha256").update(input.appIdentity).digest("hex");
  return `${PLUGIN_SANDBOX_PARTITION_PREFIX}${hash}`;
}

export type { PluginSandboxRegisterInput } from "@spark/shared/mcp-apps";

export interface PluginSandboxRecord extends PluginSandboxHandle {
  workspacePath?: string;
  workspaceIdentity?: string;
  ownerWebContentsId: number;
  /** The extension view has no session (contentKind "extension"); every other kind does. */
  sessionId?: string;
  contentKind?: "gen-ui" | "extension";
  pluginId?: string;
  serverName?: string;
  scopeId: string;
  html: string;
  /** The complete Content-Security-Policy header value derived from csp and cspRelaxations. */
  cspHeader: string;
  cspRelaxations?: McpAppCspRelaxations;
  /** The browser permissions the resources declare; Permissions-Policy, iframe allow and the permission gate all follow it. */
  permissions?: McpAppsResourcePermission[];
  prefersBorder: boolean;
}

/**
 * The sandbox registry: the sole owner of sandbox content and lifecycles in the main process.
 * `register` is idempotent on full ownership plus the Agent token; content with the same credential is immutable, and repeat calls return the same sandboxId/initId.
 */
export interface PluginSandboxRegistryPort {
  /** When capacity is full and every registration has a live guest, throws `PluginSandboxQuotaError` rather than evicting a live instance. */
  register(input: PluginSandboxRegisterInput): PluginSandboxHandle;
  get(sandboxId: string): PluginSandboxRecord | null;
  /** When an initId is given and disagrees with the current registration, nothing is released (a late dispose from an old controller). */
  dispose(sandboxId: string, initId?: number): void;
  /** Release every registration under one host webContents (window close / crash). */
  disposeOwner(ownerWebContentsId: number): void;
  /** +1 when a guest attaches, -1 when destroyed; registrations with pinned > 0 take no part in TTL or capacity eviction. */
  pin(sandboxId: string): void;
  unpin(sandboxId: string): void;
  /** Called by the guest policy when the guest has input events; the token TTL is 5 seconds. */
  markUserGesture(sandboxId: string): void;
  consumeUserGesture(sandboxId: string): boolean;
}

/** The renderer-side port mounts as `IPlatformService.pluginSandbox`; the type definition lives in shared, and only an alias is kept here. */
export type IPluginSandboxPlatform = PluginSandboxPlatformPort;

/** The registry is full and every entry is a live instance; the renderer stops in an error state with a prompt, evicting no other card. */
export class PluginSandboxQuotaError extends Error {
  readonly code = "sandbox_quota" as const;
  constructor(maxEntries: number) {
    super(`The plugin UI limit (${maxEntries}) has been reached. Close other plugin cards or panels first.`);
    this.name = "PluginSandboxQuotaError";
  }
}
