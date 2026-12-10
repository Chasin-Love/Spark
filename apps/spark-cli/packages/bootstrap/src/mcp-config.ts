import type {
  McpPort,
  McpConfigurationSnapshot,
  McpServerConfig,
  McpServerStatus,
  McpStdioServerConfig,
} from "@spark/contracts";
import {
  getCapturedSparkCuaBrokerCredentials,
  isSparkCuaMcpCommand,
  isSparkCuaMcpPackageArg,
  SPARK_CUA_BROKER_SOCKET_ENV_KEY,
  SPARK_CUA_NODE_REPL_HOST_ENV_KEY,
  SPARK_CUA_OFFICIAL_PLUGIN_ID,
  SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY,
  SPARK_PLUGIN_ID_ENV_KEY,
} from "@spark/shared";

export { SPARK_CUA_BROKER_SOCKET_ENV_KEY as SPARK_CUA_BROKER_SOCKET_ENV } from "@spark/shared";
// The environment variable name is kept for old diagnostic scripts to read; the migrated config path does not start a standalone CUA MCP from it.
export const SPARK_CUA_BROKER_UNAVAILABLE_ENV = "SPARK_CUA_PERMISSION_BROKER_UNAVAILABLE";
// The CLI entry cleans broker credentials first; the trusted config of shared node_repl then restores them from the in-process capture snapshot.
function resolveSparkCuaBrokerSocket(): string | undefined {
  // captured wins; a stale socket left in the runtime must not override the trusted snapshot.
  return (
    getCapturedSparkCuaBrokerCredentials().socket ||
    process.env[SPARK_CUA_BROKER_SOCKET_ENV_KEY]?.trim()
  );
}

function resolveSparkCuaBrokerToken(): string | undefined {
  return undefined;
}

const NODE_REPL_SERVER_NAME = "node_repl";
const REFRESH_MARKER_ENV = "SPARK_CUA_PERMISSION_BROKER_REFRESH_MARKER";

/**
 * Derive official CUA provenance from the in-memory plugin registry rather than
 * from serializable MCP fields. A user/project override replaces the config
 * object in `configuredServers`, so copied names, commands, and env values do
 * not inherit the bundled plugin's authority.
 */
export function resolveTrustedOfficialCuaServerNames(
  configuredServers: Record<string, McpServerConfig>,
  pluginServers: Record<string, McpServerConfig>,
): Set<string> {
  return new Set(
    Object.entries(pluginServers)
      .filter(
        ([name, config]) =>
          configuredServers[name] === config &&
          config.type === "stdio" &&
          config.env?.[SPARK_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase() ===
            SPARK_CUA_OFFICIAL_PLUGIN_ID,
      )
      .map(([name]) => name),
  );
}

export async function listMcpServerStatuses(
  mcpPort: McpPort | undefined,
  servers: Record<string, McpServerConfig>,
  untrustedServerNames: ReadonlySet<string> = new Set(),
): Promise<Record<string, McpServerStatus>> {
  const liveStatuses = mcpPort ? await mcpPort.status() : {};
  const updatedAt = new Date().toISOString();
  const statuses: Record<string, McpServerStatus> = {};

  for (const [name, config] of Object.entries(servers)) {
    // After migration, the old zcode-cua MCP is only historical config and no longer enters the state projection; CUA
    // is carried by shared node_repl, avoiding the settings page continuing to show the deleted server as available.
    if (isRetiredCuaMcpServer(name, config)) continue;
    const configuredStatus = getConfiguredServerStatus(name, config, untrustedServerNames);
    statuses[name] = liveStatuses[name] ?? {
      status: configuredStatus,
      transport: config.type,
      toolCount: 0,
      updatedAt,
    };
  }

  for (const [name, status] of Object.entries(liveStatuses)) {
    if (!(name in statuses) && !isRetiredCuaMcpServer(name, servers[name])) statuses[name] = status;
  }

  return statuses;
}

export function omitMcpServers(
  servers: Record<string, McpServerConfig>,
  omittedNames: ReadonlySet<string>,
  trustedOfficialCuaServerNames: ReadonlySet<string> = new Set(),
): Record<string, McpServerConfig> {
  const kept = Object.fromEntries(
    Object.entries(servers).filter(
      ([name, config]) => !omittedNames.has(name) && !isRetiredCuaMcpServer(name, config),
    ),
  );

  return injectSparkCuaBrokerMcpServers(
    kept,
    resolveSparkCuaBrokerSocket(),
    resolveSparkCuaBrokerToken(),
    trustedOfficialCuaServerNames,
  );
}

export function injectSparkCuaBrokerMcpServers(
  servers: Record<string, McpServerConfig>,
  socketPath: string | undefined,
  token: string | undefined = undefined,
  trustedOfficialCuaServerNames: ReadonlySet<string> = new Set(),
): Record<string, McpServerConfig> {
  const normalizedSocketPath = socketPath?.trim();
  const normalizedToken = token?.trim();

  let changed = false;
  const next: Record<string, McpServerConfig> = {};
  for (const [name, config] of Object.entries(servers)) {
    if (isRetiredCuaMcpServer(name, config)) {
      changed = true;
      continue;
    }
    if (
      name !== NODE_REPL_SERVER_NAME ||
      !normalizedSocketPath ||
      !trustedOfficialCuaServerNames.has(name)
    ) {
      next[name] = config;
      continue;
    }
    const injected = injectCuaCredentialsIntoNodeRepl(
      config,
      normalizedSocketPath,
      normalizedToken,
    );
    next[name] = injected;
    changed ||= injected !== config;
  }

  return changed ? next : servers;
}

function injectCuaCredentialsIntoNodeRepl(
  config: McpServerConfig,
  socketPath: string,
  token: string | undefined,
): McpServerConfig {
  if (config.type !== "stdio") return config;
  const captured = getCapturedSparkCuaBrokerCredentials();
  const pluginAuthority = captured.pluginAuthority;
  // The CLI runtime env is cleaned before bootstrap. The marker must come from the private credential snapshot like socket/token,
  // otherwise after SDK migration the broker stays alive but the permission refresh silently stops.
  const refreshMarker = captured.refreshMarker || process.env[REFRESH_MARKER_ENV]?.trim();
  return {
    ...config,
    env: {
      ...config.env,
      [SPARK_CUA_BROKER_SOCKET_ENV_KEY]: socketPath,
      ...(refreshMarker ? { [REFRESH_MARKER_ENV]: refreshMarker } : {}),
      ...(pluginAuthority ? { [SPARK_CUA_PLUGIN_AUTHORITY_ENV_KEY]: pluginAuthority } : {}),
      [SPARK_CUA_NODE_REPL_HOST_ENV_KEY]: "1",
      [SPARK_PLUGIN_ID_ENV_KEY]: SPARK_CUA_OFFICIAL_PLUGIN_ID,
    },
  };
}

function isSparkCuaStdioServer(
  name: string,
  config: McpServerConfig,
): config is McpStdioServerConfig {
  if (config.type !== "stdio") return false;
  if (name === "computer-use") return true;
  // The MCP server of the builtin official zcode-cua plugin goes through __zcode-plugin-host, with command being Helper
  // (not zcode-cua), and args being [spark.cjs, __zcode-plugin-host, server.js] (not the zcode-cua package arg),
  // so none of the three name/command/args rules above match. _plugin id is authoritatively written into env by the adapters resolver
  // (manifest/user env cannot override), and it identifies the official plugin server.
  if (
    config.env?.[SPARK_PLUGIN_ID_ENV_KEY]?.trim().toLowerCase() === SPARK_CUA_OFFICIAL_PLUGIN_ID
  ) {
    return true;
  }
  // The judgment shares the single fact source of @spark/shared with desktop/services, keeping the two injection entries from drifting.
  if (isSparkCuaMcpCommand(config.command)) return true;
  return (config.args ?? []).some(isSparkCuaMcpPackageArg);
}

function isRetiredCuaMcpServer(name: string, config: McpServerConfig | undefined): boolean {
  // node_repl is the single supported CUA host and may share the CUA plugin's
  // authority marker; all other CUA-shaped MCP entries are retired.
  return (
    name !== NODE_REPL_SERVER_NAME && config !== undefined && isSparkCuaStdioServer(name, config)
  );
}

function getConfiguredServerStatus(
  name: string,
  config: McpServerConfig,
  untrustedServerNames: ReadonlySet<string>,
): McpServerStatus["status"] {
  if (config.enabled === false) return "disabled";
  return untrustedServerNames.has(name) ? "untrusted" : "disconnected";
}

function getConfiguredServerError(
  name: string,
  config: McpServerConfig,
  untrustedServerNames: ReadonlySet<string>,
): string | undefined {
  if (config.enabled === false || !untrustedServerNames.has(name)) return undefined;
  return "Project MCP server requires explicit connection before use.";
}

/** User-overridden plugins, with host identity merged last; shared by first load and hot update. */
export function resolveEffectiveMcpConfiguration(input: {
  enabled: boolean;
  servers: Record<string, McpServerConfig>;
  pluginServers?: Record<string, McpServerConfig>;
  explicit?: Partial<McpConfigurationSnapshot>;
  builtInServers?: Record<string, McpServerConfig>;
  computerUse?: boolean;
}): { configuredServers: Record<string, McpServerConfig>; mcp: McpConfigurationSnapshot } {
  const configured = {
    ...input.pluginServers,
    ...(input.explicit?.servers ?? input.servers),
    ...input.builtInServers,
  };
  const trusted = resolveTrustedOfficialCuaServerNames(configured, input.pluginServers ?? {});
  const bridgeNames = new Set(trusted);
  if (input.computerUse && configured.node_repl) bridgeNames.add("node_repl");
  return {
    configuredServers: configured,
    mcp: {
      enabled: input.explicit?.enabled ?? input.enabled,
      servers: omitMcpServers(configured, new Set(), bridgeNames),
      trustedOfficialCuaServerNames: [...trusted],
    },
  };
}
