import { getCapturedSparkAgentTelemetryEnv } from "@spark/shared";
import {
  prepareModelTelemetryEnv,
  shutdownPreparedModelTelemetry,
  type PrepareModelTelemetryOptions,
} from "@spark/telemetry";

/**
 * The official CLI async entry calls this before creating the sync App; only the prepared device MID goes back into the business env,
 * while private config like OTLP Headers stays in the in-process capture area, not entering Tool/MCP child environments.
 */
export async function prepareSparkTelemetryEnv(
  env: NodeJS.ProcessEnv = process.env,
  options: PrepareModelTelemetryOptions = {},
): Promise<NodeJS.ProcessEnv> {
  const prepared = await prepareModelTelemetryEnv({
    ...getCapturedSparkAgentTelemetryEnv(),
    ...env,
  }, {
    ...options,
    productVersion: options.productVersion ?? env.SPARK_APP_VERSION,
  });
  const deviceMid = prepared.SPARK_TELEMETRY_DEVICE_MID;
  return deviceMid ? { ...env, SPARK_TELEMETRY_DEVICE_MID: deviceMid } : env;
}

/**
 * Symmetrically with prepareSparkTelemetryEnv, closes the Telemetry Owner held by the current process.
 * A single App/Session may only flush; only the outermost executable entry may call this function.
 */
export async function shutdownSparkTelemetry(): Promise<void> {
  await shutdownPreparedModelTelemetry();
}
