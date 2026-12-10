/**
 * MCP (Model Context Protocol) types for Spark
 * Based on the original Tauri implementation
 */

import type { SettingsDirectoryLocation } from "./settings-source.js";
import type { McpServerFailureKind, WorkspaceMcpTrustReview } from "./forge-protocol/index.js";

// CUA official plugin identity constants (ported from feat; reused by the UI settings panel + bootstrap to avoid literal drift).
export const SPARK_CUA_OFFICIAL_PLUGIN_ID = "computer-use@spark-plugins-official";
// The CUA server identity string (ported from feat mcp.ts): server key = the model-visible tool prefix segment (deliberately without forge-);
// namespace name = the official plugin runtime namespace plugin:<pluginId>:<serverKey>.
export const SPARK_CUA_OFFICIAL_MCP_NAMESPACE_NAME = "plugin:computer-use:computer-use";
// The plugin identity env key: the resolver (adapters/src/plugins/mcp.ts) authoritatively writes loaded.id, and manifest/user env cannot override it.
// bootstrap + cli/plugin-host-command.ts reuse this constant to recognize the official forge-cua plugin server, avoiding literal drift.
export const SPARK_PLUGIN_ID_ENV_KEY = "SPARK_PLUGIN_ID";

export type McpSource =
  | "mcp"
  | "sparkagentmcp"
  | "claudeclimcp"
  | "geminiclimcp"
  | "codexclimcp"
  | "opencodemcp";
export type CliMcpSource = Exclude<McpSource, "mcp">;
export type McpScope = "common" | "user" | "workspace";
export type McpFileFormat = "json" | "toml";

// Single MCP server configuration
export interface McpServerConfig {
  type?: string; // Supports stdio, http, sse, streamableHttp, etc.
  url?: string; // HTTP/SSE server URL
  command?: string; // stdio server command
  args?: string[]; // stdio server arguments
  env?: Record<string, string>; // stdio server environment variables
  environment?: Record<string, string>; // Compatible import config; unified into env at execution
  headers?: Record<string, string>; // HTTP/SSE server request headers
  http_headers?: Record<string, string>; // Compatible with old config fields; historical BigModel MCP configs write the authentication header here
  oauth?: McpOAuthConfig; // HTTP/SSE OAuth machine credential config
  // Linear specific fields
  apiKey?: string;
  projectId?: string;
  issueType?: string;
  // Figma specific fields
  personalAccessToken?: string;
  fileId?: string;
  nodeId?: string;
  // Sentry specific fields
  organizationName?: string;
  projectName?: string;
  dsn?: string;
  // Context7 specific fields
  apiEndpoint?: string;
  [key: string]: any;
}

export type McpServerStatus =
  | "connected"
  | "disconnected"
  | "error"
  | "connecting"
  | "unknown"
  | "untrusted";

export interface CliMcpConfig {
  mcpServers: Record<string, McpServerConfig>;
  projects: Record<string, Record<string, McpServerConfig>>;
}

export interface SaveCliMcpToUserDirectoryRequest {
  action: "upsert" | "delete" | "set-enabled";
  source: CliMcpSource;
  name: string;
  config?: McpServerConfig;
  enabled?: boolean;
  projectPath?: string;
  location?: SettingsDirectoryLocation;
}

export interface NativeMcpFileReference {
  format: McpFileFormat;
  filePath: string;
}

export interface NativeMcpServerRecord {
  source: McpSource;
  scope: McpScope;
  name: string;
  config: McpServerConfig;
  enabled?: boolean;
  projectPath?: string;
  location?: SettingsDirectoryLocation;
  file?: NativeMcpFileReference;
}

export interface LoadCliMcpFromUserDirectoryRequest {
  workspacePath?: string;
}

export interface LoadCliMcpFromUserDirectoryResult {
  servers: NativeMcpServerRecord[];
}

export interface MigrateLegacyCommonMcpRequest {
  legacyStorageDir?: string;
}

export interface MigrateLegacyCommonMcpResult {
  servers: Record<string, McpServerConfig>;
  sourcePath?: string;
  /** The total number of MCP configs found in old data */
  totalCount: number;
  /** The number successfully imported */
  importedCount: number;
  /** The number skipped because they already exist */
  skippedCount: number;
}

export interface McpConfig {
  mcp: {
    mcpServers: Record<string, McpServerConfig>;
  };
  sparkagentmcp: CliMcpConfig;
  claudeclimcp: CliMcpConfig;
  geminiclimcp: CliMcpConfig;
  codexclimcp: CliMcpConfig;
  opencodemcp: CliMcpConfig;
}

export interface SparkMcpServer {
  id: string;
  name: string;
  config: McpServerConfig;
  enabled: boolean;
  changed?: boolean;
  status?: McpServerStatus;
  lastConnected?: Date;
  error?: string;
  failureKind?: McpServerFailureKind;
  serverRequestId?: string;
  toolCount?: number;
  workspaceTrust?: WorkspaceMcpTrustReview;
  authorization?: {
    type: "oauth_authorization_code";
    authorizationUrl: string;
    startedAt: string;
  };
  source: McpSource;
  projectPath?: string;
  scope: McpScope;
  location?: SettingsDirectoryLocation;
  file?: NativeMcpFileReference;
}

export interface McpServerListItem {
  id: string;
  name: string;
  enabled: boolean;
  status: McpServerStatus;
  hasConfig: boolean;
  error?: string;
  toolCount?: number;
  source: McpSource;
  projectPath?: string;
  scope: McpScope;
  file?: NativeMcpFileReference;
}

export interface McpTestResult {
  success: boolean;
  error?: string;
  tools?: Array<{
    name: string;
    description?: string;
    input_schema?: any;
  }>;
  serverInfo?: {
    name: string;
    version: string;
  };
  response_time?: number;
}

export type SparkAgentMcpServer = { scope?: "user" | "workspace" } & (
  | {
      name: string;
      command: string;
      args: string[];
      env: Array<{ name: string; value: string }>;
      cwd?: string;
      alwaysLoad?: boolean;
      isolation?: "session" | "workspace";
      protocolVersion?: "legacy" | "auto" | "2026-07-28";
      timeoutMs?: number;
    }
  | {
      name: string;
      type: "http" | "sse";
      url: string;
      alwaysLoad?: boolean;
      isolation?: "session" | "workspace";
      protocolVersion?: "legacy" | "auto" | "2026-07-28";
      headers: Array<{ name: string; value: string }>;
      oauth?: McpOAuthConfig;
      timeoutMs?: number;
    }
);

export interface McpClientCredentialsOAuthConfig {
  type: "client_credentials";
  clientId: string;
  clientSecret: string;
  clientName?: string;
  scope?: string;
}

export interface McpAuthorizationCodeOAuthConfig {
  type: "authorization_code";
  clientId?: string;
  clientSecret?: string;
  clientName?: string;
  redirectPath?: string;
  scope?: string;
}

export type McpOAuthConfig = McpAuthorizationCodeOAuthConfig | McpClientCredentialsOAuthConfig;

export function getMcpServerRequestHeaders(
  config: McpServerConfig,
): Record<string, string> | undefined {
  return config.headers ?? config.http_headers;
}

// The single source of truth for recognizing the forge-cua MCP server. The two injection entries, the desktop product broker resolver (mcpBrokerInjection of @spark/services)
// and the CLI bootstrap (mcp-config of apps/spark-cli), must use
// exactly the same judgment; otherwise the same MCP config behaves differently at different entries, and the product broker might be missed, letting
// Python/uvx hold the macOS TCC permission itself (violating the fail-closed boundary). Changing this changes both chains at once.
function forgeCuaArgLeaf(value: string): string {
  // First strip the trailing path separator and then take the leaf: a direct split of `.../forge-cua/` would get an empty-string leaf -> missed judgment -> fail-open.
  return (
    value
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? value
  );
}

// Whether a single candidate string is a package spec of forge-cua. PyPI treats `_`/`-` as equivalent, so first normalize underscores to hyphens (forge_cua ->
// forge-cua); covers uv/npm `@version`, pip `==version`, extras `[...]`, git `.git`/`.git@`,
// and dotted submodules such as `python -m forge_cua.server` (`forge-cua.<submodule>`). A fail-closed boundary would rather
// over-judge than miss; it still will not misjudge `forge-cua-proxy` (a hyphen continuation, not a continuation at a `.`/`@`/`[`/`==` boundary).
function matchesSparkCuaSpec(candidate: string): boolean {
  const c = candidate.replace(/_/g, "-");
  return (
    c === "forge-cua" ||
    c.startsWith("forge-cua[") ||
    c.startsWith("forge-cua@") ||
    c.startsWith("forge-cua==") ||
    // The `.` branch covers both `forge-cua.git` / `forge-cua.git@v1` and python submodules such as `forge-cua.server`.
    c.startsWith("forge-cua.")
  );
}

/**
 * Whether the command of an MCP server points to forge-cua. Judged with the same package spec as args (and compared with the path leaf),
 * covering `command: "forge-cua"`, `/opt/bin/forge-cua`, and writing the package spec directly as the command
 * (`forge-cua@1.2.3` and so on). For a fail-closed boundary, it is better to over-judge than to miss.
 */
export function isSparkCuaMcpCommand(command: string): boolean {
  return matchesSparkCuaSpec(command) || matchesSparkCuaSpec(forgeCuaArgLeaf(command));
}

/**
 * Whether a single arg is a package spec of forge-cua. Covers `forge-cua`, `forge-cua[macos]`, `forge-cua@1.2.3`,
 * `forge-cua==1.2.3`, `forge_cua`, and git / local path forms (`.../forge-cua`, `forge-cua.git`,
 * `git+https://.../forge-cua.git@v1`). Both the raw value and the path leaf are compared, covering `--from <path>`, `--from <git-url>`.
 */
export function isSparkCuaMcpPackageArg(value: string): boolean {
  return matchesSparkCuaSpec(value) || matchesSparkCuaSpec(forgeCuaArgLeaf(value));
}

/** The review summary and the Host DTO share Windows command normalization, to avoid an npx run after approving cmd /c being wrongly rejected. */
export function normalizeMcpStdioCommand(command: string, args: string[] = []) {
  const isWin32 =
    (typeof process !== "undefined" && process.platform === "win32") ||
    (typeof navigator !== "undefined" && /win/i.test(navigator.platform));
  const lowerCmd = command.toLowerCase();
  const unwrappedCommand = args[1];
  if (
    isWin32 &&
    (lowerCmd === "cmd" || lowerCmd === "cmd.exe") &&
    args[0] === "/c" &&
    unwrappedCommand
  ) {
    return { command: unwrappedCommand, args: args.slice(2) };
  }
  return { command, args };
}

export function convertToSparkAgentMcpServer(
  name: string,
  config: McpServerConfig,
  scope?: "user" | "workspace",
): SparkAgentMcpServer | null {
  let inferredType = config.type;
  if (!inferredType) {
    if (config.command) inferredType = "stdio";
    else if (config.url) inferredType = "http";
  }

  const isStdio = inferredType === "stdio";
  if (isStdio && config.command) {
    // On Windows the agent usually starts child processes with shell: true,
    // and "cmd /c npx ..." would be double-wrapped into "cmd.exe /c cmd /c npx ..." causing connection failure.
    // Here the cmd /c wrapper is stripped, and the internal command is used directly.
    const { command, args } = normalizeMcpStdioCommand(config.command, config.args);
    // File parsing supports environment; the DTO must not miss it, otherwise the review and the actual env would differ.
    const env = config.env ?? config.environment;
    return {
      name,
      ...(scope ? { scope } : {}),
      command,
      args,
      ...(typeof config.cwd === "string" ? { cwd: config.cwd } : {}),
      env: env
        ? Object.entries(env).map(([key, value]) => ({
            name: key,
            value,
          }))
        : [],
      // Reason for the fix: the DTO's field-by-field rebuild once lost alwaysLoad; only the boolean is passed through, keeping an explicit false.
      ...(typeof config.alwaysLoad === "boolean" ? { alwaysLoad: config.alwaysLoad } : {}),
      // The MCP settings page writes timeoutMs into config; when session/create goes through the protocol DTO
      // only a positive integer can be passed through, otherwise the strict protocol schema would turn an existing invalid config from 'ignored' into 'creation failed'.
      ...(isValidMcpTimeoutMs(config.timeoutMs) ? { timeoutMs: config.timeoutMs } : {}),
      ...(isMcpIsolation(config.isolation) ? { isolation: config.isolation } : {}),
      ...(isMcpProtocolVersion(config.protocolVersion)
        ? { protocolVersion: config.protocolVersion }
        : {}),
    };
  } else if (config.url && inferredType) {
    const normalizedType: "http" | "sse" = inferredType === "sse" ? "sse" : "http";
    const headers = getMcpServerRequestHeaders(config);
    return {
      name,
      ...(scope ? { scope } : {}),
      type: normalizedType,
      url: config.url,
      headers: headers
        ? Object.entries(headers).map(([key, value]) => ({
            name: key,
            value,
          }))
        : [],
      ...(isValidMcpOAuthConfig(config.oauth) ? { oauth: config.oauth } : {}),
      // HTTP/SSE and stdio use the same rule, to avoid the config being lost before entering the Agent.
      ...(typeof config.alwaysLoad === "boolean" ? { alwaysLoad: config.alwaysLoad } : {}),
      // HTTP/SSE MCP needs to keep the timeout config just like stdio, to avoid fields being lost in the real session after the UI saves.
      ...(isValidMcpTimeoutMs(config.timeoutMs) ? { timeoutMs: config.timeoutMs } : {}),
      ...(isMcpIsolation(config.isolation) ? { isolation: config.isolation } : {}),
      ...(isMcpProtocolVersion(config.protocolVersion)
        ? { protocolVersion: config.protocolVersion }
        : {}),
    };
  }
  return null;
}

function isValidMcpTimeoutMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isMcpIsolation(value: unknown): value is "session" | "workspace" {
  return value === "session" || value === "workspace";
}

function isMcpProtocolVersion(value: unknown): value is "legacy" | "auto" | "2026-07-28" {
  return value === "legacy" || value === "auto" || value === "2026-07-28";
}

function isValidMcpOAuthConfig(value: unknown): value is McpOAuthConfig {
  if (!isRecord(value)) return false;
  if (
    value.type === "client_credentials" &&
    typeof value.clientId === "string" &&
    value.clientId.trim().length > 0 &&
    typeof value.clientSecret === "string" &&
    value.clientSecret.trim().length > 0
  ) {
    return (
      (value.clientName === undefined || typeof value.clientName === "string") &&
      (value.scope === undefined || typeof value.scope === "string")
    );
  }
  if (value.type === "authorization_code") {
    return (
      (value.clientId === undefined || typeof value.clientId === "string") &&
      (value.clientSecret === undefined || typeof value.clientSecret === "string") &&
      (value.clientName === undefined || typeof value.clientName === "string") &&
      (value.redirectPath === undefined || typeof value.redirectPath === "string") &&
      (value.scope === undefined || typeof value.scope === "string")
    );
  }
  return false;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface WorkspaceMcpTrustDecision {
  workspacePath: string;
  workspaceIdentity?: string;
  serverName: string;
  declarationDigest: string;
  trusted: boolean;
}
