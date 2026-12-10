import { materializeSparkBuiltinProviderConfig } from "@spark/services/node";

declare const __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__: string | undefined;

export interface MaterializeBundledSparkBuiltinProviderConfigOptions {
  readonly environmentConfigRoot: string;
  readonly content: string;
}

/** Returns the Spark Built-in Provider Config embedded into the remote Server at build time. */
export function readBundledSparkBuiltinProviderConfig(): string {
  if (typeof __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__ !== "string") {
    throw new Error("This build does not embed the Spark Built-in Provider Config");
  }
  return __SPARK_BUILTIN_PROVIDER_CONFIG_JSON__;
}

/**
 * Atomically materializes the Spark Built-in Config as the owning environment's fixed resource copy.
 * Exits the old process before upgrading; no history files growing by content hash are kept.
 */
export async function materializeBundledSparkBuiltinProviderConfig(
  options: MaterializeBundledSparkBuiltinProviderConfigOptions,
): Promise<string> {
  return materializeSparkBuiltinProviderConfig(options);
}
