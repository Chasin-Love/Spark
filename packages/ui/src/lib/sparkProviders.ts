import {
  SPARK_AGENT_PROVIDER,
  SPARK_AGENT_PROVIDER_LABEL,
  type SparkProvider,
} from "@spark/shared";

export const SPARK_AGENT_PROVIDERS: SparkProvider[] = [SPARK_AGENT_PROVIDER];

export const SPARK_AGENT_PROVIDER_LABELS: Record<SparkProvider, string> = {
  glm: SPARK_AGENT_PROVIDER_LABEL,
};

export function supportsSparkSessionFork(provider: SparkProvider): boolean {
  void provider;
  // Feature switch: the fork entry is open again to all Spark providers; the actual operability is still controlled by the task state,
  // the assistant target and the running-protection guard, so an active/failed branch is never exposed as forkable.
  return true;
}

export function shouldHideSparkSessionForkAction(provider: SparkProvider): boolean {
  return !supportsSparkSessionFork(provider);
}
