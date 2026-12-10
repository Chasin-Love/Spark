// Sensitive plugin options and all project options: on read, the user private file is stacked per config layer; maintained on save, reset and uninstall.
// Spec: docs/design/v2/plugin-compat.md, Sensitive Option Storage.
// File I/O, schema and reading are merged in adapters; here only save policy and config source projection.
import {
  resolvePluginSecretOverrides,
  readPluginOptionsFromFileConfig,
  readPluginSecretsFile,
  removePluginSecrets,
  setPluginSecrets,
  updatePluginOptionsInFileConfig,
  updatePluginSecretsFile,
  type ConfigResult,
  type PluginSecretValue,
  type PluginSecretsFile,
  type PluginSecretsScope,
} from "@spark/adapters/config";
import type { Logger, PluginDiagnostic, PluginMetadata } from "@spark/contracts";

const PLUGIN_SECRETS_UNREADABLE_CODE = "plugin_secrets_unreadable";
const PLUGIN_SECRETS_UNREADABLE_MESSAGE =
  "Plugin private options file is unreadable; stored plugin options are ignored until they are saved again";

type PluginOptionValues = Record<string, PluginSecretValue>;

export { resolvePluginSecretsPath } from "@spark/adapters/config";

/** Reads the private file and stacks it onto the config view. Treated as empty when unreadable, returning a diagnostic without values. */
export async function withPluginSecrets(
  configResult: ConfigResult,
  secretsPath: string,
  logger?: Pick<Logger, "warn">,
): Promise<{ configResult: ConfigResult; diagnostics: PluginDiagnostic[] }> {
  const read = await readPluginSecretsFile(secretsPath);
  if (read.status === "ok") {
    return { configResult: applyPluginSecrets(configResult, read.file), diagnostics: [] };
  }
  logger?.warn("Plugin secrets file is unreadable", {
    event: "plugins.secrets.unreadable",
    module: "bootstrap.plugins",
    path: secretsPath,
    reason: read.reason,
  });
  return {
    configResult: applyPluginSecrets(configResult, read.file),
    diagnostics: [
      {
        code: PLUGIN_SECRETS_UNREADABLE_CODE,
        message: PLUGIN_SECRETS_UNREADABLE_MESSAGE,
        path: secretsPath,
        severity: "error",
      },
    ],
  };
}

/**
 * Stacked by layer: the user private file wins over old user config values; workspace only reads private values; priority between scopes is unchanged
 * (user < project config files in discovery order, the innermost workspace highest).
 *
 * Only recomputes keys present in the private file; other keys keep the merge result; recomputation only reads raw layers, so stacking the same view twice
 * gives an unchanged result.
 */
export function applyPluginSecrets(
  configResult: ConfigResult,
  file: PluginSecretsFile,
): ConfigResult {
  const overrides = resolvePluginSecretOverrides(
    configResult.sources.plugins.optionLayers ?? [],
    file,
  );
  if (overrides.length === 0) return configResult;
  const options = { ...configResult.config.plugins.options };
  const optionSources = { ...configResult.sources.plugins.options };
  for (const { pluginId, key, value, scope } of overrides) {
    options[pluginId] = { ...options[pluginId], [key]: value };
    optionSources[pluginId] = { ...optionSources[pluginId], [key]: scope };
  }
  return {
    ...configResult,
    config: {
      ...configResult.config,
      plugins: { ...configResult.config.plugins, options },
    },
    sources: {
      ...configResult.sources,
      plugins: { ...configResult.sources.plugins, options: optionSources },
    },
  };
}

export interface SavePluginOptionsInput {
  clearOptionKeys: readonly string[];
  configPath: string;
  options: PluginOptionValues;
  plugin: Pick<PluginMetadata, "id" | "userConfig">;
  scope: PluginSecretsScope;
  secretsPath: string;
}

/**
 * Writes of configure: all workspace options and user sensitive keys go into the private file, user normal keys into config.json.
 *
 * - Migration: only old plaintext sensitive keys of user config.json migrate away, including keys this request does not carry.
 *   The UI does not return sensitive values, so a save request with only normal keys carries none of the stored secrets; migrating only request keys would leave old plaintext
 *   in the file forever.
 * - Write the private file first, then change config.json: when the second step fails, both places have the value, and reads take the private file, so no value is lost.
 * - When writing a user normal key, delete the same-named key in the private file: after the manifest changes a sensitive key back to normal, the old private value must not shadow the new one.
 */
export async function savePluginOptions(input: SavePluginOptionsInput): Promise<void> {
  const workspace = input.scope.kind === "workspace";
  const sensitiveKeys = collectSensitiveKeys(input.plugin);
  const clear = new Set(input.clearOptionKeys);
  const secretValues: PluginOptionValues = {};
  const legacy =
    workspace || sensitiveKeys.size > 0
      ? await readPluginOptionsFromFileConfig(input.configPath, input.plugin.id)
      : {};
  // Old values in the repo may control the interpreter or request addresses; saving other keys must not incidentally migrate these values into trusted private storage.
  if (!workspace) {
    for (const [key, value] of Object.entries(legacy)) {
      if (sensitiveKeys.has(key) && !clear.has(key)) secretValues[key] = value;
    }
  }
  const plainValues: PluginOptionValues = {};
  for (const [key, value] of Object.entries(input.options)) {
    if (workspace || sensitiveKeys.has(key)) secretValues[key] = value;
    else plainValues[key] = value;
  }

  const secretClearKeys = unique([...input.clearOptionKeys, ...Object.keys(plainValues)]);
  if (Object.keys(secretValues).length > 0 || secretClearKeys.length > 0) {
    await updatePluginSecretsFile(input.secretsPath, (file) =>
      setPluginSecrets(file, input.scope, input.plugin.id, secretValues, secretClearKeys),
    );
  }
  await updatePluginOptionsInFileConfig(
    input.configPath,
    input.plugin.id,
    plainValues,
    unique([
      ...input.clearOptionKeys,
      ...Object.keys(secretValues),
      ...(workspace ? Object.keys(legacy) : []),
    ]),
  );
}

/** For reset (user scope) and uninstall: deletes the private values of a plugin in the given scope or all scopes. */
export async function removeStoredPluginSecrets(
  secretsPath: string,
  pluginId: string,
  scope: PluginSecretsScope | "all",
): Promise<void> {
  await updatePluginSecretsFile(secretsPath, (file) => removePluginSecrets(file, pluginId, scope));
}

function collectSensitiveKeys(plugin: Pick<PluginMetadata, "userConfig">): Set<string> {
  return new Set(
    Object.entries(plugin.userConfig ?? {})
      .filter(([, option]) => option.sensitive === true)
      .map(([key]) => key),
  );
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}
