import { requestSecurityEndpointEnv } from "./request-security-edition/index.js";

const LIVE_TEAM_SPEC = "conversation-session-r3-live-bigmodel-team.test.ts";
const LIVE_SHARE_SPEC = "conversation-session-share-ssh-artifact.test.ts";
const PRODUCTION_E2E_PROVIDER_CONFIG_ORIGIN = "https://forge.z.ai";

export function getE2EProviderEndpointEnv(
  specs: readonly string[],
  providerPreset: string,
  httpMode: string,
): Record<string, string> {
  // Whether ordinary cases switch to the production control plane is decided only by the official version's request safety check implementation (empty in the open-source version);
  // the shared helper no longer duplicates the preset decision, avoiding two rules drifting apart.
  if (!isProductionAccountRun(specs)) return requestSecurityEndpointEnv(providerPreset, httpMode);
  return {
    SPARK_BASE_URL: PRODUCTION_E2E_PROVIDER_CONFIG_ORIGIN,
    SPARK_ENDPOINT_ORIGIN: PRODUCTION_E2E_PROVIDER_CONFIG_ORIGIN,
    // Account validation is independent of the Spark control plane. SSH passes SPARK_ENV through but not the BigModel address override;
    // overriding only the local address causes a half-working state where the model is selectable yet the remote retries bigmodel.cn.
    SPARK_ENV: "production",
    BIGMODEL_API_BASE_URL: "https://bigmodel.cn",
  };
}

export function shouldUseProductionE2EProviderEndpoint(
  specs: readonly string[],
  providerPreset: string,
  httpMode: string,
): boolean {
  return Object.keys(getE2EProviderEndpointEnv(specs, providerPreset, httpMode)).length > 0;
}

function isProductionAccountRun(specs: readonly string[]): boolean {
  const names = specs.map((spec) => spec.replaceAll("\\", "/").split("/").at(-1));
  const liveSpec = names.find((name) => name === LIVE_TEAM_SPEC || name === LIVE_SHARE_SPEC);
  if (!liveSpec) return false;
  // Root cause: live-team / SSH share imports a production JWT, and a 401 from the default test domain clears OAuth and blocks later interactions.
  // The production control plane belongs to this dedicated case and must not spread to other specs of the same launcher.
  if (!names.every((name) => name === liveSpec)) {
    throw new Error(
      `${liveSpec === LIVE_TEAM_SPEC ? "live-team" : "live-share"} 必须独立运行，不能与其他 spec 共用生产控制面`,
    );
  }
  return true;
}
