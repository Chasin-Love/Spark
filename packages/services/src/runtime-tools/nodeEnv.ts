import { resolveSparkRuntimeEnv } from "@spark/shared";

export type EffectiveNodeEnv = "development" | "production";

export function resolveEffectiveNodeEnv(
  env: Record<string, string | undefined> = process.env,
): EffectiveNodeEnv {
  const runtimeEnv = resolveSparkRuntimeEnv(env);
  // NODE_ENV is a generic variable used by both the user's shell and the Node ecosystem, and cannot serve as the Spark runtime criterion.
  // Here only the SPARK_RUNTIME_ENV explicitly injected by the app/CLI is recognized, to avoid NODE_ENV from Bash or a login shell leaking into
  // the host/agent runtime; the test runtime is handled as normal mode, and dev debug logs are not turned on.
  return runtimeEnv === "development" ? "development" : "production";
}

export function isEffectiveDevelopmentNodeEnv(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return resolveEffectiveNodeEnv(env) === "development";
}
