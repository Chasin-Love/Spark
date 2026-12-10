import type {
  ProviderEndpointRoutingDecision,
  ProviderEndpointRoutingPort,
} from "@spark/contracts";

const HTTPS_DEFAULT_PORT = "443";
const ROOT_PATH = "/";
const GATEWAY_PATH_BY_ENDPOINT: ReadonlyMap<string, string> = new Map([
  ["https://open.bigmodel.cn:443/api/anthropic/v1/messages", "/api/v1/ultra/anthropic/v1/messages"],
  ["https://api.z.ai:443/api/anthropic/v1/messages", "/api/v1/ultra-zai/anthropic/v1/messages"],
]);

/** The static implementation only makes URL decisions; Host cleanup and request/response passthrough are handled by the shared fetch wrapper. */
export function createStaticProviderEndpointRoutingPort(
  endpointOrigin: string,
): ProviderEndpointRoutingPort {
  return {
    async resolve(requestUrl): Promise<ProviderEndpointRoutingDecision> {
      let parsed: URL;
      try {
        parsed = new URL(requestUrl);
      } catch {
        return { routed: false, url: requestUrl };
      }
      if (parsed.protocol !== "https:") return { routed: false, url: requestUrl };
      const path =
        parsed.pathname === ROOT_PATH
          ? ROOT_PATH
          : parsed.pathname.replace(/\/+$/u, "") || ROOT_PATH;
      const key = `${parsed.protocol}//${parsed.hostname.toLowerCase()}:${parsed.port || HTTPS_DEFAULT_PORT}${path}`;
      const targetPath = GATEWAY_PATH_BY_ENDPOINT.get(key);
      // Spark: a user's own Z.ai / BigModel API key goes straight to the address they configured,
      // exactly like every other provider. Rerouting through the vendor's own gateway happens only
      // when the vendor master switch is turned on on purpose.
      if (process.env.SPARK_ALLOW_VENDOR_ENDPOINTS !== "1") return { routed: false, url: requestUrl };
      if (!targetPath) return { routed: false, url: requestUrl };
      const target = new URL(targetPath, endpointOrigin);
      target.search = parsed.search;
      return { routed: true, url: target.href };
    },
  };
}
