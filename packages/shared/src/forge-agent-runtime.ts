export type SparkAgentBinaryKind = "native-binary";

export interface SparkAgentRuntimeDescriptor {
  binaryKind: SparkAgentBinaryKind;
  binaryEnvVar: string;
  bundledResourceDir: string;
  version: string;
  spawnArgs: string[];
  nativeConfigDir: string;
  nativeConfigFileName: string;
  missingBinaryMessage: string;
  resolveEntrySegments(platform: string): string[];
  /**
   * The desktop bundles the agent's JS bundle (spark.cjs) into resources/glm, and the app's built-in Electron Node runtime
   * (ELECTRON_RUN_AS_NODE) executes it directly, avoiding shipping a separate Node binary in the package.
   * Only the pure JS entry file name goes here, platform-independent (parallel to the native binary path of resolveEntrySegments).
   */
  nodeBundleEntryFile: string;
  resolveNodeBundleSegments(): string[];
}

export function resolvePlatformBinaryName(binaryName: string, platform: string): string {
  return platform === "win32" ? `${binaryName}.exe` : binaryName;
}

export const SPARK_AGENT_RUNTIME: SparkAgentRuntimeDescriptor = {
  binaryKind: "native-binary",
  binaryEnvVar: "GLM_BINARY_PATH",
  bundledResourceDir: "glm",
  version: "0.13.3",
  spawnArgs: ["app-server", "--stdio"],
  nativeConfigDir: ".spark/cli",
  nativeConfigFileName: "config.json",
  missingBinaryMessage:
    "[Spark Agent] glm binary not found. Set SPARK_AGENT_WORKDIR or GLM_BINARY_PATH, or prepare the GLM runtime resources first",
  resolveEntrySegments: (platform) => [resolvePlatformBinaryName("spark-agent", platform)],
  nodeBundleEntryFile: "spark.cjs",
  resolveNodeBundleSegments() {
    return [this.nodeBundleEntryFile];
  },
};

export function getSparkAgentRuntime(): SparkAgentRuntimeDescriptor {
  return SPARK_AGENT_RUNTIME;
}
