import {
  normalizeAgentProviderToSparkAgent,
  SPARK_AGENT_PROVIDER,
  type SparkProvider,
} from "@spark/shared";
import { SPARK_AGENT_PROVIDERS } from "./sparkProviders.js";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const LAST_SELECTED_AGENT_PROVIDER_STORAGE_KEY = "spark-last-agent-provider";

function getBrowserStorage(): StorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isAgentProvider(value: unknown): value is SparkProvider {
  return typeof value === "string" && SPARK_AGENT_PROVIDERS.includes(value as SparkProvider);
}

export function readLastSelectedAgentProvider(storage: StorageLike | null = getBrowserStorage()): SparkProvider | null {
  const rawValue = storage?.getItem(LAST_SELECTED_AGENT_PROVIDER_STORAGE_KEY);
  if (!isAgentProvider(rawValue)) {
    return SPARK_AGENT_PROVIDER;
  }

  // Bugfix: after the single Spark Agent migration, removed third-party provider values in old local storage must no longer take part in the first-screen warm-up.
  // Otherwise the UI would briefly issue prepare/create with the old provider as the source of truth, racing the agent server's glm state.
  return normalizeAgentProviderToSparkAgent(rawValue);
}

export function persistLastSelectedAgentProvider(
  provider: SparkProvider,
  storage: StorageLike | null = getBrowserStorage(),
) {
  // Bugfix: after migrating to the single Spark Agent, old local storage may still hold removed third-party providers.
  // If they kept being read as is, the draft warm-up and the first-send createTask would briefly take the wrong provider at the UI layer. Here it uniformly converges to glm.
  storage?.setItem(
    LAST_SELECTED_AGENT_PROVIDER_STORAGE_KEY,
    normalizeAgentProviderToSparkAgent(provider),
  );
}
