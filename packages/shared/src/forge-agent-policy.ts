import { z } from "zod";
import type { CommandAgentSource } from "./command-types.js";
import type { SparkProvider } from "./forge-task-types-core.js";

export const SPARK_AGENT_PROVIDER = "glm" satisfies SparkProvider;
export const SPARK_AGENT_PROVIDER_LABEL = "Spark Agent";
export const SPARK_COMMAND_AGENT_SOURCE = "sparkAgent" satisfies CommandAgentSource;

/**
 * The provider normalization schema when parsing persisted/relay data:
 * historical values of removed third-party providers are kept only as normalization input, and converge uniformly to glm;
 * other illegal values are still rejected, consistent with the validation boundary before narrowing.
 */
export const legacySparkProviderSchema = z
  .enum(["claude", "opencode", "gemini", "codex", "glm"])
  .transform((): typeof SPARK_AGENT_PROVIDER => SPARK_AGENT_PROVIDER);

export const SPARK_ENABLED_AGENT_PROVIDERS = [
  SPARK_AGENT_PROVIDER,
] as const satisfies readonly SparkProvider[];

export const SPARK_COMMAND_AGENT_SOURCES = [
  SPARK_COMMAND_AGENT_SOURCE,
] as const satisfies readonly CommandAgentSource[];

export function normalizeAgentProviderToSparkAgent(
  _provider?: SparkProvider | null,
): SparkProvider {
  return SPARK_AGENT_PROVIDER;
}

export function normalizeAgentProvidersToSparkAgent(
  _providers?: ReadonlyArray<SparkProvider> | null,
): SparkProvider[] {
  return [...SPARK_ENABLED_AGENT_PROVIDERS];
}

export function normalizeCommandAgentSourceToSparkAgent(
  _agentSource?: CommandAgentSource | null,
): CommandAgentSource {
  return SPARK_COMMAND_AGENT_SOURCE;
}

export function isSparkAgentProvider(
  provider: SparkProvider | null | undefined,
): provider is typeof SPARK_AGENT_PROVIDER {
  return provider === SPARK_AGENT_PROVIDER;
}
