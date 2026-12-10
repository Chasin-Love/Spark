import { buildRuntimeSparkApiUrl, resolveZaiBusinessBaseUrl } from "@spark/shared";

export const SPARK_CLIENT_SCENES_URL = buildRuntimeSparkApiUrl(
  process.env,
  "/api/v1/client/scenes",
);

export const ZAI_API_HOST = resolveZaiBusinessBaseUrl(process.env);
