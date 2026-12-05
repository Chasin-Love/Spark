export const SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV = "SPARK_BUILTIN_PROVIDER_CONFIG_FILE";
export const SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE_ENV =
  "SPARK_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE";
export const SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV = "SPARK_PERSONAL_PROVIDER_CONFIG_FILE";
export const PERSONAL_PROVIDER_CONFIG_FILE_NAME = "provider_config.json";

export interface NodeProviderRuntimePaths {
  readonly sparkBuiltinFilePath: string;
  readonly personalFilePath: string;
}

export function createNodeProviderRuntimePathEnv(
  paths: NodeProviderRuntimePaths,
): Record<string, string> {
  return {
    [SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]: paths.sparkBuiltinFilePath,
    [SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]: paths.personalFilePath,
  };
}

export function resolveNodeProviderRuntimePaths(
  env: Readonly<Record<string, string | undefined>>,
): NodeProviderRuntimePaths | null {
  const sparkBuiltinFilePath = env[SPARK_BUILTIN_PROVIDER_CONFIG_FILE_ENV]?.trim();
  const personalFilePath = env[SPARK_PERSONAL_PROVIDER_CONFIG_FILE_ENV]?.trim();
  if (!sparkBuiltinFilePath && !personalFilePath) return null;
  if (!sparkBuiltinFilePath || !personalFilePath) {
    throw new Error("The Built-in and Personal Provider Config paths must be provided together");
  }
  return Object.freeze({ sparkBuiltinFilePath, personalFilePath });
}
