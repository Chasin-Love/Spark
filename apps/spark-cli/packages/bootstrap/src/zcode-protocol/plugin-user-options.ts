// `plugins/readUserOptions`: the extension settings capability reads this plugin effective values at the user layer (including sensitive values).
// Spec: docs/design/v2/plugin-compat.md "App reads extension settings".
// App-only: does not enter model-visible tools, and nothing is logged (the values hold secrets).
import {
  SPARK_PLUGIN_READ_USER_OPTIONS_ERROR_CODES,
  sparkPluginsReadUserOptionsParamsSchema,
  type SparkPluginsReadUserOptionsResult,
} from "@spark/shared";
import type { PluginMetadata, PluginOptionValues } from "@spark/contracts";
import { createConfigWithPluginMigrations } from "@spark/adapters/config";
import { resolveSparkPlugins } from "../plugins.js";
import {
  ProtocolRequestError,
  parseParams,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

const INVALID_PARAMS_CODE = -32602;

export async function readPluginUserOptions(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsReadUserOptionsResult> {
  const params = parseParams(sparkPluginsReadUserOptionsParamsSchema, rawParams);
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  // The user view: without workingDirectory no project config layer is loaded (the extension recognizes only the user level, see extension process section 13).
  const outcome = await resolveSparkPlugins({
    configResult: await createConfigWithPluginMigrations({ env: context.deps?.env }),
    logger: context.logger,
    pluginDiscovery: context.deps?.pluginDiscovery,
    pluginPreparation: context.deps?.pluginPreparation,
  });
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  const plugin = outcome.plugins.find((item) => item.id === params.pluginId);
  if (!plugin) {
    throw new ProtocolRequestError(
      INVALID_PARAMS_CODE,
      `Plugin not installed: ${params.pluginId}`,
      {
        code: SPARK_PLUGIN_READ_USER_OPTIONS_ERROR_CODES.pluginNotFound,
      },
    );
  }
  return { values: { ...readUserConfigDefaults(plugin), ...plugin.configuredOptions } };
}

function readUserConfigDefaults(plugin: PluginMetadata): PluginOptionValues {
  const defaults: PluginOptionValues = {};
  for (const [key, option] of Object.entries(plugin.userConfig ?? {})) {
    if (option.default !== undefined) defaults[key] = option.default;
  }
  return defaults;
}
