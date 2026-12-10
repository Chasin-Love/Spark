import {
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  SPARK_VERSION,
  buildHelpAppConfigUrl,
  gateVendorOrigin,
  createHelpAppConfigReader,
  resolveOptionalSparkAuthorization,
  resolveHelpAppConfig,
  toZhOrEnLocale,
  type Locale,
  type SparkJwtTokenResolver,
} from "@spark/shared";
import { BrowserOAuthCredentialRepo } from "#src/auth/browserOAuthCredentialRepo.js";
import localDefaultAppConfig from "../../../config/default.json" with { type: "json" };

interface ResolveWebCommunityUrlOptions {
  fetchImpl?: typeof fetch;
  localConfig?: unknown;
  endpointOrigin?: string;
  resolveForgeJwtToken?: SparkJwtTokenResolver;
}

const readHelpConfig = createHelpAppConfigReader({
  fetchImpl: (input, init) => fetch(input, init),
});

export async function resolveWebHelpConfig(options: ResolveWebCommunityUrlOptions = {}) {
  const env = import.meta.env;
  // v58: the vendor master switch also covers the web build: the vendor host is replaced by the inert address unless
  // VITE_SPARK_ALLOW_VENDOR_ENDPOINTS=1 was set at build time.
  const endpoint = gateVendorOrigin(
    options.endpointOrigin ??
      (env?.VITE_SPARK_BASE_URL?.trim() ||
        env?.VITE_SPARK_ENDPOINT_ORIGIN?.trim() ||
        DEFAULT_SPARK_ENDPOINT_ORIGIN),
    { SPARK_ALLOW_VENDOR_ENDPOINTS: env?.VITE_SPARK_ALLOW_VENDOR_ENDPOINTS },
  );
  // the server rejects platform=web; the browser omits the optional platform parameter rather than masquerading as a desktop system.
  const url = buildHelpAppConfigUrl(endpoint, SPARK_VERSION);
  const authorization = await resolveOptionalSparkAuthorization(
    // optional config reads must not incidentally clean an expired or broken login state; restore/logout stays with the original auth entry.
    options.resolveForgeJwtToken ?? (() => new BrowserOAuthCredentialRepo().loadSparkJwtToken()),
  );
  let remote: unknown;
  try {
    remote = await (
      options.fetchImpl
        ? createHelpAppConfigReader({ fetchImpl: options.fetchImpl })
        : readHelpConfig
    )(url, authorization ? { Authorization: authorization } : undefined);
  } catch {
    // keep the builtin entry when the remote is unavailable; the old CDN is not used as a second remote config source.
  }
  return resolveHelpAppConfig(remote, options.localConfig ?? localDefaultAppConfig);
}

export async function resolveWebCommunityUrl(
  locale: Locale,
  options: ResolveWebCommunityUrlOptions = {},
): Promise<string | undefined> {
  // community links are configured only in Chinese and English; non-Chinese UI languages get the English link.
  return (await resolveWebHelpConfig(options)).community_urls?.[toZhOrEnLocale(locale)];
}
