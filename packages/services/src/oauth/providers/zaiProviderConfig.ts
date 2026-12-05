import {
  ZAI_PROVIDER_ID,
  ZAI_CN_PROVIDER_ID,
  buildRuntimeZaiBusinessUrl,
  buildRuntimeZaiOAuthUrl,
  resolveZaiOAuthClientId,
} from "@spark/shared";
import type { OAuthProviderRuntimeConfig } from "../runtimeConfig.js";
import {
  buildDesktopOAuthRedirectUriFromEnv,
  buildSparkApiUrlFromEnv,
  readBoolean,
  readEnv,
} from "./configUtils.js";

// Vendor master switch: the static fallback config names vendor hosts only when
// SPARK_ALLOW_VENDOR_ENDPOINTS=1; every real path resolves through the gated runtime factory below.
const VENDOR_ENDPOINTS_ON =
  typeof process !== "undefined" && process.env?.SPARK_ALLOW_VENDOR_ENDPOINTS === "1";
const INERT = "http://127.0.0.1:9";

export const ZAI_OAUTH_PROVIDER_CONFIG: Omit<OAuthProviderRuntimeConfig, "appSecret"> = {
  id: ZAI_PROVIDER_ID,
  displayName: "Z.ai",
  enabled: true,
  order: 1,
  // The current ZAI OAuth authorization entry uses the /api/oauth prefix, and continuing to use /auth/oauth would open the old entry.
  authorizeUrl: VENDOR_ENDPOINTS_ON ? "https://chat.z.ai/api/oauth/authorize" : `${INERT}/api/oauth/authorize`,
  tokenUrl: VENDOR_ENDPOINTS_ON ? "https://zcode.z.ai/api/v1/oauth/token" : `${INERT}/api/v1/oauth/token`,
  userinfoUrl: VENDOR_ENDPOINTS_ON ? "https://chat.z.ai/api/oauth/userinfo" : `${INERT}/api/oauth/userinfo`,
  businessLoginUrl: VENDOR_ENDPOINTS_ON ? "https://api.z.ai/api/auth/z/login" : `${INERT}/api/auth/z/login`,
  // The production client_id is not a secret, but keeping a fallback avoids old builds without env configured being unable to log in at all.
  appId: "client_P8X5CMWmlaRO9gyO-KSqtg",
  redirectUri: "spark://oauth/callback",
};

export function createZaiProviderRuntimeConfig(env: NodeJS.ProcessEnv): OAuthProviderRuntimeConfig {
  return {
    ...ZAI_OAUTH_PROVIDER_CONFIG,
    enabled: readBoolean(env, "ZAI_OAUTH_ENABLED", ZAI_OAUTH_PROVIDER_CONFIG.enabled),
    authorizeUrl:
      readEnv(env, "ZAI_OAUTH_AUTHORIZE_URL") ??
      buildRuntimeZaiOAuthUrl(env, "/api/oauth/authorize"),
    tokenUrl:
      readEnv(env, "ZAI_OAUTH_TOKEN_URL") ?? buildSparkApiUrlFromEnv(env, "/api/v1/oauth/token"),
    userinfoUrl: resolveZaiUserinfoUrl(env),
    businessLoginUrl:
      readEnv(env, "ZAI_BUSINESS_LOGIN_URL") ??
      buildRuntimeZaiBusinessUrl(env, "/api/auth/z/login"),
    appId:
      // client_id is a public OAuth app identifier, overridden by environment, to avoid mixing up test/production OAuth apps.
      resolveZaiOAuthClientId(env),
    redirectUri: buildDesktopOAuthRedirectUriFromEnv(env),
  };
}

export function resolveZaiUserinfoUrl(env: NodeJS.ProcessEnv): string {
  return (
    readEnv(env, "ZAI_OAUTH_USERINFO_URL") ?? buildRuntimeZaiOAuthUrl(env, "/api/oauth/userinfo")
  );
}

/** China-region authorization info is provided by Spark init, and China-region business endpoints are not guessed, nor is the global region used to exchange the certificate. */
export function createZaiCnProviderRuntimeConfig(
  env: NodeJS.ProcessEnv,
): OAuthProviderRuntimeConfig {
  return {
    ...createZaiProviderRuntimeConfig(env),
    id: ZAI_CN_PROVIDER_ID,
    displayName: "Z.ai (CN)",
    order: 2,
    userinfoUrl: buildSparkApiUrlFromEnv(env, "/api/v1/oauth/profile"),
  };
}
