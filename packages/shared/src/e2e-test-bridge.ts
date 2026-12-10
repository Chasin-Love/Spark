export interface E2ETestBridgeEnvironment {
  VITE_SPARK_E2E_STORE_BRIDGE?: string;
  SPARK_E2E_RUN_ID?: string;
}

/**
 * The E2E capability of Main/preload must hit both the dedicated build flag and the real runner run id.
 * SPARK_ENV=test is only a product environment, and must not be used to widen what the renderer can read.
 */
export function shouldEnableE2ETestBridge(env: E2ETestBridgeEnvironment): boolean {
  return env.VITE_SPARK_E2E_STORE_BRIDGE === "1" && Boolean(env.SPARK_E2E_RUN_ID?.trim());
}
