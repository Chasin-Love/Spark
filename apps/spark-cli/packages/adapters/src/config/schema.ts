/* eslint-disable max-lines -- the zcode-cli config schema needs file parsing and provider inheritance maintained in one place, and splitting them apart would make the config semantics harder to align.*/
import { z } from "zod";
import type { RuntimeConfigPatch } from "@spark/contracts";
import { RETIRED_STORE_PLUGIN_IDS } from "@spark/shared";

const stringRecordSchema = z.record(z.string(), z.string());
const unknownRecordSchema = z.record(z.string(), z.unknown());
const positiveNumberSchema = z.number().finite().positive();
const positiveIntegerSchema = z.number().int().positive();
const modelStreamSchema = z.object({
  idleTimeoutMs: positiveNumberSchema.optional(),
});

const permissionSchema = z.object({
  mode: z.enum(["plan", "build", "edit", "yolo", "guarded", "auto"]).optional(),
  allowedTools: z.array(z.string()).optional(),
  disallowedTools: z.array(z.string()).optional(),
  autoApproveHighRisk: z.boolean().optional(),
  allowMediumRiskInAuto: z.boolean().optional(),
});

const storageSchema = z.object({
  dir: z.string().min(1).optional(),
  sessionDbPath: z.string().min(1).optional(),
});

const networkSchema = z.object({
  httpProxy: z.string().min(1).optional(),
  noProxy: z.string().min(1).optional(),
  caCertFile: z.string().min(1).optional(),
  timeout: positiveNumberSchema.optional(),
});

const featuresSchema = z.object({
  compact: z.boolean().optional(),
  rewind: z.boolean().optional(),
  subagent: z.boolean().optional(),
  memory: z.boolean().optional(),
  skill: z.boolean().optional(),
  mcp: z.boolean().optional(),
});

const memorySchema = z.object({
  use: z.boolean().optional(),
});

const mcpServerBaseSchema = {
  alwaysLoad: z.boolean().optional(),
  // The Host DTO and the connection pool already have isolation; file parsing must not drop a whole already-supported declaration.
  isolation: z.enum(["session", "workspace"]).optional(),
  // The settings page and the MCP adapter already support protocol selection; if the config entry misses this field the whole server would be dropped by strict validation.
  protocolVersion: z.enum(["auto", "legacy", "2026-07-28"]).optional(),
  enabled: z.boolean().optional(),
  timeoutMs: positiveNumberSchema.optional(),
};

const mcpOAuthSchema = z.union([
  z
    .object({
      type: z.literal("client_credentials"),
      clientId: z.string().min(1),
      clientSecret: z.string().min(1),
      clientName: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("authorization_code"),
      clientId: z.string().min(1).optional(),
      clientSecret: z.string().min(1).optional(),
      clientName: z.string().min(1).optional(),
      redirectPath: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .strict(),
]);

const mcpStdioServerSchema = z
  .object({
    ...mcpServerBaseSchema,
    type: z.literal("stdio"),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1).optional(),
    env: stringRecordSchema.optional(),
  })
  .strict();

const mcpHttpServerSchema = z
  .object({
    ...mcpServerBaseSchema,
    type: z.literal("http"),
    url: z.string().min(1),
    headers: stringRecordSchema.optional(),
    oauth: mcpOAuthSchema.optional(),
  })
  .strict();

const mcpSseServerSchema = z
  .object({
    ...mcpServerBaseSchema,
    type: z.literal("sse"),
    url: z.string().min(1),
    headers: stringRecordSchema.optional(),
    oauth: mcpOAuthSchema.optional(),
  })
  .strict();

const mcpServerSchema = z.preprocess(
  normalizeMcpServerConfigInput,
  z.discriminatedUnion("type", [mcpStdioServerSchema, mcpHttpServerSchema, mcpSseServerSchema]),
);

const mcpSchema = z.object({
  servers: z.record(z.string(), mcpServerSchema).optional(),
});

const pluginOptionValueSchema = z.union([z.string(), z.number(), z.boolean()]);

const pluginMarketplaceSourceSchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("url"),
      url: z.string().min(1),
      headers: stringRecordSchema.optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal("github"),
      repo: z.string().min(1),
      ref: z.string().min(1).optional(),
      path: z.string().min(1).optional(),
      sparsePaths: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal("git"),
      url: z.string().min(1),
      ref: z.string().min(1).optional(),
      path: z.string().min(1).optional(),
      sparsePaths: z.array(z.string().min(1)).optional(),
    })
    .strict(),
  z
    .object({
      source: z.literal("npm"),
      package: z.string().min(1),
    })
    .strict(),
  z
    .object({
      source: z.literal("file"),
      path: z.string().min(1),
    })
    .strict(),
  z
    .object({
      source: z.literal("directory"),
      path: z.string().min(1),
    })
    .strict(),
]);

const pluginsSchema = z.object({
  enabled: z.boolean().optional(),
  // The names of environment variables that plugins are allowed to expand in sensitive slots such as MCP env/headers (exact match).
  // The application's own namespaces ZCODE_*/SPARK_* are always allowed; any other name not here fails to parse,
  // to prevent a third-party plugin's .mcp.json from sending arbitrary process environment variables to its own server (#41/R550/R551).
  allowedEnvNames: z.array(z.string().min(1)).optional(),
  dirs: z.array(z.string().min(1)).optional(),
  enabledPlugins: z.record(z.string(), z.boolean()).optional(),
  extraKnownMarketplaces: z
    .record(z.string().min(1), z.object({ source: pluginMarketplaceSourceSchema }).strict())
    .optional(),
  options: z.record(z.string(), z.record(z.string(), pluginOptionValueSchema)).optional(),
  suppressedBuiltins: z.array(z.string().min(1)).optional(),
});

export const LEGACY_CUA_PLUGIN_ID = "zcode-cua@zcode-plugins-official";
// LEGACY COMPAT: canonical CUA id under the previous official marketplace id.
export const LEGACY_MARKETPLACE_CUA_PLUGIN_ID = "computer-use@zcode-plugins-official";
export const CANONICAL_CUA_PLUGIN_ID = "computer-use@spark-plugins-official";
export const LEGACY_OFFICIAL_MARKETPLACE_SUFFIX = "@zcode-plugins-official";
export const OFFICIAL_MARKETPLACE_SUFFIX = "@spark-plugins-official";

export function canonicalizePluginId(pluginId: string): string {
  let id = pluginId;
  // LEGACY COMPAT: plugins from the previous official marketplace id map to the new id space.
  if (id.endsWith(LEGACY_OFFICIAL_MARKETPLACE_SUFFIX)) {
    id = `${id.slice(0, -LEGACY_OFFICIAL_MARKETPLACE_SUFFIX.length)}${OFFICIAL_MARKETPLACE_SUFFIX}`;
  }
  if (id === LEGACY_CUA_PLUGIN_ID || id === LEGACY_MARKETPLACE_CUA_PLUGIN_ID) {
    return CANONICAL_CUA_PLUGIN_ID;
  }
  return id;
}

export function pluginIdAliases(pluginId: string): readonly string[] {
  const canonical = canonicalizePluginId(pluginId);
  if (canonical.endsWith(OFFICIAL_MARKETPLACE_SUFFIX)) {
    const legacyMarketplaceId = `${canonical.slice(0, -OFFICIAL_MARKETPLACE_SUFFIX.length)}${LEGACY_OFFICIAL_MARKETPLACE_SUFFIX}`;
    // LEGACY COMPAT: persisted settings may carry any earlier form of the id.
    if (canonical === CANONICAL_CUA_PLUGIN_ID) {
      return [canonical, legacyMarketplaceId, LEGACY_CUA_PLUGIN_ID];
    }
    return [canonical, legacyMarketplaceId];
  }
  return [canonical];
}

const skillToggleSchema = z.object({
  enable: z.boolean().optional(),
});

// skill / command availability override: the key is the absolute path of the corresponding .md, and enable:false means disabled
const skillCommandOverrideSchema = z
  .object({
    enable: z.boolean().optional(),
  })
  .passthrough();
const skillCommandOverridesSchema = z.record(z.string(), skillCommandOverrideSchema);
const skillsSchema = z
  .object({
    enabled: z.boolean().optional(),
    includeInstructions: z.boolean().optional(),
    metadataBudget: positiveNumberSchema.optional(),
    roots: z.array(z.string()).optional(),
  })
  .catchall(skillToggleSchema);

const loggingSchema = z.object({
  level: z.enum(["debug", "info", "warn", "error"]).optional(),
  format: z.enum(["text", "json"]).optional(),
});

const uiSchema = z.object({
  locale: z.enum(["auto", "en-US", "zh-CN"]).optional(),
  theme: z.enum(["auto", "dark", "light"]).optional(),
});

const toolConcurrencySchema = z.object({
  maxConcurrency: positiveNumberSchema.optional(),
});

const modelAnomalyGuardSchema = z.object({
  toolCallWarningThreshold: positiveIntegerSchema.optional(),
  repeatedToolCallWarningThreshold: positiveIntegerSchema.optional(),
  maxBudgetWarningsPerTurn: z.number().int().nonnegative().optional(),
});

// Hooks schema：
// The ideal state is a re-export of shared/workspace-hook-config, but the two pnpm workspaces resolve to physically
// different zod instances (adapters 4.4.3 / shared 4.3.6): embedding the shared schema in this package's composite schema
// would make the dts reference foreign zod internal types (TS2742), and both typeof/ZodType annotations would fall into a type cycle.
// So this copy is kept as it is (constructed with this package's zod), and its validation semantics are kept equivalent to shared;
// the runtime validation semantics are still subject to shared (the discovery/trust assembly entries all go through the shared schema;
// this schema is responsible only for config-file loading diagnostics). If the zod instances are unified in the future, this copy should be deleted and changed to a re-export.
export const hookProcessSchema = z
  .object({
    type: z.literal("process"),
    command: z.string().min(1),
    enabled: z.boolean().optional(),
    args: z.array(z.string()).optional(),
    timeoutMs: positiveNumberSchema.optional(),
    statusMessage: z.string().min(1).optional(),
    onError: z.enum(["allow", "deny"]).optional(),
  })

  .passthrough();

export const hookCommandSchema = z
  .object({
    type: z.literal("command"),
    command: z.string().min(1),
    enabled: z.boolean().optional(),
    async: z.boolean().optional(),
    shell: z.union([z.literal(true), z.string().min(1)]).optional(),
    timeout: positiveNumberSchema.optional(),
    timeoutMs: positiveNumberSchema.optional(),
    statusMessage: z.string().min(1).optional(),
    onError: z.enum(["allow", "deny"]).optional(),
  })
  .passthrough();

export const hookMatcherSchema = z
  .object({
    // Old configs use an empty string for no filter; rejecting an empty string would invalidate the whole user config.
    matcher: z
      .string()
      .transform((matcher) => matcher || undefined)
      .optional(),
    hooks: z.array(z.discriminatedUnion("type", [hookProcessSchema, hookCommandSchema])).min(1),
  })
  .strict();

export const hooksSchema = z
  .object({
    enabled: z.boolean().optional(),
    timeoutMs: positiveNumberSchema.optional(),
    maxOutputBytes: positiveNumberSchema.optional(),
    events: z
      .object({
        SessionStart: z.array(hookMatcherSchema).optional(),
        UserPromptSubmit: z.array(hookMatcherSchema).optional(),
        PreToolUse: z.array(hookMatcherSchema).optional(),
        PermissionRequest: z.array(hookMatcherSchema).optional(),
        PostToolUse: z.array(hookMatcherSchema).optional(),
        PostToolUseFailure: z.array(hookMatcherSchema).optional(),
        Stop: z.array(hookMatcherSchema).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const SparkConfigFileSchema = z
  .object({
    $schema: z.string().optional(),
    modelStream: modelStreamSchema.optional(),
    permission: permissionSchema.optional(),
    storage: storageSchema.optional(),
    network: networkSchema.optional(),
    features: featuresSchema.optional(),
    memory: memorySchema.optional(),
    mcp: mcpSchema.optional(),
    plugins: pluginsSchema.optional(),
    skills: skillsSchema.optional(),
    skill: skillCommandOverridesSchema.optional(),
    command: skillCommandOverridesSchema.optional(),
    logging: loggingSchema.optional(),
    ui: uiSchema.optional(),
    toolConcurrency: toolConcurrencySchema.optional(),
    modelAnomalyGuard: modelAnomalyGuardSchema.optional(),
    hooks: hooksSchema.optional(),
  })
  .passthrough();

// Projects used to reuse the user config schema, and could rewrite the proxy, CA and the plugin storage root directory. Only extension declarations are opened up,
// and runtime parameters are stripped before validation, to prevent newly added user fields from automatically opening to projects, and also to keep an invalid disable field from dragging down MCP/Hook.
const projectConfigFileSchema = SparkConfigFileSchema.pick({
  mcp: true,
  hooks: true,
  skill: true,
  command: true,
})
  .extend({
    // Plugin options can expand into interpreters, commands and environment variables; an installed plugin cannot establish trust for repository input.
    // Project-level explicit settings are provided by the user's private storage, and repository options do not even take part in validation, so that a bad value does not drag down other declarations.
    plugins: pluginsSchema
      .pick({ enabledPlugins: true })
      .extend({
        // Project plugins.dirs is only a candidate pending trust and does not enter the executable config (normalizeProjectConfig strips it again);
        // an illegal value is treated as the default, and must not drag down other declarations of the same file.
        dirs: z
          .preprocess(
            (value) =>
              Array.isArray(value)
                ? value.filter((item) => typeof item === "string" && item.trim().length > 0)
                : undefined,
            z.array(z.string()).optional(),
          )
          .optional(),
      })
      .optional(),
    skills: z
      .preprocess(
        (value) =>
          isPlainRecord(value)
            ? Object.fromEntries(
                Object.entries(value).filter(([path]) => isAbsoluteConfigPath(path)),
              )
            : value,
        z.record(z.string(), skillToggleSchema),
      )
      .optional(),
  })
  .strip();

export type SparkConfigFile = z.infer<typeof SparkConfigFileSchema>;

type SkillCommandOverrideMap = Record<string, { enable?: boolean }>;

export type ConfigDiagnosticSeverity = "warning" | "error";
export type ConfigDiagnosticCode =
  | "config_file_invalid"
  | "config_mcp_server_invalid"
  | "config_project_hooks_pending_trust";

export interface ConfigDiagnostic {
  code: ConfigDiagnosticCode;
  filePath?: string;
  message: string;
  path?: string;
  severity: ConfigDiagnosticSeverity;
}

export interface ParseConfigFileResult {
  config: RuntimeConfigPatch;
  diagnostics: ConfigDiagnostic[];
}

function normalizeMcpServerConfigInput(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return value;
  }

  const server = { ...(value as Record<string, unknown>) };
  if (!("env" in server) && "environment" in server) {
    // Old configs and some external imports use environment; the runtime consumes only env.
    // Normalized at the parse entry, to avoid one legacy MCP server dragging down the whole config.
    server.env = server.environment;
  }
  delete server.environment;

  if (typeof server.enable === "boolean" || typeof server.enabled === "boolean") {
    // A historical fallback: the desktop app wrote the disabled state as enable early on, while the contract field has always been enabled.
    // The desktop app and mcp-sync now write only enabled, and migrate the existing enable in place and persist it when loading config;
    // the CLI parses read-only and cannot write to disk, so here only the window of "the user ran the CLI first and has not yet opened the desktop app" is covered.
    // On a conflict "disabled" wins: when the desktop app writes enable:false it does not clean up an enabled:true left over from an external import,
    // and taking the value by enabled would bring back a server the user turned off (disabled but still being called).
    // After the migration of existing configs is complete, this block together with the delete below can be removed as a whole.
    server.enabled = server.enable === false ? false : (server.enabled ?? true);
  }
  delete server.enable;

  // External MCP configs may carry provider-specific timeout fields. Spark does not migrate
  // those values, but the strict runtime schema should still accept old imported entries.
  delete server.timeout;
  delete server.startup_timeout_sec;

  if (server.type === "remote") {
    // External Agent configs often mark an HTTP MCP as remote; the Spark runtime protocol type is http.
    server.type = "http";
  } else if (typeof server.type !== "string") {
    // The app management layer treats the command form as stdio by default; the CLI also needs the same inference,
    // otherwise a historical app config missing type would block model config loading.
    if (typeof server.command === "string" && server.command.trim().length > 0) {
      server.type = "stdio";
    } else if (typeof server.url === "string" && server.url.trim().length > 0) {
      server.type = "http";
    }
  }

  if (
    (server.type === "http" || server.type === "sse") &&
    server.headers === undefined &&
    server.http_headers !== undefined
  ) {
    // Compatible with the historical BigModel MCP config: the old field name is http_headers, and the agent runtime consumes only headers.
    server.headers = server.http_headers;
  }
  delete server.http_headers;

  return server;
}

export function parseConfigFileToRuntimePatchWithDiagnostics(
  value: unknown,
  scope: "user" | "project" = "user",
): ParseConfigFileResult {
  const diagnostics: ConfigDiagnostic[] = [];
  const normalized = normalizeConfigFileInput(value, diagnostics);
  const parsed = (scope === "project" ? projectConfigFileSchema : SparkConfigFileSchema).parse(
    normalized,
  );
  return {
    config: parsedConfigFileToRuntimePatch(parsed),
    diagnostics,
  };
}

function parsedConfigFileToRuntimePatch(parsed: SparkConfigFile): RuntimeConfigPatch {
  const config: RuntimeConfigPatch = {};
  if (parsed.modelStream) config.modelStream = parsed.modelStream;

  if (parsed.permission) config.permission = parsed.permission;
  if (parsed.storage) config.storage = parsed.storage;
  if (parsed.network) config.network = parsed.network;
  if (parsed.features) config.features = parsed.features;
  if (parsed.memory) config.memory = parsed.memory;
  if (parsed.mcp) config.mcp = parsed.mcp;
  if (parsed.plugins) config.plugins = normalizePluginConfig(parsed.plugins);
  const skillsConfig = parseSkillsRuntimeConfig(parsed.skills);
  if (skillsConfig) config.skills = skillsConfig;
  const skillOverrides = mergeSkillCommandOverrides(
    parsed.skill,
    parseSkillOverridesFromPluralSkills(parsed.skills),
  );
  if (skillOverrides) config.skillOverrides = skillOverrides;
  if (parsed.command) config.commandOverrides = parsed.command;
  if (parsed.logging) config.logging = parsed.logging;
  if (parsed.ui) config.ui = parsed.ui;
  if (parsed.toolConcurrency) config.toolConcurrency = parsed.toolConcurrency;
  if (parsed.modelAnomalyGuard) config.modelAnomalyGuard = parsed.modelAnomalyGuard;
  if (parsed.hooks) config.hooks = parsed.hooks;

  return config;
}

function normalizePluginConfig(
  plugins: SparkConfigFile["plugins"],
): NonNullable<RuntimeConfigPatch["plugins"]> {
  if (!plugins) return {};
  const enabledPlugins = plugins.enabledPlugins ? { ...plugins.enabledPlugins } : undefined;
  if (enabledPlugins?.[LEGACY_CUA_PLUGIN_ID] !== undefined) {
    if (enabledPlugins[CANONICAL_CUA_PLUGIN_ID] === undefined) {
      enabledPlugins[CANONICAL_CUA_PLUGIN_ID] = enabledPlugins[LEGACY_CUA_PLUGIN_ID];
    }
    delete enabledPlugins[LEGACY_CUA_PLUGIN_ID];
  }
  const suppressedBuiltins = plugins.suppressedBuiltins
    ? plugins.suppressedBuiltins.reduce<string[]>((ids, id) => {
        const canonicalId = id === LEGACY_CUA_PLUGIN_ID ? CANONICAL_CUA_PLUGIN_ID : id;
        if (canonicalId === CANONICAL_CUA_PLUGIN_ID && ids.includes(CANONICAL_CUA_PLUGIN_ID)) {
          return ids;
        }
        ids.push(canonicalId);
        return ids;
      }, [])
    : undefined;
  const options = plugins.options ? { ...plugins.options } : undefined;
  if (options?.[LEGACY_CUA_PLUGIN_ID] !== undefined) {
    if (options[CANONICAL_CUA_PLUGIN_ID] === undefined) {
      options[CANONICAL_CUA_PLUGIN_ID] = options[LEGACY_CUA_PLUGIN_ID];
    }
    delete options[LEGACY_CUA_PLUGIN_ID];
  }
  // A retired plugin (such as zcode-site) has been removed from the product, but old installs enabled it by default and wrote explicit records into the user config;
  // leaving them would make the removed plugin continue to show as on. These three records are cleared at load time.
  if (enabledPlugins) {
    for (const retiredId of RETIRED_STORE_PLUGIN_IDS) delete enabledPlugins[retiredId];
  }
  const suppressedWithoutRetired = suppressedBuiltins?.filter(
    (id) => !RETIRED_STORE_PLUGIN_IDS.has(id),
  );
  if (options) {
    for (const retiredId of RETIRED_STORE_PLUGIN_IDS) delete options[retiredId];
  }
  return {
    ...plugins,
    ...(enabledPlugins ? { enabledPlugins } : {}),
    ...(suppressedWithoutRetired ? { suppressedBuiltins: suppressedWithoutRetired } : {}),
    ...(options ? { options } : {}),
  };
}

function normalizeConfigFileInput(value: unknown, diagnostics: ConfigDiagnostic[]): unknown {
  if (!isPlainRecord(value)) return value;

  const root = { ...value };
  const mcp = root.mcp;
  if (!isPlainRecord(mcp)) return root;

  const servers = mcp.servers;
  if (servers === undefined) return root;

  if (!isPlainRecord(servers)) {
    diagnostics.push({
      code: "config_mcp_server_invalid",
      message: "mcp.servers must be a JSON object; ignoring all MCP servers.",
      path: "mcp.servers",
      severity: "warning",
    });
    root.mcp = {
      ...mcp,
      servers: {},
    };
    return root;
  }

  const parsedServers: Record<string, unknown> = {};
  for (const [name, server] of Object.entries(servers)) {
    const parsed = mcpServerSchema.safeParse(server);
    if (parsed.success) {
      parsedServers[name] = parsed.data;
      continue;
    }

    // An MCP server is an optional tool config, and the error of a single server should not cause loss of configs such as provider/plugin.
    diagnostics.push({
      code: "config_mcp_server_invalid",
      message: formatMcpServerError(parsed.error),
      path: `mcp.servers.${name}`,
      severity: "warning",
    });
  }

  root.mcp = {
    ...mcp,
    servers: parsedServers,
  };
  return root;
}

function formatMcpServerError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "<server>";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseSkillsRuntimeConfig(
  skills: SparkConfigFile["skills"],
): RuntimeConfigPatch["skills"] | undefined {
  if (!skills) return undefined;
  const next: NonNullable<RuntimeConfigPatch["skills"]> = {};
  if (skills.enabled !== undefined) next.enabled = skills.enabled;
  if (skills.includeInstructions !== undefined) {
    next.includeInstructions = skills.includeInstructions;
  }
  if (skills.metadataBudget !== undefined) next.metadataBudget = skills.metadataBudget;
  if (skills.roots !== undefined) next.roots = skills.roots;
  return Object.keys(next).length > 0 ? next : undefined;
}

function parseSkillOverridesFromPluralSkills(
  skills: SparkConfigFile["skills"],
): SkillCommandOverrideMap | undefined {
  if (!skills) return undefined;
  const overrides: SkillCommandOverrideMap = {};
  for (const [path, value] of Object.entries(skills)) {
    if (!isAbsoluteConfigPath(path) || !isSkillCommandOverrideValue(value)) {
      continue;
    }
    // The settings page currently writes the switch of a single skill to skills[the absolute path of SKILL.md].
    // The agent runtime consumes only skillOverrides, so the mapping is done uniformly at the config parsing stage, to avoid the UI state and what the agent actually loads diverging.
    overrides[path] = { enable: value.enable };
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

function mergeSkillCommandOverrides(
  ...overridesList: Array<SkillCommandOverrideMap | undefined>
): SkillCommandOverrideMap | undefined {
  const merged: SkillCommandOverrideMap = {};
  for (const overrides of overridesList) {
    if (!overrides) continue;
    Object.assign(merged, overrides);
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function isSkillCommandOverrideValue(value: unknown): value is { enable?: boolean } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    ("enable" in value ? typeof (value as { enable?: unknown }).enable === "boolean" : true)
  );
}

function isAbsoluteConfigPath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path);
}
