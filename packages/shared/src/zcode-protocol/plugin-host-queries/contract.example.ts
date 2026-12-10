/**
 * Standard usage example of plugin-host-queries: the App validates the result of plugins/readUserOptions,
 * or branches the failed data by stable code (not reading the error text).
 */
import {
  SPARK_PLUGIN_READ_USER_OPTIONS_ERROR_CODES,
  sparkPluginQueryErrorDataSchema,
  sparkPluginsReadUserOptionsResultSchema,
  type SparkPluginsReadUserOptionsResult,
} from "./contract.js";

export function exampleReadUserOptionsResult(raw: unknown): SparkPluginsReadUserOptionsResult {
  // The values may contain sensitive values: given only to this plugin's extension, and not logged.
  return sparkPluginsReadUserOptionsResultSchema.parse(raw);
}

export function exampleIsPluginNotFound(errorData: unknown): boolean {
  const parsed = sparkPluginQueryErrorDataSchema.safeParse(errorData);
  return (
    parsed.success && parsed.data.code === SPARK_PLUGIN_READ_USER_OPTIONS_ERROR_CODES.pluginNotFound
  );
}
