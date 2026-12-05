import {
  buildRuntimeSparkEndpointUrls,
  SPARK_ENV,
  type RuntimeSparkEndpointEnv,
} from "@spark/shared";

interface RendererImportMetaEnv {
  VITE_SPARK_BASE_URL?: string;
  VITE_SPARK_ENDPOINT_ORIGIN?: string;
}

function readRendererImportMetaEnv(): RendererImportMetaEnv {
  return ((import.meta as ImportMeta & { env?: RendererImportMetaEnv }).env ??
    {}) as RendererImportMetaEnv;
}

export function createRendererSparkEndpointEnv(
  env: RendererImportMetaEnv = readRendererImportMetaEnv(),
): RuntimeSparkEndpointEnv {
  return {
    SPARK_ENV,
    // The UI side's zcode-plan placeholder provider used to look only at SPARK_ENV
    // and never consumed the Vite-injected base url, so with a custom test domain the renderer and host/service could disagree.
    SPARK_BASE_URL: env.VITE_SPARK_BASE_URL,
    SPARK_ENDPOINT_ORIGIN: env.VITE_SPARK_ENDPOINT_ORIGIN,
  };
}

export const RENDERER_SPARK_ENDPOINT_URLS = buildRuntimeSparkEndpointUrls(
  createRendererSparkEndpointEnv(),
);
