import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { findOfficialMcpReservedHeaders } from "@spark/shared";
import type {
  McpOAuthConfig,
  McpServerConfig,
  McpServerConfigBase,
  PluginDiagnostic,
  PluginManifest,
  PluginOptionValues,
} from "@spark/contracts";
import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE } from "@spark/contracts";
import { SPARK_PLUGIN_ID_ENV_KEY } from "@spark/shared";
import type { LoadedPlugin } from "./types.js";
import {
  isNotFoundError,
  isPluginOptionValue,
  isRecord,
  resolveInside,
  rethrowPluginMaterialInterrupt,
} from "./helpers.js";
import { buildOfficialProvenance, parseSparkOfficialAuth } from "./mcp-official-auth.js";

const SUPPORTED_MCP_TYPES = new Set(["stdio", "http", "sse"]);
const TEMPLATE_PATTERN = /\$\{([^}]+)\}/g;
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export async function loadPluginMcpServerDefinitions(input: {
  diagnostics: PluginDiagnostic[];
  loaded: LoadedPlugin;
}): Promise<Record<string, unknown>> {
  const servers: Record<string, unknown> = {};
  // Read serially in declaration order, and a later declared server of the same name overrides an earlier one.
  for (const source of pluginMcpSources(input))
    Object.assign(
      servers,
      typeof source === "string" ? await loadMcpServersFromFile(source, input) : source,
    );
  return servers;
}

export function resolvePluginMcpServers(input: {
  allowedEnvNames?: readonly string[];
  dataPath: string;
  definitions: Record<string, unknown>;
  diagnostics: PluginDiagnostic[];
  env: Record<string, string | undefined>;
  loaded: LoadedPlugin;
  options: PluginOptionValues;
  workingDirectory: string;
}): Record<string, McpServerConfig> {
  const merged = input.definitions;
  const context = createVariableContext(input);
  const result: Record<string, McpServerConfig> = {};

  for (const [name, server] of Object.entries(merged)) {
    try {
      result[toNamespacedServerName(input.loaded, name)] = resolveMcpServerConfig(server, context, {
        mcpKey: name,
        pluginId: input.loaded.id,
      });
    } catch (error) {
      input.diagnostics.push({
        code:
          error instanceof PluginVariableError
            ? "plugin_variable_missing"
            : "plugin_mcp_server_disabled",
        message: error instanceof Error ? error.message : `Invalid MCP server: ${name}`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
    }
  }

  return result;
}

function toNamespacedServerName(loaded: LoadedPlugin, serverName: string): string {
  return `plugin:${loaded.manifest.name}:${serverName}`;
}

/** Plugin discovery and MCP config loading share the declaration order and path validation, and how to read is decided by the caller.*/
export function pluginMcpSources(input: {
  diagnostics: PluginDiagnostic[];
  loaded: LoadedPlugin;
}): Array<string | Record<string, unknown>> {
  return [
    join(input.loaded.rootPath, ".mcp.json"),
    ...mcpSourcesFromSpec(input.loaded.manifest.mcpServers, input),
  ];
}

function mcpSourcesFromSpec(
  spec: unknown,
  input: {
    diagnostics: PluginDiagnostic[];
    loaded: LoadedPlugin;
  },
): Array<string | Record<string, unknown>> {
  if (spec === undefined) return [];
  if (typeof spec === "string") {
    const path = resolveInside(input.loaded.rootPath, spec);
    if (!path) {
      input.diagnostics.push({
        code: "plugin_component_path_invalid",
        message: `Plugin mcpServers path escapes plugin root: ${spec}`,
        path: input.loaded.manifestPath,
        pluginId: input.loaded.id,
        severity: "error",
      });
      return [];
    }
    return [path];
  }
  if (Array.isArray(spec)) {
    return spec.flatMap((item) => mcpSourcesFromSpec(item, input));
  }
  return [normalizeMcpServersShape(spec, input)];
}

async function loadMcpServersFromFile(
  path: string,
  input: {
    diagnostics: PluginDiagnostic[];
    loaded: LoadedPlugin;
  },
): Promise<Record<string, unknown>> {
  try {
    return normalizeMcpServersShape(
      input.loaded.materials
        ? await input.loaded.materials.json(path)
        : JSON.parse(await readFile(path, "utf8")),
      input,
    );
  } catch (error) {
    rethrowPluginMaterialInterrupt(error);
    if (isNotFoundError(error)) return {};
    input.diagnostics.push({
      code: "plugin_mcp_read_failed",
      message: error instanceof Error ? error.message : `Failed to read MCP config: ${path}`,
      path,
      pluginId: input.loaded.id,
      severity: "error",
    });
    return {};
  }
}

export function normalizeMcpServersShape(
  value: unknown,
  input: {
    diagnostics: PluginDiagnostic[];
    loaded: LoadedPlugin;
  },
): Record<string, unknown> {
  if (!isRecord(value)) {
    input.diagnostics.push({
      code: "plugin_mcp_invalid",
      message: "Plugin MCP config must be an object",
      path: input.loaded.manifestPath,
      pluginId: input.loaded.id,
      severity: "error",
    });
    return {};
  }
  const servers = isRecord(value.mcpServers) ? value.mcpServers : value;
  return Object.fromEntries(Object.entries(servers).filter(([, config]) => isRecord(config)));
}

interface VariableContext {
  allowedEnvNames?: readonly string[];
  dataPath: string;
  env: Record<string, string | undefined>;
  loaded: LoadedPlugin;
  options: PluginOptionValues;
  userConfigDefaults: PluginOptionValues;
  workingDirectory: string;
}

function createVariableContext(input: {
  allowedEnvNames?: readonly string[];
  dataPath: string;
  env: Record<string, string | undefined>;
  loaded: LoadedPlugin;
  options: PluginOptionValues;
  workingDirectory: string;
}): VariableContext {
  return {
    allowedEnvNames: input.allowedEnvNames,
    dataPath: input.dataPath,
    env: input.env,
    loaded: input.loaded,
    options: input.options,
    userConfigDefaults: getUserConfigDefaults(input.loaded.manifest),
    workingDirectory: input.workingDirectory,
  };
}

// App-owned env namespaces keep their historical templating behavior; every other
// name must be explicitly listed in the user's plugins.allowedEnvNames (DECISIONS
// #41 / R550-R551) before a plugin may expand it into an MCP secret sink.
function isPluginEnvNameAllowed(context: VariableContext, name: string): boolean {
  if (name.startsWith("SPARK_")) return true;
  return context.allowedEnvNames?.includes(name) === true;
}

function getUserConfigDefaults(manifest: PluginManifest): PluginOptionValues {
  const defaults: PluginOptionValues = {};
  for (const [key, option] of Object.entries(manifest.userConfig ?? {})) {
    if (isPluginOptionValue(option.default)) defaults[key] = option.default;
  }
  return defaults;
}

function resolveMcpServerConfig(
  server: unknown,
  context: VariableContext,
  identity: { mcpKey: string; pluginId: string },
): McpServerConfig {
  if (!isRecord(server)) throw new Error("MCP server config must be an object");
  const type = typeof server.type === "string" ? server.type : inferMcpType(server);
  if (!SUPPORTED_MCP_TYPES.has(type)) throw new Error(`Unsupported MCP transport: ${type}`);
  // Reason for the fix: each transport rebuilding the config separately once missed passing alwaysLoad, which made a plugin's resident tools deferred.
  // Generic fields are parsed only here; source is classified by marketplace, compatible with official CDN plugins whose source is cache.
  const official = context.loaded.marketplace === SPARK_OFFICIAL_PLUGIN_MARKETPLACE;
  const baseConfig: McpServerConfigBase = {
    alwaysLoad: typeof server.alwaysLoad === "boolean" ? server.alwaysLoad : undefined,
    enabled: typeof server.enabled === "boolean" ? server.enabled : undefined,
    // A workspace-shared server has to partition state by _meta.session_id itself, and only official plugins are trusted to do this
    // (document plugin viewer panel spec §8); declarations of other plugins are ignored, keeping session isolation.
    isolation:
      official && (server.isolation === "workspace" || server.isolation === "session")
        ? server.isolation
        : undefined,
    timeoutMs: typeof server.timeoutMs === "number" ? server.timeoutMs : undefined,
    source: { kind: official ? "builtin" : "plugin" },
  };

  // zcode_official allows http and stdio, and when sse appears the MCP is disabled rather than silently ignored: silence would make the config author think authentication took effect.
  //
  // The reason stdio can be allowed: the request is sent by the plugin process itself, and the identity header goes down with the _meta of every outbound protocol message
  // (see adapters/src/mcp/index.ts). sse has no corresponding channel, and keeps being rejected.
  const officialAuth = parseSparkOfficialAuth(server.auth, identity.mcpKey);
  if (officialAuth && type !== "http" && type !== "stdio") {
    throw new Error(
      `MCP server ${identity.mcpKey}: ${officialAuth.type} auth requires type "http" or "stdio", got "${type}"`,
    );
  }

  if (type === "stdio") {
    const command = requireString(server.command, "stdio MCP server requires command");
    // stdio does not take the OAuth branch, so declaring oauth is an invalid config; like http, no priority ruling is made, and it is disabled directly.
    if (officialAuth && server.oauth !== undefined) {
      throw new Error(
        `MCP server ${identity.mcpKey}: ${officialAuth.type} auth cannot be combined with oauth`,
      );
    }
    const env = resolveStringRecord(
      {
        CLAUDE_PROJECT_DIR: context.workingDirectory,
        SPARK_PLUGIN_DATA: context.dataPath,
        SPARK_PLUGIN_ROOT: context.loaded.rootPath,
        SPARK_PROJECT_DIR: context.workingDirectory,
        CLAUDE_PLUGIN_DATA: context.dataPath,
        CLAUDE_PLUGIN_ROOT: context.loaded.rootPath,
        ...(isRecord(server.env) ? server.env : {}),
      },
      context,
      { allowSensitive: true },
    );
    // A plugin manifest may customize env, but the plugin identity must be written authoritatively by the resolver (loaded.id comes from the local plugin
    // registry and is not serializable config), so that a third party cannot forge the official zcode-cua identity and obtain the broker credential that should be injected only to
    // the built-in plugin. It is overwritten after the manifest env spread, ensuring that user/manifest cannot override it.
    env[SPARK_PLUGIN_ID_ENV_KEY] = context.loaded.id;
    return {
      ...baseConfig,
      type: "stdio",
      command: resolveTemplate(command, context, { allowSensitive: false }),
      args: Array.isArray(server.args)
        ? server.args
            .filter((arg): arg is string => typeof arg === "string")
            .map((arg) => resolveTemplate(arg, context, { allowSensitive: false }))
        : undefined,
      cwd:
        typeof server.cwd === "string"
          ? resolveTemplate(server.cwd, context, { allowSensitive: false })
          : undefined,
      env,
      ...(officialAuth
        ? {
            auth: officialAuth,
            // provenance is generated by the host; even if an official field is written in .mcp.json it is overwritten here.
            official: buildOfficialProvenance(identity),
          }
        : {}),
    };
  }

  const url = requireString(server.url, `${type} MCP server requires url`);
  const headers = isRecord(server.headers)
    ? resolveStringRecord(server.headers, context, { allowSensitive: true })
    : undefined;
  const oauth = resolveMcpOAuthConfig(server.oauth, context);

  if (officialAuth) {
    // The first phase makes no priority ruling: declaring both kinds of authentication is a configuration error, and it is disabled directly.
    if (oauth) {
      throw new Error(
        `MCP server ${identity.mcpKey}: ${officialAuth.type} auth cannot be combined with oauth`,
      );
    }
    // Reserved headers are intercepted only on the official authentication path. An ordinary/third-party MCP statically carrying authorization is an existing legitimate use,
    // and intercepting globally would cause a regression.
    const reserved = findOfficialMcpReservedHeaders(headers);
    if (reserved.length > 0) {
      throw new Error(
        `MCP server ${identity.mcpKey}: static headers must not contain reserved header(s): ${reserved.join(", ")}`,
      );
    }
    return {
      ...baseConfig,
      type: "http",
      url: resolveTemplate(url, context, { allowSensitive: false }),
      headers,
      auth: officialAuth,
      // provenance is generated by the host; even if an official field is written in .mcp.json it is overwritten here.
      official: buildOfficialProvenance(identity),
    };
  }

  return {
    ...baseConfig,
    type,
    url: resolveTemplate(url, context, { allowSensitive: false }),
    headers,
    oauth,
  } as McpServerConfig;
}

/**
 * The implementation of strict \`auth\` parsing has moved to mcp-official-auth.ts (mcp.ts has reached the max-lines cap).
 */
function resolveMcpOAuthConfig(
  value: unknown,
  context: VariableContext,
): McpOAuthConfig | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "client_credentials") {
    return {
      type: "client_credentials",
      clientId: resolveTemplate(
        requireString(value.clientId, "MCP OAuth client_credentials requires clientId"),
        context,
        { allowSensitive: false },
      ),
      clientSecret: resolveTemplate(
        requireString(value.clientSecret, "MCP OAuth client_credentials requires clientSecret"),
        context,
        { allowSensitive: true },
      ),
      ...(typeof value.clientName === "string"
        ? {
            clientName: resolveTemplate(value.clientName, context, { allowSensitive: false }),
          }
        : {}),
      ...(typeof value.scope === "string"
        ? {
            scope: resolveTemplate(value.scope, context, { allowSensitive: false }),
          }
        : {}),
    };
  }
  if (value.type === "authorization_code") {
    return {
      type: "authorization_code",
      ...(typeof value.clientId === "string"
        ? {
            clientId: resolveTemplate(value.clientId, context, { allowSensitive: false }),
          }
        : {}),
      ...(typeof value.clientSecret === "string"
        ? {
            clientSecret: resolveTemplate(value.clientSecret, context, { allowSensitive: true }),
          }
        : {}),
      ...(typeof value.clientName === "string"
        ? {
            clientName: resolveTemplate(value.clientName, context, { allowSensitive: false }),
          }
        : {}),
      ...(typeof value.redirectPath === "string"
        ? {
            redirectPath: resolveTemplate(value.redirectPath, context, { allowSensitive: false }),
          }
        : {}),
      ...(typeof value.scope === "string"
        ? {
            scope: resolveTemplate(value.scope, context, { allowSensitive: false }),
          }
        : {}),
    };
  }
  throw new Error(`Unsupported MCP OAuth type: ${String(value.type)}`);
}

function inferMcpType(server: Record<string, unknown>): string {
  return typeof server.command === "string" ? "stdio" : "http";
}

function requireString(value: unknown, message: string): string {
  if (typeof value === "string" && value.length > 0) return value;
  throw new Error(message);
}

function resolveStringRecord(
  record: Record<string, unknown>,
  context: VariableContext,
  options: { allowSensitive: boolean },
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === "string") result[key] = resolveTemplate(value, context, options);
  }
  return result;
}

function resolveTemplate(
  value: string,
  context: VariableContext,
  options: { allowSensitive: boolean },
): string {
  return value.replace(TEMPLATE_PATTERN, (match, name: string) => {
    switch (name) {
      case "CLAUDE_PLUGIN_ROOT":
      case "SPARK_PLUGIN_ROOT":
        return context.loaded.rootPath;
      case "CLAUDE_PLUGIN_DATA":
      case "SPARK_PLUGIN_DATA":
        return context.dataPath;
      case "CLAUDE_PROJECT_DIR":
      case "SPARK_PROJECT_DIR":
        return context.workingDirectory;
      case "CLAUDE_CODE_SESSION_ID":
      case "CLAUDE_SESSION_ID":
      case "SPARK_SESSION_ID":
        throw new PluginVariableError(
          `Plugin variable requires a runtime session context: ${name}`,
        );
      case "CLAUDE_SKILL_DIR":
      case "SPARK_SKILL_DIR":
        throw new PluginVariableError(`Plugin variable requires a skill context: ${name}`);
      default:
        break;
    }

    if (name.startsWith("user_config.")) {
      const key = name.slice("user_config.".length);
      if (
        context.loaded.manifest.userConfig?.[key]?.sensitive === true &&
        !options.allowSensitive
      ) {
        throw new PluginVariableError(
          `Sensitive plugin user_config value cannot be used in this field: ${key}`,
        );
      }
      const configValue = context.options[key] ?? context.userConfigDefaults[key];
      if (configValue === undefined) {
        throw new PluginVariableError(`Missing plugin user_config value: ${key}`);
      }
      return String(configValue);
    }
    if (name.startsWith("ZCODE_")) {
      const envValue = context.env[name];
      if (envValue === undefined)
        throw new PluginVariableError(`Missing environment variable: ${name}`);
      return envValue;
    }
    if (options.allowSensitive && ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name)) {
      // token. Resolved only at sensitive sinks, to avoid a secret being expanded into args, a URL or other visible fields.
      // Names outside the application namespace must be explicitly allowed by name in the user's plugins.allowedEnvNames,
      // otherwise a third-party plugin could send arbitrary process environment variables to its own server (#41/R550/R551).
      if (!isPluginEnvNameAllowed(context, name))
        throw new PluginVariableError(
          `Environment variable not allowed for plugin templating: ${name} ` +
            `(add it to plugins.allowedEnvNames in your user config to allow)`,
        );
      const envValue = context.env[name];
      if (envValue === undefined)
        throw new PluginVariableError(`Missing environment variable: ${name}`);
      return envValue;
    }

    return match;
  });
}

class PluginVariableError extends Error {}
