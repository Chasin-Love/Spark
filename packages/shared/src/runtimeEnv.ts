export const SPARK_RUNTIME_ENV_KEY = "SPARK_RUNTIME_ENV";
export const SPARK_HTTP_PROXY_ENV_KEY = "SPARK_HTTP_PROXY";
export const SPARK_NO_PROXY_ENV_KEY = "SPARK_NO_PROXY";
/** The network config the Desktop Host passes only once to the desktop-attached remote server. */
export const SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY_ENV_KEY =
  "SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY";
export const SPARK_REMOTE_HTTP_PROXY_ENV_KEY = "SPARK_REMOTE_HTTP_PROXY";
export const SPARK_REMOTE_NO_PROXY_ENV_KEY = "SPARK_REMOTE_NO_PROXY";
export const SPARK_AGENT_CA_CERT_ENV_KEY = "SPARK_AGENT_CA_CERT";
export const SPARK_TOOL_ENV_PASSTHROUGH_ENV_KEY = "SPARK_TOOL_ENV_PASSTHROUGH_JSON";
/** The single-feature gray-release result decided by the server, passed by Desktop Main to the Local/Remote Host. */
export const SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV = "SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED";
export const SPARK_CUA_PRODUCT_HELPER_ENV_KEY = "SPARK_CUA_PRODUCT_HELPER";
export const SPARK_CUA_BROKER_SOCKET_ENV_KEY = "SPARK_CUA_PERMISSION_BROKER_SOCKET";
/** The socket sentinel value when a standalone CLI self-signs a credential group: node_repl runs the broker inside this process when it sees it. */
export const SPARK_CUA_IN_PROCESS_BROKER_SOCKET = "in-process";
// The official command endpoint (agent-side proxy, technical plan 5.8): the address and session token are injected by the agent per session only
// into the Bash/tool child processes, and are not inherited with the agent's global env.
export const SPARK_OFFICIAL_ENDPOINT_ENV_KEY = "SPARK_OFFICIAL_ENDPOINT";
export const SPARK_OFFICIAL_ENDPOINT_TOKEN_ENV_KEY = "SPARK_OFFICIAL_ENDPOINT_TOKEN";
/** Shared node_repl host marker; unlike the broker bearer values it is not a secret. */
export const SPARK_CUA_NODE_REPL_HOST_ENV_KEY = "SPARK_CUA_NODE_REPL_HOST";
// One-knob local-development bundle. Setting SPARK_CUA_DEV_MODE implies the internal feature
// flag (below) plus the local-helper relaxations wired in packages/services (unsigned/
// unauthenticated local helper, dev install variant, "Dev.app" naming). It exists so a developer
// can launch the full local CUA loop with a single env var instead of the historical four-var
// incantation. These switches take effect only in unpackaged local builds; the official desktop/Helper bundle turns them off at compile time and deletes them at the
// main→host boundary, so they cannot be used as a runtime override of a signed release.
export const SPARK_CUA_DEV_MODE_ENV_KEY = "SPARK_CUA_DEV_MODE";

export type SparkRuntimeEnv = "development" | "production" | "test";

type EnvRecord = Record<string, string | undefined>;

export function isCuaDevModeRequested(env: EnvRecord = process.env): boolean {
  const explicit = env[SPARK_CUA_DEV_MODE_ENV_KEY]?.trim().toLowerCase();
  return explicit === "1" || explicit === "true" || explicit === "on";
}

export function isSparkCuaInternalFeatureEnabled(env: EnvRecord = process.env): boolean {
  // CUA is now bundled in the official release by default (plugin staged + Helper enabled), so an explicit env flag is no longer needed.
  // DEV_MODE is still implied (one-click development), and PRODUCT_HELPER=0/off/false can turn it off explicitly.
  if (isCuaDevModeRequested(env)) return true;
  const explicit = env[SPARK_CUA_PRODUCT_HELPER_ENV_KEY]?.trim().toLowerCase();
  if (explicit === "0" || explicit === "false" || explicit === "off") return false;
  return true;
}

const SANITIZED_RUNTIME_ENV_KEYS = [
  "NODE_ENV",
  "ELECTRON_RUN_AS_NODE",
  "NODE_NO_WARNINGS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY_ENV_KEY,
  SPARK_REMOTE_HTTP_PROXY_ENV_KEY,
  SPARK_REMOTE_NO_PROXY_ENV_KEY,
  // The CUA broker socket is connection material meant only for the target zcode-cua MCP server (injected into its env by desktop/CLI
  // when that server is resolved). It must never leak to other MCP servers / Bash / tool child processes through the agent's global env
  // otherwise a malicious MCP in the same agent, or a command triggered by prompt injection, could directly drive
  // the authorized Helper (confused deputy). It is removed here uniformly from all child process envs; the targeted
  // env injection of the zcode-cua server is spread after buildMcpStdioEnv, so it can still get it (see adapters/mcp StdioClientTransport).
  SPARK_CUA_BROKER_SOCKET_ENV_KEY,
  // Legacy bearer token: the current broker is in identity mode (socket + authority, no password, see
  // captureSparkCuaBrokerCredentials), and this process neither produces nor consumes it any more. It is still removed, because an old Helper
  // may be installed on the user's machine, and those versions recognize the bearer token; if this variable leaked to other
  // MCP servers / Bash child processes through the agent's global env, the same confused deputy would hold again. Removing a key that is no longer used costs nothing.
  "SPARK_CUA_PERMISSION_BROKER_TOKEN",
  "SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER",
  "SPARK_CUA_PLUGIN_AUTHORITY",
  // The address and token of the official command endpoint belong to one session and are injected by the agent in a targeted way; values
  // inherited from the parent process (for example a nested agent) are always removed, so one session cannot hold another session's token.
  SPARK_OFFICIAL_ENDPOINT_ENV_KEY,
  SPARK_OFFICIAL_ENDPOINT_TOKEN_ENV_KEY,
  // Agent OTLP Endpoint/Auth/Identity belong only to the CLI telemetry bootstrap and must not keep leaking to
  // Bash, MCP or model-tool child processes. Before sanitize they are captured into a private Map of this process, for the Agent start boundary to read.
  "OTEL_EXPORTER_OTLP_ENDPOINT",
  "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
  "OTEL_EXPORTER_OTLP_HEADERS",
  "OTEL_EXPORTER_OTLP_TRACES_HEADERS",
  "OTEL_EXPORTER_OTLP_METRICS_ENDPOINT",
  "OTEL_EXPORTER_OTLP_METRICS_HEADERS",
  "OTEL_SERVICE_NAME",
  "OTEL_RESOURCE_ATTRIBUTES",
  "OTEL_EXPORTER_OTLP_COMPRESSION",
  "SPARK_MODEL_TELEMETRY_ENABLED",
  "SPARK_TELEMETRY_DEVICE_MID",
  // The historical identity variables are no longer supported, but must still be removed from all child process environments, so an old config does not leak the raw account
  // or a forgeable hash to the Host, Bash and MCP.
  "SPARK_TELEMETRY_USER_ID",
  "SPARK_TELEMETRY_USER_ID_HASH",
  "SPARK_TELEMETRY_USER_SUBJECT_ID",
  "SPARK_TELEMETRY_IDENTITY_STATE",
  "SPARK_TELEMETRY_RUNTIME_SURFACE",
  "SPARK_TELEMETRY_RUNTIME_DISTRIBUTION",
] as const;

const NON_TOOL_PASSTHROUGH_RUNTIME_ENV_KEYS = [
  "NODE_ENV",
  "ELECTRON_RUN_AS_NODE",
  "NODE_NO_WARNINGS",
  // CUA broker credentials must not be restored to Bash/tool child processes through tool-env-passthrough (that would bypass the removal above).
  SPARK_CUA_BROKER_SOCKET_ENV_KEY,
  "SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER",
  "SPARK_CUA_PLUGIN_AUTHORITY",
  SPARK_OFFICIAL_ENDPOINT_ENV_KEY,
  SPARK_OFFICIAL_ENDPOINT_TOKEN_ENV_KEY,
  SPARK_REMOTE_RUNTIME_NETWORK_AUTHORITY_ENV_KEY,
  SPARK_REMOTE_HTTP_PROXY_ENV_KEY,
  SPARK_REMOTE_NO_PROXY_ENV_KEY,
] as const;

const SANITIZED_PACKAGE_MANAGER_ENV_PATTERN =
  /^(npm_config|yarn|pnpm)_(http_proxy|https_proxy|proxy|all_proxy|no_proxy|cafile|ca)$/i;

export function normalizeSparkRuntimeEnv(value: string | undefined): SparkRuntimeEnv | undefined {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "development" || normalized === "production" || normalized === "test") {
    return normalized;
  }
  return undefined;
}

export function resolveSparkRuntimeEnv(
  env: Record<string, string | undefined>,
  fallback: SparkRuntimeEnv = "production",
): SparkRuntimeEnv {
  return normalizeSparkRuntimeEnv(env[SPARK_RUNTIME_ENV_KEY]) ?? fallback;
}

// Exported so services/node.ts can inject the Helper's plugin authority into the agent spawn env
// (mirrors feat; the agent-side plugin host verifies the broker authority via this env var).
export const SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY = "SPARK_CUA_PLUGIN_AUTHORITY";

interface CapturedCuaBrokerCredentials {
  socket: string;
  pluginAuthority: string;
  refreshMarker?: string;
}

let capturedCuaBrokerCredentials: Readonly<CapturedCuaBrokerCredentials> | undefined;
const capturedSparkAgentTelemetryEnv: Record<string, string> = {};

// The CUA broker socket is removed from child process envs by the sanitize above (confused-deputy protection: other
// MCP servers / Bash / tool child processes must not directly drive the authorized Helper). But the CLI entry sanitizes process.env at bootstrap
// before it resolves the `zcode-cua` server in the global ~/.spark/cli/config.json, so at targeted
// injection time the credentials can no longer be read → the global zcode-cua falls back to `--backend auto`, making Python/uvx the TCC principal
// (fail-open, violating "Python/uvx must never become the implicit permission owner"). So before the removal the
// credentials are captured into private storage of this process, exposed only through getCapturedSparkCuaBrokerCredentials() to the targeted
// injection path of the bootstrap, and never written back to any child process env.
function captureSparkCuaBrokerCredentials(env: Record<string, string | undefined>): void {
  const socket = env[SPARK_CUA_BROKER_SOCKET_ENV_KEY]?.trim();
  const pluginAuthority = env[SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]?.trim();
  const refreshMarker = env["SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER"]?.trim();
  // The connection has no password: only when the socket + authority (a config-provenance nonce) appear together do they form a valid credential group;
  // a half group means the upstream injection is incomplete or being rotated.
  if (socket && pluginAuthority) {
    capturedCuaBrokerCredentials = Object.freeze({
      socket,
      pluginAuthority,
      ...(refreshMarker ? { refreshMarker } : {}),
    });
    return;
  }
  if (socket || pluginAuthority) {
    // Finding a half-group credential means the upstream injection is incomplete or being rotated; clear the old snapshot and fail closed, and never reuse the other half.
    capturedCuaBrokerCredentials = undefined;
  }
}

function captureSparkAgentTelemetryEnv(env: Record<string, string | undefined>): void {
  Object.assign(capturedSparkAgentTelemetryEnv, readSparkAgentTelemetryEnv(env));
}

/**
 * Extract only the config used by the Agent telemetry bootstrap. After the generic env sanitizing, the host may
 * pass this set of values to the host/Agent in a targeted way; they must not be merged into the tool env of Bash/MCP.
 */
export function readSparkAgentTelemetryEnv(
  env: Record<string, string | undefined>,
): Record<string, string> {
  const telemetryEnv: Record<string, string> = {};
  for (const key of SANITIZED_RUNTIME_ENV_KEYS) {
    if (!isSparkAgentTelemetryEnvKey(key)) continue;
    const value = env[key]?.trim();
    if (value) telemetryEnv[key] = value;
  }
  return telemetryEnv;
}

export function getCapturedSparkAgentTelemetryEnv(): Record<string, string> {
  return { ...capturedSparkAgentTelemetryEnv };
}

export function mintStandaloneSparkCuaBrokerCredentials(): boolean {
  if (capturedCuaBrokerCredentials) return false;
  capturedCuaBrokerCredentials = Object.freeze({
    socket: SPARK_CUA_IN_PROCESS_BROKER_SOCKET,
    pluginAuthority: globalThis.crypto.randomUUID().replaceAll("-", ""),
  });
  return true;
}

export function getCapturedSparkCuaBrokerCredentials(): {
  socket: string | undefined;
  pluginAuthority: string | undefined;
  refreshMarker?: string;
} {
  return capturedCuaBrokerCredentials
    ? { ...capturedCuaBrokerCredentials }
    : { socket: undefined, pluginAuthority: undefined };
}

// Only for tests to reset the in-process captured state.
export function resetCapturedSparkCuaBrokerCredentialsForTest(): void {
  capturedCuaBrokerCredentials = undefined;
}

export function resetCapturedSparkAgentTelemetryEnvForTest(): void {
  for (const key of Object.keys(capturedSparkAgentTelemetryEnv)) {
    delete capturedSparkAgentTelemetryEnv[key];
  }
}

export function sanitizeSparkRuntimeEnv<T extends Record<string, string | undefined>>(
  env: T,
): Record<string, string> {
  captureSparkCuaBrokerCredentials(env);
  captureSparkAgentTelemetryEnv(env);
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || shouldSanitizeSparkRuntimeEnvKey(key)) {
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function buildSparkToolEnvPassthroughEnv(env: EnvRecord): Record<string, string> {
  const captured = readSparkToolEnvPassthroughEnv(env);

  for (const [key, value] of Object.entries(env)) {
    if (value === undefined || !shouldCaptureSparkToolEnvPassthroughKey(key)) {
      continue;
    }
    captured[key] = value;
  }

  return stringifySparkToolEnvPassthroughEnv(captured);
}

export function readSparkToolEnvPassthroughEnv(env: EnvRecord): Record<string, string> {
  const raw = env[SPARK_TOOL_ENV_PASSTHROUGH_ENV_KEY];
  if (!raw) {
    return {};
  }

  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    const captured: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (
        typeof value === "string" &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) &&
        shouldCaptureSparkToolEnvPassthroughKey(key)
      ) {
        captured[key] = value;
      }
    }
    return captured;
  } catch {
    return {};
  }
}

export function sanitizeSparkRuntimeEnvInPlace(env: Record<string, string | undefined>): void {
  captureSparkCuaBrokerCredentials(env);
  captureSparkAgentTelemetryEnv(env);
  for (const key of Object.keys(env)) {
    if (shouldSanitizeSparkRuntimeEnvKey(key)) {
      delete env[key];
    }
  }
}

function isSparkAgentTelemetryEnvKey(key: string): boolean {
  return (
    key.startsWith("OTEL_") ||
    key.startsWith("SPARK_TELEMETRY_") ||
    key === "SPARK_MODEL_TELEMETRY_ENABLED"
  );
}

export function shouldSanitizeSparkRuntimeEnvKey(key: string): boolean {
  const upperKey = key.toUpperCase();
  return (
    SANITIZED_RUNTIME_ENV_KEYS.some((candidate) => candidate === upperKey) ||
    SANITIZED_PACKAGE_MANAGER_ENV_PATTERN.test(key)
  );
}

export function shouldCaptureSparkToolEnvPassthroughKey(key: string): boolean {
  const upperKey = key.toUpperCase();
  if (isSparkAgentTelemetryEnvKey(upperKey)) {
    return false;
  }
  if (NON_TOOL_PASSTHROUGH_RUNTIME_ENV_KEYS.some((candidate) => candidate === upperKey)) {
    return false;
  }
  return shouldSanitizeSparkRuntimeEnvKey(key);
}

function stringifySparkToolEnvPassthroughEnv(
  captured: Record<string, string>,
): Record<string, string> {
  const entries = Object.entries(captured).sort(([left], [right]) => left.localeCompare(right));
  if (entries.length === 0) {
    return {};
  }
  return {
    [SPARK_TOOL_ENV_PASSTHROUGH_ENV_KEY]: JSON.stringify(Object.fromEntries(entries)),
  };
}
